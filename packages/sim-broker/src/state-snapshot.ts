// ── Trading Engine Snapshot Types ────────────────────────────────────────────────
// Canonical engine-relevant snapshot shapes. @quantscript/lang re-imports these
// from this package for its interpreter-level snapshot format.

import type { Candle } from '@quantscript/data';
import type {
  StrategyConfig, Trade, Order, ExitOrder, TradeEvent, EquitySnapshot, RiskValueType,
} from './types.ts';

export interface TradingEngineSnapshot {
  /** Engine type discriminator. */
  type: 'sim' | 'live';
  /** Execution mode (backtest/forwardtest/live). */
  executionMode: 'backtest' | 'forwardtest' | 'live';
  /** Strategy configuration (commission, leverage, etc.). */
  config: StrategyConfig;
  /** Current cash balance. */
  cash: number;
  /** Currently open positions. */
  openTrades: Trade[];
  /** Historical closed trades. */
  closedTrades: Trade[];
  /** Pending entry orders not yet filled. */
  pendingOrders: Order[];
  /** Pending exit orders (TP/SL/trailing). */
  pendingExits: ExitOrder[];
  /** Trade event log. */
  tradeEvents: TradeEvent[];
  /** Bar index → timestamp mapping for historical bars. */
  barTimeMap: Record<number, number>;
  /** Current bar index being processed. */
  currentBarIndex: number;
  /** Last processed candle. */
  lastBar: Candle | null;
  /** Next sequential ID for order/trade tracking. */
  nextSeqId: number;
  /** Cumulative swap charged (negative) or credited (positive), deposit currency. Absent in pre-swap snapshots. */
  totalSwapCharged?: number;
  /** Number of bars already processed (forwardtest/live mode gating). */
  forwardtestModeProcessedBarCount: number;
  /** Highest bar index the engine has processed. Absent in pre-restore snapshots. */
  lastProcessedBarIndex?: number;
  /** Margin stop-outs fired so far. Absent in pre-restore snapshots. */
  stopOutCount?: number;
  /** Equity curve history (SimEngine only, empty for LiveEngine). */
  equityHistory: EquitySnapshot[];
  /** Report activity counters. Absent in pre-restore snapshots. */
  activity?: ActivitySnapshot;

  // ── Risk Management State (SimEngine only) ──
  risk: RiskStateSnapshot;
}

/** Report activity counters carried across a state restore (SimEngine only). */
export interface ActivitySnapshot {
  orders: { market: number; limit: number; stop: number };
  rejected: { total: number; reasons: Record<string, number> };
  fills: { market: number; limit: number; stop: number; sl: number; tp: number };
  volume: { lots: number; units: number; notional: number };
}

export interface RiskStateSnapshot {
  allowedBuy: boolean;
  allowedSell: boolean;
  halted: boolean;
  allowEntryInValue: number | null;
  allowEntryInType: RiskValueType;
  maxConsLossDays: number | null;
  maxDrawdownValue: number | null;
  maxDrawdownType: RiskValueType;
  maxIntradayFilledLossValue: number | null;
  maxIntradayFilledLossType: RiskValueType;
  maxIntradayLossValue: number | null;
  maxIntradayLossType: RiskValueType;
  intradayRealizedPnl: number;
  lastDayKey: string;
  consecutiveLossDays: number;
  currentDayTradeCount: number;
  currentDayLossCount: number;
  currentDayWinCount: number;
  peakEquity: number;
}
