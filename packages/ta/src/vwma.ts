// ── Volume-Weighted Moving Average (VWMA) ────────────────────────────────────
// VWMA = Σ(price * volume) / Σ(volume) over a rolling window.

/**
 * Compute VWMA over full price and volume arrays.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Price values.
 * @param volume - Volume values.
 * @param period - Window size.
 * @returns Array of VWMA values.
 */
export function vwma(data: number[], volume: number[], period: number): number[] {
  const len = Math.min(data.length, volume.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period <= 0 || len < period) return result;

  for (let i = period - 1; i < len; i++) {
    let sumPV = 0, sumV = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sumPV += data[j] * volume[j];
      sumV += volume[j];
    }
    result[i] = sumV > 0 ? sumPV / sumV : NaN;
  }

  return result;
}

/**
 * Stateful VWMA indicator — processes one value at a time.
 */
export class VWMA {
  private period: number;
  private priceBuf: number[];
  private volBuf: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.priceBuf = new Array(period).fill(0);
    this.volBuf = new Array(period).fill(0);
  }

  /** Feed the next bar and return the current VWMA (or NaN if not yet ready). */
  update(price: number, volume: number): number {
    const idx = this.count % this.period;
    this.priceBuf[idx] = price;
    this.volBuf[idx] = volume;
    this.count++;

    if (this.count < this.period) return NaN;

    let sumPV = 0, sumV = 0;
    for (let j = 0; j < this.period; j++) {
      const k = (this.count - this.period + j) % this.period;
      sumPV += this.priceBuf[k] * this.volBuf[k];
      sumV += this.volBuf[k];
    }
    return sumV > 0 ? sumPV / sumV : NaN;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.priceBuf.fill(0);
    this.volBuf.fill(0);
    this.count = 0;
  }
}
