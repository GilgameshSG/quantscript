// ── Mean Deviation (DEV) ─────────────────────────────────────────────────────
// Mean absolute deviation from the mean over a rolling window.

/**
 * Compute mean deviation over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Window size.
 * @returns Array of mean deviation values.
 */
export function dev(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let sum = 0;
    const window: number[] = [];
    for (let j = i - period + 1; j <= i; j++) {
      sum += data[j];
      window.push(data[j]);
    }
    const mean = sum / period;
    let devSum = 0;
    for (const v of window) devSum += Math.abs(v - mean);
    result[i] = devSum / period;
  }

  return result;
}

/**
 * Stateful mean deviation indicator — processes one value at a time.
 */
export class DEV {
  private period: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current DEV (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return NaN;

    let sum = 0;
    for (let j = 0; j < this.period; j++) {
      sum += this.buffer[(this.count - this.period + j) % this.period];
    }
    const mean = sum / this.period;
    let devSum = 0;
    for (let j = 0; j < this.period; j++) {
      devSum += Math.abs(this.buffer[(this.count - this.period + j) % this.period] - mean);
    }
    return devSum / this.period;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
