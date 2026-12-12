// ── QuantScript — Risk Metrics ─────────────────────────────────────────────────
// Computes risk-adjusted performance metrics from an equity curve.

import type { EquityCurvePoint, RiskMetrics } from './types.ts';
import { parseTimeframeToSeconds } from '@quantscript/data';

/**
 * Covered days below which annualised figures (volatility, Sharpe, Sortino,
 * Calmar) are reported as null instead of extrapolated. Annualising a few
 * hours of equity noise produced absurd public numbers (Sharpe -51, Calmar
 * -1148 on 7 hourly bars). Same convention as the platform's roi.ts
 * MIN_ANNUALISATION_DAYS — keep the two in step.
 */
export const MIN_ANNUALISATION_DAYS = 7;

const SECONDS_PER_DAY = 86400;

/**
 * Compute risk-adjusted performance metrics from a reconstructed equity curve.
 *
 * @param equityCurve Bar-by-bar equity curve points.
 * @param initialCapital Starting capital.
 * @param timeframe Strategy bar timeframe string (e.g. "1m", "1h", "1D"). Used to
 *   derive the annualisation rate, but only as a fallback — see
 *   `observedBarsPerYear`.
 * @param intraBarMaxDrawdown Pre-computed intra-bar max drawdown (optional).
 * @param observedBarsPerYear Annualisation rate measured from the series itself,
 *   for callers whose points are not one per bar. Pass the result of
 *   {@link measureBarsPerYear}. When null/omitted the rate is derived from
 *   `timeframe`, which is correct only when the curve really is sampled at that
 *   timeframe.
 * @returns Risk metrics, or null if insufficient data. Annualised fields
 *   (volatility, Sharpe, Sortino, Calmar) are null until the curve's covered
 *   span reaches MIN_ANNUALISATION_DAYS; drawdown and total return are always
 *   reported.
 */
export function computeRiskMetrics(
  equityCurve: EquityCurvePoint[],
  initialCapital: number,
  timeframe: string,
  intraBarMaxDrawdown?: number,
  observedBarsPerYear?: number | null,
): RiskMetrics | null {
  if (equityCurve.length < 2) return null;

  const barsPerYear = observedBarsPerYear ?? computeBarsPerYear(timeframe);
  const n = equityCurve.length;

  // ── Returns series ──────────────────────────────────────────────────────────
  const returns: number[] = [];
  for (let i = 1; i < n; i++) {
    const prev = equityCurve[i - 1].equity;
    if (prev !== 0) {
      returns.push((equityCurve[i].equity - prev) / Math.abs(prev));
    } else {
      returns.push(0);
    }
  }

  if (returns.length === 0) return null;

  // ── Basic statistics ────────────────────────────────────────────────────────
  const meanReturn = mean(returns);
  const stdReturn = stdev(returns);
  const downsideReturns = returns.filter(r => r < 0);
  const downsideDev = downsideReturns.length > 0
    ? Math.sqrt(mean(downsideReturns.map(r => r * r)))
    : 0;

  // ── Max drawdown (close-to-close) ───────────────────────────────────────────
  let peak = equityCurve[0].equity;
  let maxDD = 0;
  let maxDDPct = 0;
  for (const pt of equityCurve) {
    if (pt.equity > peak) peak = pt.equity;
    const dd = peak - pt.equity;
    if (dd > maxDD) maxDD = dd;
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    if (ddPct > maxDDPct) maxDDPct = ddPct;
  }

  // ── Max drawdown duration ───────────────────────────────────────────────────
  const maxDDDuration = computeMaxDrawdownDuration(equityCurve);

  // ── Covered span ────────────────────────────────────────────────────────────
  const totalSeconds = equityCurve[n - 1].time - equityCurve[0].time;
  const years = totalSeconds / SECONDS_PER_YEAR;
  const annualizable = totalSeconds / SECONDS_PER_DAY >= MIN_ANNUALISATION_DAYS;

  // ── Annualized metrics (null until the span covers MIN_ANNUALISATION_DAYS) ──
  const volatility = annualizable ? stdReturn * Math.sqrt(barsPerYear) : null;
  const sharpeRatio = !annualizable ? null : stdReturn > 0
    ? (meanReturn / stdReturn) * Math.sqrt(barsPerYear)
    : 0;
  const sortinoRatio = !annualizable ? null : downsideDev > 0
    ? (meanReturn / downsideDev) * Math.sqrt(barsPerYear)
    : 0;

  // ── Total return & CAGR ─────────────────────────────────────────────────────
  const finalEquity = equityCurve[n - 1].equity;
  const totalReturn = initialCapital > 0
    ? (finalEquity - initialCapital) / initialCapital
    : 0;

  // CAGR: only meaningful if period >= 1 year
  const cagr = years >= 1 && initialCapital > 0 && finalEquity > 0
    ? Math.pow(finalEquity / initialCapital, 1 / years) - 1
    : null;

  // ── Calmar ratio ────────────────────────────────────────────────────────────
  // annualizedReturn is a ratio (e.g. 0.50 = 50%), maxDDPct is a percentage
  // (e.g. 5 = 5%). Convert both to the same basis so the result is dimensionless.
  const annualizedReturn = totalReturn * (barsPerYear / n);
  const calmarRatio = !annualizable ? null : maxDDPct > 0 ? annualizedReturn / (maxDDPct / 100) : 0;

  return {
    maxDrawdown: maxDD,
    intraBarMaxDrawdown: intraBarMaxDrawdown ?? maxDD,
    maxDrawdownPct: maxDDPct,
    maxDrawdownDurationBars: maxDDDuration,
    volatility,
    sharpeRatio,
    sortinoRatio,
    calmarRatio,
    totalReturn,
    cagr,
    barsCount: n,
    barsPerYear,
  };
}

/**
 * Compute the maximum drawdown duration in bars.
 * Duration = longest stretch from an equity peak to the next new peak.
 */
function computeMaxDrawdownDuration(equityCurve: EquityCurvePoint[]): number {
  let maxDuration = 0;
  let peakIdx = 0;

  for (let i = 1; i < equityCurve.length; i++) {
    if (equityCurve[i].equity >= equityCurve[peakIdx].equity) {
      const duration = i - peakIdx;
      if (duration > maxDuration) maxDuration = duration;
      peakIdx = i;
    }
  }

  // Check if we're still in a drawdown at the end
  const trailingDuration = equityCurve.length - 1 - peakIdx;
  if (trailingDuration > maxDuration) maxDuration = trailingDuration;

  return maxDuration;
}

/** Calendar seconds in a year, the basis every annualisation here uses. */
const SECONDS_PER_YEAR = 365.25 * 24 * 3600;

/**
 * Compute the number of bars per year for a given timeframe.
 * Used for annualizing returns and volatility.
 */
export function computeBarsPerYear(timeframe: string): number {
  const secondsPerBar = parseTimeframeToSeconds(timeframe);
  if (secondsPerBar <= 0) return 365; // fallback to daily

  return Math.round(SECONDS_PER_YEAR / secondsPerBar);
}

/**
 * Annualisation rate measured from the series itself: how many return increments
 * it actually produces per calendar year.
 *
 * `computeBarsPerYear` answers "how many bars of this timeframe fit in a year",
 * which is the right question only when the curve has one point per bar. An
 * equity curve sampled on a throttle is not that. The strategy-do writes an
 * equity snapshot on the first bar-processing pass at least an hour after the
 * previous one, so the cadence is `max(1 hour, one bar)` rounded up to the next
 * bar boundary — and it therefore differs per timeframe. Measured across 201
 * live deployments: 65 min on 5m, 75 min on 15m, 120 min on 1h (the hourly pass
 * lands just under the threshold because the previous snapshot was stamped at
 * write time inside that pass, so it snapshots every *other* bar) and 240 min on
 * 4h. Passing "1h" for all of them annualised a 4h deployment's 2,192
 * observations as 8,766, overstating its volatility and Sharpe by 2.0x and its
 * Calmar by 4.0x.
 *
 * The rate is measured over the series' own span rather than from its modal gap
 * because increments per calendar year is the quantity variance scales with:
 * annual variance = per-observation variance x observations per year. A gap
 * spanning a market closure or a pause is one observation carrying that whole
 * move, so counting observations against elapsed calendar time is what keeps the
 * two sides consistent. A median-gap rate would assume the series trades through
 * closures and overstate the count — measured on the 15m index deployments, 7,013
 * against a true 4,100.
 *
 * Returns null when the rate is not measurable (fewer than two points, or a
 * non-positive span), so the caller falls back to the timeframe-derived rate
 * rather than dividing by zero. The estimate is only as good as the span: a
 * series shorter than a few weeks has not yet sampled a full closure cycle, so
 * its rate — and therefore its annualised metrics — runs high. That is a
 * property of having little history, not of this estimator, and every annualised
 * metric on such a series is unreliable whatever rate it uses.
 */
export function measureBarsPerYear(equityCurve: EquityCurvePoint[]): number | null {
  if (equityCurve.length < 2) return null;

  const spanSeconds =
    equityCurve[equityCurve.length - 1].time - equityCurve[0].time;
  if (!(spanSeconds > 0)) return null;

  const increments = equityCurve.length - 1;
  return Math.round(increments / (spanSeconds / SECONDS_PER_YEAR));
}

// ── Statistical helpers ────────────────────────────────────────────────────────

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}
