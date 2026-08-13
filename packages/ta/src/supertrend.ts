// ── Supertrend ───────────────────────────────────────────────────────────────
// Supertrend uses ATR-based bands that ratchet and flip on trend changes.
// Returns [supertrendValue, direction] where direction is -1 (uptrend) or 1 (downtrend).

import { atr as atrFn, ATR } from './atr.ts';

export interface SupertrendResult {
  value: number[];
  direction: number[];
}

/**
 * Compute Supertrend over full OHLC arrays.
 * Returns NaN for indices where the indicator isn't ready yet.
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param factor - ATR multiplier (default 3).
 * @param period - ATR period (default 10).
 * @returns Object with value and direction arrays.
 */
export function supertrend(
  highs: number[], lows: number[], closes: number[],
  factor = 3, period = 10,
): SupertrendResult {
  const len = Math.min(highs.length, lows.length, closes.length);
  const value: number[] = new Array(len).fill(NaN);
  const direction: number[] = new Array(len).fill(NaN);
  if (len < 2) return { value, direction };

  const atrArr = atrFn(highs, lows, closes, period);

  let prevUpper = Infinity;
  let prevLower = 0;
  let prevInUptrend = true;
  let prevST = 0;

  for (let i = 0; i < len; i++) {
    if (isNaN(atrArr[i])) continue;

    const hl2 = (highs[i] + lows[i]) / 2;
    let upperBand = hl2 + factor * atrArr[i];
    let lowerBand = hl2 - factor * atrArr[i];

    // Ratchet: upper can only decrease, lower can only increase
    if (upperBand >= prevUpper && closes[i] <= prevUpper) {
      upperBand = prevUpper;
    }
    if (lowerBand <= prevLower && closes[i] >= prevLower) {
      lowerBand = prevLower;
    }

    let st: number;
    let inUptrend: boolean;

    if (prevInUptrend) {
      if (closes[i] < prevLower) {
        inUptrend = false;
        st = upperBand;
      } else {
        inUptrend = true;
        st = lowerBand;
      }
    } else {
      if (closes[i] > prevUpper) {
        inUptrend = true;
        st = lowerBand;
      } else {
        inUptrend = false;
        st = upperBand;
      }
    }

    value[i] = st;
    direction[i] = inUptrend ? -1 : 1;

    prevUpper = upperBand;
    prevLower = lowerBand;
    prevInUptrend = inUptrend;
    prevST = st;
  }

  return { value, direction };
}

/**
 * Stateful Supertrend indicator — processes one OHLC bar at a time.
 */
export class Supertrend {
  private factor: number;
  private atrInstance: ATR;
  private prevUpper = Infinity;
  private prevLower = 0;
  private prevInUptrend = true;

  constructor(factor = 3, period = 10) {
    this.factor = factor;
    this.atrInstance = new ATR(period);
  }

  /** Feed the next bar and return [value, direction] (or [NaN, NaN] if not yet ready). */
  update(high: number, low: number, close: number): [number, number] {
    const atrVal = this.atrInstance.update(high, low, close);
    if (isNaN(atrVal)) return [NaN, NaN];

    const hl2 = (high + low) / 2;
    let upperBand = hl2 + this.factor * atrVal;
    let lowerBand = hl2 - this.factor * atrVal;

    if (upperBand >= this.prevUpper && close <= this.prevUpper) {
      upperBand = this.prevUpper;
    }
    if (lowerBand <= this.prevLower && close >= this.prevLower) {
      lowerBand = this.prevLower;
    }

    let st: number;
    let inUptrend: boolean;

    if (this.prevInUptrend) {
      if (close < this.prevLower) {
        inUptrend = false;
        st = upperBand;
      } else {
        inUptrend = true;
        st = lowerBand;
      }
    } else {
      if (close > this.prevUpper) {
        inUptrend = true;
        st = lowerBand;
      } else {
        inUptrend = false;
        st = upperBand;
      }
    }

    this.prevUpper = upperBand;
    this.prevLower = lowerBand;
    this.prevInUptrend = inUptrend;

    return [st, inUptrend ? -1 : 1];
  }

  /** Reset the indicator state. */
  reset(): void {
    this.atrInstance.reset();
    this.prevUpper = Infinity;
    this.prevLower = 0;
    this.prevInUptrend = true;
  }
}
