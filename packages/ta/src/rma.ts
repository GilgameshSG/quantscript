// ── Rolling Moving Average (RMA) — Wilder's Smoothing ────────────────────────
// RMA is an EMA variant used by RSI, ATR, and ADX.
// Formula: RMA[i] = (value + RMA[i-1] * (period - 1)) / period
// Equivalent to EMA with alpha = 1/period instead of 2/(period+1).
// Seed: SMA of the first `period` values.

/**
 * Compute Rolling Moving Average (Wilder's smoothing) over a full array.
 * Seeds with SMA of the first `period` values.
 * Returns NaN for indices before the seed is complete.
 *
 * @param data - Input values.
 * @param period - Number of bars for the seed and smoothing.
 * @returns Array of RMA values.
 */
export function rma(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  // Seed: SMA of first `period` values
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += data[i];
  }
  let prev = sum / period;
  result[period - 1] = prev;

  // RMA for remaining values
  for (let i = period; i < data.length; i++) {
    prev = (data[i] + prev * (period - 1)) / period;
    result[i] = prev;
  }

  return result;
}

/**
 * Stateful RMA (Wilder's smoothing) indicator — processes one value at a time.
 * Seeds with SMA of the first `period` values, then applies RMA formula.
 */
export class RMA {
  private period: number;
  private sum = 0;
  private count = 0;
  private value = NaN;

  constructor(period: number) {
    this.period = period;
  }

  /** Feed the next value and return the current RMA (or NaN if not yet ready). */
  update(val: number): number {
    if (Number.isNaN(val)) {
      // Skip missing/upstream-warmup values without poisoning the recursion.
      return this.count >= this.period ? this.value : NaN;
    }
    this.count++;
    if (this.count <= this.period) {
      // Seed phase: accumulate for SMA
      this.sum += val;
      if (this.count === this.period) {
        this.value = this.sum / this.period;
      }
    } else {
      // RMA phase: Wilder's smoothing
      this.value = (val + this.value * (this.period - 1)) / this.period;
    }
    return this.count >= this.period ? this.value : NaN;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.sum = 0;
    this.count = 0;
    this.value = NaN;
  }
}
