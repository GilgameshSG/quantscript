// ── Directional Movement Index (DMI) ─────────────────────────────────────────
// DMI returns +DI and -DI. Matches TA-Lib PLUS_DI / MINUS_DI exactly:
// DM/TR sums accumulate over bars 1..P-1, Wilder smoothing starts at bar P,
// and the first DI values land at index P. Delegates to the ADX indicator so
// ta.dmi() and the DI outputs of ta.adx() are identical by construction.

import { ADX } from './adx.ts';

export interface DMIResult {
  plusDI: number[];
  minusDI: number[];
}

/**
 * Compute DMI (+DI, -DI) over full OHLC arrays.
 * Returns NaN for indices before the indicator is ready (first value at `period`).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - Wilder smoothing period (typically 14).
 * @returns Object with plusDI and minusDI arrays.
 */
export function dmi(highs: number[], lows: number[], closes: number[], period: number): DMIResult {
  const len = Math.min(highs.length, lows.length, closes.length);
  const plusDI: number[] = new Array(len).fill(NaN);
  const minusDI: number[] = new Array(len).fill(NaN);
  if (period <= 0) return { plusDI, minusDI };

  const ind = new ADX(period);
  for (let i = 0; i < len; i++) {
    const [, p, m] = ind.update(highs[i], lows[i], closes[i]);
    plusDI[i] = p;
    minusDI[i] = m;
  }
  return { plusDI, minusDI };
}

/**
 * Stateful DMI indicator — processes one OHLC bar at a time.
 */
export class DMI {
  private adx: ADX;

  constructor(period: number) {
    this.adx = new ADX(period);
  }

  /** Feed the next bar and return [+DI, -DI] (or [NaN, NaN] if not yet ready). */
  update(high: number, low: number, close: number): [number, number] {
    const [, plusDI, minusDI] = this.adx.update(high, low, close);
    return [plusDI, minusDI];
  }

  /** Reset the indicator state. */
  reset(): void {
    this.adx.reset();
  }
}