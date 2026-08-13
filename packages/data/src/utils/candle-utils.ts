// ── QuantScript — Candle Utilities ─────────────────────────────────────────────
// Shared helpers for candle data manipulation across adapters and consumers.

import type { Candle } from '../types.ts';

// ── Timeframe Parsing ──────────────────────────────────────────────────────────

/**
 * Parse a timeframe string into seconds.
 *
 * Supports multiple formats used across adapters:
 * - Short form:  "1m", "5m", "15m", "30m", "1h", "4h", "1d", "1D", "1w"
 * - TwelveData:  "1min", "5min", "1h", "4h", "1day", "1week", "1month"
 *
 * Case-insensitive for the suffix (d/D, m/M for month handled separately).
 */
export function parseTimeframeToSeconds(tf: string): number {
  if (!tf || tf.length === 0) {
    throw new Error('Empty timeframe string');
  }

  // Normalize known long-form suffixes to short-form
  const normalized = tf
    .replace(/month$/i, 'M')
    .replace(/week$/i, 'w')
    .replace(/day$/i, 'd')
    .replace(/min$/i, 'm')
    .replace(/hour$/i, 'h');

  const suffix = normalized.slice(-1);
  const value = parseInt(normalized, 10);
  if (isNaN(value) || value <= 0) {
    throw new Error(`Invalid timeframe: '${tf}'`);
  }

  switch (suffix) {
    case 's': return value;
    case 'm': return value * 60;
    case 'h': return value * 3600;
    case 'd':
    case 'D': return value * 86400;
    case 'w': return value * 604800;
    case 'M': return value * 2592000; // 30-day month
    default:  throw new Error(`Unknown timeframe suffix: '${suffix}' (from '${tf}')`);
  }
}

// ── Incomplete Candle Detection ─────────────────────────────────────────────────

/**
 * Mark the latest candle as `incomplete` if its bar period has not yet elapsed.
 *
 * A candle is considered still-forming when:
 *   `now < candle.time + timeframeSeconds - graceSec`
 *
 * The grace period (default 5 seconds) absorbs minor clock skew between the
 * data provider's server and the local clock.
 *
 * Mutates the array in place — sets `candles[candles.length - 1].incomplete = true`.
 * No-op if the array is empty or the last candle is already complete.
 */
export function markLatestCandleIncomplete(
  candles: Candle[],
  timeframe: string,
  graceSec: number = 5,
): void {
  if (candles.length === 0) return;

  const last = candles[candles.length - 1];
  // Already marked — nothing to do
  if (last.incomplete === true) return;

  const tfSec = parseTimeframeToSeconds(timeframe);
  const now = Math.floor(Date.now() / 1000);
  const barEnd = last.time + tfSec;

  if (now < barEnd - graceSec) {
    last.incomplete = true;
  }
}

/**
 * Count confirmed (fully closed) candles, excluding any trailing
 * still-forming bars flagged `incomplete: true`.
 *
 * Used to arm the forwardtest/live trade gate: the gate counter must be
 * relative to confirmed bars only, because runDataFrameLoop skips
 * incomplete bars and frameModel.appendCandles() completes a forming bar
 * in-place (without growing the array).
 */
export function confirmedCandleCount(candles: Candle[]): number {
  let n = candles.length;
  while (n > 0 && candles[n - 1].incomplete === true) n--;
  return n;
}

// ── Intrabar Alignment ─────────────────────────────────────────────────────────

/**
 * Align fill bars (e.g. 1m) to the primary bars they fall inside (e.g. 15m)
 * using a two-pointer scan over two time-ascending arrays — O(primary + fill).
 *
 * Sub-bar `s` belongs to primary bar `p` iff `p.time <= s.time < p.time + tfSec`.
 * Every primary bar receives a Map entry; with `sparse = true`, primary bars
 * without any coverage are omitted instead (entries are then non-empty).
 *
 * ```ts
 * const intrabar = alignIntrabar(primary15m, fill1m, 900);
 * engine.beginBar(bar, i, intrabar.get(bar.time));
 * ```
 */
export function alignIntrabar(
  primary: Candle[],
  fill: Candle[],
  primaryTimeframeSec: number,
  sparse = false,
): Map<number, Candle[]> {
  const aligned = new Map<number, Candle[]>();
  let cursor = 0; // first fill candle not yet consumed by an earlier primary bar
  for (const bar of primary) {
    const start = bar.time;
    const end = start + primaryTimeframeSec;
    // Skip sub-bars older than this primary bar (pre-history or feed gaps)
    while (cursor < fill.length && fill[cursor].time < start) cursor++;
    const bucket: Candle[] = [];
    let k = cursor;
    while (k < fill.length && fill[k].time < end) {
      bucket.push(fill[k]);
      k++;
    }
    if (bucket.length > 0 || !sparse) {
      aligned.set(start, bucket);
    }
  }
  return aligned;
}

/**
 * Streaming variant of alignIntrabar: consumes fill bars from an async
 * iterable (e.g. `streamCandlesFromCsv`) instead of a materialized array.
 * The iterable must yield candles in ascending time order.
 */
export async function alignIntrabarFromStream(
  primary: Candle[],
  fill: AsyncIterable<Candle>,
  primaryTimeframeSec: number,
  sparse = false,
): Promise<Map<number, Candle[]>> {
  const aligned = new Map<number, Candle[]>();
  const iterator = fill[Symbol.asyncIterator]();
  let next = await iterator.next();
  let sub = next.done ? undefined : next.value;

  for (const bar of primary) {
    const start = bar.time;
    const end = start + primaryTimeframeSec;
    const bucket: Candle[] = [];
    // Skip sub-bars older than this primary bar
    while (sub !== undefined && sub.time < start) {
      next = await iterator.next();
      sub = next.done ? undefined : next.value;
    }
    // Collect sub-bars inside this primary bar's span
    while (sub !== undefined && sub.time < end) {
      bucket.push(sub);
      next = await iterator.next();
      sub = next.done ? undefined : next.value;
    }
    if (bucket.length > 0 || !sparse) {
      aligned.set(start, bucket);
    }
  }
  return aligned;
}
