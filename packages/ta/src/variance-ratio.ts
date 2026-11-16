// ── Variance Ratio ───────────────────────────────────────────────────────────
// Lo–MacKinlay (1988) variance ratio on log returns, overlapping estimator.
// VR = Var(q-period returns) / (q · Var(1-period returns)). A random walk has
// VR ≈ 1; VR > 1 means the series is trending/persistent (positive autocorrela-
// tion — moves extend), VR < 1 means mean-reverting (negative autocorrelation).
// This is a direction-blind persistence dial: it tells you whether the recent
// path reverts or runs, not which way. `length` is the estimation window (number
// of returns); `q` is the forecast horizon (lags). Both batch and streaming forms
// produce identical values once the window is full.

/**
 * Overlapping variance ratio from a window of log returns.
 * @param returns - The estimation window of (q-able) log returns.
 * @param q - Horizon (lag) in periods. Default 10.
 * @returns VR, or NaN if the window is too short to hold >= 2 overlapping sums.
 */
export function vrFromReturns(returns: number[], q = 10): number {
  const n = returns.length;
  if (n < q + 2) return NaN;

  let mean1 = 0;
  for (const r of returns) mean1 += r;
  mean1 /= n;
  let ss1 = 0;
  for (const r of returns) { const d = r - mean1; ss1 += d * d; }
  const var1 = ss1 / (n - 1);
  if (!(var1 > 0)) return NaN;

  // Overlapping q-period sums via a sliding accumulator.
  const Nq = n - q + 1;
  const sums = new Array<number>(Nq);
  let s = 0;
  for (let j = 0; j < q; j++) s += returns[j];
  sums[0] = s;
  for (let j = 1; j < Nq; j++) { s += returns[j + q - 1] - returns[j - 1]; sums[j] = s; }

  let meanq = 0;
  for (const x of sums) meanq += x;
  meanq /= Nq;
  let ssq = 0;
  for (const x of sums) { const d = x - meanq; ssq += d * d; }
  const varq = ssq / (Nq - 1);

  return varq / (q * var1);
}

/**
 * Variance ratio over a full price array.
 * @param data - Price series (closes). Log returns are taken internally.
 * @param length - Estimation window (number of returns).
 * @param q - Horizon (lag). Default 10.
 * @returns Array aligned to `data`; NaN until `length` returns are available.
 */
export function varianceRatio(data: number[], length: number, q = 10): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (length < 3 || q < 1 || data.length < length + 2) return result;

  const ret: number[] = new Array(data.length).fill(NaN);
  for (let i = 1; i < data.length; i++) {
    if (data[i] > 0 && data[i - 1] > 0) ret[i] = Math.log(data[i] / data[i - 1]);
  }

  for (let i = length + 1; i < data.length; i++) {
    result[i] = vrFromReturns(ret.slice(i - length + 1, i + 1), q);
  }
  return result;
}

/**
 * Stateful variance ratio — processes one close at a time.
 */
export class VarianceRatio {
  private length: number;
  private q: number;
  private rets: number[];   // circular buffer of log returns
  private head = 0;         // next write slot
  private filled = 0;       // number of returns buffered (<= length)
  private prevClose: number | null = null;

  constructor(length: number, q = 10) {
    this.length = length;
    this.q = q;
    this.rets = new Array(length).fill(0);
  }

  /** Feed the next close and return the current variance ratio (NaN until the window is full). */
  update(close: number): number {
    if (this.prevClose !== null && this.prevClose > 0 && close > 0) {
      this.rets[this.head] = Math.log(close / this.prevClose);
      this.head = (this.head + 1) % this.length;
      if (this.filled < this.length) this.filled++;
    }
    this.prevClose = close;
    if (this.filled < this.length) return NaN;

    // Ordered chronological window of the last `length` returns.
    const start = (this.head - this.length + this.length) % this.length; // == 0 when full
    const win = new Array<number>(this.length);
    for (let j = 0; j < this.length; j++) win[j] = this.rets[(start + j) % this.length];
    return vrFromReturns(win, this.q);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
    this.head = 0;
    this.filled = 0;
    this.rets.fill(0);
  }
}
