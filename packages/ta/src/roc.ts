// ── Rate of Change (ROC) ─────────────────────────────────────────────────────
// ROC = 100 * (value - value[period]) / value[period]

/**
 * Compute Rate of Change over a full array.
 * Returns NaN for indices where the lookback hasn't been reached.
 *
 * @param data - Input values.
 * @param period - Lookback period.
 * @returns Array of ROC values (percentage).
 */
export function roc(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length <= period) return result;

  for (let i = period; i < data.length; i++) {
    const prev = data[i - period];
    if (prev === 0) continue;
    result[i] = 100 * (data[i] - prev) / prev;
  }

  return result;
}

/**
 * Stateful ROC indicator — processes one value at a time.
 */
export class ROC {
  private period: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period + 1).fill(0);
  }

  /** Feed the next value and return the current ROC (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % (this.period + 1)] = value;
    this.count++;

    if (this.count <= this.period) return NaN;

    const prev = this.buffer[this.count % (this.period + 1)];
    if (prev === 0) return NaN;
    return 100 * (value - prev) / prev;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
