// ── Parabolic SAR ────────────────────────────────────────────────────────────
// SAR tracks an accelerating stop-and-reverse relative to price action.
// Matches TA-Lib SAR: initial direction comes from the bar-1 directional move,
// and the SAR is clamped so it never crosses the prior two bars' extremes
// (never above the last two lows in a long trend, never below the last two highs
// in a short trend). The first value lands at bar 1 (bar 0 is NaN).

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
  const ind = new SAR(start, increment, maxAF);
  const result: number[] = new Array(len);
  for (let i = 0; i < len; i++) result[i] = ind.update(highs[i], lows[i]);
  return result;
}

/**
 * Stateful Parabolic SAR indicator — processes one OHLC bar at a time.
 */
export class SAR {
  private acc: number;
  private increment: number;
  private maxAF: number;
  private n = -1;
  private bar0High = 0;
  private bar0Low = 0;
  private isLong = true;
  private sarVal = 0;
  private ep = 0;
  private af: number;
  private prevHigh = 0;
  private prevLow = 0;

  constructor(start = 0.02, increment = 0.02, maxAF = 0.2) {
    this.acc = Math.min(start, maxAF);
    this.increment = increment;
    this.maxAF = maxAF;
    this.af = this.acc;
  }

  /** Feed the next bar and return the current SAR (or NaN on the first bar). */
  update(high: number, low: number): number {
    this.n++;
    if (this.n === 0) {
      this.bar0High = high;
      this.bar0Low = low;
      return NaN;
    }
    if (this.n === 1) {
      // Initial direction from the bar-1 directional move (TA-Lib uses -DM sign).
      const diffM = this.bar0Low - low;
      const diffP = high - this.bar0High;
      const minusDM = (diffM > diffP && diffM > 0) ? diffM : 0;
      this.isLong = minusDM > 0 ? false : true;
      this.sarVal = this.isLong ? this.bar0Low : this.bar0High;
      this.ep = this.isLong ? high : low;
      this.af = this.acc;
      this.prevHigh = high;
      this.prevLow = low;
    }
    const out = this.step(high, low);
    this.prevHigh = high;
    this.prevLow = low;
    return out;
  }

  private step(newHigh: number, newLow: number): number {
    const prevHigh = this.prevHigh;
    const prevLow = this.prevLow;
    let out: number;
    if (this.isLong) {
      if (newLow <= this.sarVal) {
        // Reverse to short.
        this.isLong = false;
        this.sarVal = this.ep;
        if (this.sarVal < prevHigh) this.sarVal = prevHigh;
        if (this.sarVal < newHigh) this.sarVal = newHigh;
        out = this.sarVal;
        this.af = this.acc;
        this.ep = newLow;
        this.sarVal = this.sarVal + this.af * (this.ep - this.sarVal);
        if (this.sarVal < prevHigh) this.sarVal = prevHigh;
        if (this.sarVal < newHigh) this.sarVal = newHigh;
      } else {
        out = this.sarVal;
        if (newHigh > this.ep) {
          this.ep = newHigh;
          this.af = Math.min(this.af + this.increment, this.maxAF);
        }
        this.sarVal = this.sarVal + this.af * (this.ep - this.sarVal);
        if (this.sarVal > prevLow) this.sarVal = prevLow;
        if (this.sarVal > newLow) this.sarVal = newLow;
      }
    } else {
      if (newHigh >= this.sarVal) {
        // Reverse to long.
        this.isLong = true;
        this.sarVal = this.ep;
        if (this.sarVal > prevLow) this.sarVal = prevLow;
        if (this.sarVal > newLow) this.sarVal = newLow;
        out = this.sarVal;
        this.af = this.acc;
        this.ep = newHigh;
        this.sarVal = this.sarVal + this.af * (this.ep - this.sarVal);
        if (this.sarVal > prevLow) this.sarVal = prevLow;
        if (this.sarVal > newLow) this.sarVal = newLow;
      } else {
        out = this.sarVal;
        if (newLow < this.ep) {
          this.ep = newLow;
          this.af = Math.min(this.af + this.increment, this.maxAF);
        }
        this.sarVal = this.sarVal + this.af * (this.ep - this.sarVal);
        if (this.sarVal < prevHigh) this.sarVal = prevHigh;
        if (this.sarVal < newHigh) this.sarVal = newHigh;
      }
    }
    return out;
  }

  /** Reset the indicator state. */
  reset(): void {
    this.n = -1;
    this.bar0High = 0;
    this.bar0Low = 0;
    this.isLong = true;
    this.sarVal = 0;
    this.ep = 0;
    this.af = this.acc;
    this.prevHigh = 0;
    this.prevLow = 0;
  }
}