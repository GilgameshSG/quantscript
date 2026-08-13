// ── Arnaud Legoux Moving Average (ALMA) ──────────────────────────────────────
// ALMA uses a Gaussian-shaped weight distribution offset toward newer bars.
// Parameters: period, offset (0-1, controls peak position), sigma (controls width).

/**
 * Compute ALMA over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Number of bars in the window.
 * @param offset - Peak position as fraction of window (default 0.85).
 * @param sigma - Controls Gaussian width (default 6).
 * @returns Array of ALMA values.
 */
export function alma(data: number[], period: number, offset = 0.85, sigma = 6): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  const m = offset * (period - 1);
  const s = period / sigma;

  // Pre-compute Gaussian weights
  const weights: number[] = [];
  let wSum = 0;
  for (let i = 0; i < period; i++) {
    const w = Math.exp(-(((period - 1 - i) - m) ** 2) / (2 * s * s));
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
 * Stateful ALMA indicator — processes one value at a time.
 */
export class ALMA {
  private period: number;
  private weights: number[];
  private wSum: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number, offset = 0.85, sigma = 6) {
    this.period = period;
    const m = offset * (period - 1);
    const s = period / sigma;

    this.weights = [];
    this.wSum = 0;
    for (let i = 0; i < period; i++) {
      const w = Math.exp(-(((period - 1 - i) - m) ** 2) / (2 * s * s));
      this.weights.push(w);
      this.wSum += w;
    }
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current ALMA (or NaN if not yet ready). */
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
