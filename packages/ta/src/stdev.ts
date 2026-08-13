// ── Standard Deviation (STDEV) ───────────────────────────────────────────────
// Population standard deviation over a rolling window.

/**
 * Compute standard deviation over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Window size.
 * @returns Array of standard deviation values.
 */
export function stdev(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period < 2 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let sum = 0, sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += data[j];
      sumSq += data[j] * data[j];
    }
    const mean = sum / period;
    result[i] = Math.sqrt(Math.max(0, sumSq / period - mean * mean));
  }

  return result;
}

/**
 * Stateful standard deviation indicator — processes one value at a time.
 */
export class STDEV {
  private period: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current STDEV (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return NaN;

    let sum = 0, sumSq = 0;
    for (let j = 0; j < this.period; j++) {
      const v = this.buffer[(this.count - this.period + j) % this.period];
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / this.period;
    return Math.sqrt(Math.max(0, sumSq / this.period - mean * mean));
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
