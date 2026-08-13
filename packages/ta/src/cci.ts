// ── Commodity Channel Index (CCI) ────────────────────────────────────────────
// CCI = (TP - SMA(TP)) / (0.015 * meanDeviation(TP))
// where TP = (high + low + close) / 3.

/**
 * Compute CCI over full OHLC arrays.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @param period - Lookback period (typically 20).
 * @returns Array of CCI values.
 */
export function cci(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period <= 0 || len < period) return result;

  // Compute typical price series
  const tp: number[] = new Array(len);
  for (let i = 0; i < len; i++) {
    tp[i] = (highs[i] + lows[i] + closes[i]) / 3;
  }

  for (let i = period - 1; i < len; i++) {
    // SMA of TP
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += tp[j];
    const sma = sum / period;

    // Mean absolute deviation
    let meanDev = 0;
    for (let j = i - period + 1; j <= i; j++) meanDev += Math.abs(tp[j] - sma);
    meanDev /= period;

    result[i] = meanDev === 0 ? 0 : (tp[i] - sma) / (0.015 * meanDev);
  }

  return result;
}

/**
 * Stateful CCI indicator — processes one OHLC bar at a time.
 */
export class CCI {
  private period: number;
  private tpBuf: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.tpBuf = new Array(period).fill(0);
  }

  /** Feed the next bar and return the current CCI (or NaN if not yet ready). */
  update(high: number, low: number, close: number): number {
    this.tpBuf[this.count % this.period] = (high + low + close) / 3;
    this.count++;

    if (this.count < this.period) return NaN;

    let sum = 0;
    for (let j = 0; j < this.period; j++) {
      sum += this.tpBuf[(this.count - this.period + j) % this.period];
    }
    const sma = sum / this.period;

    let meanDev = 0;
    for (let j = 0; j < this.period; j++) {
      meanDev += Math.abs(this.tpBuf[(this.count - this.period + j) % this.period] - sma);
    }
    meanDev /= this.period;

    const currentTP = this.tpBuf[(this.count - 1) % this.period];
    return meanDev === 0 ? 0 : (currentTP - sma) / (0.015 * meanDev);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.tpBuf.fill(0);
    this.count = 0;
  }
}
