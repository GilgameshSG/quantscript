// ── QuantScript — Trade Engine Interfaces ─────────────────────────────────────────
// Segregated interfaces for trade execution engines, following the Interface
// Segregation Principle (ISP). Each interface targets a specific consumer group.
//
// Consumer dependency map:
// - SimBroker           → IOrderSubmission & IStateQuery
// - BrokerStateSync     → IBrokerStateInjection & IStateQuery
// - risk.* builtins → IStateQuery & IRiskManagement
// - Interpreter         → IBarProcessing & IStateQuery
//
// ITradeEngine is the composite interface that SimEngine and LiveEngine implement.

import type { Candle } from '@quantscript/data';
import type {
  Direction, OrderType, QtyType, RiskValueType, Order, ExitOrder, Trade,
  StrategyConfig, EquitySnapshot, TradingResult, TradeEvent,
} from './types.ts';
import type { ExecutionStrategy } from './strategies/types.ts';
import type { TradingEngineSnapshot } from './state-snapshot.ts';
import type { RunLogger } from '@quantscript/journal';

// ── IOrderSubmission ─────────────────────────────────────────────────────────────
// Called by trade.* builtins via SimBroker.

/**
 * Order submission operations: submit, cancel orders.
 * Used by: SimBroker.
 */
export interface IOrderSubmission {
  /** Submit an order. In hedging mode, every fill opens a new position. */
  order(
    id: string,
    direction: Direction,
    qty?: number,
    qtyType?: QtyType,
    limit?: number,
    stop?: number,
    ocaGroup?: string,
    ocaType?: number,
    comment?: string,
    symbol?: string,
    stopLoss?: number,
    takeProfit?: number,
  ): void;

  /** Close a specific position by its MT5-style ticket number. */
  closeByTicket(ticket: number, qty?: number, comment?: string): void;

  /** Cancel a pending order by ID. */
  cancel(id: string): void;

  /** Cancel all pending orders and exits. */
  cancelAll(): void;

  /**
   * Modify SL/TP on an open position by its unique ticket.
   * Returns a result instead of silently dropping invalid levels: MT5 rejects
   * directionally-inverted stops with retcode 10016 (TRADE_RETCODE_INVALID,
   * "Invalid stops"), so the sim must surface them for the strategy to handle.
   * (Stop-level minimum distance is not modeled by the sim.)
   */
  modifyPosition(ticket: number, options: { stopLoss?: number; takeProfit?: number }): ModifyBracketResult;

  /**
   * Clear all pending orders and exit orders unconditionally.
   * Unlike cancelAll(), this bypasses the forwardtest-mode old-bar guard.
   * Used by the interpreter to clear stale state before a fresh full re-execution.
   */
  clearAllPending(): void;
}

/**
 * Outcome of a bracket SL/TP modification. Mirrors the QSTradeResult contract
 * at the engine layer so SimBroker can map it 1:1 for the strategy surface.
 */
export interface ModifyBracketResult {
  ok: boolean;
  error?: { code: string; message: string };
}

// ── IBarProcessing ───────────────────────────────────────────────────────────────
// Called by the interpreter to advance the engine through bars and manage lifecycle.

/**
 * Per-bar processing and engine lifecycle.
 * Used by: Interpreter.
 */
export interface IBarProcessing {
  /**
   * Number of bars already processed before current execution.
   * Used by the interpreter for Forwardtest/Live mode gating (skip re-processing old bars).
   */
  forwardtestModeProcessedBarCount: number;

  /**
   * Process a new bar. Advances the engine state:
   * - Processes exit orders (TP/SL/trailing)
   * - Processes entry/close orders (market/limit/stop fills)
   * - Updates trailing stop levels
   * - Records equity snapshot
   *
   * In live mode, skips fill simulation (orders stay pending for BrokerStateSync).
   *
   * `intrabars` (backtest only): optional finer-timeframe candles composing this bar.
   * When provided, fill/exit simulation steps through the sub-bars chronologically
   * instead of one coarse check against the bar's high/low.
   */
  beginBar(bar: Candle, barIndex: number, intrabars?: Candle[]): void;

  /**
   * Finalize the engine after all bars have been processed.
   * Closes remaining open trades at last bar price and computes performance metrics.
   */
  finalize(): TradingResult;

  /** Set execution mode: backtest, forwardtest, or live. */
  setExecutionMode(mode: 'backtest' | 'forwardtest' | 'live'): void;

  /** Reconfigure the engine with new strategy config and reset state. */
  reconfigure(partial: Partial<StrategyConfig>): void;

  /** Reset all mutable state (trades, orders, history, counters). Retains config. */
  reset(): void;

  /**
   * Export the engine's mutable state as a JSON-serializable snapshot.
   * Captures trades, orders, cash, risk state, and bar tracking.
   * Used by the interpreter's exportState() for pause/resume support.
   */
  exportState(): TradingEngineSnapshot;

  /**
   * Restore the engine's mutable state from a previously exported snapshot.
   * Clears current state and replaces with snapshot contents.
   * Used by the interpreter's importState() for pause/resume support.
   */
  importState(snap: TradingEngineSnapshot): void;
}

// ── IStateQuery ──────────────────────────────────────────────────────────────────
// Called by trade builtins, SimBroker, BrokerStateSync, and the interpreter.

/**
 * Read-only state introspection: account info, trade history, pending orders.
 * Used by: SimBroker, BrokerStateSync, strategy.* properties, Interpreter.
 */
export interface IStateQuery {
  /** Read-only strategy configuration (commission, leverage, etc.). */
  readonly config: StrategyConfig;

  /** The pluggable execution strategy (position, fill, fee, margin models). */
  readonly strategy: ExecutionStrategy;

  // ── Account & Position Getters ──────────────────────────────────────────────

  /** Net position size (positive = buy, negative = sell). */
  getPositionSize(): number;

  /** Current equity = cash + unrealized PnL. */
  getEquity(bar: Candle): number;

  /** Current cash balance. */
  getCash(): number;

  /** Sum of unrealized PnL across all open trades. */
  getOpenProfit(bar: Candle): number;

  /** Sum of realized PnL across all closed trades. */
  getNetProfit(): number;

  /** Volume-weighted average entry price of all open trades. */
  getPositionAvgPrice(): number;

  /** Position side: 'buy', 'sell', or 'flat'. */
  getPositionSide(): string;

  /** Initial capital from strategy config. */
  getInitialCapital(): number;

  /** Most recent bar processed by the engine. */
  getLastBar(): Candle | null;

  /** Resolve a bar index to its timestamp. */
  getBarTime(barIndex: number): number | undefined;

  // ── Open Trade Introspection ────────────────────────────────────────────────

  /** Count of currently open trades. */
  getOpenTradeCount(): number;

  /** Snapshot copy of all open trades. */
  getOpenTrades(): Trade[];

  /** Unrealized PnL for open trade at index. */
  getOpenTradeProfit(index: number, bar?: Candle): number | undefined;

  /** Entry price for open trade at index. */
  getOpenTradeEntryPrice(index: number): number | undefined;

  /** Entry bar index for open trade at index. */
  getOpenTradeEntryBar(index: number): number | undefined;

  /** Entry timestamp for open trade at index. */
  getOpenTradeEntryTime(index: number): number | undefined;

  /** Quantity for open trade at index. */
  getOpenTradeSize(index: number): number | undefined;

  /** Entry ID for open trade at index. */
  getOpenTradeId(index: number): string | undefined;

  /** Comment for open trade at index. */
  getOpenTradeComment(index: number): string | undefined;

  /** Direction for open trade at index. */
  getOpenTradeDirection(index: number): Direction | undefined;

  // ── Closed Trade Introspection ──────────────────────────────────────────────

  /** Count of closed trades. */
  getClosedTradeCount(): number;

  /** Net PnL for closed trade at index. */
  getClosedTradeProfit(index: number): number | undefined;

  /** Entry price for closed trade at index. */
  getClosedTradeEntryPrice(index: number): number | undefined;

  /** Exit price for closed trade at index. */
  getClosedTradeExitPrice(index: number): number | undefined;

  /** Entry bar index for closed trade at index. */
  getClosedTradeEntryBar(index: number): number | undefined;

  /** Exit bar index for closed trade at index. */
  getClosedTradeExitBar(index: number): number | undefined;

  /** Entry timestamp for closed trade at index. */
  getClosedTradeEntryTime(index: number): number | undefined;

  /** Exit timestamp for closed trade at index. */
  getClosedTradeExitTime(index: number): number | undefined;

  /** Closed quantity for closed trade at index. */
  getClosedTradeSize(index: number): number | undefined;

  /** Comment for closed trade at index. */
  getClosedTradeComment(index: number): string | undefined;

  /** Direction for closed trade at index. */
  getClosedTradeDirection(index: number): Direction | undefined;

  /** Peak unrealized profit during closed trade at index. */
  getClosedTradeMaxRunup(index: number): number | undefined;

  /** Peak unrealized loss during closed trade at index. */
  getClosedTradeMaxDrawdown(index: number): number | undefined;

  /** Count of winning trades (PnL > 0). */
  getWinTradeCount(): number;

  /** Count of losing trades (PnL <= 0). */
  getLossTradeCount(): number;

  /** Count of even trades (PnL == 0). */
  getEvenTradeCount(): number;

  // ── Orders & Events ─────────────────────────────────────────────────────────

  /** Snapshot of all pending entry/close orders. */
  getPendingOrders(): Order[];

  /** Snapshot of all pending exit orders. */
  getPendingExits(): ExitOrder[];

  /** All trade events (order submitted, entry filled, exit filled, etc.). */
  getEvents(): TradeEvent[];

  /** Events appended after `offset` (cursor-based read — the log is append-only). */
  getEventsSince(offset: number): TradeEvent[];

  /** Current length of the trade event log (use as the next cursor). */
  getEventCount(): number;
}

// ── IBrokerStateInjection ────────────────────────────────────────────────────────
// Called by BrokerStateSync to reconcile engine state with broker-authoritative data.

/**
 * Broker state injection for live mode reconciliation.
 * Used by: BrokerStateSync.
 */
export interface IBrokerStateInjection {
  /** Inject a broker-reported fill (open, close, or pyramid). */
  recordExternalFill(
    entryId: string,
    direction: Direction,
    fillPrice: number,
    qty: number,
    barIndex: number,
    commission: number,
    brokerOrderId: string,
  ): void;

  /** Record that a broker-side order was cancelled or rejected. */
  recordExternalCancel(orderId: string): void;

  /** Override engine cash with broker-reported balance. */
  setExternalCash(cash: number): void;

  /** Reconcile open trades with broker-reported positions. */
  syncExternalPositions(positions: Array<{
    entryId: string;
    direction: Direction;
    entryPrice: number;
    qty: number;
    openedAt: number;
    symbol?: string;
  }>): void;

  /** Record a closed trade from broker trade history. */
  recordExternalClose(
    entryId: string,
    direction: Direction,
    entryPrice: number,
    exitPrice: number,
    qty: number,
    entryBar: number,
    exitBar: number,
    commission: number,
    symbol?: string,
  ): void;
}

// ── IRiskManagement ──────────────────────────────────────────────────────────────
// Called by risk.* builtins.

/**
 * Risk management configuration from script-level risk.* calls.
 * Used by: risk.* builtins.
 */
export interface IRiskManagement {
  /** Set direction-specific intraday loss limit. */
  setRiskAllowEntryIn(direction: Direction, value: number, valueType: RiskValueType): void;

  /** Set max consecutive losing days before trading halts. */
  setRiskMaxConsLossDays(value: number): void;

  /** Set max equity drawdown before trading halts. */
  setRiskMaxDrawdown(value: number, valueType: RiskValueType): void;

  /** Set max intraday realized loss before entries are blocked. */
  setRiskMaxIntradayFilledLoss(value: number, valueType: RiskValueType): void;

  /** Set max intraday total loss (realized + unrealized) before entries are blocked. */
  setRiskMaxIntradayLoss(value: number, valueType: RiskValueType): void;
}

// ── ITradeEngine (composite) ─────────────────────────────────────────────────────

/**
 * Composite interface for a trade execution engine.
 *
 * Implementations:
 * - `SimEngine` — MT5 hedging–compatible simulation engine with parallel positions and ticket-based closing
 * - `LiveEngine` — Broker-authoritative live trading engine (no fill simulation)
 *
 * Most consumers should depend on the narrower interfaces rather than this composite:
 * - SimBroker           → IOrderSubmission & IStateQuery
 * - BrokerStateSync     → IBrokerStateInjection & IStateQuery
 * - risk.* builtins → IStateQuery & IRiskManagement
 * - Interpreter         → IBarProcessing & IStateQuery
 */
export interface ITradeEngine
  extends IOrderSubmission, IBarProcessing, IStateQuery,
          IBrokerStateInjection, IRiskManagement {
  /** Inject the Run Journal logger for structured event emission (optional; SimEngine only). */
  setRunLogger?(logger: RunLogger | null): void;
}
