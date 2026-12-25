// ── QuantScript — Trading Sessions (shared canonical contract) ────────────────
// The per-symbol trading-hours payload every canonical gateway publishes, and
// the two pieces of time math that consume it:
//
//   computeNextRestWindow() — when is the market next closed, and for how long
//   computeRestWakeTime()   — when to wake up once that closure is over
//
// Both live here rather than in any consumer because they are pure date
// arithmetic over a broker-supplied schedule: a weekday index that silently
// shifts a weekend closure by an hour is exactly the class of bug that needs a
// pinned expectation, and one implementation serves the sim broker (which
// reports session status), the live gateways and every host.
//
// Payload producers: the Bruno/ORMS gateway publishes this shape natively
// (sessions.quotes, sessions.trades); the MT5 gateway maps it from
// IMTConSymbol::SessionsQuotes / SessionsTrades via mt5/mt5-symbol.ts. Field
// names are shared so a deployment resolves its rest window identically on
// either protocol.
//
// `CanonicalSymbolSessions` describes one schedule (quotes OR tradable).
// `CanonicalSymbolSessionPair` bundles the two: quote sessions say when prices
// are published, tradable sessions say when orders can be accepted. A null
// schedule means "no schedule declared" and is treated as always open.

// ── Canonical payload contract ────────────────────────────────────────────────

/** Day keys of a canonical sessions schedule, ordered like MT5's session arrays. */
export const CANONICAL_SESSION_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type CanonicalSessionDay = (typeof CANONICAL_SESSION_DAYS)[number];

/** One open interval within a day, as HH:MM in the server's own clock. */
export interface CanonicalSessionInterval {
  start: string;
  end: string;
}

/**
 * Canonical per-symbol trading-hours schedule: the shape `computeNextRestWindow()`
 * consumes. An empty day array means the market is closed for the whole day.
 */
export type CanonicalSymbolSessions = {
  /** Server clock offset from UTC, `±HH:MM` — the form parseTradingHoursOffset expects. */
  timeZoneOffset: string;
} & Record<CanonicalSessionDay, CanonicalSessionInterval[]>;

/**
 * Quote and tradable schedules for one symbol. Either side may be null when the
 * venue publishes no schedule for it.
 */
export interface CanonicalSymbolSessionPair {
  /** When the venue publishes prices. */
  quotes: CanonicalSymbolSessions | null;
  /** When the venue accepts orders. */
  tradable: CanonicalSymbolSessions | null;
}

/** No declared schedule: the symbol trades around the clock. */
export const NO_SESSIONS: CanonicalSymbolSessionPair = Object.freeze({
  quotes: null,
  tradable: null,
});

// ── Offset helpers ────────────────────────────────────────────────────────────

/**
 * Parse a timezone offset label like "+02:00" into minutes ahead of UTC.
 * Unrecognized input yields 0, matching the behaviour deployments already have:
 * a broker that stops publishing an offset degrades to "server is on UTC"
 * rather than failing the rest-window lookup outright.
 */
export function parseTradingHoursOffset(tz: string | undefined): number {
  const m = typeof tz === 'string' ? tz.match(/([+-])(\d{2}):(\d{2})/) : null;
  if (!m) return 0;
  return (m[1] === '+' ? 1 : -1) * (parseInt(m[2]) * 60 + parseInt(m[3]));
}

/** Render an offset in seconds as a zero-padded signed `±HH:MM` label. */
export function formatUtcOffsetHHMM(offsetSec: number): string {
  const sign = offsetSec < 0 ? '-' : '+';
  const totalMinutes = Math.round(Math.abs(offsetSec) / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

// ── Rest window ───────────────────────────────────────────────────────────────

const MS_PER_MINUTE = 60_000;
const DAY_MS = 86_400_000;
/** Longest expressible session end; "24:00" is accepted and means local midnight. */
const MINUTES_IN_DAY = 24 * 60;

/**
 * A gap shorter than this is a session-boundary artifact, not a closure.
 *
 * Load-bearing: BTCUSD publishes 00:00-23:59 for all seven days, which leaves a
 * one-minute gap at every local midnight. Without this filter a genuinely 24/7
 * symbol would start reporting a daily rest and emitting a session.rest NOTICE
 * per day. 30 minutes sits between that artifact and the shortest real closure
 * observed on these brokers (XAUUSD's 61-minute nightly gap).
 */
export const MIN_REST_MS = 30 * MS_PER_MINUTE;

/**
 * How far ahead and behind "now" to materialize sessions. Eight days each way
 * covers any real closure (weekend plus holidays) and lets a rest already in
 * progress carry the reopen of the day before, which a forward-only scan would
 * report as a fresh closure every cycle.
 */
export const REST_HORIZON_DAYS = 8;

/** A market-closed span. Both bounds are epoch ms UTC. */
export interface RestWindow {
  /**
   * When the market closed. May be at or before `nowMs` (the market is closed
   * right now) or after it (an upcoming closure) — callers only act while `now`
   * is inside the window, so a future window simply sits until it arrives.
   */
  restStart: number;
  restEnd: number;
}

interface OpenBlock {
  start: number;
  end: number;
}

/** `HH:MM` → minutes from local midnight; null when unparseable. Accepts "1:5". */
function hhmmToMinutes(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(':');
  if (parts.length !== 2) return null;
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  if (hours < 0 || minutes < 0 || minutes > 59) return null;
  const total = Math.floor(hours) * 60 + Math.floor(minutes);
  return total > MINUTES_IN_DAY ? null : total;
}

/**
 * Compute the next market rest window (close → open) from a sessions schedule.
 *
 * Walks the schedule as a timeline of open blocks, so a closure is found
 * wherever it sits: inside a day (a lunch break), across a day boundary (the
 * nightly 23:59 → 01:00 gap), across empty weekday keys (a weekend), or across
 * several empty days (a holiday). The previous whole-day-only scan saw none of
 * the intraday variety, so the alarm kept firing on cadence straight through a
 * closure — each wake refetching the full declared candle window and writing a
 * cycle.no_pending row (~288 rows/day for a 5m XAUUSD deployment).
 *
 * Returns null when there is no qualifying gap in the horizon (a 24/7 symbol) or
 * when the schedule lists no open sessions at all — with nothing to time a
 * reopen against, inventing a wake would be worse than keeping the cadence.
 */
export function computeNextRestWindow(
  payload: CanonicalSymbolSessions,
  nowMs: number = Date.now(),
): RestWindow | null {
  const tzOffsetMin = parseTradingHoursOffset(payload?.timeZoneOffset);

  // Materialize every session of the horizon as an absolute UTC open block.
  // The server offset is a fixed property of the broker's clock, so a plain
  // shift is correct in both directions and no DST path exists.
  const blocks: OpenBlock[] = [];
  for (let d = -REST_HORIZON_DAYS; d <= REST_HORIZON_DAYS; d++) {
    const local = new Date(nowMs + d * DAY_MS + tzOffsetMin * MS_PER_MINUTE);
    const dayKey = CANONICAL_SESSION_DAYS[local.getUTCDay()];
    const sessions = payload[dayKey] ?? [];
    if (sessions.length === 0) continue;
    const localMidnightUtc =
      Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) -
      tzOffsetMin * MS_PER_MINUTE;

    for (const session of sessions) {
      const open = hhmmToMinutes(session?.start);
      const close = hhmmToMinutes(session?.end);
      if (open === null || close === null) continue;
      // A session that does not advance within its own day cannot be ordered on
      // a timeline; MT5 expresses an overnight span as two day rows, not as one
      // row that crosses midnight.
      if (close <= open) continue;
      blocks.push({
        start: localMidnightUtc + open * MS_PER_MINUTE,
        end: localMidnightUtc + close * MS_PER_MINUTE,
      });
    }
  }

  if (blocks.length === 0) return null;

  // Merge touching and overlapping sessions so adjacent blocks never yield a
  // phantom zero-length gap.
  blocks.sort((a, b) => a.start - b.start);
  const merged: OpenBlock[] = [];
  for (const block of blocks) {
    const last = merged[merged.length - 1];
    if (last && block.start <= last.end) {
      if (block.end > last.end) last.end = block.end;
    } else {
      merged.push({ ...block });
    }
  }

  // The horizon reaches back, so a closure already under way carries its real
  // start. When `now` precedes everything on the timeline the market has been
  // closed longer than the horizon and the close time is unknown; report `now`,
  // which is what the caller's "we are resting" check needs to see.
  const gaps: OpenBlock[] = [];
  if (merged[0].start > nowMs) gaps.push({ start: nowMs, end: merged[0].start });
  for (let i = 1; i < merged.length; i++) {
    gaps.push({ start: merged[i - 1].end, end: merged[i].start });
  }

  for (const gap of gaps) {
    if (gap.end <= nowMs) continue;
    if (gap.end - gap.start < MIN_REST_MS) continue;
    return { restStart: gap.start, restEnd: gap.end };
  }
  return null;
}

// ── Rest wake-up ──────────────────────────────────────────────────────────────

/** Slack after a reopen, so a wake never races the first post-gap tick. */
export const REST_WAKE_BUFFER_MS = 10_000;

/**
 * Ceiling on how far past the reopen a deployment may sleep, before the
 * timeframe's own half-interval limit is applied.
 */
export const MAX_REST_WAKE_JITTER_MS = 60_000;

/**
 * Decide the wake-up time for one rest episode.
 *
 * The offset past the reopen is re-rolled every episode on purpose. Deriving the
 * wake from the symbol's schedule alone (`restEnd + a fixed buffer`) hands every
 * deployment on that symbol the identical second, and because the DO takes its
 * next cadence from the scheduled time it just fired on, that shared second is
 * inherited by every later cycle — a fleet of XAUUSD strategies ending up
 * refetching their candle window and querying the broker in lockstep. A bounded
 * positive jitter breaks an alignment that already exists and keeps new ones
 * from forming, and since a nightly-closing market re-rolls daily, a
 * synchronized fleet spreads itself out within days with no redeploy.
 *
 * Jitter is strictly additive, so a wake can never land back inside the
 * closure, and it is capped below half the timeframe so the spread costs no
 * deployment a whole interval of latency.
 *
 * @param opts.rng injectable for deterministic tests
 */
export function computeRestWakeTime(opts: {
  /** Epoch ms when the market reopens. */
  restEnd: number;
  /** The deployment's alarm interval in ms. */
  timeframeMs: number;
  /** Epoch ms of the decision point. Defaults to now. */
  nowMs?: number;
  /** Override the jitter ceiling (tests); normally min(60s, timeframeMs / 2). */
  jitterMaxMs?: number;
  rng?: () => number;
}): number {
  const nowMs = opts.nowMs ?? Date.now();
  const base = opts.restEnd + REST_WAKE_BUFFER_MS;
  const cap = Math.max(
    0,
    Math.floor(opts.jitterMaxMs ?? Math.min(MAX_REST_WAKE_JITTER_MS, opts.timeframeMs / 2)),
  );
  const jitter = cap > 0 ? Math.floor((opts.rng ?? Math.random)() * cap) : 0;
  // Insurance against a stale window: never schedule a wake in the past, which
  // Cloudflare would fire immediately and turn into a busy loop.
  return Math.max(base + jitter, nowMs);
}

// ── Session status ────────────────────────────────────────────────────────────

/**
 * Whether a symbol is open at the given instant, derived from its schedules.
 *
 * Uses the tradable schedule when one is declared (that is what governs whether
 * an order can be accepted), otherwise the quote schedule. A pair with neither
 * is always open. "Closed" means the instant falls inside a rest window that
 * survived the MIN_REST_MS filter — so a 24/7 symbol whose schedule leaves a
 * one-minute midnight artifact still reports 'open'.
 */
export function sessionStatusAt(
  pair: CanonicalSymbolSessionPair | null | undefined,
  tsMs: number,
): 'open' | 'closed' {
  if (!pair) return 'open';
  const schedule = pair.tradable ?? pair.quotes;
  if (!schedule) return 'open';
  const window = computeNextRestWindow(schedule, tsMs);
  return window !== null && tsMs >= window.restStart && tsMs < window.restEnd
    ? 'closed'
    : 'open';
}
