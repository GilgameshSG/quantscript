// ── QuantScript — data.request() Registry & Transport Types ──────────────────
// Leaf module: imports nothing at all, so the parser, the request manager, the
// interpreter and every host (Durable Object, CLI, playground) can depend on it
// without creating a cycle.
//
// A script names a *dataset* and an *instrument* — never a URL, a header or a
// column. That indirection is the whole design: it is what lets the host resolve
// the request before the bar loop runs, and it is what keeps the platform
// credential out of user code.

/**
 * Datasets a script may name in `data.request({ dataset })`.
 *
 * Vendor-neutral on purpose: `signals` is served today by the platform's proxy to
 * ChainVector, and a second market-intelligence provider joins behind the same id
 * rather than as a second builtin.
 */
export const DATA_REQUEST_DATASETS = ['signals'] as const;

export type DataRequestDataset = (typeof DATA_REQUEST_DATASETS)[number];

/** A validated request handed to the transport. */
export interface DataRequestSpec {
  dataset: DataRequestDataset;
  /** Broker instrument symbol as written (e.g. "ETHUSD"). The server translates. */
  symbol: string;
  /** Field projection; undefined = the server's default projection. */
  fields?: string[];
  /** Labels the write-through record; does not change what `latest` returns. */
  interval?: string;
  /** Server-side fallback window in seconds when the provider fails. */
  allowStale?: number;
}

/** Provenance carried beside a sample — mirrors the API's `meta` block. */
export interface DataRequestMeta {
  /** "store" only when an allow_stale fallback was served. */
  source?: 'live' | 'store';
  stale?: boolean;
  /** Seconds between the sample instant and the server's response. */
  ageSeconds?: number;
  /** Shared-cache window the server applied. */
  cacheSeconds?: number;
  /** Provider blocks that came back degraded — their fields are null. */
  unavailable?: string[];
  /** Vendor per-minute budget left, as reported by the server. */
  rateLimitRemaining?: number;
}

/** One dataset read, normalized off the wire. */
export interface DataRequestSample {
  /** Sample instant in epoch milliseconds. */
  ts: number;
  /**
   * Flat snake_case field values exactly as served. Wire names are preserved
   * rather than camelCased so a threshold tuned offline on a prefetched file
   * reads identically live — the property that makes offline→live transfer safe.
   *
   * A null here means "no signal", never "signal is zero".
   */
  fields: Record<string, unknown>;
  meta: DataRequestMeta;
}

/**
 * Raised by a transport when the server answered and refused on purpose — a
 * non-2xx with a parseable `{ success: false, error: { code, message } }`
 * envelope, or a 2xx with `success: false`.
 *
 * Carrying the status and code is what lets the manager choose between "retry the
 * cycle" and "this script is wrong", which is the distinction that matters: a
 * provider outage costs a skipped cycle, while an unsupported symbol must not be
 * retried forever.
 */
export class DataRequestResponseError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly meta?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DataRequestResponseError';
  }
}

/**
 * Host-injected network layer. The interpreter never fetches by itself: the
 * credential lives in the host, and each host has a different budget, timeout and
 * retry posture. A host with no transport (the playground) leaves `data.request()`
 * unresolvable, which surfaces as an explicit error naming the reason.
 */
export interface DataRequestTransport {
  /** Identifier for logs and error messages (e.g. "strategy-do", "cli"). */
  readonly name: string;
  /**
   * Resolve the current sample for one request. Must not return silently —
   * a failure throws, preferably a DataRequestResponseError.
   *
   * `signal` is aborted by the manager when the per-request deadline elapses. A
   * transport should forward it to its fetch so a hanging call is actually
   * cancelled rather than merely abandoned; a transport that ignores it still
   * behaves correctly, the call just lingers.
   */
  fetchLatest(spec: DataRequestSpec, opts?: { signal?: AbortSignal }): Promise<DataRequestSample>;
}
