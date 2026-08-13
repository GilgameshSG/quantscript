// ── MACD (Moving Average Convergence Divergence) ─────────────────────────────
// MACD line = EMA(fast) − EMA(slow). Signal line = EMA(MACD line).
// Histogram = MACD − Signal.

import { EMA } from './ema.ts';

export interface MACDResult {
  macd: number;
  signal: number;
  histogram: number;
}

/**
 * Compute MACD over a full array.
 * Returns arrays of [macdLine, signalLine, histogram], each same length as input.
 *
 * @param data - Input values (e.g., close prices).
 * @param fastPeriod - Fast EMA period (default 12).
 * @param slowPeriod - Slow EMA period (default 26).
 * @param signalPeriod - Signal EMA period (default 9).
 * @returns Object with macd, signal, histogram arrays.
 */
export function macd(
  data: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): { macd: number[]; signal: number[]; histogram: number[] } {
  const len = data.length;
  const macdArr: number[] = new Array(len).fill(NaN);
  const signalArr: number[] = new Array(len).fill(NaN);
  const histArr: number[] = new Array(len).fill(NaN);

  if (len < slowPeriod) return { macd: macdArr, signal: signalArr, histogram: histArr };

  // Compute fast and slow EMA
  const fastEMA: number[] = new Array(len).fill(NaN);
  const slowEMA: number[] = new Array(len).fill(NaN);

  const fastMult = 2 / (fastPeriod + 1);
  const slowMult = 2 / (slowPeriod + 1);

  // Seed fast EMA
  let fSum = 0;
  for (let i = 0; i < fastPeriod; i++) fSum += data[i];
  let fPrev = fSum / fastPeriod;
  fastEMA[fastPeriod - 1] = fPrev;
  for (let i = fastPeriod; i < len; i++) {
    fPrev = (data[i] - fPrev) * fastMult + fPrev;
    fastEMA[i] = fPrev;
  }

  // Seed slow EMA
  let sSum = 0;
  for (let i = 0; i < slowPeriod; i++) sSum += data[i];
  let sPrev = sSum / slowPeriod;
  slowEMA[slowPeriod - 1] = sPrev;
  for (let i = slowPeriod; i < len; i++) {
    sPrev = (data[i] - sPrev) * slowMult + sPrev;
    slowEMA[i] = sPrev;
  }

  // MACD line
  for (let i = slowPeriod - 1; i < len; i++) {
    if (!isNaN(fastEMA[i]) && !isNaN(slowEMA[i])) {
      macdArr[i] = fastEMA[i] - slowEMA[i];
    }
  }

  // Signal line: EMA over MACD values
  const macdValid: number[] = [];
  const macdIdx: number[] = [];
  for (let i = 0; i < len; i++) {
    if (!isNaN(macdArr[i])) { macdValid.push(macdArr[i]); macdIdx.push(i); }
  }

  if (macdValid.length < signalPeriod) return { macd: macdArr, signal: signalArr, histogram: histArr };

  const sigMult = 2 / (signalPeriod + 1);
  let sigSum = 0;
  for (let i = 0; i < signalPeriod; i++) sigSum += macdValid[i];
  let sigPrev = sigSum / signalPeriod;
  signalArr[macdIdx[signalPeriod - 1]] = sigPrev;
  histArr[macdIdx[signalPeriod - 1]] = macdValid[signalPeriod - 1] - sigPrev;

  for (let i = signalPeriod; i < macdValid.length; i++) {
    sigPrev = (macdValid[i] - sigPrev) * sigMult + sigPrev;
    signalArr[macdIdx[i]] = sigPrev;
    histArr[macdIdx[i]] = macdValid[i] - sigPrev;
  }

  return { macd: macdArr, signal: signalArr, histogram: histArr };
}

/**
 * Stateful MACD indicator — processes one value at a time.
 */
export class MACD {
  private fastEMA: EMA;
  private slowEMA: EMA;
  private signalEMA: EMA;
  private signalPeriod: number;

  constructor(fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
    this.fastEMA = new EMA(fastPeriod);
    this.slowEMA = new EMA(slowPeriod);
    this.signalEMA = new EMA(signalPeriod);
    this.signalPeriod = signalPeriod;
  }

  /** Feed the next value and return the current MACD result (or NaN fields if not yet ready). */
  update(value: number): MACDResult {
    const fast = this.fastEMA.update(value);
    const slow = this.slowEMA.update(value);

    if (isNaN(fast) || isNaN(slow)) {
      return { macd: NaN, signal: NaN, histogram: NaN };
    }

    const macdLine = fast - slow;
    const signal = this.signalEMA.update(macdLine);

    if (isNaN(signal)) {
      return { macd: macdLine, signal: NaN, histogram: NaN };
    }

    return { macd: macdLine, signal, histogram: macdLine - signal };
  }

  /** Reset the indicator state. */
  reset(): void {
    this.fastEMA.reset();
    this.slowEMA.reset();
    this.signalEMA.reset();
  }
}
