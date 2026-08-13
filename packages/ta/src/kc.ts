// ── Keltner Channels ─────────────────────────────────────────────────────────
// Middle = EMA(period). Upper = Middle + mult * ATR(atrPeriod).
// Lower = Middle - mult * ATR(atrPeriod).

import { EMA } from './ema.ts';
import { ATR } from './atr.ts';

export interface KCResult {
  lower: number[];
  middle: number[];
  upper: number[];
}

/**
 * Compute Keltner Channels over full OHLC arrays.
 * Returns NaN for indices where the indicator isn't ready yet.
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
  const ap = atrPeriod ?? period;
  const lower: number[] = new Array(len).fill(NaN);
  const middle: number[] = new Array(len).fill(NaN);
  const upper: number[] = new Array(len).fill(NaN);

  if (len < Math.max(period, ap)) return { lower, middle, upper };

  // Compute EMA of closes
  const mult2 = 2 / (period + 1);
  let emaSum = 0;
  for (let i = 0; i < period; i++) emaSum += closes[i];
  let emaPrev = emaSum / period;
  middle[period - 1] = emaPrev;
  for (let i = period; i < len; i++) {
    emaPrev = (closes[i] - emaPrev) * mult2 + emaPrev;
    middle[i] = emaPrev;
  }

  // Compute ATR
  const tr: number[] = new Array(len);
  tr[0] = highs[0] - lows[0];
  for (let i = 1; i < len; i++) {
    const hl = highs[i] - lows[i];
    const hc = Math.abs(highs[i] - closes[i - 1]);
    const lc = Math.abs(lows[i] - closes[i - 1]);
    tr[i] = Math.max(hl, hc, lc);
  }

  // SMA seed for ATR
  const alpha = 1 / ap;
  let atrSum = 0;
  for (let i = 0; i < ap; i++) atrSum += tr[i];
  let atrPrev = atrSum / ap;
  const atrArr: number[] = new Array(len).fill(NaN);
  atrArr[ap - 1] = atrPrev;
  for (let i = ap; i < len; i++) {
    atrPrev = (tr[i] + atrPrev * (ap - 1)) / ap;
    atrArr[i] = atrPrev;
  }

  for (let i = 0; i < len; i++) {
    if (!isNaN(middle[i]) && !isNaN(atrArr[i])) {
      upper[i] = middle[i] + mult * atrArr[i];
      lower[i] = middle[i] - mult * atrArr[i];
    }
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
