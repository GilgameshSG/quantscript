// ── Weighted Moving Average (WMA) ────────────────────────────────────────────
// WMA assigns linearly increasing weights to newer bars.
// Weight for bar at position i (0 = oldest in window): weight = i + 1.

/**
 * Compute Weighted Moving Average over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Number of bars in the window.
 * @returns Array of WMA values.
 */
export function wma(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  const weightSum = (period * (period + 1)) / 2;

  for (let i = period - 1; i < data.length; i++) {
    let weighted = 0;
    for (let j = 0; j < period; j++) {
      weighted += data[i - period + 1 + j] * (j + 1);
    }
    result[i] = weighted / weightSum;
  }

  return result;
}

/**
 * Stateful WMA indicator — processes one value at a time.
 */
export class WMA {
  private period: number;
  private weightSum: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.weightSum = (period * (period + 1)) / 2;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current WMA (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return NaN;

    let weighted = 0;
    for (let j = 0; j < this.period; j++) {
      const idx = (this.count - this.period + j) % this.period;
      weighted += this.buffer[idx] * (j + 1);
    }
    return weighted / this.weightSum;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
