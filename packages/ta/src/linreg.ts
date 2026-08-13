// ── Linear Regression (LinReg) ───────────────────────────────────────────────
// Computes the end-point value of a linear least-squares fit over a rolling window.

/**
 * Compute Linear Regression value over a full array.
 * Returns the y-value at the newest end of each window.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Number of bars in the regression window.
 * @returns Array of LinReg values.
 */
export function linreg(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period < 2 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
    for (let j = 0; j < period; j++) {
      const x = period - 1 - j; // oldest = highest x, newest = 0
      const y = data[i - period + 1 + j];
      sumX += x;
      sumY += y;
      sumXY += x * y;
      sumX2 += x * x;
    }
    const n = period;
    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;
    // Value at x=0 (newest bar)
    result[i] = intercept;
  }

  return result;
}

/**
 * Stateful LinReg indicator — processes one value at a time.
 */
export class LinReg {
  private period: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current LinReg (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return NaN;

    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
    for (let j = 0; j < this.period; j++) {
      const x = this.period - 1 - j;
      const idx = (this.count - this.period + j) % this.period;
      const y = this.buffer[idx];
      sumX += x;
      sumY += y;
      sumXY += x * y;
      sumX2 += x * x;
    }
    const n = this.period;
    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;
    return intercept;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
