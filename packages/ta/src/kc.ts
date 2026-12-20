// ── Keltner Channels ─────────────────────────────────────────────────────────
// Middle = EMA(period). Upper = Middle + mult * ATR(atrPeriod).
// Lower = Middle - mult * ATR(atrPeriod).
// Batch delegates to the stateful class so both forms are identical by
// construction; ATR follows TA-Lib (first value at index atrPeriod).

import { EMA } from './ema.ts';
import { ATR } from './atr.ts';

export interface KCResult {
  lower: number[];
  middle: number[];
  upper: number[];
}

/**
 * Compute Keltner Channels over full OHLC arrays.
 * Returns NaN for indices where the indicator isn't ready yet
 * (first value at max(period, atrPeriod), since ATR starts at its period).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - EMA period (default 20).
 * @param mult - ATR multiplier (default 2).
 * @param atrPeriod - ATR period (defaults to same as period).
 * @returns Object with lower, middle, upper arrays.
 */
export function kc(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 20,
  mult = 2,
  atrPeriod?: number,
): KCResult {
  const len = Math.min(highs.length, lows.length, closes.length);
  const ind = new KC(period, mult, atrPeriod);
  const lower: number[] = new Array(len);
  const middle: number[] = new Array(len);
  const upper: number[] = new Array(len);
  for (let i = 0; i < len; i++) {
    [lower[i], middle[i], upper[i]] = ind.update(highs[i], lows[i], closes[i]);
  }
  return { lower, middle, upper };
}

/**
 * Stateful Keltner Channels indicator — processes one OHLC bar at a time.
 */
export class KC {
  private mult: number;
  private ema: EMA;
  private atr: ATR;

  constructor(period = 20, mult = 2, atrPeriod?: number) {
    this.mult = mult;
    this.ema = new EMA(period);
    this.atr = new ATR(atrPeriod ?? period);
  }

  /** Feed the next bar and return [lower, middle, upper] (or NaN if not yet ready). */
  update(high: number, low: number, close: number): [number, number, number] {
    const middle = this.ema.update(close);
    const atrVal = this.atr.update(high, low, close);

    if (isNaN(middle) || isNaN(atrVal)) return [NaN, NaN, NaN];

    return [middle - this.mult * atrVal, middle, middle + this.mult * atrVal];
  }

  /** Reset the indicator state. */
  reset(): void {
    this.ema.reset();
    this.atr.reset();
  }
}
