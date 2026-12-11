/**
 * Backfill candle fetching — for the case where the caller requests an exact
 * bar count WITHOUT a cut-off start date: fetch the latest `bars` bars,
 * walking the fetch window progressively further back in time until the
 * provider has yielded that many bars or the bounded search ends.
 *
 * Why: callers historically computed `from = to - bars × tfSecs` and handed
 * that window to the adapter, which returns "every bar that exists in the
 * window". Gaps (weekends, nightly session breaks) consume window slots
 * without producing bars — e.g. 2500 × 5m XAUUSD resolved to only ~1786 real
 * bars (~8.7 days of wall clock). This helper treats the bar count as a hard
 * contract: keep paging back until N bars are in hand, capped by `maxBars`
 * (default 10,000). Empty windows widen to cross closures but never past one
 * week, and two consecutive week-long empties end the search — a dead feed
 * must fail fast, not crawl backward for months. If the search stops short,
 * return what we have with a WARN; empty windows alone do not prove that the
 * provider's history is exhausted.
 */

import type { Candle, CandleSeries } from '../types.ts';
import type { CandleAdapter } from '../adapters/types.ts';
import { LogLevel, type LogTag } from '../logger.ts';
import { parseTimeframeToSeconds } from './candle-utils.ts';

/** Hard ceiling on how many bars a backfill will ever pursue. */
export const DEFAULT_BACKFILL_MAX_BARS = 10_000;

/**
 * Longest wall-clock span a single fetch window may widen to when it comes
 * back empty. Market closures (weekends, holidays) top out around three days,
 * so a week-long window always contains open-market days: an empty one means
 * the provider is down, not that history is exhausted. Without this bound a
 * dead feed widens to ~35 days per window and walks months into the past,
 * overrunning the execution-cycle timeout that guards deployment runs.
 */
const WIDEN_MAX_WINDOW_SECS = 7 * 24 * 3600;

/**
 * Consecutive week-long empty windows tolerated before the search stops.
 * Two such windows span ~14 days with zero bars — decisive evidence of an
 * outage (or an unserved symbol), not a gap worth paging across.
 */
const MAX_CONSECUTIVE_EMPTY_CAP_WINDOWS = 2;

export interface BackfillFetchOptions {
  symbol: string;
  timeframe: string;
  /** Exact number of bars to retrieve (most recent ones). */
  bars: number;
  /** Window end, Unix seconds. Default: now. */
  to?: number;
  /** Hard cap on the number of bars pursued. Default: 10,000. */
  maxBars?: number;
  /** Passed through to the adapter (may mark the last bar `incomplete`). */
  live?: boolean;
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

/** Match empty-window errors so the search can cross market closures. */
function isEmptyWindowError(msg: string): boolean {
  return /no data|not found|no bars|no candles/i.test(msg);
}

/**
 * Fetch exactly `bars` of the most-recent candles for a symbol/timeframe by
 * requesting successive wall-clock windows (newest → oldest) and merging
 * results deduped by bar time. Start with the still-missing bar count, then
 * widen empty windows to cross weekends even when only one bar is missing —
 * but never past a week of slots, and never more than twice in a row at that
 * width. Search at most 40 windows, never before Unix time zero. If no bars
 * can be collected, throw; otherwise a short result carries a WARN.
 */
export async function fetchCandlesBackfill(
  adapter: CandleAdapter,
  options: BackfillFetchOptions,
): Promise<CandleSeries> {
  const tfSecs = parseTimeframeToSeconds(options.timeframe);
  const cap = options.maxBars ?? DEFAULT_BACKFILL_MAX_BARS;
  const request = Math.min(options.bars, cap);
  const log = options.log;

  if (options.bars > cap && log) {
    log(
      `[backfill] bars=${options.bars} exceeds hard cap ${cap} — fetching ${cap} bars`,
      LogLevel.WARN,
    );
  }

  const to = options.to ?? Math.floor(Date.now() / 1000);
  const collected = new Map<number, Candle>();
  let template: CandleSeries | null = null;
  let windowTo = to;
  let windowBars = request + 1;
  // Limit each window independently of the output cap: maxBars=1 must still
  // allow a search across a weekend, but an empty window never widens past
  // WIDEN_MAX_WINDOW_SECS of wall-clock time.
  const maxWindowBars = Math.max(request + 1, Math.ceil(WIDEN_MAX_WINDOW_SECS / tfSecs));
  let lastEmptyError: unknown;
  let consecutiveCapEmpties = 0;
  let stopReason = 'backfill request limit reached';

  const MAX_PAGES = 40;
  for (let page = 0; page < MAX_PAGES; page++) {
    const need = request - collected.size;
    if (need <= 0) break;

    if (windowTo < 0) {
      stopReason = 'reached Unix time zero';
      break;
    }
    const windowBarsUsed = windowBars;
    const windowFrom = Math.max(0, windowTo - windowBars * tfSecs);
    const previousCount = collected.size;
    let result: CandleSeries | null = null;
    try {
      result = await adapter.fetchCandles({
        symbol: options.symbol,
        timeframe: options.timeframe,
        range: { from: windowFrom, to: windowTo },
        live: options.live,
        log,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isEmptyWindowError(msg)) {
        // Preserve a partial result on provider failure, but do not call it
        // exhausted history: the request failed before we could check.
        if (collected.size === 0) throw err;
        stopReason = `provider request failed: ${msg}`;
        break;
      }
      lastEmptyError = err;
    }

    if (result) {
      for (const c of result.candles) {
        // Defensive: adapters should already be range-clamped.
        if (c.time > windowTo || c.time <= windowFrom - 1) continue;
        collected.set(c.time, c);
      }
    }

    const gainedBars = collected.size > previousCount;
    if (gainedBars) {
      template ??= result!;
      consecutiveCapEmpties = 0;
    } else if (windowBarsUsed >= maxWindowBars) {
      // A full week always spans open-market days; an empty one is a fault,
      // not a closure. Stop instead of walking back through months of a dead
      // feed — the caller gets the partial result (or the empty error) fast.
      if (++consecutiveCapEmpties >= MAX_CONSECUTIVE_EMPTY_CAP_WINDOWS) {
        stopReason =
          `no bars across ${consecutiveCapEmpties} consecutive `
          + `${Math.round(WIDEN_MAX_WINDOW_SECS / 86400)}-day windows`;
        break;
      }
    } else {
      consecutiveCapEmpties = 0;
    }

    // Treat empty arrays and no-data exceptions identically. Repeated small
    // windows would exhaust the request budget inside a weekend; widen them.
    windowBars = gainedBars
      ? request - collected.size + 1
      : Math.min(windowBars * 2, maxWindowBars);

    // Advance: the next window ends just before this one started. (The
    // adapter covered everything in [windowFrom, windowTo]; anything it
    // didn't return is a genuine market gap, not a fetch shortfall.)
    windowTo = windowFrom - 1;
  }

  let candles = [...collected.values()].sort((a, b) => a.time - b.time);
  // Keep only the most recent `request` bars.
  if (candles.length > request) candles = candles.slice(candles.length - request);

  if (candles.length < options.bars && log) {
    log(
      `[backfill] ${adapter.name} has only ${candles.length} bars of `
      + `${options.symbol} (${options.timeframe}) — requested ${options.bars}`
      + (candles.length < request ? ` (${stopReason})` : '')
      + (options.bars > cap ? ` (hard cap ${cap} applied)` : ''),
      LogLevel.WARN,
    );
  }

  if (!template) {
    if (lastEmptyError) throw lastEmptyError;
    throw new Error(
      `${adapter.name} returned no data for "${options.symbol}" (${options.timeframe}).`,
    );
  }

  return {
    instrument: template.instrument,
    timeframe: options.timeframe,
    source: template.source,
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}
