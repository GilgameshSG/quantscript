// ── QuantScript — Backtest Report Builder ────────────────────────────────────────
// Pure function that formats a TradingResult into a structured backtest report.
// Shared by the CLI interpreter (@quantscript/lang) and standalone .mjs backtests.
//
// The report has two representations in one return value:
//   - `lines`:  human-readable text (printed to console)
//   - structured sections (metrics, risk, account, activity) for machine consumers
//
// This module is pure computation — no I/O, no journal dependency.

import type { TradingResult, PerformanceMetrics, ActivityStats, AggregatedRiskMetrics } from './types.ts';
import {
  ANNUALISATION_FOOTNOTE,
  formatAnnualised,
  type AnnualisationStatus,
} from '@quantscript/analytics';

// ── Public Types ─────────────────────────────────────────────────────────────────

/** Optional metadata for the report header. */
export interface ReportContext {
  /** Symbol traded (e.g. "BTCUSD"). */
  symbol?: string;
  /** Timeframe (e.g. "1m", "15m", "1h"). */
  timeframe?: string;
  /** Total bar count in the run. */
  barCount?: number;
  /** Start date (ISO string or unix-seconds). */
  startDate?: string | number | null;
  /** End date (ISO string or unix-seconds). */
  endDate?: string | number | null;
  /** Script name (from mode() declaration or STRATEGY_NAME). */
  scriptName?: string;
  /** Run mode (e.g. "backtest", "strategy"). */
  mode?: string;
  /** Chart model summary line override (e.g. "305280 bars, 3 plots"). */
  chartSummary?: string;
  /** Script input() definitions as label=value strings. */
  inputs?: string[];
}

/** One position still open at the end of data. */
export interface OpenPositionRow {
  ticket: number;
  entryId: string;
  symbol?: string;
  direction: 'buy' | 'sell';
  qty: number;
  entryPrice: number;
  markPrice: number;
  /** Price-only floating P&L at the exit-side mark. */
  openPnl: number;
  /** Accrued swap (already in equity). */
  swap: number;
  /** Entry commission already paid (already in equity). */
  commission: number;
  entryTime?: number;
}

/** Open-position summary reported separately from closed-trade metrics. */
export interface OpenSection {
  openPnl: number;
  openSwap: number;
  openCommission: number;
  openPositionCount: number;
  openPositionSize: number;
  positions: OpenPositionRow[];
}

/** Structured backtest report — rendered to console (text lines) and as run.summary (JSON). */
export interface BacktestReport {
  /** Human-readable report lines (printed to console). */
  lines: string[];
  /** Full performance metrics (null when the run produced no trading). */
  metrics: PerformanceMetrics | null;
  /** Risk section, derived from metrics (null when no trading). */
  risk: Record<string, number | null> | null;
  /** Account section: initial capital / final equity (null when no trading). */
  account: { initialCapital: number; finalEquity: number } | null;
  /** Open-position section at end of data. */
  open: OpenSection | null;
  /** Activity section: order/fill/volume aggregation. */
  activity: ActivityStats | null;
  /** Resolved script inputs as label=value strings. */
  inputLabels: string[];
}

// ── Helpers ──────────────────────────────────────────────────────────────────────

function fmtDate(t: string | number | null | undefined): string {
  if (t == null) return '?';
  const ms = typeof t === 'number' && t < 1e12 ? t * 1000 : typeof t === 'number' ? t : new Date(t).getTime();
  return new Date(ms).toISOString().slice(0, 10);
}

function padR(s: string, width: number): string {
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function padL(s: string, width: number): string {
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}

function fmtAnnual(
  v: number | null | undefined,
  decimals: number,
  status: AnnualisationStatus,
): string {
  return formatAnnualised(v != null ? v.toFixed(decimals) : null, status);
}

// ── Main ─────────────────────────────────────────────────────────────────────────

/**
 * Build a structured backtest report from simulation results.
 *
 * Pure function — no side effects. The caller prints `lines` to the console;
 * structured metrics are emitted separately as `run.summary` in the JSONL.
 *
 * @param result  Output of `simBroker.finalize()` (or `simEngine.finalize()`).
 * @param ctx     Optional metadata for the report header.
 * @returns       Structured report with text lines + machine-readable sections.
 */
export function buildReport(result: TradingResult, ctx: ReportContext = {}): BacktestReport {
  const { metrics, initialCapital, finalEquity, activity } = result;
  const separator = '━'.repeat(48);
  const lines: string[] = [];
  const timeByBar = new Map(result.equityCurve.map(({ barIndex, time }) => [barIndex, time]));
  const openPositions: OpenPositionRow[] = (result.openTrades ?? []).map(trade => ({
    ticket: trade.ticket,
    entryId: trade.entryId,
    symbol: trade.symbol,
    direction: trade.direction,
    qty: trade.qty,
    entryPrice: trade.entryPrice,
    markPrice: trade.markPrice ?? trade.entryPrice,
    openPnl: trade.openPnl ?? 0,
    swap: trade.swap ?? 0,
    commission: trade.commission ?? 0,
    entryTime: timeByBar.get(trade.entryBar),
  }));
  const open: OpenSection = {
    openPnl: result.openPnl ?? 0,
    openSwap: result.openSwap ?? 0,
    openCommission: result.openCommission ?? 0,
    openPositionCount: result.openPositionCount ?? openPositions.length,
    openPositionSize: result.finalPositionSize ?? 0,
    positions: openPositions,
  };

  // ── Chart model summary ─────────────────────────────────────────────────────
  lines.push('');
  lines.push(separator);
  lines.push(`Chart model: ${ctx.chartSummary ?? (ctx.barCount != null ? `${ctx.barCount} bars` : '?')}`);

  // ── Run manifest ────────────────────────────────────────────────────────────
  lines.push(`━━━ Run ${'━'.repeat(42)}`);
  if (ctx.scriptName) lines.push(`Script: ${ctx.scriptName}`);
  const modeParts: string[] = [];
  if (ctx.mode) modeParts.push(`mode=${ctx.mode}`);
  if (ctx.symbol) modeParts.push(`symbol=${ctx.symbol}`);
  if (ctx.timeframe) modeParts.push(`tf=${ctx.timeframe}`);
  if (modeParts.length > 0) lines.push(modeParts.join(' | '));
  if (ctx.startDate != null && ctx.endDate != null) {
    lines.push(`Period: ${fmtDate(ctx.startDate)} → ${fmtDate(ctx.endDate)}${ctx.barCount != null ? ` (${ctx.barCount} bars)` : ''}`);
  }

  // ── Backtest Results ────────────────────────────────────────────────────────
  const m = metrics;
  lines.push(`━━━ Backtest Results ${'━'.repeat(28)}`);
  lines.push(`Net Profit: ${m.netProfit.toFixed(2)} (${m.netProfitPercent.toFixed(2)}%)`);
  lines.push(`Gross Profit: ${m.grossProfit.toFixed(2)}`);
  lines.push(`Gross Loss: ${m.grossLoss.toFixed(2)}`);
  lines.push(`Profit Factor: ${m.profitFactor.toFixed(2)}`);
  lines.push(`Total Trades: ${m.totalTrades}`);
  lines.push(`Winning Trades: ${m.winningTrades}`);
  lines.push(`Losing Trades: ${m.losingTrades}`);
  lines.push(`Win Rate: ${m.winRate.toFixed(1)}%`);
  lines.push(`Avg Win: ${m.avgWin.toFixed(2)}`);
  lines.push(`Avg Loss: ${m.avgLoss.toFixed(2)}`);
  lines.push(`Largest Win: ${m.largestWin.toFixed(2)}`);
  lines.push(`Largest Loss: ${m.largestLoss.toFixed(2)}`);
  lines.push(`Expectancy: ${m.expectancy.toFixed(2)}`);

  // ── Risk Metrics ────────────────────────────────────────────────────────────
  // The mark-to-market max drawdown (realized + unrealized) is the true risk
  // measure; the realized-only figure only moves when positions close, so an
  // open basket sitting underwater is invisible to it.
  const risk: Record<string, number | null> = {
    maxDrawdownOpen: m.maxDrawdownOpen,
    maxDrawdownOpenPercent: m.maxDrawdownOpenPercent,
    maxDrawdownClosed: m.maxDrawdownClosed,
    maxDrawdownClosedPercent: m.maxDrawdownClosedPercent,
    maxDrawdownDurationBars: m.maxDrawdownDurationBars,
    sharpeRatio: m.sharpeRatio,
    sortinoRatio: m.sortinoRatio,
    calmarRatio: m.calmarRatio,
    recoveryFactor: m.recoveryFactor,
  };
  lines.push(`━━━ Risk Metrics ${'━'.repeat(32)}`);
  lines.push(`Max Drawdown (open): ${m.maxDrawdownOpen.toFixed(2)} (${m.maxDrawdownOpenPercent.toFixed(2)}% of peak equity)`);
  lines.push(`Max Drawdown (closed): ${m.maxDrawdownClosed.toFixed(2)} (${m.maxDrawdownClosedPercent.toFixed(2)}% of peak equity)`);
  lines.push(`Max DD Duration: ${m.maxDrawdownDurationBars} bars`);
  lines.push(`Sharpe Ratio: ${fmtAnnual(m.sharpeRatio, 3, m.annualisationStatus)}`);
  lines.push(`Sortino Ratio: ${fmtAnnual(m.sortinoRatio, 3, m.annualisationStatus)}`);
  lines.push(`Calmar (ann.): ${fmtAnnual(m.calmarRatio, 3, m.annualisationStatus)}`);
  lines.push(`Recovery Factor: ${m.recoveryFactor.toFixed(3)}`);
  if (m.sharpeRatio == null) {
    if (m.totalTrades === 0) {
      lines.push('  Annualised ratios need at least one closed trade.');
    } else if (m.annualisationStatus === 'insufficient') {
      lines.push('  Annualised ratios (Sharpe, Sortino, Calmar) are omitted until the backtest covers at least 30 calendar days.');
    }
  }
  if (m.annualisationStatus === 'extrapolated' && m.sharpeRatio != null) {
    lines.push(`  ${ANNUALISATION_FOOTNOTE}`);
  }

  // ── Multi-granularity comparison ─────────────────────────────────────────────
  if (m.daily || m.monthly) {
    lines.push('');
    lines.push('━━━ Risk Metrics by Granularity ━━━━━━━━━━━━━━━━━━━');
    // Table header
    const hdr = padR('Metric', 18) + padL('Bar', 10) + padL('Daily', 10) + padL('Monthly', 10);
    lines.push(hdr);

    const barSharpe = fmtAnnual(m.sharpeRatio, 2, m.annualisationStatus);
    const barSortino = fmtAnnual(m.sortinoRatio, 2, m.annualisationStatus);
    const barCalmar = fmtAnnual(m.calmarRatio, 2, m.annualisationStatus);
    const barDD = m.maxDrawdownOpenPercent.toFixed(2) + '%';
    const barVol = '—';

    const dStatus = m.daily?.annualisationStatus ?? m.annualisationStatus;
    const dSharpe = m.daily ? fmtAnnual(m.daily.sharpeRatio, 2, dStatus) : '—';
    const dSortino = m.daily ? fmtAnnual(m.daily.sortinoRatio, 2, dStatus) : '—';
    const dCalmar = m.daily ? fmtAnnual(m.daily.calmarRatio, 2, dStatus) : '—';
    const dDD = m.daily ? m.daily.maxDrawdownPercent.toFixed(2) + '%' : '—';
    const dVol = m.daily ? formatAnnualised((m.daily.volatility * 100).toFixed(1) + '%', dStatus) : '—';

    const mStatus = m.monthly?.annualisationStatus ?? m.annualisationStatus;
    const mSharpe = m.monthly ? fmtAnnual(m.monthly.sharpeRatio, 2, mStatus) : '—';
    const mSortino = m.monthly ? fmtAnnual(m.monthly.sortinoRatio, 2, mStatus) : '—';
    const mCalmar = m.monthly ? fmtAnnual(m.monthly.calmarRatio, 2, mStatus) : '—';
    const mDD = m.monthly ? m.monthly.maxDrawdownPercent.toFixed(2) + '%' : '—';
    const mVol = m.monthly ? formatAnnualised((m.monthly.volatility * 100).toFixed(1) + '%', mStatus) : '—';

    lines.push(padR('Max DD (%)', 18) + padL(barDD, 10) + padL(dDD, 10) + padL(mDD, 10));
    lines.push(padR('Sharpe', 18) + padL(barSharpe, 10) + padL(dSharpe, 10) + padL(mSharpe, 10));
    lines.push(padR('Sortino', 18) + padL(barSortino, 10) + padL(dSortino, 10) + padL(mSortino, 10));
    lines.push(padR('Calmar', 18) + padL(barCalmar, 10) + padL(dCalmar, 10) + padL(mCalmar, 10));
    lines.push(padR('Volatility (ann.)', 18) + padL(barVol, 10) + padL(dVol, 10) + padL(mVol, 10));
    lines.push(padR('Periods', 18) + padL('every bar', 10) + padL(m.daily ? `${m.daily.periodsCount}d` : '—', 10) + padL(m.monthly ? `${m.monthly.periodsCount}m` : '—', 10));
    lines.push('');
    lines.push('  All ratios annualized. Bar: per-trade returns × √252. Daily: period-end returns × √365. Monthly: × √12.');
    lines.push('  Calmar = annualized return / max DD %. Daily values are the authoritative risk metrics.');
    const anyExtrapolated =
      [m.annualisationStatus, m.daily?.annualisationStatus, m.monthly?.annualisationStatus]
        .some((s) => s === 'extrapolated');
    if (anyExtrapolated) lines.push(`  ${ANNUALISATION_FOOTNOTE}`);
  }

  // ── Account ─────────────────────────────────────────────────────────────────
  const account = { initialCapital, finalEquity };
  lines.push(`━━━ Account ${'━'.repeat(37)}`);
  lines.push(`Initial Capital: ${initialCapital.toFixed(2)}`);
  lines.push(`Final Equity: ${finalEquity.toFixed(2)}`);
  lines.push(`Minimum Balance: ${m.minimumBalance.toFixed(2)}`);

  // ── Open Positions ──────────────────────────────────────────────────────────
  lines.push(`━━━ Open Positions ${'━'.repeat(30)}`);
  lines.push(`Open P&L: ${open.openPnl.toFixed(2)} (price-only at exit-side mark; excludes exit commission)`);
  lines.push(`Open Swap: ${open.openSwap.toFixed(2)} (accrued; already in equity)`);
  lines.push(`Open Commission: ${open.openCommission.toFixed(2)} (entry fees already paid; already in equity)`);
  lines.push(`Open Positions: ${open.openPositionCount} (net size ${open.openPositionSize.toFixed(4)})`);
  for (const p of open.positions) {
    lines.push(`  ${p.direction} ${p.qty} ${p.symbol ?? ''} @ ${p.entryPrice.toFixed(2)} -> ${p.markPrice.toFixed(2)} | P&L ${p.openPnl.toFixed(2)}${p.entryId ? ` | ${p.entryId}` : ''}`);
  }
  lines.push(`  Equity = Capital + Net Profit + Open P&L + Open Swap - Open Commission`);

  // ── Activity ────────────────────────────────────────────────────────────────
  if (activity) {
    lines.push(`━━━ Activity ${'━'.repeat(36)}`);
    lines.push(`Orders: ${activity.ordersPlaced.total} (market: ${activity.ordersPlaced.market}, limit: ${activity.ordersPlaced.limit}, stop: ${activity.ordersPlaced.stop})`);
    const rejected = activity.rejected;
    lines.push(`Rejected: ${rejected.total}${rejected.topReason ? ` (top reason: "${rejected.topReason}")` : ''}`);
    lines.push(`Fills: ${activity.fills.total} (market: ${activity.fills.market}, limit: ${activity.fills.limit}, stop: ${activity.fills.stop}, SL: ${activity.fills.sl}, TP: ${activity.fills.tp})`);
    // `notional` is cumulative turnover: every fill leg is priced in, so a round
    // trip counts its entry and its exit. It is not open exposure.
    lines.push(`Volume: ${activity.volume.lots.toFixed(2)} lots / ${activity.volume.units.toFixed(2)} units / $${Math.round(activity.volume.notional).toLocaleString()} traded`);
  }

  // ── Costs ─────────────────────────────────────────────────────────────────
  lines.push(`━━━ Costs ${'━'.repeat(39)}`);
  lines.push(`Total Commission: ${m.totalCommission.toFixed(2)}`);
  lines.push(`Total Swap: ${m.totalSwap.toFixed(2)} (negative = charged, positive = credited)`);

  lines.push(separator);

  return {
    lines,
    metrics: m,
    risk,
    account,
    open,
    activity: activity ?? null,
    inputLabels: ctx.inputs ?? [],
  };
}
