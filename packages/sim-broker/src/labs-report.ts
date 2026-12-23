// ── QuantScript — Labs Backtest Report Model ─────────────────────────────────────
// Pure mapping from a TradingResult into the structured summary the labs workbench
// renders. Shared by the browser labs-ui and any other consumer that wants the same
// numbers the CLI report shows. No I/O, no interpreter dependency.

import type { Candle } from '@quantscript/data';
import type { AnnualisationStatus } from '@quantscript/analytics';
import type { TradingResult } from './types.ts';

/** Structured backtest summary rendered by the labs Backtest Summary dialog. */
export interface LabsReportModel {
  symbol: string;
  timeframe: string;
  barCount: number;
  /** Wall-clock time the backtest took to run over those bars. */
  executionTimeMs: number;
  startTime: string;
  endTime: string;
  initialCapital: number;
  finalEquity: number;
  netProfit: number;
  netProfitPercent: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  largestWin: number;
  largestLoss: number;
  maxDrawdownOpen: number;
  maxDrawdownOpenPercent: number;
  maxDrawdownClosed: number;
  maxDrawdownClosedPercent: number;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  calmarRatio: number | null;
  annualisationStatus: AnnualisationStatus;
  annualisationDays: number;
  expectancy: number;
  minimumBalance: number;
  totalCommission: number;
  totalSwap: number;
  inputs: Record<string, number | boolean | string>;
}

/** Optional header metadata supplied by the caller (the chart selection / inputs). */
export interface LabsReportContext {
  symbol?: string;
  timeframe?: string;
  /** Resolved script inputs as label=value (already primitive). */
  inputs?: Record<string, number | boolean | string>;
  /** Wall-clock time the backtest took to run. */
  executionTimeMs?: number;
}

/** Map a trading result + its candles into the labs summary model. */
export function buildLabsReport(
  trading: TradingResult,
  candles: Candle[],
  ctx: LabsReportContext = {},
): LabsReportModel {
  const m = trading.metrics;
  return {
    symbol: ctx.symbol ?? '',
    timeframe: ctx.timeframe ?? '',
    barCount: candles.length,
    executionTimeMs: ctx.executionTimeMs ?? 0,
    startTime: candles.length > 0 ? new Date(candles[0].time * 1000).toISOString() : '',
    endTime: candles.length > 0 ? new Date(candles[candles.length - 1].time * 1000).toISOString() : '',
    initialCapital: trading.initialCapital,
    finalEquity: trading.finalEquity,
    netProfit: m.netProfit,
    netProfitPercent: m.netProfitPercent,
    grossProfit: m.grossProfit,
    grossLoss: m.grossLoss,
    profitFactor: m.profitFactor,
    totalTrades: m.totalTrades,
    winningTrades: m.winningTrades,
    losingTrades: m.losingTrades,
    winRate: m.winRate,
    avgWin: m.avgWin,
    avgLoss: m.avgLoss,
    largestWin: m.largestWin,
    largestLoss: m.largestLoss,
    maxDrawdownOpen: m.maxDrawdownOpen,
    maxDrawdownOpenPercent: m.maxDrawdownOpenPercent,
    maxDrawdownClosed: m.maxDrawdownClosed,
    maxDrawdownClosedPercent: m.maxDrawdownClosedPercent,
    sharpeRatio: m.sharpeRatio,
    sortinoRatio: m.sortinoRatio,
    calmarRatio: m.calmarRatio,
    annualisationStatus: m.annualisationStatus,
    annualisationDays: m.annualisationDays,
    expectancy: m.expectancy,
    minimumBalance: m.minimumBalance,
    totalCommission: m.totalCommission,
    totalSwap: m.totalSwap,
    inputs: ctx.inputs ?? {},
  };
}