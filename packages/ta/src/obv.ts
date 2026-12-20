// ── On Balance Volume (OBV) ──────────────────────────────────────────────────
// Cumulative volume: add volume on up days, subtract on down days.
// Matches TA-Lib OBV: the series is seeded with the first bar's volume, then
// accumulates. A null volume maps to NaN (QuantScript convention) and poisons
// the running total from that bar on.

import { nullToNaN } from './utils.ts';

/**
 * Compute OBV over full close and volume arrays.
 *
 * @param closes - Close price series.
 * @param volumes - Volume series.
 * @returns Array of OBV values.
 */
export function obv(closes: number[], volumes: number[]): number[] {
  const len = Math.min(closes.length, volumes.length);
  const ind = new OBV();
  const result: number[] = new Array(len);
  for (let i = 0; i < len; i++) result[i] = ind.update(closes[i], volumes[i]);
  return result;
}

/**
 * Stateful OBV indicator — processes one bar at a time.
 */
export class OBV {
  private prevClose: number | null = null;
  private obvValue = 0;

  /** Feed the next bar and return the current OBV. */
  update(close: number, volume: number | null): number {
    if (this.prevClose === null) {
      // Seed with the first bar's volume (TA-Lib OBV).
      this.obvValue = nullToNaN(volume);
    } else if (close > this.prevClose) {
      this.obvValue += nullToNaN(volume);
    } else if (close < this.prevClose) {
      this.obvValue -= nullToNaN(volume);
    }
    this.prevClose = close;
    return this.obvValue;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
    this.obvValue = 0;
  }
}