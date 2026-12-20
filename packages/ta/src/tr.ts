// ── True Range (TR) ──────────────────────────────────────────────────────────
// TR = max(high - low, |high - prevClose|, |low - prevClose|).
// Matches TA-Lib TRANGE: the first bar has no previous close, so TR is undefined
// (NaN) there rather than high - low.

/**
 * Compute True Range over full OHLC arrays.
 * First bar is NaN (no previous close), matching TA-Lib's lookback of 1.
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @returns Array of TR values.
 */
export function tr(highs: number[], lows: number[], closes: number[]): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const ind = new TR();
  const result: number[] = new Array(len);
  for (let i = 0; i < len; i++) result[i] = ind.update(highs[i], lows[i], closes[i]);
  return result;
}

/**
 * Stateful True Range indicator — processes one OHLC bar at a time.
 */
export class TR {
  private prevClose: number | null = null;

  /** Feed the next bar and return the current TR (NaN on the first bar). */
  update(high: number, low: number, close: number): number {
    if (this.prevClose === null) {
      this.prevClose = close;
      return NaN;
    }
    const result = Math.max(high - low, Math.abs(high - this.prevClose), Math.abs(low - this.prevClose));
    this.prevClose = close;
    return result;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
  }
}