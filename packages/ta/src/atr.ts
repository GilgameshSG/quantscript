// ── Average True Range (ATR) ─────────────────────────────────────────────────
// ATR measures market volatility using Wilder's smoothing (RMA) of True Range.
// True Range = max(high-low, |high-prevClose|, |low-prevClose|).
// Matches TA-Lib ATR: the first bar has no previous close, so TR starts at bar 1;
// the seed is the mean of TR[1..period] and the first ATR lands at index `period`.

import { RMA } from './rma.ts';

/**
 * Compute ATR over full OHLC arrays.
 * Returns NaN for indices before the indicator is ready (first value at `period`).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - Lookback period (typically 14).
 * @returns Array of ATR values.
 */
export function atr(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const ind = new ATR(period);
  const result: number[] = new Array(len);
  for (let i = 0; i < len; i++) result[i] = ind.update(highs[i], lows[i], closes[i]);
  return result;
}

/**
 * Stateful ATR indicator — processes one OHLC bar at a time.
 * Uses Wilder's smoothing (RMA) for True Range. The first bar only establishes
 * the previous close; TR (and thus the RMA seed) begins on the second bar.
 */
export class ATR {
  private rma: RMA;
  private prevClose: number | null = null;

  constructor(period: number) {
    this.rma = new RMA(period);
  }

  /** Feed the next bar and return the current ATR (or NaN if not yet ready). */
  update(high: number, low: number, close: number): number {
    if (this.prevClose === null) {
      this.prevClose = close;
      return NaN;
    }
    const tr = Math.max(high - low, Math.abs(high - this.prevClose), Math.abs(low - this.prevClose));
    this.prevClose = close;
    return this.rma.update(tr);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
    this.rma.reset();
  }
}