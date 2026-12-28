// ── QuantScript — Labs Backtest Report Model ─────────────────────────────────────
// Pure mapping from a TradingResult into the structured summary the labs workbench
// renders. Shared by the browser labs-ui and any other consumer that wants the same
// numbers the CLI report shows. No I/O, no interpreter dependency.

import type { Candle } from '@quantscript/data';
import type { AnnualisationStatus } from '@quantscript/analytics';
import type { EquitySnapshot, StrategyConfig, Trade, TradingResult } from './types.ts';

/** Snapshot of the sim broker settings the run actually executed with. */
export interface LabsReportBroker {
  spread: number;
  slippage: number;
  candlePrice: 'bid' | 'mid';
  leverage: number;
  currency: string;
  /** Effective fee model: 'default' keeps the execution strategy's own fees. */
  feeModel: 'default' | 'none' | 'percent' | 'per-lot' | 'maker-taker' | 'per-share';
  /** Rate for the percent (% of notional) / per-lot (currency per lot) models. */
  feeRate: number | null;
  /** Intrabar fill timeframe when the run simulated one. */
  fillTimeframe: string | null;
  /** Effective strategy/axis models when the host supplied the resolved engine strategy. */
  executionStrategy?: string;
  positionModel?: string;
  fillModel?: string;
  marginModel?: string;
  stopOutLevel?: number;
  swapMode?: string;
  swapLong?: number;
  swapShort?: number;
}

/** Resolved engine strategy model names (serialized strings for the worker port). */
export interface LabsResolvedAxes {
  name: string;
  position: string;
  fill: string;
  fee: string;
  margin: string;
}

/** Map the effective config's fee overrides the same way SimEngine resolves them,
 *  so the report shows what was applied, not what was typed. */
function describeBroker(cfg: StrategyConfig, resolvedAxes?: LabsResolvedAxes): LabsReportBroker {
  const ov = (cfg.executionOverrides ?? {}) as Record<string, unknown>;
  const rawModel = typeof ov.fee_model === 'string' ? ov.fee_model : null;
  let feeModel: LabsReportBroker['feeModel'] = 'default';
  let feeRate: number | null = null;
  if (rawModel === 'none' || rawModel === 'percent' || rawModel === 'maker-taker' || rawModel === 'per-share') {
    feeModel = rawModel;
  } else if (rawModel === 'per-lot' || (rawModel === null && typeof ov.per_lot_fee === 'number')) {
    // per_lot_fee alone implies the per-lot model (SimEngine's own rule).
    feeModel = 'per-lot';
  }
  if (feeModel === 'percent' && typeof ov.fee_percent === 'number') feeRate = ov.fee_percent;
  if (feeModel === 'per-lot') feeRate = typeof ov.per_lot_fee === 'number' ? ov.per_lot_fee : 10;

  // Prefer the resolved engine axes for the fee model name when supplied — the
  // preset's actual fee model is then reported instead of "default".
  if (resolvedAxes) {
    const resolvedFee = resolvedAxes.fee;
    if (resolvedFee === 'none' || resolvedFee === 'percent' || resolvedFee === 'per-lot' || resolvedFee === 'maker-taker' || resolvedFee === 'per-share') {
      feeModel = resolvedFee;
    }
  }

  const stopOut = ov.stop_out_level;
  return {
    spread: cfg.spread,
    slippage: cfg.slippage,
    candlePrice: cfg.candlePrice,
    leverage: cfg.leverage,
    currency: cfg.currency,
    feeModel,
    feeRate,
    fillTimeframe: cfg.fillTimeframe ?? null,
    ...(resolvedAxes ? {
      executionStrategy: resolvedAxes.name,
      positionModel: resolvedAxes.position,
      fillModel: resolvedAxes.fill,
      marginModel: resolvedAxes.margin,
    } : {}),
    ...(typeof stopOut === 'number' ? { stopOutLevel: stopOut } : {}),
    swapMode: cfg.swapMode,
    swapLong: cfg.swapLong,
    swapShort: cfg.swapShort,
  };
}

/** Structured backtest summary rendered by the labs Backtest Summary dialog. */
export interface LabsReportModel {
  equityCurve?: Pick<EquitySnapshot, 'time' | 'equity' | 'netProfit'>[];
  closedTrades?: (Trade & { entryTime?: number; exitTime?: number })[];
  /** Positions still open at the end of data (kept open; never force-closed). */
  openTrades?: (Trade & { entryTime?: number })[];
  /** Price-only floating P&L of open positions at the exit-side mark. */
  openPnl?: number;
  /** Swap accrued on open positions (already in equity). */
  openSwap?: number;
  /** Entry commission already paid on open positions (already in equity). */
  openCommission?: number;
  /** Number of positions still open at the end of data. */
  openPositionCount?: number;
  /** End-of-data policy the engine applied (legacy records force-closed). */
  endOfDataPolicy?: 'keep_open' | 'auto_close';
  endOfDataAutoCloseCount?: number;
  runParameters?: {
    strategy: string;
    source: string;
    inputs: Record<string, number | boolean | string | null>;
    simulator: Record<string, unknown>;
  };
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
  /** Sim broker settings the run executed with; absent when the host didn't supply them. */
  broker?: LabsReportBroker;
}

/** Optional header metadata supplied by the caller (the chart selection / inputs). */
export interface LabsReportContext {
  symbol?: string;
  timeframe?: string;
  /** Resolved script inputs as label=value (already primitive). */
  inputs?: Record<string, number | boolean | string>;
  /** Wall-clock time the backtest took to run. */
  executionTimeMs?: number;
  /** The fully-resolved simulator config from the interpreter (host override included). */
  brokerConfig?: StrategyConfig;
  /** Resolved engine strategy model names (position/fill/fee/margin). */
  resolvedAxes?: LabsResolvedAxes;
}

/** Map a trading result + its candles into the labs summary model. */
export function buildLabsReport(
  trading: TradingResult,
  candles: Candle[],
  ctx: LabsReportContext = {},
): LabsReportModel {
  const m = trading.metrics;
  const timeByBar = new Map(trading.equityCurve.map(({ barIndex, time }) => [barIndex, time]));
  return {
    equityCurve: trading.equityCurve.map(({ time, equity, netProfit }) => ({ time, equity, netProfit })),
    closedTrades: trading.closedTrades.map(trade => ({
      ...trade,
      entryTime: timeByBar.get(trade.entryBar),
      exitTime: trade.exitBar === undefined ? undefined : timeByBar.get(trade.exitBar),
    })),
    openTrades: (trading.openTrades ?? []).map(trade => ({
      ...trade,
      entryTime: timeByBar.get(trade.entryBar),
    })),
    openPnl: trading.openPnl ?? 0,
    openSwap: trading.openSwap ?? 0,
    openCommission: trading.openCommission ?? 0,
    openPositionCount: trading.openPositionCount ?? (trading.openTrades ?? []).length,
    endOfDataPolicy: trading.endOfDataAutoCloseCount > 0 ? 'auto_close' : 'keep_open',
    endOfDataAutoCloseCount: trading.endOfDataAutoCloseCount,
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
    broker: ctx.brokerConfig ? describeBroker(ctx.brokerConfig, ctx.resolvedAxes) : undefined,
  };
}
