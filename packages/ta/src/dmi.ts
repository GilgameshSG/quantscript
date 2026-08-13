// ── Directional Movement Index (DMI) ─────────────────────────────────────────
// DMI returns +DI and -DI using Wilder smoothing.
// +DI = 100 * smoothed(+DM) / smoothed(TR)
// -DI = 100 * smoothed(-DM) / smoothed(TR)

import { RMA } from './rma.ts';

export interface DMIResult {
  plusDI: number[];
  minusDI: number[];
}

/**
 * Compute DMI (+DI, -DI) over full OHLC arrays.
 * Returns NaN for indices where the indicator isn't ready yet.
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
  if (period <= 0 || len < 2) return { plusDI, minusDI };

  const trRMA = new RMA(period);
  const plusDMRMA = new RMA(period);
  const minusDMRMA = new RMA(period);

  let prevH = highs[0];
  let prevL = lows[0];
  let prevC = closes[0];

  for (let i = 0; i < len; i++) {
    let trVal: number, plusDM: number, minusDM: number;

    if (i === 0) {
      trVal = highs[0] - lows[0];
      plusDM = 0;
      minusDM = 0;
    } else {
      const upMove = highs[i] - prevH;
      const downMove = prevL - lows[i];
      trVal = Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - prevC),
        Math.abs(lows[i] - prevC),
      );
      plusDM = (upMove > downMove && upMove > 0) ? upMove : 0;
      minusDM = (downMove > upMove && downMove > 0) ? downMove : 0;
    }

    prevH = highs[i];
    prevL = lows[i];
    prevC = closes[i];

    const smoothTR = trRMA.update(trVal);
    const smoothPlusDM = plusDMRMA.update(plusDM);
    const smoothMinusDM = minusDMRMA.update(minusDM);

    if (isNaN(smoothTR) || isNaN(smoothPlusDM) || isNaN(smoothMinusDM) || smoothTR === 0) {
      continue;
    }

    plusDI[i] = 100 * smoothPlusDM / smoothTR;
    minusDI[i] = 100 * smoothMinusDM / smoothTR;
  }

  return { plusDI, minusDI };
}

/**
 * Stateful DMI indicator — processes one OHLC bar at a time.
 */
export class DMI {
  private trRMA: RMA;
  private plusDMRMA: RMA;
  private minusDMRMA: RMA;
  private prevH: number | null = null;
  private prevL: number | null = null;
  private prevC: number | null = null;

  constructor(period: number) {
    this.trRMA = new RMA(period);
    this.plusDMRMA = new RMA(period);
    this.minusDMRMA = new RMA(period);
  }

  /** Feed the next bar and return [+DI, -DI] (or [NaN, NaN] if not yet ready). */
  update(high: number, low: number, close: number): [number, number] {
    let trVal: number, plusDM: number, minusDM: number;

    if (this.prevH === null) {
      trVal = high - low;
      plusDM = 0;
      minusDM = 0;
    } else {
      const upMove = high - this.prevH;
      const downMove = this.prevL! - low;
      trVal = Math.max(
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

    const smoothTR = this.trRMA.update(trVal);
    const smoothPlusDM = this.plusDMRMA.update(plusDM);
    const smoothMinusDM = this.minusDMRMA.update(minusDM);

    if (isNaN(smoothTR) || isNaN(smoothPlusDM) || isNaN(smoothMinusDM) || smoothTR === 0) {
      return [NaN, NaN];
    }

    return [100 * smoothPlusDM / smoothTR, 100 * smoothMinusDM / smoothTR];
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevH = null;
    this.prevL = null;
    this.prevC = null;
    this.trRMA.reset();
    this.plusDMRMA.reset();
    this.minusDMRMA.reset();
  }
}
