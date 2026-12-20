// ── Parabolic SAR ────────────────────────────────────────────────────────────
// SAR tracks an accelerating stop-and-reverse relative to price action.

/**
 * Compute Parabolic SAR over full OHLC arrays.
 * Returns NaN for the first bar (need at least 2 bars).
 *
 * @param highs - High price series.
 * @param lows - Low price series.
 * @param start - Acceleration factor start (default 0.02).
 * @param increment - AF increment per extreme point (default 0.02).
 * @param maxAF - Maximum acceleration factor (default 0.2).
 * @returns Array of SAR values.
 */
export function sar(
  highs: number[], lows: number[],
  start = 0.02, increment = 0.02, maxAF = 0.2,
): number[] {
  const len = Math.min(highs.length, lows.length);
  const result: number[] = new Array(len).fill(NaN);
  if (len < 2) return result;

  let isLong = highs[1] >= highs[0];
  let sarVal = isLong ? lows[0] : highs[0];
  let ep = isLong ? highs[0] : lows[0];
  let af = start;

  for (let i = 1; i < len; i++) {
    const newSar = sarVal + af * (ep - sarVal);

    if (isLong) {
      if (lows[i] < newSar) {
        isLong = false;
        sarVal = ep;
        ep = lows[i];
        af = start;
      } else {
        sarVal = newSar;
        if (highs[i] > ep) {
          ep = highs[i];
          af = Math.min(af + increment, maxAF);
        }
      }
    } else {
      if (highs[i] > newSar) {
        isLong = true;
        sarVal = ep;
        ep = highs[i];
        af = start;
      } else {
        sarVal = newSar;
        if (lows[i] < ep) {
          ep = lows[i];
          af = Math.min(af + increment, maxAF);
        }
      }
    }
    result[i] = sarVal;
  }

  return result;
}

/**
 * Stateful Parabolic SAR indicator — processes one OHLC bar at a time.
 */
export class SAR {
  private start: number;
  private increment: number;
  private maxAF: number;
  private isLong = true;
  private sarVal = 0;
  private ep = 0;
  private af: number;
  private count = 0;
  private prevHigh = 0;
  private prevLow = 0;

  constructor(start = 0.02, increment = 0.02, maxAF = 0.2) {
    this.start = start;
    this.increment = increment;
    this.maxAF = maxAF;
    this.af = start;
  }

  /** Feed the next bar and return the current SAR (or NaN if not yet ready). */
  update(high: number, low: number): number {
    this.count++;

    if (this.count === 1) {
      this.prevHigh = high;
      this.prevLow = low;
      this.sarVal = low;
      this.ep = high;
      this.isLong = true;
      this.af = this.start;
      return NaN;
    }

    if (this.count === 2) {
      this.isLong = high >= this.prevHigh;
      this.sarVal = this.isLong ? this.prevLow : this.prevHigh;
      this.ep = this.isLong ? this.prevHigh : this.prevLow;
      this.af = this.start;
    }

    const newSar = this.sarVal + this.af * (this.ep - this.sarVal);

    if (this.isLong) {
      if (low < newSar) {
        this.isLong = false;
        this.sarVal = this.ep;
        this.ep = low;
        this.af = this.start;
      } else {
        this.sarVal = newSar;
        if (high > this.ep) {
          this.ep = high;
          this.af = Math.min(this.af + this.increment, this.maxAF);
        }
      }
    } else {
      if (high > newSar) {
        this.isLong = true;
        this.sarVal = this.ep;
        this.ep = high;
        this.af = this.start;
      } else {
        this.sarVal = newSar;
        if (low < this.ep) {
          this.ep = low;
          this.af = Math.min(this.af + this.increment, this.maxAF);
        }
      }
    }

    return this.sarVal;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.count = 0;
    this.sarVal = 0;
    this.ep = 0;
    this.af = this.start;
    this.isLong = true;
    this.prevHigh = 0;
    this.prevLow = 0;
  }
}
