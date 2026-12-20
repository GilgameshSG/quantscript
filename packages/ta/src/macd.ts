// ── MACD (Moving Average Convergence Divergence) ─────────────────────────────
// MACD line = EMA(fast) − EMA(slow). Signal line = EMA(MACD line).
// Histogram = MACD − Signal.
// Matches TA-Lib MACD (SMA-seed EMA variation): the slow EMA is seeded over bars
// 0..S-1 and the fast EMA over bars S-F..S-1, so both are "as of" bar S-1; the
// signal EMA is seeded over the first G MACD values. All three outputs begin at
// index S+G-2 (TA-Lib's MACD lookback), not earlier.

export interface MACDResult {
  macd: number;
  signal: number;
  histogram: number;
}

const NOT_READY: MACDResult = { macd: NaN, signal: NaN, histogram: NaN };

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
  const ind = new MACD(fastPeriod, slowPeriod, signalPeriod);
  const macdArr: number[] = new Array(data.length);
  const signalArr: number[] = new Array(data.length);
  const histArr: number[] = new Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const r = ind.update(data[i]);
    macdArr[i] = r.macd;
    signalArr[i] = r.signal;
    histArr[i] = r.histogram;
  }
  return { macd: macdArr, signal: signalArr, histogram: histArr };
}

/**
 * Stateful MACD indicator — processes one value at a time.
 * Returns NaN fields until index slow+signal-2, then {macd, signal, histogram}.
 */
export class MACD {
  private fast: number;
  private slow: number;
  private signal: number;
  private fastK: number;
  private fastBeta: number;
  private slowK: number;
  private slowBeta: number;
  private signalK: number;
  private signalBeta: number;
  private seed: number[] = [];
  private n = -1;
  private prevFast = 0;
  private prevSlow = 0;
  private prevSignal = 0;
  private signalSum = 0;

  constructor(fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
    // TA-Lib requires slow >= fast; swap if given the other way round.
    if (slowPeriod < fastPeriod) { const t = slowPeriod; slowPeriod = fastPeriod; fastPeriod = t; }
    this.fast = fastPeriod;
    this.slow = slowPeriod;
    this.signal = signalPeriod;
    this.fastK = 2 / (fastPeriod + 1);
    this.fastBeta = (fastPeriod - 1) / (fastPeriod + 1);
    this.slowK = 2 / (slowPeriod + 1);
    this.slowBeta = (slowPeriod - 1) / (slowPeriod + 1);
    this.signalK = 2 / (signalPeriod + 1);
    this.signalBeta = (signalPeriod - 1) / (signalPeriod + 1);
  }

  /** Feed the next value and return the current MACD result (NaN fields while not ready). */
  update(value: number): MACDResult {
    this.n++;
    const S = this.slow;
    const G = this.signal;

    if (this.n < S - 1) {
      this.seed.push(value);
      return NOT_READY;
    }

    if (this.n === S - 1) {
      this.seed.push(value);
      let sSum = 0;
      for (let k = 0; k < S; k++) sSum += this.seed[k];
      this.prevSlow = sSum / S;
      let fSum = 0;
      for (let k = S - this.fast; k < S; k++) fSum += this.seed[k];
      this.prevFast = fSum / this.fast;
      const macdLine = this.prevFast - this.prevSlow;
      this.signalSum = macdLine;
      if (G === 1) {
        this.prevSignal = macdLine;
        return { macd: macdLine, signal: macdLine, histogram: 0 };
      }
      return NOT_READY;
    }

    // Step the fast and slow EMAs forward.
    this.prevFast = this.fastBeta * this.prevFast + this.fastK * value;
    this.prevSlow = this.slowBeta * this.prevSlow + this.slowK * value;
    const macdLine = this.prevFast - this.prevSlow;

    if (G === 1) {
      this.prevSignal = macdLine;
      return { macd: macdLine, signal: macdLine, histogram: 0 };
    }

    if (this.n < S + G - 1) {
      // Signal seed phase: accumulate MACD values for the SMA seed.
      this.signalSum += macdLine;
      if (this.n === S + G - 2) {
        this.prevSignal = this.signalSum / G;
        return { macd: macdLine, signal: this.prevSignal, histogram: macdLine - this.prevSignal };
      }
      return NOT_READY;
    }

    this.prevSignal = this.signalBeta * this.prevSignal + this.signalK * macdLine;
    return { macd: macdLine, signal: this.prevSignal, histogram: macdLine - this.prevSignal };
  }

  /** Reset the indicator state. */
  reset(): void {
    this.seed = [];
    this.n = -1;
    this.prevFast = 0;
    this.prevSlow = 0;
    this.prevSignal = 0;
    this.signalSum = 0;
  }
}