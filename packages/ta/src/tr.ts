// ── True Range (TR) ──────────────────────────────────────────────────────────
// TR = max(high - low, |high - prevClose|, |low - prevClose|).

/**
 * Compute True Range over full OHLC arrays.
 * First bar TR = high - low (no previous close).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param closes - Close price series.
 * @returns Array of TR values.
 */
export function tr(highs: number[], lows: number[], closes: number[]): number[] {
  const len = Math.min(highs.length, lows.length, closes.length);
  const result: number[] = new Array(len);
  if (len === 0) return result;

  result[0] = highs[0] - lows[0];
  for (let i = 1; i < len; i++) {
    const hl = highs[i] - lows[i];
    const hc = Math.abs(highs[i] - closes[i - 1]);
    const lc = Math.abs(lows[i] - closes[i - 1]);
    result[i] = Math.max(hl, hc, lc);
  }

  return result;
}

/**
 * Stateful True Range indicator — processes one OHLC bar at a time.
 */
export class TR {
  private prevClose: number | null = null;

  /** Feed the next bar and return the current TR. */
  update(high: number, low: number, close: number): number {
    const hl = high - low;
    if (this.prevClose === null) {
      this.prevClose = close;
      return hl;
    }
    const result = Math.max(hl, Math.abs(high - this.prevClose), Math.abs(low - this.prevClose));
    this.prevClose = close;
    return result;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
  }
}
