// ── Double Exponential Moving Average (DEMA) ─────────────────────────────────
// DEMA = 2·EMA(src) − EMA(EMA(src)).
// Reduces lag compared to a single EMA.

import { ema, EMA } from './ema.ts';

/**
 * Compute DEMA over a full array.
 * Returns NaN for indices where the indicator isn't ready yet.
 *
 * @param data - Input values.
 * @param period - EMA period.
 * @returns Array of DEMA values.
 */
export function dema(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  const ema1 = ema(data, period);
  // Second EMA over the first EMA values (skip leading NaN)
  const ema1Valid: number[] = [];
  const ema1Idx: number[] = [];
  for (let i = 0; i < ema1.length; i++) {
    if (!isNaN(ema1[i])) {
      ema1Valid.push(ema1[i]);
      ema1Idx.push(i);
    }
  }

  if (ema1Valid.length < period) return result;

  const ema2 = ema(ema1Valid, period);

  // DEMA = 2·EMA1 − EMA2, aligned to original indices
  for (let i = 0; i < ema2.length; i++) {
    if (!isNaN(ema2[i])) {
      result[ema1Idx[period - 1 + i]] = 2 * ema1Valid[period - 1 + i] - ema2[i];
    }
  }

  return result;
}

/**
 * Stateful DEMA indicator — processes one value at a time.
 */
export class DEMA {
  private ema1: EMA;
  private ema2: EMA;

  constructor(period: number) {
    this.ema1 = new EMA(period);
    this.ema2 = new EMA(period);
  }

  /** Feed the next value and return the current DEMA (or NaN if not yet ready). */
  update(value: number): number {
    const e1 = this.ema1.update(value);
    if (isNaN(e1)) return NaN;
    const e2 = this.ema2.update(e1);
    if (isNaN(e2)) return NaN;
    return 2 * e1 - e2;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.ema1.reset();
    this.ema2.reset();
  }
}
