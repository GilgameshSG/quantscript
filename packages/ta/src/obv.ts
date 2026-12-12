// ── On Balance Volume (OBV) ──────────────────────────────────────────────────
// Cumulative volume: add volume on up days, subtract on down days.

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
  const result: number[] = new Array(len);
  if (len === 0) return result;

  result[0] = 0;
  for (let i = 1; i < len; i++) {
    if (closes[i] > closes[i - 1]) result[i] = result[i - 1] + nullToNaN(volumes[i]);
    else if (closes[i] < closes[i - 1]) result[i] = result[i - 1] - nullToNaN(volumes[i]);
    else result[i] = result[i - 1];
  }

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
    if (this.prevClose !== null) {
      if (close > this.prevClose) this.obvValue += nullToNaN(volume);
      else if (close < this.prevClose) this.obvValue -= nullToNaN(volume);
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
