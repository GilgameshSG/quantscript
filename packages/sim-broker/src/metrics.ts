// ── Performance Metrics Calculator ─────────────────────────────────────────────────

import type { Trade, EquitySnapshot, PerformanceMetrics, AggregatedRiskMetrics } from './types.ts';

/**
 * Covered days below which annualised ratios (Sharpe, Sortino, Calmar) are
 * reported as null instead of extrapolated. Annualising a few hours of returns
 * produced absurd public figures — Sharpe 10.5 / Calmar 1427 on a 500-bar 5m
 * window — so short runs report "n/a" until the span is meaningful. Same floor
 * as MIN_ANNUALISATION_DAYS in @quantscript/analytics and the platform's roi.ts;
 * keep the three in step.
 */
export const MIN_ANNUALISATION_DAYS = 7;

const SECONDS_PER_DAY = 86400;

/**
 * Compute comprehensive performance metrics from closed trades and equity history.
 * Pure function — no side effects.
 */
export function computeMetrics(
  closedTrades: Trade[],
  equityHistory: EquitySnapshot[],
  initialCapital: number,
): PerformanceMetrics {
  const totalTrades = closedTrades.length;

  // ── Cost totals (commission + swap are already netted into each trade's pnl) ──
  let totalCommission = 0;
  let totalSwap = 0;
  for (const t of closedTrades) {
    totalCommission += t.commission ?? 0;
    totalSwap += t.swap ?? 0;
  }

  // ── Realized drawdown (realized equity = initialCapital + cumulative closed PnL) ──
  let maxDrawdownClosed = 0;
  let maxDrawdownClosedPercent = 0;
  let peak = initialCapital;

  for (const snap of equityHistory) {
    const realizedEquity = initialCapital + snap.netProfit;
    if (realizedEquity > peak) peak = realizedEquity;
    const dd = peak - realizedEquity;
    if (dd > maxDrawdownClosed) maxDrawdownClosed = dd;
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    if (ddPct > maxDrawdownClosedPercent) maxDrawdownClosedPercent = ddPct;
  }

  // ── Max drawdown (mark-to-market equity = realized + unrealized PnL) ─────────
  // This is THE risk metric: an open basket sitting underwater shows up here
  // immediately, whereas the realized figure above stays flat until it closes.
  let maxDrawdownOpen = 0;
  let maxDrawdownOpenPercent = 0;
  let maxDrawdownDurationBars = 0;
  let floatingPeak = initialCapital;
  let barsUnderwater = 0;
  let first = true;

  // Worst open PnL: the most negative openProfit across all equity snapshots
  let worstOpenPnl = 0;
  // Minimum balance: lowest realized balance (initial capital + cumulative closed PnL)
  let minimumBalance = initialCapital;

  for (const snap of equityHistory) {
    const equity = snap.equity;
    if (first || equity >= floatingPeak) {
      // New (or initial) high-water mark: reset the underwater streak. Using >=
      // means a flat equity curve at the peak counts as zero-duration drawdown.
      floatingPeak = equity;
      barsUnderwater = 0;
      first = false;
    } else {
      barsUnderwater++;
      if (barsUnderwater > maxDrawdownDurationBars) maxDrawdownDurationBars = barsUnderwater;
    }
    const dd = floatingPeak - equity;
    if (dd > maxDrawdownOpen) maxDrawdownOpen = dd;
    const ddPct = floatingPeak > 0 ? (dd / floatingPeak) * 100 : 0;
    if (ddPct > maxDrawdownOpenPercent) maxDrawdownOpenPercent = ddPct;
    if (snap.openProfit < worstOpenPnl) worstOpenPnl = snap.openProfit;
    // Track minimum realized balance
    const realizedBalance = initialCapital + snap.netProfit;
    if (realizedBalance < minimumBalance) minimumBalance = realizedBalance;
  }

  // ── Covered span ─────────────────────────────────────────────────────────────
  // Annualised ratios extrapolate whatever window they are given into a full
  // year, so below MIN_ANNUALISATION_DAYS they are noise (and, on a short
  // window, wildly inflated). Drawdown, P&L and trade stats stay valid.
  const coveredSeconds = equityHistory.length >= 2
    ? equityHistory[equityHistory.length - 1].time - equityHistory[0].time
    : 0;
  const annualizable = coveredSeconds / SECONDS_PER_DAY >= MIN_ANNUALISATION_DAYS;

  // ── Sharpe / Sortino (computed from per-trade returns for accuracy) ────────────
  const sharpeRatio = annualizable ? computeSharpeRatio(closedTrades, initialCapital) : null;
  const sortinoRatio = annualizable ? computeSortinoRatio(closedTrades, initialCapital) : null;

  if (totalTrades === 0) {
    return {
      ...emptyMetrics(initialCapital),
      maxDrawdownClosed, maxDrawdownClosedPercent,
      maxDrawdownOpen, maxDrawdownOpenPercent,
      worstOpenPnl, minimumBalance, maxDrawdownDurationBars,
      sharpeRatio, sortinoRatio,
      calmarRatio: annualizable ? 0 : null,
      totalCommission, totalSwap,
    };
  }

  // ── Win / Loss breakdown ─────────────────────────────────────────────────────────
  const winningTrades = closedTrades.filter(t => t.pnl > 0);
  const losingTrades = closedTrades.filter(t => t.pnl <= 0);

  const winCount = winningTrades.length;
  const lossCount = losingTrades.length;

  const grossProfit = winningTrades.reduce((sum, t) => sum + t.pnl, 0);
  const grossLoss = Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0));

  const netProfit = grossProfit - grossLoss;
  const netProfitPercent = initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0;

  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0);

  const winRate = totalTrades > 0 ? (winCount / totalTrades) * 100 : 0;
  const percentProfitable = winRate;

  const avgWin = winCount > 0 ? grossProfit / winCount : 0;
  const avgLoss = lossCount > 0 ? grossLoss / lossCount : 0;

  const largestWin = winningTrades.length > 0
    ? winningTrades.reduce((max, t) => Math.max(max, t.pnl), -Infinity)
    : 0;
  const largestLoss = losingTrades.length > 0
    ? losingTrades.reduce((min, t) => Math.min(min, t.pnl), Infinity)
    : 0;

  const avgTrade = totalTrades > 0 ? netProfit / totalTrades : 0;
  const expectancy = avgTrade;

  // ── Risk ratios anchored on max drawdown ──────────────────────────────────────────
  // Calmar: annualized return / max DD % — consistent with daily/monthly Calmar.
  const n = equityHistory.length;
  const totalReturnPct = initialCapital > 0 ? (netProfit / initialCapital) * 100 : 0;
  let annualizedReturnPct = 0;
  if (n >= 2) {
    const totalSeconds = equityHistory[n - 1].time - equityHistory[0].time;
    const years = totalSeconds / (365.25 * 24 * 3600);
    if (years > 0) {
      annualizedReturnPct = totalReturnPct * (1 / years);
    }
  }
  const calmarRatio = !annualizable
    ? null
    : maxDrawdownOpenPercent > 0
      ? (annualizedReturnPct / 100) / (maxDrawdownOpenPercent / 100)
      : 0;
  // Recovery factor: simple dollar-based ratio (net profit / max open DD $).
  const recoveryFactor = maxDrawdownOpen > 0 ? netProfit / maxDrawdownOpen : 0;

  // ── Aggregated risk metrics (daily & monthly) ────────────────────────────────
  const daily = computeAggregatedRiskMetrics(equityHistory, 'daily', initialCapital);
  const monthly = computeAggregatedRiskMetrics(equityHistory, 'monthly', initialCapital);

  return {
    netProfit,
    netProfitPercent,
    grossProfit,
    grossLoss,
    profitFactor,
    totalTrades,
    winningTrades: winCount,
    losingTrades: lossCount,
    winRate,
    avgWin,
    avgLoss,
    largestWin,
    largestLoss,
    maxDrawdownClosed,
    maxDrawdownClosedPercent,
    maxDrawdownOpen,
    maxDrawdownOpenPercent,
    worstOpenPnl,
    minimumBalance,
    maxDrawdownDurationBars,
    calmarRatio,
    recoveryFactor,
    sortinoRatio,
    avgTrade,
    sharpeRatio,
    percentProfitable,
    expectancy,
    totalCommission,
    totalSwap,
    daily,
    monthly,
  };
}

/**
 * Compute simplified annualized Sharpe ratio from closed trade returns.
 */
function computeSharpeRatio(closedTrades: Trade[], initialCapital: number): number {
  if (closedTrades.length < 2) return 0;

  const sorted = [...closedTrades].sort((a, b) => (a.exitBar ?? 0) - (b.exitBar ?? 0));
  const returns: number[] = [];
  let runningEquity = initialCapital;

  for (const trade of sorted) {
    if (runningEquity > 0) {
      returns.push(trade.pnl / runningEquity);
    }
    runningEquity += trade.pnl;
  }

  if (returns.length < 2) return 0;

  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1);
  const stdev = Math.sqrt(variance);

  if (stdev === 0) return 0;
  return (mean / stdev) * Math.sqrt(252);
}

/**
 * Compute simplified annualized Sortino ratio from closed trade returns.
 * Like {@link computeSharpeRatio} but the dispersion term only counts losing
 * trades (downside deviation), so profitable upside volatility is not penalized.
 */
function computeSortinoRatio(closedTrades: Trade[], initialCapital: number): number {
  if (closedTrades.length < 2) return 0;

  const sorted = [...closedTrades].sort((a, b) => (a.exitBar ?? 0) - (b.exitBar ?? 0));
  const returns: number[] = [];
  let runningEquity = initialCapital;

  for (const trade of sorted) {
    if (runningEquity > 0) {
      returns.push(trade.pnl / runningEquity);
    }
    runningEquity += trade.pnl;
  }

  if (returns.length < 2) return 0;

  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const downside = returns.filter(r => r < 0);
  if (downside.length === 0) return 0;
  const downsideDev = Math.sqrt(downside.reduce((s, r) => s + r * r, 0) / downside.length);

  if (downsideDev === 0) return 0;
  return (mean / downsideDev) * Math.sqrt(252);
}

// ── Aggregated Risk Metrics (daily / monthly) ─────────────────────────────────────
// Collapses bar-level equity history into daily or monthly period-end snapshots,
// then computes Sharpe, Sortino, Calmar, Max DD, and volatility from the
// period-end returns series. These are directly comparable to the metrics
// reported by hedge funds and quant desks on monthly factsheets.

/**
 * Collapse bar-level equity snapshots into period-end (daily or monthly) values.
 * Keeps the last snapshot per calendar period (UTC).
 */
function collapseEquityCurve(
  equityHistory: EquitySnapshot[],
  period: 'daily' | 'monthly',
): EquitySnapshot[] {
  if (equityHistory.length === 0) return [];
  const collapsed = new Map<string, EquitySnapshot>();
  for (const snap of equityHistory) {
    const d = new Date(snap.time * 1000);
    const key = period === 'daily'
      ? d.toISOString().slice(0, 10)   // "2024-01-15"
      : d.toISOString().slice(0, 7);   // "2024-01"
    collapsed.set(key, snap);           // last snap per period wins (iteration is chronological)
  }
  return [...collapsed.values()];
}

/**
 * Compute risk metrics from a period-aggregated equity curve.
 * The curve is anchored at initialCapital before the first period so the first
 * period's P&L and drawdown are included. Returns null if there are fewer than
 * 3 period-end points.
 */
function computeAggregatedRiskMetrics(
  equityHistory: EquitySnapshot[],
  period: 'daily' | 'monthly',
  initialCapital: number,
): AggregatedRiskMetrics | null {
  // A period-aggregated ratio is still an annualised figure: require the same
  // covered-span floor before reporting one.
  const coveredSeconds = equityHistory.length >= 2
    ? equityHistory[equityHistory.length - 1].time - equityHistory[0].time
    : 0;
  if (coveredSeconds / SECONDS_PER_DAY < MIN_ANNUALISATION_DAYS) return null;

  const collapsed = collapseEquityCurve(equityHistory, period);
  if (collapsed.length < 3) return null;

  const periodsPerYear = period === 'daily' ? 365 : 12;
  const n = collapsed.length;

  // ── Returns series ───────────────────────────────────────────────────────────
  // The first period's return is measured from initialCapital to the first
  // period-end — starting at collapsed[0] would drop Month 1 entirely.
  const returns: number[] = [];
  let prevEquity = initialCapital;
  for (let i = 0; i < n; i++) {
    const equity = collapsed[i].equity;
    returns.push(prevEquity !== 0 ? (equity - prevEquity) / Math.abs(prevEquity) : 0);
    prevEquity = equity;
  }
  if (returns.length < 2) return null;

  // ── Basic statistics ─────────────────────────────────────────────────────────
  const meanReturn = returns.reduce((s, r) => s + r, 0) / returns.length;
  const variance = returns.reduce((s, r) => s + (r - meanReturn) ** 2, 0) / (returns.length - 1);
  const stdReturn = Math.sqrt(variance);
  const downsideReturns = returns.filter(r => r < 0);
  const downsideDev = downsideReturns.length > 0
    ? Math.sqrt(downsideReturns.reduce((s, r) => s + r * r, 0) / downsideReturns.length)
    : 0;

  // ── Max drawdown ─────────────────────────────────────────────────────────────
  // Peak starts at initialCapital (virtual period 0), so a first-period decline
  // is a real drawdown from the starting equity.
  let peak = initialCapital;
  let maxDD = 0;
  let maxDDPct = 0;
  let maxDDDuration = 0;
  let peakIdx = 0;

  for (let i = 0; i < n; i++) {
    const eq = collapsed[i].equity;
    const periodIdx = i + 1;
    if (eq > peak) {
      peak = eq;
      const duration = periodIdx - peakIdx;
      if (duration > maxDDDuration) maxDDDuration = duration;
      peakIdx = periodIdx;
    }
    const dd = peak - eq;
    if (dd > maxDD) maxDD = dd;
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    if (ddPct > maxDDPct) maxDDPct = ddPct;
  }
  // Check trailing drawdown duration
  const trailingDuration = n - peakIdx;
  if (trailingDuration > maxDDDuration) maxDDDuration = trailingDuration;

  // ── Annualized metrics ───────────────────────────────────────────────────────
  const volatility = stdReturn * Math.sqrt(periodsPerYear);
  const sharpeRatio = stdReturn > 0
    ? (meanReturn / stdReturn) * Math.sqrt(periodsPerYear)
    : 0;
  const sortinoRatio = downsideDev > 0
    ? (meanReturn / downsideDev) * Math.sqrt(periodsPerYear)
    : 0;

  // ── Total return & Calmar ────────────────────────────────────────────────────
  const totalReturn = initialCapital > 0
    ? (collapsed[n - 1].equity - initialCapital) / initialCapital
    : 0;
  // Annualized return: totalReturn × (periodsPerYear / n)
  const annualizedReturn = totalReturn * (periodsPerYear / n);
  const calmarRatio = maxDDPct > 0 ? annualizedReturn / (maxDDPct / 100) : 0;

  return {
    sharpeRatio,
    sortinoRatio,
    calmarRatio,
    maxDrawdown: maxDD,
    maxDrawdownPercent: maxDDPct,
    maxDrawdownDurationPeriods: maxDDDuration,
    volatility,
    totalReturn,
    periodsCount: n,
  };
}

function emptyMetrics(initialCapital: number): PerformanceMetrics {
  return {
    netProfit: 0,
    netProfitPercent: 0,
    grossProfit: 0,
    grossLoss: 0,
    profitFactor: 0,
    totalTrades: 0,
    winningTrades: 0,
    losingTrades: 0,
    winRate: 0,
    avgWin: 0,
    avgLoss: 0,
    largestWin: 0,
    largestLoss: 0,
    maxDrawdownClosed: 0,
    maxDrawdownClosedPercent: 0,
    maxDrawdownOpen: 0,
    maxDrawdownOpenPercent: 0,
    worstOpenPnl: 0,
    minimumBalance: initialCapital,
    maxDrawdownDurationBars: 0,
    calmarRatio: 0,
    recoveryFactor: 0,
    sortinoRatio: 0,
    avgTrade: 0,
    sharpeRatio: 0,
    percentProfitable: 0,
    expectancy: 0,
    totalCommission: 0,
    totalSwap: 0,
    daily: null,
    monthly: null,
  };
}
