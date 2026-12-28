// ── QuantScript — Analytics Types ─────────────────────────────────────────
// Input/output types for the trading performance and risk analytics module.

import type { BrokerTrade } from './broker-trade.ts';
import type { Candle } from '@quantscript/data';
import type { AnnualisationStatus } from './annualisation.ts';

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
 * A single point on an equity curve.
 *
 * `time` and `equity` are the only two fields any consumer reads — the risk and
 * benchmark metrics and the platform's chart component both ignore the rest — so
 * the remaining four are optional. A producer that has them fills them in; one
 * that does not (the platform's DO-snapshot series, which observes equity but
 * carries no cash/position decomposition) omits them rather than inventing
 * placeholders, and the point serialises smaller for it.
 */
export interface EquityCurvePoint {
  /** Bar timestamp (Unix seconds). */
  time: number;
  /** Mark-to-market equity: cash + positionQty * close. */
  equity: number;
  /** Available cash after processing fills on this bar. */
  cash?: number;
  /** Current position quantity (positive = long, negative = short, 0 = flat). */
  positionQty?: number;
  /** Current drawdown from the running equity peak (absolute value). */
  drawdown?: number;
  /** Current drawdown as a percentage of the peak equity. */
  drawdownPct?: number;
}

// ── Trade Metrics ──────────────────────────────────────────────────────────────

/**
 * Metrics computed purely from fill/deal data.
 */
export interface TradeMetrics {
  /** Total number of closing (OUT) trades — the same population win/loss stats count. */
  totalTrades: number;
  /** Positions still holding quantity (net IN qty minus OUT qty per positionId). */
  openPositions: number;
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
  /** Annualized volatility of bar-level returns. Null below 30 covered UTC calendar dates; marked provisional until 365. */
  volatility: number | null;
  /** Annualized Sharpe ratio (assuming risk-free rate = 0). Null below 30 covered UTC calendar dates; marked provisional until 365. */
  sharpeRatio: number | null;
  /** Annualized Sortino ratio (downside deviation only). Null below 30 covered UTC calendar dates; marked provisional until 365. */
  sortinoRatio: number | null;
  /** Calmar ratio: annualized return / max drawdown. Null below 30 covered UTC calendar dates; marked provisional until 365. */
  calmarRatio: number | null;
  /** Total return: (final equity - initial capital) / initial capital. */
  totalReturn: number;
  /** Compound annual growth rate (null if the period covers less than 365 UTC calendar dates). */
  cagr: number | null;
  /** Display status of annualised fields: insufficient (<30 dates), extrapolated (30–364), full (365+). */
  annualisationStatus: AnnualisationStatus;
  /** Inclusive UTC calendar dates covered by the equity curve. */
  annualisationDays: number;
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

// ── Equity-Curve Capital Basis ─────────────────────────────────────────────────

/**
 * The capital basis a stored equity curve is plotted in.
 *
 * A LIVE strategy-DO curve is built from the DO's hourly snapshot rows, in real
 * dollars on the deployment's stated starting capital. Wherever capital was
 * transferred in or out of the virtual account mid-life, the cumulative transfers
 * are subtracted so the line shows only the strategy's own trading and
 * mark-to-market.
 *
 * This record travels with the curve so a reader can tell a real drawdown from a
 * capital transfer without re-fetching the Durable Object and diffing the series.
 * Optional because reports cached before it existed carry no such key; treat a
 * missing key as `{ kind: "raw-dollars", transferOffset: 0 }`.
 */
export interface EquityCurveBasis {
  /**
   * `"raw-dollars"` — no capital transfer was detected, so every point is the DO's
   * own equity figure as written.
   * `"transfer-adjusted-dollars"` — capital was transferred in or out of the
   * virtual account mid-life and the cumulative transfers are subtracted from each
   * point, so the series is `anchorCapital + all-time realised + floating` and a
   * deposit or withdrawal moves no line.
   *
   * Both kinds are real dollars; they differ only in whether transfers had to be
   * removed. Until 2026-10-22 a third kind, `"chain-linked-index"`, restated the
   * series as a percentage growth index; it was removed because its end value no
   * longer equalled the money in the account.
   */
  kind: "raw-dollars" | "transfer-adjusted-dollars";
  /** Unix seconds of each snapshot at which a transfer was subtracted. Empty when `kind` is `"raw-dollars"`. */
  rebaseTimes: number[];
  /**
   * Cumulative capital transfers subtracted at the right edge of the curve. The
   * live virtual-account mark joins the curve as `mark - transferOffset`. Zero
   * when `kind` is `"raw-dollars"`.
   */
  transferOffset: number;
  /** The stated starting capital the series is quoted against. */
  anchorCapital: number;
  /**
   * Terminal equity in real dollars on the CURRENT allocation — what the account
   * actually holds — which is what `finalEquity`, `netProfit` and
   * `netProfitPercent` are quoted in. The curve's last point equals this minus
   * `transferOffset`. Null when no dollar observation was available.
   */
  dollarEquity: number | null;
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
    /** Price-only floating P&L of positions still open at the final candle close (mid mark; excludes swap and exit commission). */
    openPnl?: number;
    /** Positions still open at the end of the replay (per positionId). */
    openPositionCount?: number;
    /** End-of-data policy under which this report was computed. */
    endOfDataPolicy?: 'keep_open';
    /**
     * Which capital basis `equityCurve` is plotted in, and the dollar figure the
     * money columns are quoted in. Optional: absent on reports cached before it
     * existed and on any deployment whose curve is the fill-replay reconstruction.
     */
    basis?: EquityCurveBasis;
  };
}
