// ── Williams %R ──────────────────────────────────────────────────────────────
// Williams %R = (highest_high - close) / (highest_high - lowest_low) * -100
// Oscillator on a -100 to 0 scale.

/**
 * Compute Williams %R over full price arrays.
 * Returns NaN for indices where the window hasn't filled yet.
 *
 * @param closes - Close price series.
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param period - Lookback period.
 * @returns Array of Williams %R values (-100 to 0).
 */
export function willr(closes: number[], highs: number[], lows: number[], period: number): number[] {
  const len = Math.min(closes.length, highs.length, lows.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period <= 0 || len < period) return result;

  for (let i = period - 1; i < len; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (highs[j] > hh) hh = highs[j];
      if (lows[j] < ll) ll = lows[j];
    }
    const range = hh - ll;
    if (range === 0 || !isFinite(hh) || !isFinite(ll)) continue;
    result[i] = ((hh - closes[i]) / range) * -100;
  }

  return result;
}

/**
 * Stateful Williams %R indicator — processes one OHLC bar at a time.
 */
export class WillR {
  private period: number;
  private highBuf: number[];
  private lowBuf: number[];
  private closeBuf: number[];
  private count = 0;

  constructor(period: number) {
    this.period = period;
    this.highBuf = new Array(period).fill(0);
    this.lowBuf = new Array(period).fill(0);
    this.closeBuf = new Array(period).fill(0);
  }

  /** Feed the next bar and return the current Williams %R (or NaN if not yet ready). */
  update(high: number, low: number, close: number): number {
    const idx = this.count % this.period;
    this.highBuf[idx] = high;
    this.lowBuf[idx] = low;
    this.closeBuf[idx] = close;
    this.count++;

    if (this.count < this.period) return NaN;

    let hh = -Infinity, ll = Infinity;
    for (let j = 0; j < this.period; j++) {
      if (this.highBuf[j] > hh) hh = this.highBuf[j];
      if (this.lowBuf[j] < ll) ll = this.lowBuf[j];
    }
    const range = hh - ll;
    if (range === 0 || !isFinite(hh) || !isFinite(ll)) return NaN;
    return ((hh - close) / range) * -100;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.highBuf.fill(0);
    this.lowBuf.fill(0);
    this.closeBuf.fill(0);
    this.count = 0;
  }
}
