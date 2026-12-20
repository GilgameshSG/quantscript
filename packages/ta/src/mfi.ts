// ── Money Flow Index (MFI) ───────────────────────────────────────────────────
// MFI uses typical price * volume to measure buying/selling pressure.
// Range: 0-100. Similar to RSI but volume-weighted.

import { nullToNaN } from './utils.ts';

/**
 * Compute MFI over full OHLCV arrays.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param volumes - Volume series.
 * @param period - Lookback period (typically 14).
 * @returns Array of MFI values (0-100).
 */
export function mfi(
  highs: number[], lows: number[], closes: number[], volumes: number[],
  period: number,
): number[] {
  const len = Math.min(highs.length, lows.length, closes.length, volumes.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period <= 0 || len <= period) return result;

  // Compute typical price
  const tp: number[] = new Array(len);
  for (let i = 0; i < len; i++) {
    tp[i] = (highs[i] + lows[i] + closes[i]) / 3;
  }

  for (let i = period; i < len; i++) {
    let posMF = 0, negMF = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const rawMF = tp[j] * nullToNaN(volumes[j]);
      // Strict comparison: a rounding-residue change in typical price counts as a
      // move here; TA-Lib treats such ties as no move (pinned in the oracle).
      if (tp[j] > tp[j - 1]) posMF += rawMF;
      else if (tp[j] < tp[j - 1]) negMF += rawMF;
    }
    if (Number.isNaN(posMF + negMF)) continue;
    if (negMF === 0) result[i] = 100; // QuantScript convention: flat window = 100 (TA-Lib gives 0).
    else {
      const mfr = posMF / negMF;
      result[i] = 100 - 100 / (1 + mfr);
    }
  }

  return result;
}

/**
 * Stateful MFI indicator — processes one OHLCV bar at a time.
 */
export class MFI {
  private period: number;
  private tpBuf: number[];
  private volBuf: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.tpBuf = new Array(period + 1).fill(0);
    this.volBuf = new Array(period + 1).fill(0);
  }

  /** Feed the next bar and return the current MFI (or NaN if not yet ready). */
  update(high: number, low: number, close: number, volume: number | null): number {
    const idx = this.count % (this.period + 1);
    this.tpBuf[idx] = (high + low + close) / 3;
    this.volBuf[idx] = nullToNaN(volume);
    this.count++;

    if (this.count <= this.period) return NaN;

    let posMF = 0, negMF = 0;
    for (let j = 0; j < this.period; j++) {
      const currIdx = (this.count - this.period + j) % (this.period + 1);
      const prevIdx = (this.count - this.period - 1 + j) % (this.period + 1);
      const rawMF = this.tpBuf[currIdx] * this.volBuf[currIdx];
      if (this.tpBuf[currIdx] > this.tpBuf[prevIdx]) posMF += rawMF;
      else if (this.tpBuf[currIdx] < this.tpBuf[prevIdx]) negMF += rawMF;
    }

    if (Number.isNaN(posMF + negMF)) return NaN;
    if (negMF === 0) return 100; // flat window = 100 here (TA-Lib gives 0); see batch note.
    const mfr = posMF / negMF;
    return 100 - 100 / (1 + mfr);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.tpBuf.fill(0);
    this.volBuf.fill(0);
    this.count = 0;
  }
}
