// ── Average Directional Index (ADX) ──────────────────────────────────────────
// ADX measures trend strength (0-100), regardless of direction.
// Composed of +DI and -DI (directional indicators), smoothed with Wilder's RMA.
//
// Algorithm:
//   1. Compute True Range (TR), +DM (directional movement), -DM
//   2. Smooth each with RMA(period)
//   3. +DI = 100 * smoothed(+DM) / smoothed(TR)
//   4. -DI = 100 * smoothed(-DM) / smoothed(TR)
//   5. DX = 100 * |+DI - -DI| / (+DI + -DI)
//   6. ADX = RMA(DX, period) — seeded with SMA of first `period` DX values

import { RMA } from './rma.ts';

/**
 * Compute ADX over full OHLC arrays.
 * Returns NaN for indices before the indicator is ready.
 * Note: ADX requires 2*period bars to produce its first value (period for DX
 * seed + period for ADX smoothing).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - Lookback period (typically 14).
 * @returns Array of ADX values.
 */
export function adx(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period <= 0 || len < 2 * period) return result;

  const trRMA = new RMA(period);
  const plusDMRMA = new RMA(period);
  const minusDMRMA = new RMA(period);

  let prevH: number | null = null;
  let prevL: number | null = null;
  let prevC: number | null = null;

  // DX values accumulated for SMA seed
  const dxValues: number[] = [];
  let adxValue = NaN;

  for (let i = 0; i < len; i++) {
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];

    let tr: number, plusDM: number, minusDM: number;

    if (prevH === null) {
      // First bar: no directional movement
      tr = h - l;
      plusDM = 0;
      minusDM = 0;
    } else {
      const upMove = h - prevH;
      const downMove = prevL! - l;
      tr = Math.max(h - l, Math.abs(h - prevC!), Math.abs(l - prevC!));
      plusDM = (upMove > downMove && upMove > 0) ? upMove : 0;
      minusDM = (downMove > upMove && downMove > 0) ? downMove : 0;
    }

    prevH = h;
    prevL = l;
    prevC = c;

    const atrSmoothed = trRMA.update(tr);
    const plusDMSmoothed = plusDMRMA.update(plusDM);
    const minusDMSmoothed = minusDMRMA.update(minusDM);

    if (isNaN(atrSmoothed) || isNaN(plusDMSmoothed) || isNaN(minusDMSmoothed) || atrSmoothed === 0) {
      continue;
    }

    const plusDI = 100 * plusDMSmoothed / atrSmoothed;
    const minusDI = 100 * minusDMSmoothed / atrSmoothed;
    const diSum = plusDI + minusDI;
    const dx = diSum === 0 ? 0 : 100 * Math.abs(plusDI - minusDI) / diSum;

    dxValues.push(dx);

    if (dxValues.length <= period) {
      // Seed phase: accumulate DX values for SMA seed
      if (dxValues.length === period) {
        let sum = 0;
        for (const v of dxValues) sum += v;
        adxValue = sum / period;
        result[i] = adxValue;
      }
    } else {
      // ADX phase: RMA smoothing of DX
      adxValue = (dx + adxValue * (period - 1)) / period;
      result[i] = adxValue;
    }
  }

  return result;
}

/**
 * Stateful ADX indicator — processes one OHLC bar at a time.
 * Returns NaN until 2*period bars have been fed.
 */
export class ADX {
  private period: number;
  private prevH: number | null = null;
  private prevL: number | null = null;
  private prevC: number | null = null;
  private trRMA: RMA;
  private plusDMRMA: RMA;
  private minusDMRMA: RMA;
  private dxValues: number[] = [];
  private adxValue = NaN;

  constructor(period: number) {
    this.period = period;
    this.trRMA = new RMA(period);
    this.plusDMRMA = new RMA(period);
    this.minusDMRMA = new RMA(period);
  }

  /** Feed the next bar and return [ADX, +DI, -DI] (or [NaN, NaN, NaN] if not yet ready). */
  update(high: number, low: number, close: number): [number, number, number] {
    const notReady: [number, number, number] = [NaN, NaN, NaN];
    let tr: number, plusDM: number, minusDM: number;

    if (this.prevH === null) {
      tr = high - low;
      plusDM = 0;
      minusDM = 0;
    } else {
      const upMove = high - this.prevH;
      const downMove = this.prevL! - low;
      tr = Math.max(
        high - low,
        Math.abs(high - this.prevC!),
        Math.abs(low - this.prevC!),
      );
      plusDM = (upMove > downMove && upMove > 0) ? upMove : 0;
      minusDM = (downMove > upMove && downMove > 0) ? downMove : 0;
    }

    this.prevH = high;
    this.prevL = low;
    this.prevC = close;

    const atrSmoothed = this.trRMA.update(tr);
    const plusDMSmoothed = this.plusDMRMA.update(plusDM);
    const minusDMSmoothed = this.minusDMRMA.update(minusDM);

    if (isNaN(atrSmoothed) || isNaN(plusDMSmoothed) || isNaN(minusDMSmoothed) || atrSmoothed === 0) {
      return notReady;
    }

    const plusDI = 100 * plusDMSmoothed / atrSmoothed;
    const minusDI = 100 * minusDMSmoothed / atrSmoothed;
    const diSum = plusDI + minusDI;
    const dx = diSum === 0 ? 0 : 100 * Math.abs(plusDI - minusDI) / diSum;

    this.dxValues.push(dx);

    if (this.dxValues.length <= this.period) {
      // Seed phase: accumulate DX values for SMA seed
      if (this.dxValues.length === this.period) {
        let sum = 0;
        for (const v of this.dxValues) sum += v;
        this.adxValue = sum / this.period;
        return [this.adxValue, plusDI, minusDI];
      }
      return notReady;
    } else {
      // ADX phase: RMA smoothing of DX
      this.adxValue = (dx + this.adxValue * (this.period - 1)) / this.period;
      return [this.adxValue, plusDI, minusDI];
    }
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevH = null;
    this.prevL = null;
    this.prevC = null;
    this.trRMA.reset();
    this.plusDMRMA.reset();
    this.minusDMRMA.reset();
    this.dxValues = [];
    this.adxValue = NaN;
  }
}
