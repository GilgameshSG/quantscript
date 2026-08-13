// ── Triple Exponential Moving Average (TEMA) ─────────────────────────────────
// TEMA = 3·EMA1 − 3·EMA2 + EMA3 where EMA2 = EMA(EMA1), EMA3 = EMA(EMA2).
// Further reduces lag compared to DEMA.

import { ema, EMA } from './ema.ts';

/**
 * Compute TEMA over a full array.
 * Returns NaN for indices where the indicator isn't ready yet.
 *
 * @param data - Input values.
 * @param period - EMA period.
 * @returns Array of TEMA values.
 */
export function tema(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period * 3) return result;

  const ema1 = ema(data, period);
  const ema1Valid: number[] = [];
  const ema1Idx: number[] = [];
  for (let i = 0; i < ema1.length; i++) {
    if (!isNaN(ema1[i])) { ema1Valid.push(ema1[i]); ema1Idx.push(i); }
  }
  if (ema1Valid.length < period) return result;

  const ema2 = ema(ema1Valid, period);
  const ema2Valid: number[] = [];
  const ema2Idx: number[] = [];
  for (let i = 0; i < ema2.length; i++) {
    if (!isNaN(ema2[i])) { ema2Valid.push(ema2[i]); ema2Idx.push(i); }
  }
  if (ema2Valid.length < period) return result;

  const ema3 = ema(ema2Valid, period);

  // TEMA = 3·EMA1 − 3·EMA2 + EMA3, aligned to original indices
  for (let i = 0; i < ema3.length; i++) {
    if (!isNaN(ema3[i])) {
      const idx1 = ema1Idx[ema2Idx[period - 1 + i] + period - 1 + i];
      const idx2 = ema2Idx[period - 1 + i];
      const origIdx = ema1Idx[idx2];
      if (origIdx !== undefined) {
        result[origIdx] = 3 * ema1Valid[idx2] - 3 * ema2Valid[period - 1 + i] + ema3[i];
      }
    }
  }

  return result;
}

/**
 * Stateful TEMA indicator — processes one value at a time.
 */
export class TEMA {
  private ema1: EMA;
  private ema2: EMA;
  private ema3: EMA;

  constructor(period: number) {
    this.ema1 = new EMA(period);
    this.ema2 = new EMA(period);
    this.ema3 = new EMA(period);
  }

  /** Feed the next value and return the current TEMA (or NaN if not yet ready). */
  update(value: number): number {
    const e1 = this.ema1.update(value);
    if (isNaN(e1)) return NaN;
    const e2 = this.ema2.update(e1);
    if (isNaN(e2)) return NaN;
    const e3 = this.ema3.update(e2);
    if (isNaN(e3)) return NaN;
    return 3 * e1 - 3 * e2 + e3;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.ema1.reset();
    this.ema2.reset();
    this.ema3.reset();
  }
}
