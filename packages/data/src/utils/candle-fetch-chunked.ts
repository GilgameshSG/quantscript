/**
 * Chunked candle fetching — splits a large [from, to] range into consecutive
 * time windows of at most `chunkBars` bars each and fetches them sequentially.
 *
 * Why: OHLCV providers cap bars per response (DemoTrader truncates server-side
 * at ~3,500 bars; TwelveData caps outputsize at 5,000) and the adapters' own
 * backward-paging loops stop at MAX_PAGES = 20. A single fetch of a long
 * fine-timeframe range (e.g. 90 days of 1m ≈ 130k bars) would silently
 * truncate. Windows of ≤3,000 bars resolve in a single page on every provider.
 */

import type { Candle, CandleSeries } from '../types.ts';
import type { CandleAdapter } from '../adapters/types.ts';
import { LogLevel, type LogTag } from '../logger.ts';
import { parseTimeframeToSeconds } from './candle-utils.ts';

export interface ChunkedFetchOptions {
  symbol: string;
  timeframe: string;
  /** Range start, Unix seconds (inclusive). */
  from: number;
  /** Range end, Unix seconds (inclusive). */
  to: number;
  /** Max bars per request window. Default 3000 (safe for all providers). */
  chunkBars?: number;
  /** Max sequential windows to fetch. Default 1024 (≈3M bars at chunkBars
   *  3000 — far beyond any sane window, but a hard bound against unbounded
   *  spans). Trips ⇒ narrow the range rather than fetching forever. */
  maxWindows?: number;
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

/**
 * Fetch candles over [from, to] in ≤chunkBars windows via any CandleAdapter.
 * Results are merged chronologically, deduped by bar time, and stripped of
 * `incomplete` (still-forming) bars. Empty windows (market closed) are
 * tolerated. Throws if the entire range yields no data, or if the range
 * implies more than `maxWindows` sequential fetches.
 */
export async function fetchCandlesChunked(
  adapter: CandleAdapter,
  options: ChunkedFetchOptions,
): Promise<CandleSeries> {
  const chunkBars = options.chunkBars ?? 3000;
  const maxWindows = options.maxWindows ?? 1024;
  const tfSecs = parseTimeframeToSeconds(options.timeframe);
  const windowSecs = chunkBars * tfSecs;
  const totalWindows = Math.max(1, Math.ceil((options.to - options.from + 1) / windowSecs));
  if (totalWindows > maxWindows) {
    throw new Error(
      `Chunked fetch refuses ${totalWindows} windows over ${options.from}–${options.to} (max ${maxWindows}) — narrow the range.`,
    );
  }

  const byTime = new Map<number, Candle>();
  let template: CandleSeries | null = null;

  for (let w = 0; w < totalWindows; w++) {
    const wFrom = options.from + w * windowSecs;
    const wTo = Math.min(options.to, wFrom + windowSecs - 1);

    let result: CandleSeries;
    try {
      result = await adapter.fetchCandles({
        symbol: options.symbol,
        timeframe: options.timeframe,
        range: { from: wFrom, to: wTo },
        limit: chunkBars,
        log: options.log,
      });
    } catch (err) {
      // Adapters throw when a window has zero bars (e.g. weekend / market
      // closed). Tolerate empty windows; rethrow genuine failures.
      const msg = err instanceof Error ? err.message : String(err);
      if (/no data/i.test(msg)) {
        options.log?.(
          `[chunked-fetch] Window ${w + 1}/${totalWindows} (${wFrom}–${wTo}) returned no data — skipping`,
          LogLevel.DEBUG,
        );
        continue;
      }
      throw err;
    }

    template ??= result;
    for (const c of result.candles) {
      // Keep only bars inside the requested overall range; dedupe overlaps.
      if (c.incomplete === true) continue;
      if (c.time < options.from || c.time > options.to) continue;
      byTime.set(c.time, c);
    }
  }

  if (!template || byTime.size === 0) {
    throw new Error(
      `Chunked fetch returned no data for "${options.symbol}" (${options.timeframe}) over ${options.from}–${options.to}.`,
    );
  }

  const candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  return {
    instrument: template.instrument,
    timeframe: options.timeframe,
    source: template.source,
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}
