// ── QuantScript — Platform Signal Data Transport ─────────────────────────────
//
// The one implementation of a data.request() transport against the platform's
// Signal Data API (docs/platform-api.md "Signal Data API"). Hosts supply the three
// things they alone know — where the platform is, the credential, and which
// deployment is asking — and share everything else, so envelope parsing and the
// status→error mapping cannot drift between the Durable Object and the CLI.
//
// Two invariants worth stating, because they are the security story:
//
// 1. The credential never enters script space. A script names a dataset and an
//    instrument; it cannot read, pass through, or influence the secret.
// 2. The URL is not derived from the request. The path is a constant here and the
//    base is operator-set, so the only endpoint data.request() can reach is the one
//    this file builds. Nothing a script says can turn it into a generic HTTP client.

import {
  DataRequestResponseError,
  type DataRequestSample,
  type DataRequestSpec,
  type DataRequestTransport,
} from './data-request.ts';

/** The only route data.request() is allowed to reach. */
const SIGNALS_LATEST_PATH = '/api/data/signals/latest';

/** Configuration a host supplies when it constructs the transport. */
export interface PlatformDataRequestOptions {
  /** Identifier in logs and error messages ("strategy-do", "cli"). */
  name: string;
  /** Absolute origin, e.g. "https://www.quantscript.com". */
  baseUrl: string;
  /** Value for the `x-worker-secret` header. */
  workerSecret: string;
  /** Sent as `x-deployment-id` for quota attribution. Not authorization. */
  deploymentId?: string | null;
}

/** Shape of the platform's response envelope. */
interface DataEnvelope {
  success?: boolean;
  data?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
  error?: { code?: string; message?: string } | null;
}

/**
 * Build a transport for the platform Signal Data API.
 *
 * Always returns a transport — never undefined for missing config. A
 * half-configured host must report *which* binding it lacks rather than look like
 * a script that called an unsupported function; failing with a named 500-class
 * code routes into the transient path, so the operator sees it in the audit trail
 * and the deployment recovers if the config is pushed later.
 */
export function createPlatformDataRequestTransport(
  opts: PlatformDataRequestOptions,
): DataRequestTransport {
  return {
    name: opts.name,

    async fetchLatest(
      spec: DataRequestSpec,
      callOpts?: { signal?: AbortSignal },
    ): Promise<DataRequestSample> {
      if (!opts.baseUrl || !opts.workerSecret) {
        throw new DataRequestResponseError(
          500,
          'worker_secret_unconfigured',
          `data.request transport "${opts.name}" is missing ` +
          `${[!opts.baseUrl && 'platform URL', !opts.workerSecret && 'worker secret'].filter(Boolean).join(' and ')}. ` +
          `This is a host configuration fault — an operator must set it.`,
        );
      }

      const url = new URL(SIGNALS_LATEST_PATH, opts.baseUrl);
      url.searchParams.set('symbol', spec.symbol);
      if (spec.fields && spec.fields.length > 0) {
        url.searchParams.set('fields', spec.fields.join(','));
      }
      if (spec.interval) url.searchParams.set('interval', spec.interval);
      if (spec.allowStale !== undefined) {
        url.searchParams.set('allowStale', String(spec.allowStale));
      }

      const headers: Record<string, string> = {
        'x-worker-secret': opts.workerSecret,
        accept: 'application/json',
      };
      // Attribution, not authorization: the server rejects a named deployment that
      // does not exist, because quota accounting built on ids that go nowhere is
      // worthless. It deliberately does not restrict which symbol is requested —
      // a BTC strategy reading ETH breadth is a legitimate cross-asset input.
      if (opts.deploymentId) headers['x-deployment-id'] = opts.deploymentId;

      let res: Response;
      try {
        res = await fetch(url.toString(), { headers, signal: callOpts?.signal });
      } catch (err) {
        // Transport-level failure: DNS, connection reset, aborted deadline. No
        // code was ever received, so there is nothing more specific to report.
        throw new DataRequestResponseError(
          502,
          'provider_unavailable',
          `fetch to ${url.host} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      let body: DataEnvelope | null = null;
      try {
        body = (await res.json()) as DataEnvelope;
      } catch {
        // An HTML error page or a truncated body is indistinguishable from a
        // gateway hiccup, and both heal — transient, not a script fault.
        throw new DataRequestResponseError(
          res.status >= 400 ? res.status : 502,
          'invalid_response',
          `HTTP ${res.status} from ${url.pathname} returned a body that is not JSON.`,
        );
      }

      if (!res.ok || body?.success !== true) {
        throw new DataRequestResponseError(
          res.status,
          body?.error?.code ?? 'unknown_error',
          body?.error?.message ?? `HTTP ${res.status} from ${url.pathname}`,
          body?.meta ?? undefined,
        );
      }

      const data = body.data;
      if (!data || typeof data !== 'object') {
        throw new DataRequestResponseError(
          502,
          'malformed_response',
          `success:true with no data object from ${url.pathname}`,
        );
      }

      return normalizeSample(data, body.meta ?? {});
    },
  };
}

// ── Normalization ────────────────────────────────────────────────────────────

/**
 * Split the flat sample payload into `ts` / fields / provenance.
 *
 * Field names pass through untouched. They are the provider's own snake_case,
 * which is what the stored columns, the history rows and the live regime block all
 * use — so a threshold tuned offline on a prefetched file reads identically here.
 * A null stays null: it means "no signal", and collapsing it to 0 would turn a
 * degraded provider block into a tradeable value.
 */
export function normalizeSample(
  data: Record<string, unknown>,
  meta: Record<string, unknown>,
): DataRequestSample {
  const { ts, ...fields } = data;
  const tsMs = Number(ts);
  if (!Number.isFinite(tsMs)) {
    throw new DataRequestResponseError(
      502,
      'malformed_response',
      `sample has no usable 'ts' (got ${JSON.stringify(ts)}).`,
    );
  }

  return {
    ts: tsMs,
    fields,
    meta: {
      source: metaSource(meta.source),
      stale: typeof meta.stale === 'boolean' ? meta.stale : undefined,
      ageSeconds: optionalNumber(meta.ageSeconds),
      cacheSeconds: optionalNumber(meta.cacheSeconds),
      unavailable: Array.isArray(meta.unavailable)
        ? meta.unavailable.filter((u): u is string => typeof u === 'string')
        : undefined,
      rateLimitRemaining: optionalNumber(meta.rateLimitRemaining),
    },
  };
}

function metaSource(value: unknown): 'live' | 'store' | undefined {
  return value === 'live' || value === 'store' ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
