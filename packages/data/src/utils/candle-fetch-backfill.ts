/**
 * Backfill candle fetching — for the case where the caller requests an exact
 * bar count WITHOUT a cut-off start date: fetch the latest `bars` bars,
 * walking the fetch window progressively further back in time until the
 * provider has yielded that many bars or its history is exhausted.
 *
 * Why: callers historically computed `from = to - bars × tfSecs` and handed
 * that window to the adapter, which returns "every bar that exists in the
 * window". Gaps (weekends, nightly session breaks) consume window slots
 * without producing bars — e.g. 2500 × 5m XAUUSD resolved to only ~1786 real
 * bars (~8.7 days of wall clock). This helper treats the bar count as a hard
 * contract: keep paging back until N bars are in hand, capped by `maxBars`
 * (default 10,000). When history runs out first, return what we have with a
 * WARN.
 */

import type { Candle, CandleSeries } from '../types.ts';
import type { CandleAdapter } from '../adapters/types.ts';
import { LogLevel, type LogTag } from '../logger.ts';
import { parseTimeframeToSeconds } from './candle-utils.ts';

/** Hard ceiling on how many bars a backfill will ever pursue. */
export const DEFAULT_BACKFILL_MAX_BARS = 10_000;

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

/** Match "provider has nothing for this window" errors so paging can stop
 * gracefully instead of aborting (adapters throw on empty ranges). */
function isEmptyWindowError(msg: string): boolean {
  return /no data|not found|no bars|no candles/i.test(msg);
}

/**
 * Fetch exactly `bars` of the most-recent candles for a symbol/timeframe by
 * requesting successive wall-clock windows (newest → oldest) and merging
 * results deduped by bar time. Each window is sized to the still-missing bar
 * count, so gap-heavy feeds simply walk further back rather than returning
 * short. Throws only when the very first window fails with a non-empty-window
 * error (e.g. bad symbol) — partial history is returned with a WARN.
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
  let emptyPages = 0;
  let historyExhausted = false;

  // Every iteration advances the window strictly backward by ≥2 bar slots,
  // so the loop is bounded even for providers that always return data.
  const MAX_PAGES = 40;
  for (let page = 0; page < MAX_PAGES; page++) {
    const need = request - collected.size;
    if (need <= 0) break;

    const windowFrom = windowTo - (need + 1) * tfSecs;
    let result: CandleSeries;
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
        // A genuine provider failure. If nothing collected yet, surface it;
        // otherwise treat it as "no earlier history" and stop paging.
        if (collected.size === 0) throw err;
        historyExhausted = true;
        break;
      }
      // Empty window: recent requests can land entirely in a weekend/holiday
      // gap — keep walking back. But a streak of empties with zero bars ever
      // collected means the symbol simply has no data (e.g. unknown symbol).
      emptyPages++;
      if (collected.size === 0 && emptyPages >= 2) throw err;
      if (emptyPages >= 3) {
        historyExhausted = true;
        break;
      }
      windowTo = windowFrom - 1;
      continue;
    }
    emptyPages = 0;
    template ??= result;

    for (const c of result.candles) {
      // Defensive: adapters should already be range-clamped.
      if (c.time > windowTo || c.time <= windowFrom - 1) continue;
      collected.set(c.time, c);
    }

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
      + (historyExhausted ? ' (provider history exhausted at this timeframe)' : '')
      + (options.bars > cap ? ` (hard cap ${cap} applied)` : ''),
      LogLevel.WARN,
    );
  }

  if (!template) {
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
