// ── QuantScript — data.request() Manager ─────────────────────────────────────
//
// The host-agnostic half of data.request(): turn the lifted AST declarations into
// at most one transport call per distinct request per execution cycle, apply the
// script's own guards, and bind the results.
//
// Why a manager rather than an async builtin: the live Durable Object replays its
// entire window from bar 0 on every cycle. A builtin callable from event.onCandle
// would therefore issue one HTTP request per replayed bar per cycle. Resolving
// here, before execution starts, is what makes "one fetch per decision cycle" a
// structural property instead of a convention scripts are asked to respect.
//
// Shape deliberately parallels SecondaryFeedManager. Kept separate because a
// dataset read has no alignment semantics, no forming-bar capture and no refresh
// window — sharing the class would mean carrying candle-only options it ignores.

import type { QSValue } from './environment.ts';
import { qsBool, qsNull, qsNumber, qsString } from './environment.ts';
import type { DataRequestCall } from './ast.ts';
import {
  DataRequestResponseError,
  type DataRequestSample,
  type DataRequestSpec,
  type DataRequestTransport,
} from './data-request.ts';
import {
  QuantScriptFailClosedError,
  QuantScriptRuntimeError,
  QuantScriptTransientError,
} from './errors.ts';
import { LogLevel, type LogTag } from './logger.ts';

/**
 * Distinct requests a single cycle may issue.
 *
 * The binding constraint is not the platform's quota — `/signals/latest` sits
 * behind a shared 60s cache, so N deployments polling one asset cost one upstream
 * call regardless. It is the cycle's wall clock: every fetch is serial before the
 * bar loop can start. A script asking for more than this is reading a research
 * dataset, not gating a decision, and should prefetch instead.
 */
export const MAX_DATA_REQUESTS_PER_CYCLE = 4;

/**
 * Per-request deadline. The DO abandons a cycle at 180s, so a data call with no
 * deadline of its own can consume the entire budget and stall the alarm chain.
 */
export const DATA_REQUEST_TIMEOUT_MS = 5_000;

/** Log callback matching the host adapters' signature. */
export type DataRequestLog = (message: string, level: LogLevel, tag?: LogTag) => void;

/** Dependencies for DataRequestManager. */
export interface DataRequestManagerDeps {
  log: DataRequestLog;
  /** Injected by the host. Undefined means this runtime cannot serve the call. */
  transport?: DataRequestTransport;
  /** Overridable for tests. */
  timeoutMs?: number;
}

/** Statuses that mean "the server could not answer", i.e. retry the cycle. */
const RETRYABLE_STATUS: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);

/** Codes documented as retryable in docs/platform-api.md "Response envelope". */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'provider_unavailable',
  'cv_db_unreachable',
  'internal_error',
  'worker_secret_unconfigured',
]);

/**
 * Resolve data.request() declarations for one execution cycle.
 */
export class DataRequestManager {
  constructor(private deps: DataRequestManagerDeps) {}

  /**
   * Fetch every distinct request in `calls` and return the QSValue to bind for
   * each variable name.
   *
   * Throws rather than returning a partial result. A script that gates on a
   * signal it did not receive must not trade as though the gate passed.
   */
  async resolveAll(calls: DataRequestCall[]): Promise<Map<string, QSValue>> {
    const out = new Map<string, QSValue>();
    if (calls.length === 0) return out;

    const { log, transport } = this.deps;
    if (!transport) {
      // Not a transient fault — no retry will ever produce a transport. A host
      // that means to run this script must inject one; refusing loudly beats
      // handing the script a null and letting it decide on that.
      throw new QuantScriptRuntimeError(
        'data.request() is not available in this runtime: the host provided no data transport. ' +
        'It is served by the live/forwardtest hosts (strategy DO, CLI run), not by the playground. ' +
        'For backtests, prefetch to a file with backtests/tools/cv-prefetch.mjs and use data.loadCandles().',
      );
    }

    // Dedup: two declarations naming the same dataset/symbol/interval/fields are
    // one request. Guards (required/max_age) stay per-declaration, applied below.
    const byKey = new Map<string, { spec: DataRequestSpec; calls: DataRequestCall[] }>();
    for (const call of calls) {
      const spec: DataRequestSpec = {
        dataset: call.dataset as DataRequestSpec['dataset'],
        symbol: call.symbol,
        ...(call.fields ? { fields: [...call.fields] } : {}),
        ...(call.interval ? { interval: call.interval } : {}),
        ...(call.allowStale !== undefined ? { allowStale: call.allowStale } : {}),
      };
      const key = dedupKey(spec);
      const existing = byKey.get(key);
      if (existing) existing.calls.push(call);
      else byKey.set(key, { spec, calls: [call] });
    }

    if (byKey.size > MAX_DATA_REQUESTS_PER_CYCLE) {
      throw new QuantScriptRuntimeError(
        `data.request() budget exceeded: ${byKey.size} distinct requests in one cycle ` +
        `(limit ${MAX_DATA_REQUESTS_PER_CYCLE}). Each is fetched serially before the bar loop ` +
        `can start. Narrow the projection or merge declarations that differ only by field list.`,
      );
    }

    const timeoutMs = this.deps.timeoutMs ?? DATA_REQUEST_TIMEOUT_MS;

    for (const { spec, calls: group } of byKey.values()) {
      const sample = await this.fetchOne(spec, transport, timeoutMs);
      log(
        `[data.request] ${spec.dataset} ${spec.symbol} → ts=${sample.ts}` +
        (sample.meta.stale ? ' (stale fallback)' : ''),
        LogLevel.DEBUG,
      );
      for (const call of group) {
        out.set(call.varName, this.buildResult(call, spec, sample));
      }
    }

    return out;
  }

  /** Issue one request under the deadline, mapping any failure to the right class. */
  private async fetchOne(
    spec: DataRequestSpec,
    transport: DataRequestTransport,
    timeoutMs: number,
  ): Promise<DataRequestSample> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      return await Promise.race([
        transport.fetchLatest(spec, { signal: controller.signal }),
        timedOut,
      ]);
    } catch (err) {
      throw this.mapError(spec, transport.name, err, timer === undefined);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Map a transport failure onto the interpreter's error taxonomy.
   *
   * The three postures come straight from docs/platform-api.md: a 4xx the caller
   * caused is a script fault to surface immediately, a 5xx/timeout is infrastructure
   * to retry next alarm, and a signal that came back null-but-required is a
   * fail-closed halt. Getting this split right is the point of the whole module —
   * QuantScriptTransientError in particular is excluded from the evaluator's
   * null-masking, so an outage propagates instead of being laundered into a null
   * the strategy would then trade against.
   */
  private mapError(spec: DataRequestSpec, transportName: string, err: unknown, aborted: boolean): Error {
    const label = `${spec.dataset}:${spec.symbol}`;

    if (err instanceof DataRequestResponseError) {
      const detail = `${err.code} — ${err.message}`;
      if (RETRYABLE_STATUS.has(err.statusCode) || RETRYABLE_CODES.has(err.code)) {
        return new QuantScriptTransientError(
          `data.request() ${label}: server could not answer (${detail}). ` +
          `Cycle skipped — the bar stays pending and is retried on the next alarm.`,
        );
      }
      return new QuantScriptRuntimeError(
        `data.request() ${label}: ${detail}. ` +
        `This is a script or configuration fault — retrying will not change the answer.`,
      );
    }

    // Network stack, aborted deadline, or a body that was not a valid envelope.
    const message = err instanceof Error ? err.message : String(err);
    if (aborted) {
      return new QuantScriptTransientError(
        `data.request() ${label}: no response from ${transportName} before the deadline. ` +
        `Cycle skipped — the bar stays pending and is retried on the next alarm.`,
      );
    }
    return new QuantScriptTransientError(
      `data.request() ${label}: ${transportName} failed (${message}). ` +
      `Cycle skipped — the bar stays pending and is retried on the next alarm.`,
    );
  }

  /**
   * Build the bound object: flat wire-named fields, `ts`, and a nested `meta`.
   *
   * A field the script asked for and the server did not return is bound as null
   * rather than left absent, so the `required` guard below can tell "missing"
   * apart from "not requested" — and so the script sees a null it must test
   * instead of an undefined that behaves differently.
   */
  private buildResult(
    call: DataRequestCall,
    spec: DataRequestSpec,
    sample: DataRequestSample,
  ): QSValue {
    const fields = new Map<string, QSValue>();
    fields.set('ts', qsNumber(sample.ts));
    for (const [k, v] of Object.entries(sample.fields)) {
      fields.set(k, plainToQSValue(v));
    }
    if (spec.fields) {
      for (const name of spec.fields) {
        if (!fields.has(name)) fields.set(name, qsNull());
      }
    }
    fields.set('meta', metaToQSValue(sample.meta));

    // ── Script-declared guards, applied after the fetch succeeded ────────────
    const label = `${spec.dataset}:${spec.symbol}`;
    const unavailable = new Set(sample.meta.unavailable ?? []);

    if (call.required) {
      const missing = call.required.filter(name =>
        unavailable.has(name) || fields.get(name)?.kind === 'null' || !fields.has(name),
      );
      if (missing.length > 0) {
        // Repo rule: throw descriptively on a signal you need but did not get;
        // never trade a null as 0. Fail-closed so no catch site steps over it.
        throw new QuantScriptFailClosedError(
          `data.request() ${label}: required field(s) came back with no signal: ${missing.join(', ')}. ` +
          `Refusing to trade on a missing gate. Remove the field from 'required' to handle null in-script, ` +
          `or add allow_stale to accept a stored fallback.`,
        );
      }
    }

    if (call.maxAge !== undefined) {
      const age = sample.meta.ageSeconds;
      if (age != null && age > call.maxAge) {
        throw new QuantScriptFailClosedError(
          `data.request() ${label}: sample is ${age}s old, over max_age=${call.maxAge}. ` +
          `Refusing to decide on stale data. Raise max_age or add allow_stale to accept it explicitly.`,
        );
      }
    }

    return { kind: 'object', fields };
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Requests that would hit the same cache entry collapse to one fetch. */
function dedupKey(spec: DataRequestSpec): string {
  return [
    spec.dataset,
    spec.symbol.toUpperCase(),
    spec.interval ?? '',
    spec.fields ? [...spec.fields].sort().join(',') : '',
    spec.allowStale ?? '',
  ].join('|');
}

/**
 * Convert a decoded JSON value to a QSValue.
 *
 * NaN/Infinity become null (QuantScript has no such concept) and anything
 * unrepresentable becomes null rather than throwing — a vendor adding a field
 * shape must not take the cycle down.
 */
export function plainToQSValue(v: unknown): QSValue {
  if (v === null || v === undefined) return qsNull();
  switch (typeof v) {
    case 'number':
      return Number.isFinite(v) ? qsNumber(v) : qsNull();
    case 'boolean':
      return qsBool(v);
    case 'string':
      return qsString(v);
    case 'object': {
      if (Array.isArray(v)) {
        return { kind: 'array', values: v.map(plainToQSValue) };
      }
      const out = new Map<string, QSValue>();
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out.set(k, plainToQSValue(val));
      }
      return { kind: 'object', fields: out };
    }
    default:
      return qsNull();
  }
}

/** Expose the provenance block as a nested object, omitting absent keys. */
function metaToQSValue(meta: DataRequestSample['meta']): QSValue {
  const out = new Map<string, QSValue>();
  if (meta.source != null) out.set('source', qsString(meta.source));
  if (meta.stale != null) out.set('stale', qsBool(meta.stale));
  if (meta.ageSeconds != null) out.set('ageSeconds', qsNumber(meta.ageSeconds));
  if (meta.cacheSeconds != null) out.set('cacheSeconds', qsNumber(meta.cacheSeconds));
  if (meta.unavailable != null) {
    out.set('unavailable', { kind: 'array', values: meta.unavailable.map(u => qsString(u)) });
  }
  if (meta.rateLimitRemaining != null) out.set('rateLimitRemaining', qsNumber(meta.rateLimitRemaining));
  return { kind: 'object', fields: out };
}
