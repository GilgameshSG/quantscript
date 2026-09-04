// ── QuantScript — Analytics Types ─────────────────────────────────────────
// Input/output types for the trading performance and risk analytics module.

import type { BrokerTrade } from './broker-trade.ts';
import type { Candle } from '@quantscript/data';

// ── Input ──────────────────────────────────────────────────────────────────────

/**
 * Input data required to compute a full performance report.
 * All data must be provided by the caller — this module performs no I/O.
 */
export interface PerformanceInput {
  /** Chronologically sorted fills/deals from the broker. */
  fills: BrokerTrade[];
  /** Chronologically sorted OHLC candles covering the strategy's trading period. */
  candles: Candle[];
  /** Starting capital for the strategy. */
  initialCapital: number;
  /** Instrument symbol (e.g. "BTCUSD"). */
  symbol: string;
  /** Bar timeframe string (e.g. "1m", "5m", "1h", "1D"). */
  timeframe: string;
}

// ── Equity Curve ───────────────────────────────────────────────────────────────

/**
 * A single point on the reconstructed bar-by-bar equity curve.
 */
export interface EquityCurvePoint {
  /** Bar timestamp (Unix seconds). */
  time: number;
  /** Mark-to-market equity: cash + positionQty * close. */
  equity: number;
  /** Available cash after processing fills on this bar. */
  cash: number;
  /** Current position quantity (positive = long, negative = short, 0 = flat). */
  positionQty: number;
  /** Current drawdown from the running equity peak (absolute value). */
  drawdown: number;
  /** Current drawdown as a percentage of the peak equity. */
  drawdownPct: number;
}

// ── Trade Metrics ──────────────────────────────────────────────────────────────

/**
 * Metrics computed purely from fill/deal data.
 */
export interface TradeMetrics {
  /** Total number of opening (IN) trades. */
  totalTrades: number;
  /** Number of closing (OUT) trades with positive PnL. */
  winningTrades: number;
  /** Number of closing (OUT) trades with negative PnL. */
  losingTrades: number;
  /** Breakeven trades (OUT with pnl === 0). */
  breakevenTrades: number;
  /** Ratio of winning trades to total OUT trades. */
  winRate: number;
  /** Sum of positive PnL from OUT fills. */
  grossProfit: number;
  /** Absolute sum of negative PnL from OUT fills. */
  grossLoss: number;
  /** Gross profit / gross loss (Infinity if no losses). */
  profitFactor: number;
  /** Mean PnL of winning trades. */
  averageWin: number;
  /** Mean absolute PnL of losing trades. */
  averageLoss: number;
  /** Mean PnL across all OUT fills. */
  expectancy: number;
  /** Longest consecutive sequence of winning OUT fills. */
  maxConsecutiveWins: number;
  /** Longest consecutive sequence of losing OUT fills. */
  maxConsecutiveLosses: number;
  /** Total commission/fees paid across all fills. */
  totalCommission: number;
  /** Gross notional turnover: sum of (fill.price * fill.qty) across all fills. */
  totalNotional: number;
  /** Gross profit minus gross loss. */
  netProfit: number;
  /** Average duration of completed round-trip trades (in bars). */
  averageTradeDurationBars: number | null;
  /** Largest single winning trade PnL. */
  largestWin: number;
  /** Largest single losing trade PnL (absolute value). */
  largestLoss: number;
}

// ── Risk Metrics ───────────────────────────────────────────────────────────────

/**
 * Risk-adjusted performance metrics computed from the equity curve.
 */
export interface RiskMetrics {
  /** Maximum peak-to-trough drawdown (absolute value). */
  maxDrawdown: number;
  /** Maximum drawdown estimated using intra-bar low prices. */
  intraBarMaxDrawdown: number;
  /** Maximum drawdown as a percentage of peak equity. */
  maxDrawdownPct: number;
  /** Longest duration (in bars) between an equity peak and its recovery. */
  maxDrawdownDurationBars: number;
  /** Annualized volatility of bar-level returns. */
  volatility: number;
  /** Annualized Sharpe ratio (assuming risk-free rate = 0). */
  sharpeRatio: number;
  /** Annualized Sortino ratio (downside deviation only). */
  sortinoRatio: number;
  /** Calmar ratio: annualized return / max drawdown. */
  calmarRatio: number;
  /** Total return: (final equity - initial capital) / initial capital. */
  totalReturn: number;
  /** Compound annual growth rate (null if period < 1 year). */
  cagr: number | null;
  /** Number of bars used in the computation. */
  barsCount: number;
  /** Number of bars per year for annualization. */
  barsPerYear: number;
}

// ── Benchmark Metrics ──────────────────────────────────────────────────────────

/**
 * Metrics comparing strategy performance against a buy-and-hold benchmark.
 */
export interface BenchmarkMetrics {
  /** Buy-and-hold return on the underlying asset over the same period. */
  benchmarkReturn: number;
  /** Simple excess return: strategy return - benchmark return. */
  alpha: number;
  /** Sensitivity of strategy returns to asset returns. */
  beta: number;
  /** Risk-adjusted excess return: alpha / tracking error. */
  informationRatio: number;
}

// ── Daily Deal Activity ────────────────────────────────────────────────────────

/**
 * Opening and closing deal counts for one UTC day.
 */
export interface DailyDealCounts {
  /** Unix seconds of the UTC midnight starting the day. */
  time: number;
  /** Count of opening ('IN') deals executed this day. */
  in: number;
  /** Count of closing ('OUT') deals executed this day. */
  out: number;
}

// ── Full Report ────────────────────────────────────────────────────────────────

/**
 * Complete performance report combining all metric categories.
 */
export interface PerformanceReport {
  /** Trade-level metrics from fills. */
  trades: TradeMetrics;
  /** Reconstructed bar-by-bar equity curve. */
  equityCurve: EquityCurvePoint[];
  /** Risk-adjusted metrics from equity curve. */
  risk: RiskMetrics | null;
  /** Benchmark-relative metrics (null if candles unavailable). */
  benchmark: BenchmarkMetrics | null;
  /**
   * Deals per UTC day, dense across the report period. Optional because reports
   * cached before this field existed carry no such key and are served as-is.
   */
  dailyDeals?: DailyDealCounts[];
  /** Input metadata. */
  metadata: {
    symbol: string;
    timeframe: string;
    initialCapital: number;
    finalEquity: number;
    startDate: number | null;
    endDate: number | null;
    totalBars: number;
  };
}
