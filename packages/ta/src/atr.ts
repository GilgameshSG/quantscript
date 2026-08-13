// ── Average True Range (ATR) ─────────────────────────────────────────────────
// ATR measures market volatility using Wilder's smoothing (RMA) of True Range.
// True Range = max(high-low, |high-prevClose|, |low-prevClose|).

import { RMA } from './rma.ts';

/**
 * Compute ATR over full OHLC arrays.
 * Returns NaN for indices before the indicator is ready.
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - Lookback period (typically 14).
 * @returns Array of ATR values.
 */
export function atr(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period <= 0 || len <= period) return result;

  // Compute True Range series
  const tr: number[] = new Array(len);
  tr[0] = highs[0] - lows[0]; // first bar has no previous close
  for (let i = 1; i < len; i++) {
    const hl = highs[i] - lows[i];
    const hc = Math.abs(highs[i] - closes[i - 1]);
    const lc = Math.abs(lows[i] - closes[i - 1]);
    tr[i] = Math.max(hl, hc, lc);
  }

  // Seed: SMA of first `period` TR values
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += tr[i];
  }
  let prev = sum / period;
  result[period - 1] = prev;

  // RMA smoothing for remaining values
  for (let i = period; i < len; i++) {
    prev = (tr[i] + prev * (period - 1)) / period;
    result[i] = prev;
  }

  return result;
}

/**
 * Stateful ATR indicator — processes one OHLC bar at a time.
 * Uses Wilder's smoothing (RMA) for True Range.
 */
export class ATR {
  private rma: RMA;
  private prevClose: number | null = null;

  constructor(period: number) {
    this.rma = new RMA(period);
  }

  /** Feed the next bar and return the current ATR (or NaN if not yet ready). */
  update(high: number, low: number, close: number): number {
    let tr: number;
    if (this.prevClose === null) {
      // First bar: TR = high - low
      tr = high - low;
    } else {
      // Subsequent bars: max of three ranges
      const hl = high - low;
      const hc = Math.abs(high - this.prevClose);
      const lc = Math.abs(low - this.prevClose);
      tr = Math.max(hl, hc, lc);
    }
    this.prevClose = close;
    return this.rma.update(tr);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
    this.rma.reset();
  }
}
