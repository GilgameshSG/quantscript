// ── Sine-Weighted Moving Average (SWMA) ──────────────────────────────────────
// SWMA applies a sine-curve weight to each bar in the window.
// Weight for position i (0-indexed from oldest): sin((i+1) * π / (len+1)).

/**
 * Compute Sine-Weighted Moving Average over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Number of bars in the window.
 * @returns Array of SWMA values.
 */
export function swma(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  // Pre-compute sine weights
  const weights: number[] = [];
  let wSum = 0;
  for (let i = 0; i < period; i++) {
    const w = Math.sin((i + 1) * Math.PI / (period + 1));
    weights.push(w);
    wSum += w;
  }

  for (let i = period - 1; i < data.length; i++) {
    let wVal = 0;
    for (let j = 0; j < period; j++) {
      wVal += data[i - period + 1 + j] * weights[j];
    }
    result[i] = wVal / wSum;
  }

  return result;
}

/**
 * Stateful SWMA indicator — processes one value at a time.
 */
export class SWMA {
  private period: number;
  private weights: number[];
  private wSum: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.weights = [];
    this.wSum = 0;
    for (let i = 0; i < period; i++) {
      const w = Math.sin((i + 1) * Math.PI / (period + 1));
      this.weights.push(w);
      this.wSum += w;
    }
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current SWMA (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return NaN;

    let wVal = 0;
    for (let j = 0; j < this.period; j++) {
      const idx = (this.count - this.period + j) % this.period;
      wVal += this.buffer[idx] * this.weights[j];
    }
    return wVal / this.wSum;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
