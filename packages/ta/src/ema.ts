// ── Exponential Moving Average (EMA) ─────────────────────────────────────────
// EMA applies a smoothing multiplier to the deviation from the previous EMA value.
// Seed: SMA of the first `period` values.

/**
 * Compute Exponential Moving Average over a full array.
 * Seeds with SMA of the first `period` values, then applies the EMA formula.
 * Returns NaN for indices before the seed is complete.
 *
 * @param data - Input values (e.g., close prices).
 * @param period - Number of bars for the seed SMA and smoothing factor.
 * @returns Array of EMA values.
 */
export function ema(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  const mult = 2 / (period + 1);

  // Seed: SMA of first `period` values
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += data[i];
  }
  let prev = sum / period;
  result[period - 1] = prev;

  // EMA for remaining values
  for (let i = period; i < data.length; i++) {
    prev = (data[i] - prev) * mult + prev;
    result[i] = prev;
  }

  return result;
}

/**
 * Stateful EMA indicator — processes one value at a time.
 * Seeds with SMA of the first `period` values, then applies EMA formula.
 */
export class EMA {
  private period: number;
  private mult: number;
  private sum = 0;
  private count = 0;
  private value = NaN;

  constructor(period: number) {
    this.period = period;
    this.mult = 2 / (period + 1);
  }

  /** Feed the next value and return the current EMA (or NaN if not yet ready). */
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
      // EMA phase: apply smoothing
      this.value = (val - this.value) * this.mult + this.value;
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
