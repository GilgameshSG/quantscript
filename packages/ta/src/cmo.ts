// ── Chande Momentum Oscillator (CMO) ─────────────────────────────────────────
// CMO = 100 * (sumGain - sumLoss) / (sumGain + sumLoss)
// Measures momentum on a -100 to +100 scale.

/**
 * Compute CMO over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Lookback period.
 * @returns Array of CMO values (-100 to 100).
 */
export function cmo(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length <= period) return result;

  for (let i = period; i < data.length; i++) {
    let sumGain = 0, sumLoss = 0;
    let count = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const change = data[j] - data[j - 1];
      if (change > 0) sumGain += change;
      else sumLoss += -change;
      count++;
    }
    if (count < period) continue;
    const total = sumGain + sumLoss;
    result[i] = total === 0 ? 0 : 100 * (sumGain - sumLoss) / total;
  }

  return result;
}

/**
 * Stateful CMO indicator — processes one value at a time.
 */
export class CMO {
  private period: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period + 1).fill(0);
  }

  /** Feed the next value and return the current CMO (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % (this.period + 1)] = value;
    this.count++;

    if (this.count <= this.period) return NaN;

    let sumGain = 0, sumLoss = 0;
    for (let j = 0; j < this.period; j++) {
      const currIdx = (this.count - this.period + j + 1) % (this.period + 1);
      const prevIdx = (this.count - this.period + j) % (this.period + 1);
      const change = this.buffer[currIdx] - this.buffer[prevIdx];
      if (change > 0) sumGain += change;
      else sumLoss += -change;
    }
    const total = sumGain + sumLoss;
    return total === 0 ? 0 : 100 * (sumGain - sumLoss) / total;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
