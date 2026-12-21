// ── Execution Strategy Interfaces ─────────────────────────────────────────────────
// Defines the pluggable strategy axes for SimEngine:
// - PositionStrategy: how positions are tracked (netting, hedging, isolated, cross)
// - FillStrategy: how orders match against market data (bar-touch, bar-close, etc.)
// - FeeStrategy: how commissions are calculated (none, per-lot, maker-taker, etc.)
// - MarginStrategy: leverage, liquidation, funding (none, simple, reg-t, funding-rate)

import type { Candle } from '@quantscript/data';
import type { Direction, Order, ExitOrder, Trade, StrategyConfig } from '../types.ts';

// ── Position Strategy ─────────────────────────────────────────────────────────────

/**
 * Position model: how positions are tracked per symbol.
 * 
 * - netting: one position per symbol, opposing orders close/reduce
 * - hedging: multiple positions per symbol allowed
 * - isolated: hedging with independent margin per position
 * - cross: shared equity across positions
 */
export interface PositionStrategy {
  readonly model: 'netting' | 'hedging' | 'isolated' | 'cross';

  /**
   * Can a new order create a second position on the same symbol?
   * Returns false for netting (must close first), true for hedging/isolated/cross.
   * Note: pyramiding enforcement removed — trade.* API requires explicit position management.
   */
  canOpenParallelPosition(direction: Direction, trades: Trade[]): boolean;

  /**
   * How to handle an opposing order when a position exists.
   * - 'close': close existing position (netting)
   * - 'hedge': open new position alongside (hedging)
   * - 'reject': reject the order
   */
  resolveOpposingOrder(existing: Trade[], newOrder: Order): 'close' | 'hedge' | 'reject';

  /**
   * Select which trades to close when closing a position.
   * Implements FIFO, LIFO, or average close rules.
   */
  selectTradesToClose(trades: Trade[], qty: number, rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[];
}

// ── Fill Strategy ─────────────────────────────────────────────────────────────────

/** Result of processing a single order against a bar. */
export interface FillResult {
  order: Order;
  fillPrice: number;
  fillQty: number;
  /** Whether this is a partial fill (order not fully filled). */
  partial: boolean;
}

/** Result of processing an exit order against a bar. */
export interface ExitResult {
  exit: ExitOrder;
  trade: Trade;
  triggerType: 'stop' | 'limit' | 'profit' | 'loss' | 'trailing';
  triggerPrice: number;
  fillPrice: number;
  fillQty: number;
}

/**
 * Fill model: how orders match against market data.
 * 
 * - bar-touch: fill if price touches level within bar OHLC (current behavior)
 * - bar-close: fill only at next bar's open
 * - mark-price: fill at mark price (crypto futures)
 * - orderbook: match against L2 depth (future, requires tick data)
 */
export interface FillStrategy {
  readonly model: 'bar-touch' | 'bar-wake' | 'bar-close' | 'mark-price' | 'orderbook';

  /**
   * Process pending orders against a bar, returning fill results.
   * Called by SimEngine.beginBar() for each bar.
   */
  processBar(
    bar: Candle,
    pendingOrders: Order[],
    config: StrategyConfig,
  ): FillResult[];

  /**
   * Process exit orders against a bar, returning triggered exits.
   * Handles SL/TP/trailing stop logic. `prevBar` is the bar immediately before
   * `bar` (if any), provided so close-evaluated models can act on the next open.
   */
  processExits(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    config: StrategyConfig,
    prevBar?: Candle,
  ): ExitResult[];

  /**
   * Update trailing stop prices for pending exits.
   * Called each bar to adjust trailing levels.
   */
  updateTrailingStops?(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    config: StrategyConfig,
  ): void;
}

// ── Fee Strategy ──────────────────────────────────────────────────────────────────

/**
 * Fee model: how commissions are calculated.
 * 
 * - none: zero commission
 * - per-lot: fixed fee per lot/contract (MT5 brokers)
 * - percent: percentage of fill notional
 * - maker-taker: different rates for maker/taker (crypto exchanges)
 * - per-share: per-share commission + SEC fee (US equities)
 * - tiered: volume-based tiers (IBKR)
 */
export interface FeeStrategy {
  readonly model: 'none' | 'per-lot' | 'percent' | 'maker-taker' | 'per-share' | 'tiered';

  /**
   * Calculate the commission for a fill. Consulted on BOTH entry and exit
   * fills, so the model must be expressible without an Order object (exit
   * paths only know the trade being closed).
   * @param symbol - The filled symbol (for contract-size lookup); may be undefined
   * @param fillPrice - The price at which the fill occurs
   * @param fillQty - The quantity being filled
   * @param isMaker - Whether this is a maker fill (for maker-taker models)
   * @param direction - Fill direction (for side-dependent models like SEC fees)
   * @returns The commission amount in account currency
   */
  calculateFee(
    symbol: string | undefined,
    fillPrice: number,
    fillQty: number,
    isMaker: boolean,
    config: StrategyConfig,
    direction?: Direction,
  ): number;
}

// ── Margin Strategy ───────────────────────────────────────────────────────────────

/** Event emitted when a position is liquidated. */
export interface LiquidationEvent {
  trade: Trade;
  liquidationPrice: number;
  reason: 'margin-call' | 'stop-out' | 'mark-price';
  barIndex: number;
}

/**
 * Margin model: leverage, liquidation, funding.
 * 
 * - none: cash-only, no leverage, no liquidation
 * - simple: notional / leverage, stop-out at margin call
 * - reg-t: initial 50%, maintenance 25%, PDT rule (US equities)
 * - funding-rate: mark-price liquidation + periodic funding (crypto futures)
 * - portfolio: risk-based margin across correlated positions (IBKR)
 */
export interface MarginStrategy {
  readonly model: 'none' | 'simple' | 'reg-t' | 'funding-rate' | 'portfolio';

  /**
   * Calculate required margin for a position.
   * @param position - The open trade
   * @param price - Current market price
   * @param leverage - Configured leverage
   * @returns Required margin amount
   */
  calculateMargin(position: Trade, price: number, leverage: number): number;

  /**
   * Check if any position should be liquidated.
   * Returns null if no liquidation needed, or the liquidation event.
   */
  checkLiquidation(
    equity: number,
    positions: Trade[],
    bar: Candle,
    leverage: number,
    barIndex: number,
  ): LiquidationEvent | null;

  /**
   * Apply periodic funding rate (crypto futures only).
   * Returns the total funding payment (positive = received, negative = paid).
   */
  applyFundingRate?(
    positions: Trade[],
    rate: number,
    barTime: number,
  ): number;
}

// ── Composite Execution Strategy ──────────────────────────────────────────────────

/**
 * Composite execution strategy combining all 4 axes.
 * Pre-composed strategies are available in presets.ts.
 */
export interface ExecutionStrategy {
  readonly name: string;
  readonly position: PositionStrategy;
  readonly fill: FillStrategy;
  readonly fee: FeeStrategy;
  readonly margin: MarginStrategy;
}

// ── Strategy Name Type (for config) ───────────────────────────────────────────────

/** Built-in strategy names that can be selected via config. */
export type BuiltinStrategyName =
  | 'bar-match-netting'
  | 'bar-match-hedging'
  | 'bar-wake-hedging'
  | 'crypto-spot'
  | 'crypto-futures'
  | 'us-equities';
