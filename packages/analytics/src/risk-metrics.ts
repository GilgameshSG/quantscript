// ── QuantScript — Risk Metrics ─────────────────────────────────────────────────
// Computes risk-adjusted performance metrics from an equity curve.

import type { EquityCurvePoint, RiskMetrics } from './types.ts';
import { parseTimeframeToSeconds } from '@quantscript/data';

/**
 * Compute risk-adjusted performance metrics from a reconstructed equity curve.
 *
 * @param equityCurve Bar-by-bar equity curve points.
 * @param initialCapital Starting capital.
 * @param timeframe Strategy bar timeframe string (e.g. "1m", "1h", "1D").
 * @param intraBarMaxDrawdown Pre-computed intra-bar max drawdown (optional).
 * @returns Risk metrics, or null if insufficient data.
 */
export function computeRiskMetrics(
  equityCurve: EquityCurvePoint[],
  initialCapital: number,
  timeframe: string,
  intraBarMaxDrawdown?: number,
): RiskMetrics | null {
  if (equityCurve.length < 2) return null;

  const barsPerYear = computeBarsPerYear(timeframe);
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

  // ── Annualized metrics ──────────────────────────────────────────────────────
  const volatility = stdReturn * Math.sqrt(barsPerYear);
  const sharpeRatio = stdReturn > 0
    ? (meanReturn / stdReturn) * Math.sqrt(barsPerYear)
    : 0;
  const sortinoRatio = downsideDev > 0
    ? (meanReturn / downsideDev) * Math.sqrt(barsPerYear)
    : 0;

  // ── Total return & CAGR ─────────────────────────────────────────────────────
  const finalEquity = equityCurve[n - 1].equity;
  const totalReturn = initialCapital > 0
    ? (finalEquity - initialCapital) / initialCapital
    : 0;

  // CAGR: only meaningful if period >= 1 year
  const totalSeconds = equityCurve[n - 1].time - equityCurve[0].time;
  const years = totalSeconds / (365.25 * 24 * 3600);
  const cagr = years >= 1 && initialCapital > 0 && finalEquity > 0
    ? Math.pow(finalEquity / initialCapital, 1 / years) - 1
    : null;

  // ── Calmar ratio ────────────────────────────────────────────────────────────
  // annualizedReturn is a ratio (e.g. 0.50 = 50%), maxDDPct is a percentage
  // (e.g. 5 = 5%). Convert both to the same basis so the result is dimensionless.
  const annualizedReturn = totalReturn * (barsPerYear / n);
  const calmarRatio = maxDDPct > 0 ? annualizedReturn / (maxDDPct / 100) : 0;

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

/**
 * Compute the number of bars per year for a given timeframe.
 * Used for annualizing returns and volatility.
 */
export function computeBarsPerYear(timeframe: string): number {
  const secondsPerBar = parseTimeframeToSeconds(timeframe);
  if (secondsPerBar <= 0) return 365; // fallback to daily

  const secondsPerYear = 365.25 * 24 * 3600;
  return Math.round(secondsPerYear / secondsPerBar);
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
