// ── Bollinger Bands ──────────────────────────────────────────────────────────
// Middle = SMA(period). Upper = Middle + mult * STDEV. Lower = Middle - mult * STDEV.

import { sma } from './sma.ts';
import { stdev } from './stdev.ts';

export interface BBandsResult {
  lower: number[];
  middle: number[];
  upper: number[];
}

/**
 * Compute Bollinger Bands over a full array.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param data - Input values.
 * @param period - SMA/STDEV window (default 20).
 * @param mult - Standard deviation multiplier (default 2).
 * @returns Object with lower, middle, upper arrays.
 */
export function bbands(data: number[], period = 20, mult = 2): BBandsResult {
  const len = data.length;
  const middle = sma(data, period);
  const sd = stdev(data, period);
  const lower: number[] = new Array(len).fill(NaN);
  const upper: number[] = new Array(len).fill(NaN);

  for (let i = 0; i < len; i++) {
    if (!isNaN(middle[i]) && !isNaN(sd[i])) {
      lower[i] = middle[i] - mult * sd[i];
      upper[i] = middle[i] + mult * sd[i];
    }
  }

  return { lower, middle, upper };
}

/**
 * Stateful Bollinger Bands indicator — processes one value at a time.
 */
export class BBands {
  private period: number;
  private mult: number;
  private buffer: number[];
  private count = 0;

  constructor(period = 20, mult = 2) {
    this.period = period;
    this.mult = mult;
    this.buffer = new Array(period).fill(0);
  }

  /** Feed the next value and return [lower, middle, upper] (or NaN if not yet ready). */
  update(value: number): [number, number, number] {
    this.buffer[this.count % this.period] = value;
    this.count++;

    if (this.count < this.period) return [NaN, NaN, NaN];

    let sum = 0, sumSq = 0;
    for (let j = 0; j < this.period; j++) {
      const v = this.buffer[(this.count - this.period + j) % this.period];
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / this.period;
    const sd = Math.sqrt(Math.max(0, sumSq / this.period - mean * mean));

    return [mean - this.mult * sd, mean, mean + this.mult * sd];
  }

  /** Reset the indicator state. */
  reset(): void {
    this.buffer.fill(0);
    this.count = 0;
  }
}
