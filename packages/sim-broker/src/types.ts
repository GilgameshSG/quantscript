// ── Trading Engine Type Definitions ─────────────────────────────────────────────

import type { AnnualisationStatus } from '@quantscript/analytics';

/**
 * Comparison tolerance for MONEY values only — cash, equity, margin, commission
 * and P&L — never price/bid/ask triggers (issue #80). IEEE-754 rounding makes
 * 1.10 * 100 === 110.00000000000001, which used to reject an order an exactly-110
 * balance fully covers. 1e-5 (5 decimal places) sits in the gap between float
 * dust (~1e-8 even at $100M+ notionals) and one cent (0.01): it absorbs rounding
 * noise at any realistic account size yet can never accept a genuinely
 * unaffordable order. Applied at comparison boundaries only; stored balances are
 * not rounded, so accumulated P&L and CLI/.mjs parity are unchanged.
 */
export const MONEY_EPSILON = 1e-5;

/**
 * Comparison tolerance for QUANTITY values only (base units). Unit→lot→unit
 * conversion leaves IEEE-754 dust (7 units → 7.000000000000001), which made a
 * full close look partial and left a phantom position open. 1e-9 base units is
 * far below any tradable quantity step yet absorbs conversion noise.
 */
export const QTY_EPSILON = 1e-9;

// ── Enums / Union Types ──────────────────────────────────────────────────────────

export type Direction = 'buy' | 'sell';

export type OrderType = 'market' | 'limit' | 'stop' | 'stop_limit';

export type OrderStatus = 'pending' | 'filled' | 'cancelled' | 'expired';

export type QtyType = 'fixed' | 'cash' | 'percent_of_equity';

/** Value type for risk function thresholds. */
export type RiskValueType = 'cash' | 'percent_of_equity';

// ── Order ────────────────────────────────────────────────────────────────────────

export interface Order {
  /** User-provided ID (e.g., "Buy"). */
  id: string;
  /** Instrument symbol (e.g., "BTCUSD"). Optional — single-symbol strategies may omit. */
  symbol?: string;
  direction: Direction;
  qty: number;
  qtyType: QtyType;
  orderType: OrderType;
  limitPrice?: number;
  stopPrice?: number;
  comment?: string;
  /** Stop-loss price for bracket orders (absolute price). */
  stopLoss?: number;
  /** Take-profit price for bracket orders (absolute price). */
  takeProfit?: number;
  /** Bar where order was submitted. */
  barIndex: number;
  /** Stop-limit: latched true once the stop price is touched; the order then rests as a limit. */
  triggered?: boolean;
  /** Stop-limit: bar time when the stop was touched (maker/taker classification). */
  triggeredTime?: number;
  status: OrderStatus;
  /** Internal auto-incremented ID for unique tracking. */
  seqId: number;
}

// ── Exit Order ────────────────────────────────────────────────────────────────────

export interface ExitOrder {
  id: string;
  fromEntryId: string;
  /** Unique ticket of the parent position this exit is attached to (bracket OCO identity). */
  fromTicket?: number;
  direction: Direction;
  qty: number;
  qtyType: QtyType;
  orderType: OrderType;
  limitPrice?: number;
  stopPrice?: number;
  profitTarget?: number;
  stopLoss?: number;
  trailPoints?: number;
  trailOffset?: number;
  comment?: string;
  barIndex: number;
  status: OrderStatus;
  seqId: number;
  /** Trailing stop current price (updated each bar). */
  trailingStopPrice?: number;
}

// ── Trade ────────────────────────────────────────────────────────────────────────

export interface Trade {
  /** MT5-style unique position ticket. Assigned monotonically by the engine. */
  ticket: number;
  entryId: string;
  exitId?: string;
  /** Instrument symbol (e.g., "BTCUSD"). Optional — single-symbol strategies may omit. */
  symbol?: string;
  direction: Direction;
  entryPrice: number;
  exitPrice?: number;
  qty: number;
  /** Quantity actually closed (set on close; undefined while open). */
  closeQty?: number;
  entryBar: number;
  exitBar?: number;
  /** Realized PnL after commissions (0 if still open). */
  pnl: number;
  /** PnL booked from partial closes while this position is still open. */
  realizedPnl?: number;
  /** PnL before commissions. */
  grossPnl: number;
  /** Total commission paid on this trade (entry + exit). */
  commission: number;
  /** Accumulated swap charged to (negative) or credited on (positive) this position, deposit currency. */
  swap?: number;
  status: 'open' | 'closed';
  /** Comment from entry call. */
  comment?: string;
  /** Sequential ID for ordering. */
  seqId: number;
  /** Floating price-only P&L at the last bar's exit-side mark (set on open trades by finalize). */
  openPnl?: number;
  /** Exit-side mark price used for openPnl (set on open trades by finalize). */
  markPrice?: number;
}

// ── Strategy Config ──────────────────────────────────────────────────────────────

import type { ExecutionStrategy, BuiltinStrategyName } from './strategies/types.ts';

export interface StrategyConfig {
  initialCapital: number;
  slippage: number;
  /** Fixed bid/ask spread in price units (e.g. 0.35 = $0.35 for XAUUSD). 0 = no spread. */
  spread: number;
  /** What the candle series represents: 'mid' → ask = candle + spread/2, bid = candle − spread/2;
   *  'bid' (MT5 convention) → ask = candle + spread, bid = candle. */
  candlePrice: 'bid' | 'mid';
  currency: string;
  leverage: number;
  /** Execution strategy selection: built-in name or custom ExecutionStrategy. Defaults to 'bar-match-hedging'. */
  executionStrategy?: BuiltinStrategyName | ExecutionStrategy;
  /** Execution axis overrides (fill_model, fee_model, margin_model, stop_out_level). */
  executionOverrides?: Record<string, unknown>;
  /** Backtest-only: finer timeframe (e.g. "1m") used for intrabar fill/exit simulation. Absent = coarse bar-level fills. */
  fillTimeframe?: string;
  /** MT5-style swap rate for long positions. Unit depends on swapMode: points/lot/day, money/lot/day, or %/year. 0 = disabled. */
  swapLong: number;
  /** MT5-style swap rate for short positions. Unit depends on swapMode (see swapLong). */
  swapShort: number;
  /** Weekday of the triple-swap rollover (MT5 Swap3Day convention: 0=Sun..6=Sat). Default 3 = Wednesday. */
  swap3Day: number;
  /** MT5 EnSwapMode: 'points' (default), 'money', 'interest', or 'disabled'. */
  swapMode: SwapMode;
  /** Day-count basis for interest-mode swaps (MT5 SwapYearDays: 360 or 365). Default 365. */
  swapYearDays: number;
  /** MT5 SwapRate{Sunday..Saturday} per-weekday multipliers. Absent = all 1 except swap3Day = 3. */
  swapWeekdayMultipliers?: number[];
}

export type SwapMode = 'disabled' | 'points' | 'money' | 'interest';

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  initialCapital: 100_000,
  slippage: 0,
  spread: 0,
  candlePrice: 'mid',
  currency: 'USD',
  leverage: 100,
  executionStrategy: 'bar-match-hedging',
  swapLong: 0,
  swapShort: 0,
  swap3Day: 3,
  swapMode: 'points',
  swapYearDays: 365,
};

/** MT5 SwapRate{Sunday..Saturday} default: 1x daily, 3x on the Swap3Day rollover. */
export const DEFAULT_SWAP_WEEKDAY_MULTIPLIERS = [1, 1, 1, 3, 1, 1, 1] as const;

/** Build the per-weekday multiplier table for an arbitrary Swap3Day weekday. */
export function buildSwapWeekdayMultipliers(swap3Day: number): number[] {
  const m = [1, 1, 1, 1, 1, 1, 1];
  m[swap3Day] = 3;
  return m;
}

// ── Equity Snapshot ──────────────────────────────────────────────────────────────

export interface EquitySnapshot {
  barIndex: number;
  time: number;
  equity: number;
  cash: number;
  openProfit: number;
  netProfit: number;
  drawdown: number;
  positionSize: number;
  /** Total notional value of open positions (sum of entryPrice * qty). */
  notional: number;
  /** Margin used = notional / leverage. */
  marginUsed: number;
}

// ── Aggregated Risk Metrics (daily / monthly) ──────────────────────────────

/**
 * Risk metrics computed from a period-aggregated equity curve (daily or monthly).
 * These are comparable to the metrics reported by hedge funds and quant desks,
 * which derive ratios from period-end snapshots rather than bar-level data.
 */
export interface AggregatedRiskMetrics {
  /** Annualized Sharpe ratio from period-end returns. */
  sharpeRatio: number;
  /** Annualized Sortino ratio from period-end returns (downside deviation only). */
  sortinoRatio: number;
  /** Calmar ratio: annualized return / max drawdown (%). */
  calmarRatio: number;
  /** Maximum peak-to-trough drawdown on the aggregated equity curve (absolute). */
  maxDrawdown: number;
  /** Maximum drawdown as a percentage of peak equity. */
  maxDrawdownPercent: number;
  /** Longest drawdown duration in periods (days or months). */
  maxDrawdownDurationPeriods: number;
  /** Annualized volatility of period returns. */
  volatility: number;
  /** Total return over the entire period. */
  totalReturn: number;
  /** Number of periods used in the computation. */
  periodsCount: number;
  /** Display status of annualised fields: insufficient (<30 dates), extrapolated (30–364), full (365+). */
  annualisationStatus: AnnualisationStatus;
  /** Inclusive UTC calendar dates covered by the equity history. */
  annualisationDays: number;
}

// ── Performance Metrics ──────────────────────────────────────────────────────────

export interface PerformanceMetrics {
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
  /** Max drawdown measured on REALIZED equity (initial capital + cumulative closed PnL). */
  maxDrawdownClosed: number;
  /** Realized max drawdown as a percentage of peak realized equity. */
  maxDrawdownClosedPercent: number;
  /**
   * Max drawdown measured on mark-to-market equity (realized + unrealized PnL),
   * sampled every bar. This is THE risk metric — an open basket sitting deeply
   * underwater shows up here immediately, even if no loss has been realized.
   */
  maxDrawdownOpen: number;
  /** Max drawdown (open) as a percentage of peak mark-to-market equity. */
  maxDrawdownOpenPercent: number;
  /** Worst (most negative) open PnL observed across all bars. 0 if never underwater. */
  worstOpenPnl: number;
  /** Lowest realized balance (initial capital + cumulative closed PnL) ever reached. */
  minimumBalance: number;
  /** Longest time (in bars) spent below an equity peak before recovering. */
  maxDrawdownDurationBars: number;
  /** Calmar ratio: annualized return / max drawdown (%). Null below 30 covered UTC calendar dates or with no trades. */
  calmarRatio: number | null;
  /** Recovery factor: net profit / max open drawdown ($) — simple dollar-based ratio. */
  recoveryFactor: number;
  /** Sortino ratio from per-trade returns (downside deviation only), √252-scaled like sharpeRatio. Null below 30 covered UTC calendar dates or with no trades. */
  sortinoRatio: number | null;
  avgTrade: number;
  /** Annualized Sharpe ratio from per-trade returns (×√252). Null below 30 covered UTC calendar dates or with no trades. */
  sharpeRatio: number | null;
  /** Display status of annualised fields: insufficient (<30 dates), extrapolated (30–364), full (365+). */
  annualisationStatus: AnnualisationStatus;
  /** Inclusive UTC calendar dates covered by the equity history. */
  annualisationDays: number;
  percentProfitable: number;
  expectancy: number;
  /** Total commission across all closed trades (already netted into netProfit). */
  totalCommission: number;
  /** Total swap across all closed trades: negative = charged, positive = credited (already netted into netProfit). */
  totalSwap: number;
  /** Risk metrics computed from daily equity snapshots (comparable to daily risk reports). */
  daily: AggregatedRiskMetrics | null;
  /** Risk metrics computed from monthly equity snapshots (comparable to hedge fund factsheets). */
  monthly: AggregatedRiskMetrics | null;
}

// ── Trading Result ──────────────────────────────────────────────────────────────

export interface TradingResult {
  trades: Trade[];
  equityCurve: EquitySnapshot[];
  metrics: PerformanceMetrics;
  openTrades: Trade[];
  closedTrades: Trade[];
  finalEquity: number;
  finalPositionSize: number;
  initialCapital: number;
  /** Positions force-closed by margin liquidation (stop-out) during the run. */
  stopOutCount: number;
  /** Positions auto-closed at the last bar. Retained for compatibility; the engine keeps positions open, so always 0. */
  endOfDataAutoCloseCount: number;
  /** Price-only floating P&L of open positions at the last bar's exit-side mark (excludes exit commission). */
  openPnl: number;
  /** Swap accrued on open positions (already reflected in cash/equity). */
  openSwap: number;
  /** Entry commissions already paid on open positions (already deducted from cash/equity). */
  openCommission: number;
  /** Number of positions still open at the end of data. */
  openPositionCount: number;
  /** Aggregate order/rejection/fill/volume counters for the backtest report. */
  activity: ActivityStats;
}

/** Aggregate order/rejection/fill/volume counters for the backtest report. */
export interface ActivityStats {
  ordersPlaced: { total: number; market: number; limit: number; stop: number };
  rejected: { total: number; topReason: string | null };
  fills: { total: number; market: number; limit: number; stop: number; sl: number; tp: number };
  volume: { lots: number; units: number; notional: number };
}

// ── Order Outcome (terminal lifecycle record) ─────────────────────────────────────

/** How an order left the working book. */
export type OrderOutcomeKind = 'filled' | 'rejected' | 'cancelled';

/** Terminal outcome of a pending order, in completion order. */
export interface OrderOutcomeRecord {
  order: Order;
  outcome: OrderOutcomeKind;
}

// ── Trade Event (for logging / UI) ────────────────────────────────────────────────

export type TradeEventKind =
  | 'entry_filled'
  | 'exit_filled'
  | 'order_submitted'
  | 'order_cancelled'
  | 'exit_triggered';

export interface TradeEvent {
  kind: TradeEventKind;
  barIndex: number;
  time: number;
  tradeId: string;
  direction: Direction;
  price: number;
  qty: number;
  pnl?: number;
  /** Commission charged for this individual fill (entry or exit side). */
  commission?: number;
  message: string;
}

// ── SimBroker Clean API Types ─────────────────────────────────────────────────────
// The SimBroker trade.* API returns QS canonical shapes — the SAME objects .qs
// strategies see. The Sim* names are kept as aliases for import compatibility.

import type {
  QSPosition, QSOrder, QSFill, QSTradeResult,
  QSAccountView, QSSymbolInfoView,
} from './canonical/canonical-types.ts';

/** Open position as seen by strategy code (trade.positions()). */
export type SimPosition = QSPosition;

/** Pending order as seen by strategy code (trade.orders()). */
export type SimOrder = QSOrder;

/** Account state as seen by strategy code (trade.account()). */
export type SimAccountInfo = QSAccountView;

/** Result from trade.buy(), trade.sell(), etc. */
export type SimTradeResult = QSTradeResult;

/** Instrument metadata (trade.symbolInfo()). */
export type SimInstrumentInfo = QSSymbolInfoView;

/** Fill record as seen by strategy code (trade.fills()). */
export type SimFill = QSFill;
