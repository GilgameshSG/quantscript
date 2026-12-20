// ── Average Directional Index (ADX) ──────────────────────────────────────────
// ADX measures trend strength (0-100), regardless of direction.
// Matches TA-Lib ADX exactly, including its distinctive seeding:
//   1. Bars 1..P-1: sum +DM, -DM and TR (no smoothing yet).
//   2. Bars P..2P-1: Wilder-smooth the sums, compute DX each bar, accumulate.
//   3. First ADX = mean of those P DX values, at index 2P-1.
//   4. Thereafter ADX = Wilder smoothing (RMA) of DX.
// +DI = 100 * smoothed(+DM) / smoothed(TR); -DI likewise; DX = 100*|+DI - -DI|/(+DI + -DI).

const DBL_MIN = 2.2250738585072014e-308;

/**
 * Compute ADX over full OHLC arrays.
 * Returns NaN before index 2*period-1 (TA-Lib's ADX lookback).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - Lookback period (typically 14).
 * @returns Array of ADX values.
 */
export function adx(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const ind = new ADX(period);
  const result: number[] = new Array(len);
  for (let i = 0; i < len; i++) result[i] = ind.update(highs[i], lows[i], closes[i])[0];
  return result;
}

/**
 * Stateful ADX indicator — processes one OHLC bar at a time.
 * Returns [ADX, +DI, -DI]; ADX is NaN until 2*period-1 bars have been fed.
 */
export class ADX {
  private period: number;
  private invPeriod: number;
  private n = -1;
  private prevHigh = 0;
  private prevLow = 0;
  private prevClose = 0;
  private prevMinusDM = 0;
  private prevPlusDM = 0;
  private prevTR = 0;
  private sumDX = 0;
  private adxValue = NaN;

  constructor(period: number) {
    this.period = period;
    this.invPeriod = 1 / period;
  }

  /** Feed the next bar and return [ADX, +DI, -DI] (NaN fields while not ready). */
  update(high: number, low: number, close: number): [number, number, number] {
    this.n++;
    if (this.n === 0) {
      this.prevHigh = high;
      this.prevLow = low;
      this.prevClose = close;
      return [NaN, NaN, NaN];
    }

    const diffP = high - this.prevHigh;
    const diffM = this.prevLow - low;
    this.prevHigh = high;
    this.prevLow = low;
    const minusDM = (diffM > diffP && diffM > 0) ? diffM : 0;
    const plusDM = (diffP > diffM && diffP > 0) ? diffP : 0;
    const tr = Math.max(high - low, Math.abs(high - this.prevClose), Math.abs(low - this.prevClose));

    const P = this.period;
    let plusDI = NaN;
    let minusDI = NaN;

    if (this.n < P) {
      // Phase 1: accumulate raw sums over bars 1..P-1.
      this.prevMinusDM += minusDM;
      this.prevPlusDM += plusDM;
      this.prevTR += tr;
      this.prevClose = close;
      return [NaN, NaN, NaN];
    }

    // Phase 2 and beyond: Wilder smoothing of the DM/TR sums.
    this.prevMinusDM = this.prevMinusDM - this.prevMinusDM * this.invPeriod + minusDM;
    this.prevPlusDM = this.prevPlusDM - this.prevPlusDM * this.invPeriod + plusDM;
    this.prevTR = this.prevTR - this.prevTR * this.invPeriod + tr;
    this.prevClose = close;

    if (this.prevTR >= DBL_MIN) {
      minusDI = 100 * (this.prevMinusDM / this.prevTR);
      plusDI = 100 * (this.prevPlusDM / this.prevTR);
      const diSum = minusDI + plusDI;
      if (!(diSum > -1e-14 && diSum < 1e-14)) {
        const dx = 100 * (Math.abs(minusDI - plusDI) / diSum);
        if (this.n <= 2 * P - 1) {
          this.sumDX += dx;
        } else {
          this.adxValue = this.adxValue - (this.adxValue - dx) * this.invPeriod;
        }
      }
    }
    if (this.n === 2 * P - 1) this.adxValue = this.sumDX / P;

    return [this.adxValue, plusDI, minusDI];
  }

  /** Reset the indicator state. */
  reset(): void {
    this.n = -1;
    this.prevHigh = 0;
    this.prevLow = 0;
    this.prevClose = 0;
    this.prevMinusDM = 0;
    this.prevPlusDM = 0;
    this.prevTR = 0;
    this.sumDX = 0;
    this.adxValue = NaN;
  }
}