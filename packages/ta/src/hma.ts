// ── Hull Moving Average (HMA) ────────────────────────────────────────────────
// HMA = WMA(2·WMA(len/2) − WMA(len), √len)
// Designed to eliminate lag while maintaining smoothness.

import { wma, WMA } from './wma.ts';

/**
 * Compute Hull Moving Average over a full array.
 * Returns NaN for indices where the indicator isn't ready yet.
 *
 * @param data - Input values.
 * @param period - Number of bars.
 * @returns Array of HMA values.
 */
export function hma(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  const halfLen = Math.max(1, Math.floor(period / 2));
  const sqrtLen = Math.max(1, Math.round(Math.sqrt(period)));

  const wmaHalf = wma(data, halfLen);
  const wmaFull = wma(data, period);

  // Compute raw = 2·WMA(half) − WMA(full), then WMA over that with √len
  const raw: number[] = new Array(data.length).fill(NaN);
  for (let i = 0; i < data.length; i++) {
    if (!isNaN(wmaHalf[i]) && !isNaN(wmaFull[i])) {
      raw[i] = 2 * wmaHalf[i] - wmaFull[i];
    }
  }

  // Apply WMA(sqrtLen) over the raw series, skipping NaN
  // We need sqrtLen consecutive non-NaN values
  const validRaw: number[] = [];
  const validIdx: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!isNaN(raw[i])) {
      validRaw.push(raw[i]);
      validIdx.push(i);
    }
  }

  if (validRaw.length < sqrtLen) return result;

  const weightSum = (sqrtLen * (sqrtLen + 1)) / 2;
  for (let i = sqrtLen - 1; i < validRaw.length; i++) {
    let weighted = 0;
    for (let j = 0; j < sqrtLen; j++) {
      weighted += validRaw[i - sqrtLen + 1 + j] * (j + 1);
    }
    result[validIdx[i]] = weighted / weightSum;
  }

  return result;
}

/**
 * Stateful HMA indicator — processes one value at a time.
 * Uses internal WMA instances for the two-stage computation.
 */
export class HMA {
  private halfLen: number;
  private sqrtLen: number;
  private wmaHalf: WMA;
  private wmaFull: WMA;
  private wmaFinal: WMA;

  constructor(period: number) {
    this.halfLen = Math.max(1, Math.floor(period / 2));
    this.sqrtLen = Math.max(1, Math.round(Math.sqrt(period)));
    this.wmaHalf = new WMA(this.halfLen);
    this.wmaFull = new WMA(period);
    this.wmaFinal = new WMA(this.sqrtLen);
  }

  /** Feed the next value and return the current HMA (or NaN if not yet ready). */
  update(value: number): number {
    const half = this.wmaHalf.update(value);
    const full = this.wmaFull.update(value);

    if (isNaN(half) || isNaN(full)) return NaN;

    const raw = 2 * half - full;
    return this.wmaFinal.update(raw);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.wmaHalf.reset();
    this.wmaFull.reset();
    this.wmaFinal.reset();
  }
}
