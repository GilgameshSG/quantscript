// ── Simple Moving Average (SMA) ──────────────────────────────────────────────
// SMA is the unweighted mean of the last `period` values.

/**
 * Compute Simple Moving Average over a full array.
 * Returns an array of the same length, with NaN for indices where the
 * period hasn't been reached yet.
 *
 * @param data - Input values (e.g., close prices).
 * @param period - Number of bars to average.
 * @returns Array of SMA values (NaN until period bars have been processed).
 */
export function sma(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += data[i];
  }
  result[period - 1] = sum / period;

  for (let i = period; i < data.length; i++) {
    sum += data[i] - data[i - period];
    result[i] = sum / period;
  }

  return result;
}

/**
 * Stateful SMA indicator — processes one value at a time.
 * Returns NaN until `period` values have been fed, then returns the rolling average.
 */
export class SMA {
  private period: number;
  private buffer: number[];
  private sum = 0;
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current SMA (or NaN if not yet ready). */
  update(value: number): number {
    if (Number.isNaN(value)) {
      // Skip missing/upstream-warmup values without poisoning the running sum.
      return this.count >= this.period ? this.sum / this.period : NaN;
    }
    const idx = this.count % this.period;
    if (this.count >= this.period) {
      this.sum -= this.buffer[idx];
    }
    this.buffer[idx] = value;
    this.sum += value;
    this.count++;

    return this.count >= this.period ? this.sum / this.period : NaN;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.sum = 0;
    this.count = 0;
  }
}
