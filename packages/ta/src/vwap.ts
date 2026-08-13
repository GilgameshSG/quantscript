// ── Volume-Weighted Average Price (VWAP) ─────────────────────────────────────
// Cumulative VWAP from the start of the data: Σ(price * volume) / Σ(volume).

/**
 * Compute cumulative VWAP over full price and volume arrays.
 * Returns NaN for indices where no volume has been seen.
 *
 * @param data - Price values (e.g., typical price or close).
 * @param volume - Volume values.
 * @returns Array of cumulative VWAP values.
 */
export function vwap(data: number[], volume: number[]): number[] {
  const len = Math.min(data.length, volume.length);
  const result: number[] = new Array(len).fill(NaN);
  let sumPV = 0, sumV = 0;

  for (let i = 0; i < len; i++) {
    sumPV += data[i] * volume[i];
    sumV += volume[i];
    result[i] = sumV > 0 ? sumPV / sumV : NaN;
  }

  return result;
}

/**
 * Stateful VWAP indicator — processes one bar at a time.
 * Cumulative from the first bar.
 */
export class VWAP {
  private sumPV = 0;
  private sumV = 0;

  /** Feed the next bar and return the current cumulative VWAP. */
  update(price: number, volume: number): number {
    this.sumPV += price * volume;
    this.sumV += volume;
    return this.sumV > 0 ? this.sumPV / this.sumV : NaN;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.sumPV = 0;
    this.sumV = 0;
  }
}
