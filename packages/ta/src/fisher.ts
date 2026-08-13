// ── Fisher Transform ─────────────────────────────────────────────────────────
// Normalizes price data to a [-1, 1] range using a lookback window,
// then applies the Fisher transform: 0.5 * ln((1+x)/(1-x)).

/**
 * Compute Fisher Transform over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - Lookback period for normalization.
 * @returns Array of Fisher values.
 */
export function fisher(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let hh = -Infinity, ll = Infinity;
    let count = 0;
    for (let j = i - period + 1; j <= i; j++) {
      if (data[j] > hh) hh = data[j];
      if (data[j] < ll) ll = data[j];
      count++;
    }
    if (count < period || hh === ll) continue;

    let normalized = 2 * ((data[i] - ll) / (hh - ll)) - 1;
    normalized = Math.max(-0.999, Math.min(0.999, normalized));
    result[i] = 0.5 * Math.log((1 + normalized) / (1 - normalized));
  }

  return result;
}

/**
 * Stateful Fisher Transform indicator — processes one value at a time.
 */
export class Fisher {
  private period: number;
  private buffer: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return the current Fisher (or NaN if not yet ready). */
  update(value: number): number {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return NaN;

    let hh = -Infinity, ll = Infinity;
    for (let j = 0; j < this.period; j++) {
      if (this.buffer[j] > hh) hh = this.buffer[j];
      if (this.buffer[j] < ll) ll = this.buffer[j];
    }
    if (hh === ll) return NaN;

    let normalized = 2 * ((value - ll) / (hh - ll)) - 1;
    normalized = Math.max(-0.999, Math.min(0.999, normalized));
    return 0.5 * Math.log((1 + normalized) / (1 - normalized));
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
