// ── SimEngine — Simulated order matching and position tracking engine ─────────────

import type { Candle } from '@quantscript/data';
import { LogLevel, type LogTag } from '@quantscript/data';
import type {
  Direction, OrderType, QtyType, RiskValueType, Order, ExitOrder, Trade,
  OrderOutcomeKind, OrderOutcomeRecord, StrategyConfig, EquitySnapshot, TradingResult, TradeEvent, ActivityStats,
} from './types.ts';
import { DEFAULT_STRATEGY_CONFIG, buildSwapWeekdayMultipliers, MONEY_EPSILON, QTY_EPSILON } from './types.ts';
import { computeMetrics } from './metrics.ts';
import type { ITradeEngine, ModifyBracketResult } from './trade-engine.ts';
import type { ExecutionStrategy, FillStrategy, FeeStrategy, MarginStrategy, PositionStrategy } from './strategies/types.ts';
import { BarMatchHedging, getBuiltinStrategy } from './strategies/presets.ts';
import { BarTouchFill, BarCloseFill, MarkPriceFill } from './strategies/fill-strategies.ts';
import { BarWakeFill } from './strategies/bar-wake-fill.ts';
import { NettingPosition, HedgingPosition, IsolatedMarginPosition, CrossMarginPosition } from './strategies/position-strategies.ts';
import { NoFee, PerLotFee, PercentFee, MakerTakerFee, PerShareFee } from './strategies/fee-strategies.ts';
import { NoMargin, SimpleMargin, RegTMargin, FundingRateMargin, PortfolioMargin } from './strategies/margin-strategies.ts';
import { AbstractTradeEngine } from './abstract-trade-engine.ts';
import { getSymbolDefaults } from '@quantscript/data';
import type { TradingEngineSnapshot, RiskStateSnapshot } from './state-snapshot.ts';
import type { RunLogger } from '@quantscript/journal';

/**
 * Comparison tolerance for MONEY values only — cash, equity, margin, commission
 * and P&L — never price/bid/ask triggers (issue #80). Defined in types.ts so the
 * margin models and metrics classifier share the same boundary.
 */

/** Drop explicit-undefined entries so a partial config can never clobber a default. */
function definedEntries<T extends object>(obj: T | undefined): Partial<T> {
  const out: Partial<T> = {};
  if (obj) {
    for (const k of Object.keys(obj) as (keyof T)[]) {
      const v = obj[k];
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

/**
 * Total execution-strategy assembly: every axis resolves to a concrete component.
 * Supplied axes win; any axis left undefined inherits from the base (the
 * config-resolved preset), so a partial strategy can never leave a slot empty (#149).
 */
function completeStrategy(base: ExecutionStrategy, overlay?: Partial<ExecutionStrategy>): ExecutionStrategy {
  if (!overlay) return base;
  return {
    name: overlay.name ?? base.name,
    position: overlay.position ?? base.position,
    fill: overlay.fill ?? base.fill,
    fee: overlay.fee ?? base.fee,
    margin: overlay.margin ?? base.margin,
    capabilities: overlay.capabilities ?? base.capabilities,
  };
}

export class SimEngine extends AbstractTradeEngine implements ITradeEngine {
  config: StrategyConfig;

  // ── Execution Strategy ──────────────────────────────────────────────────────────
  /** The pluggable execution strategy (position, fill, fee, margin models). */
  strategy: ExecutionStrategy;

  // ── Execution Mode ────────────────────────────────────────────────────────────
  executionMode: 'backtest' | 'forwardtest' | 'live' = 'backtest';
  /** Number of bars already processed before current execution (Forwardtest mode gating). */
  forwardtestModeProcessedBarCount = 0;

  // ── Internal State ──────────────────────────────────────────────────────────────
  protected cash: number;
  protected openTrades: Trade[] = [];
  protected closedTrades: Trade[] = [];
  protected pendingOrders: Order[] = [];
  protected pendingExits: ExitOrder[] = [];
  private equityHistory: EquitySnapshot[] = [];
  protected tradeEvents: TradeEvent[] = [];
  protected barTimeMap: Map<number, number> = new Map();
  /** Terminal outcomes of orders that left the working book (fill/reject/cancel). */
  private orderOutcomes: OrderOutcomeRecord[] = [];
  /** Positions force-closed by margin liquidation (stop-out) during the run. */
  private stopOutCount = 0;
  /** Cumulative swap charged (negative) or credited (positive) across all rollovers, deposit currency. */
  private totalSwapCharged = 0;

  // ── Activity Counters (order/fill/volume aggregation for the report) ─────────
  private activityOrders = { market: 0, limit: 0, stop: 0 };
  private activityRejected = { total: 0, reasons: new Map<string, number>() };
  private activityFills = { market: 0, limit: 0, stop: 0, sl: 0, tp: 0 };
  private activityVolume = { lots: 0, units: 0, notional: 0 };

  // ── Risk Management State ─────────────────────────────────────────────────────
  private riskAllowedBuy = true;
  private riskAllowedSell = true;
  private riskHalted = false;
  private riskAllowEntryInValue: number | null = null;
  private riskAllowEntryInType: RiskValueType = 'cash';
  private riskMaxConsLossDays: number | null = null;
  private riskMaxDrawdownValue: number | null = null;
  private riskMaxDrawdownType: RiskValueType = 'cash';
  private riskMaxIntradayFilledLossValue: number | null = null;
  private riskMaxIntradayFilledLossType: RiskValueType = 'cash';
  private riskMaxIntradayLossValue: number | null = null;
  private riskMaxIntradayLossType: RiskValueType = 'cash';
  private intradayRealizedPnl = 0;
  private lastDayKey = '';
  private consecutiveLossDays = 0;
  private currentDayTradeCount = 0;
  private currentDayLossCount = 0;
  private currentDayWinCount = 0;

  protected currentBarIndex = -1;
  private lastProcessedBarIndex = -1;
  private warnedIntrabarIgnored = false;
  private warnedSpreadIgnored = false;
  protected lastBar: Candle | null = null;
  protected nextSeqId = 1;
  private peakEquity = 0;

  // ── Log function (optional, injected from worker) ──────────────────────────────
  protected logFn: ((message: string, level: LogLevel, tag?: LogTag) => void) | null = null;

  // ── Run Journal (optional, injected by the interpreter) ─────────────────────
  /** Structured event logger — fills/closes/cancels emit journal events when set. */
  protected runLogger: RunLogger | null = null;

  /** Inject the Run Journal logger (called by the interpreter's initRunJournal). */
  setRunLogger(logger: RunLogger | null): void {
    this.runLogger = logger;
  }

  constructor(
    config?: Partial<StrategyConfig>,
    logFn?: (message: string, level: LogLevel, tag?: LogTag) => void,
    strategy?: ExecutionStrategy,
  ) {
    super();
    this.config = { ...DEFAULT_STRATEGY_CONFIG, ...definedEntries(config) };
    // Total assembly: explicit axes overlay the config-resolved preset; missing axes inherit.
    this.strategy = completeStrategy(this.resolveStrategyFromConfig(), strategy);

    this.cash = this.config.initialCapital;
    this.peakEquity = this.config.initialCapital;
    if (logFn) this.logFn = logFn;
  }

  /**
   * Resolve the execution strategy from config alone: the executionStrategy
   * preset plus per-axis executionOverrides (position/fill/fee/margin/stop-out). Shared
   * by the constructor and reconfigure so a reconfigured engine is identical to
   * a freshly constructed one (#143).
   */
  private resolveStrategyFromConfig(): ExecutionStrategy {
    let strategy: ExecutionStrategy;
    if (typeof this.config.executionStrategy === 'string') {
      strategy = getBuiltinStrategy(this.config.executionStrategy) ?? BarMatchHedging;
    } else if (this.config.executionStrategy && typeof this.config.executionStrategy === 'object') {
      strategy = completeStrategy(BarMatchHedging, this.config.executionStrategy);
    } else {
      strategy = BarMatchHedging;
    }

    const overrides = (this.config as any).executionOverrides as Record<string, unknown> | undefined;
    const stopOutPercent = typeof overrides?.stop_out_level === 'number' ? overrides.stop_out_level / 100 : 0.5;
    if (overrides) {
      if (overrides.position_model) {
        const position = resolvePositionStrategy(overrides.position_model as string);
        if (position) strategy = { ...strategy, position };
      }
      if (overrides.fill_model) {
        const fill = resolveFillStrategy(overrides.fill_model as string);
        if (fill) strategy = { ...strategy, fill };
      }
      if (overrides.fee_model) {
        const fee = resolveFeeStrategy(overrides.fee_model as string, overrides);
        if (fee) strategy = { ...strategy, fee };
      } else if (typeof overrides.per_lot_fee === 'number') {
        // per_lot_fee alone implies the per-lot fee model at the given rate
        strategy = { ...strategy, fee: new PerLotFee({ perLot: overrides.per_lot_fee }) };
      }
      if (overrides.margin_model) {
        const margin = resolveMarginStrategy(overrides.margin_model as string, { stopOutPercent });
        if (margin) strategy = { ...strategy, margin };
      } else if (typeof overrides.stop_out_level === 'number') {
        // stop_out_level alone must also reach the preset's default margin strategy
        const margin = resolveMarginStrategy(strategy.margin.model, { stopOutPercent });
        if (margin) strategy = { ...strategy, margin };
      }
    }
    return strategy;
  }

  /** Reconfigure the engine with new strategy config, keeping existing logFn. Calls reset(). */
  reconfigure(partial: Partial<StrategyConfig>): void {
    this.config = { ...DEFAULT_STRATEGY_CONFIG, ...definedEntries(partial) };
    this.strategy = this.resolveStrategyFromConfig();
    this.reset();
  }

  /** Set execution mode. In 'forwardtest' mode, order() is gated to only new bars. In 'live' mode, fill simulation is skipped. */
  setExecutionMode(mode: 'backtest' | 'forwardtest' | 'live'): void {
    this.executionMode = mode;
    if (mode === 'backtest') {
      this.forwardtestModeProcessedBarCount = 0;
    }
  }

  /** Check if the current bar should be skipped in Forwardtest mode. */
  private isForwardtestModeOldBar(): boolean {
    return this.executionMode === 'forwardtest' && this.currentBarIndex < this.forwardtestModeProcessedBarCount;
  }

  /** Check if running in Live mode (no fill simulation). */
  private isLiveMode(): boolean {
    return this.executionMode === 'live';
  }

  // ── Public API: Order Submission ──────────────────────────────────────────────

  order(
    id: string,
    direction: Direction,
    qty?: number,
    qtyType?: QtyType,
    limit?: number,
    stop?: number,
    comment?: string,
    symbol?: string,
    stopLoss?: number,
    takeProfit?: number,
  ): void {
    if (this.isForwardtestModeOldBar()) return;
    if (!this.checkRiskAllowed(direction)) {
      this.logDebug(`[TE] order("${id}") ignored: risk management blocked ${direction} order`);
      return;
    }
    // Position-model resolution (netting close/add, hedging) happens at fill time in fillOrder.
    const orderType: OrderType =
      limit != null && stop != null ? 'stop_limit'
      : limit != null ? 'limit'
      : stop != null ? 'stop'
      : 'market';
    // stop_limit is reported in the stop bucket so the activity/snapshot shape stays stable.
    this.activityOrders[orderType === 'stop_limit' ? 'stop' : orderType]++;
    const order: Order = {
      id,
      symbol,
      direction,
      qty: qty ?? 1,  // default qty if not specified
      qtyType: qtyType ?? 'fixed',  // default qty type
      orderType,
      limitPrice: limit,
      stopPrice: stop,
      stopLoss,
      takeProfit,
      comment,
      barIndex: this.currentBarIndex,
      status: 'pending',
      seqId: this.nextSeqId++,
    };
    this.pendingOrders.push(order);
    this.emitEvent('order_submitted', this.currentBarIndex, id, direction, 0, order.qty, `Order submitted: ${orderType} ${direction}`);
    this.logDebug(`[TE] strategy.order("${id}", ${direction}, qty=${order.qty}, type=${orderType}) queued`);
    this.runLogger?.emit('order.submitted', 'DEBUG', 'engine', {
      orderId: id,
      side: direction,
      qty: order.qty,
      orderType,
      limitPrice: limit ?? null,
      stopPrice: stop ?? null,
      barIndex: this.currentBarIndex,
    });
  }

  /** Close a position by its ticket (MT5-style). */
  closeByTicket(ticket: number, qty?: number, comment?: string): void {
    if (this.isForwardtestModeOldBar()) return;
    const trade = this.openTrades.find(t => t.seqId === ticket);
    if (!trade) {
      this.logDebug(`[TE] closeByTicket(${ticket}): no open trade found`);
      return;
    }
    const closeQty = qty != null ? Math.min(qty, trade.qty) : trade.qty;
    const closeDirection: Direction = trade.direction === 'buy' ? 'sell' : 'buy';
    const order: Order = {
      id: `close:ticket:${trade.seqId}`,
      // Inherit the trade's symbol — fee strategies need it to convert base
      // units to lots (PerLotFee falls back to contractSize=1 without it,
      // overcharging XAUUSD closes 100x).
      symbol: trade.symbol,
      direction: closeDirection,
      qty: closeQty,
      qtyType: 'fixed',
      orderType: 'market',
      comment,
      barIndex: this.currentBarIndex,
      status: 'pending',
      seqId: this.nextSeqId++,
    };
    this.pendingOrders.push(order);
    this.logDebug(`[TE] closeByTicket(${ticket}): closing ${closeQty} ${trade.direction} queued`);
    this.runLogger?.emit('order.submitted', 'DEBUG', 'engine', {
      orderId: order.id,
      side: closeDirection,
      qty: closeQty,
      orderType: 'market',
      closesTicket: ticket,
      barIndex: this.currentBarIndex,
    });
  }

  cancel(id: string): void {
    if (this.isForwardtestModeOldBar()) return;
    const pendingOrder = this.pendingOrders.find(o => o.id === id && o.status === 'pending');
    const pendingExit = pendingOrder ? undefined : this.pendingExits.find(e => e.id === id);
    const before = this.pendingOrders.length;
    this.pendingOrders = this.pendingOrders.filter(o => o.id !== id || o.status !== 'pending');
    const cancelled = before - this.pendingOrders.length;
    this.pendingExits = this.pendingExits.filter(e => e.id !== id);
    if (cancelled > 0) {
      const direction = pendingOrder?.direction ?? pendingExit?.direction ?? 'buy';
      if (pendingOrder) this.orderOutcomes.push({ order: { ...pendingOrder }, outcome: 'cancelled' });
      this.emitEvent('order_cancelled', this.currentBarIndex, id, direction, 0, 0, `Order "${id}" cancelled`);
      this.runLogger?.emit('order.cancelled', 'DEBUG', 'engine', {
        orderId: id,
        cancelledCount: cancelled,
        barIndex: this.currentBarIndex,
      });
    }
    this.logDebug(`[TE] strategy.cancel("${id}"): ${cancelled} order(s) cancelled`);
  }

  /**
   * Restore lifecycle state onto the replacement order after a cancel-and-
   * replace modify: keeps the submission bar (createdAt / order age) and, for
   * an already-triggered stop-limit, the trigger latch so the resting limit
   * still fills and stays a maker (#164).
   */
  restoreOrderState(orderId: string, previous: Pick<Order, 'barIndex' | 'triggered' | 'triggeredTime'>): void {
    const order = this.pendingOrders.find(o => o.id === orderId && o.status === 'pending');
    if (!order) return;
    order.barIndex = previous.barIndex;
    if (previous.triggered) {
      order.triggered = true;
      order.triggeredTime = previous.triggeredTime;
    }
  }

  cancelAll(): void {
    if (this.isForwardtestModeOldBar()) return;
    const count = this.pendingOrders.length + this.pendingExits.length;
    this.pendingOrders = [];
    this.pendingExits = [];
    if (count > 0) {
      this.runLogger?.emit('order.cancelled', 'DEBUG', 'engine', {
        orderId: null,
        cancelledCount: count,
        barIndex: this.currentBarIndex,
      });
    }
    this.logDebug(`[TE] strategy.cancelAll(): ${count} order(s) cancelled`);
  }

  /**
   * Modify bracket SL/TP of the position identified by its unique ticket.
   * Validates the requested levels against the current market quote exactly
   * like MT5 does for TRADE_ACTION_SLTP requests — an inverted stop is
   * rejected with retcode 10016 (TRADE_RETCODE_INVALID, "Invalid stops") —
   * and returns an error result instead of silently dropping the legs.
   * On rejection the position's existing brackets are left untouched.
   */
  modifyPosition(ticket: number, options: { stopLoss?: number; takeProfit?: number }): ModifyBracketResult {
    if (this.isForwardtestModeOldBar()) return { ok: true };
    const trade = this.openTrades.find(t => t.ticket === ticket);
    if (!trade) {
      return { ok: false, error: { code: 'NOT_FOUND', message: `Position ticket ${ticket} not found` } };
    }
    if (options.stopLoss == null && options.takeProfit == null) {
      const msg = `modifyPosition requires at least one of stopLoss/takeProfit (ticket ${ticket})`;
      this.emitBrokerWarning(`modifyPosition(ticket ${ticket}) rejected: ${msg}`, {
        code: 'INVALID_PARAM',
        ticket,
        orderId: trade.entryId,
        side: trade.direction,
        barIndex: this.currentBarIndex,
      });
      return { ok: false, error: { code: 'INVALID_PARAM', message: msg } };
    }
    const invalid = this.validateBracketLevels(trade.direction, options.stopLoss, options.takeProfit);
    if (invalid) {
      const msg = `${invalid} (MT5 retcode 10016: Invalid stops)`;
      this.emitBrokerWarning(`modifyPosition(ticket ${ticket}) rejected: ${msg}`, {
        code: 'INVALID_STOP',
        ticket,
        orderId: trade.entryId,
        side: trade.direction,
        stopLoss: options.stopLoss ?? null,
        takeProfit: options.takeProfit ?? null,
        barIndex: this.currentBarIndex,
      });
      return { ok: false, error: { code: 'INVALID_STOP', message: msg } };
    }

    // Remove this position's existing bracket exits (matched by unique ticket
    // so sibling positions sharing an entryId are untouched)
    this.pendingExits = this.pendingExits.filter(
      e => !(e.fromTicket === ticket && (e.id.startsWith(`bracket-sl:`) || e.id.startsWith(`bracket-tp:`)))
    );

    // Create new bracket exits with updated values
    const syntheticOrder: Order = {
      id: trade.entryId,
      direction: trade.direction,
      qty: trade.qty,
      qtyType: 'fixed',
      orderType: 'market',
      stopLoss: options.stopLoss,
      takeProfit: options.takeProfit,
      barIndex: this.currentBarIndex,
      status: 'pending',
      seqId: trade.seqId,
    };
    this.createBracketExits(syntheticOrder, trade, this.currentBarIndex, null);
    this.logDebug(`[TE] modifyPosition(ticket ${ticket}): SL=${options.stopLoss ?? 'none'}, TP=${options.takeProfit ?? 'none'}`);
    return { ok: true };
  }

  /**
   * Emit a broker.warning journal event (plus WARN log). Public so SimBroker
   * can journal its own rejections through the engine's run logger — every
   * broker error leaves a journal trace even when the strategy ignores the
   * returned error result.
   */
  emitBrokerWarning(message: string, data: Record<string, unknown>): void {
    this.logWarn(`[broker] ${message}`);
    this.runLogger?.emit('broker.warning', 'WARN', 'engine', { message, ...data });
  }

  /** Record a rejected order placement for the run report counter. */
  recordRejectedOrder(reason: string): void {
    const key = reason || 'unknown';
    this.activityRejected.total++;
    this.activityRejected.reasons.set(key, (this.activityRejected.reasons.get(key) ?? 0) + 1);
  }

  private topRejectionReason(): string | null {
    let top: string | null = null;
    let topCount = 0;
    for (const [reason, count] of this.activityRejected.reasons) {
      if (count > topCount) {
        top = reason;
        topCount = count;
      }
    }
    return top;
  }

  /**
   * Current bid/ask derived from the last bar, mirroring SimBroker.getQuotes
   * (single-symbol engines; spread/candlePrice from config).
   */
  private currentQuotes(): { bid: number; ask: number } {
    const last = this.lastBar?.close ?? 0;
    if (last <= 0) return { bid: 0, ask: 0 };
    const s = this.config.spread ?? 0;
    if (this.config.candlePrice === 'bid') {
      return { bid: last, ask: last + s };
    }
    return { bid: last - s / 2, ask: last + s / 2 };
  }

  /**
   * Directional validation of bracket SL/TP against the current market quote,
   * mirroring MT5 stop validation (retcode 10016 "Invalid stops" on
   * violation):
   *   BUY position:  TP above ask, SL below bid
   *   SELL position: TP below bid, SL above ask
   * Note this is deliberately current-price based (not entry-price based):
   * a basket TP may legitimately cross a leg's entry once price has moved.
   * Returns an error message, or null when the levels are valid. When no
   * quote exists yet (before the first bar), validation is skipped.
   */
  private validateBracketLevels(direction: Direction, stopLoss?: number, takeProfit?: number): string | null {
    const { bid, ask } = this.currentQuotes();
    if (bid <= 0 || ask <= 0) return null;
    if (direction === 'buy') {
      if (takeProfit != null && takeProfit <= ask) {
        return `takeProfit ${takeProfit} must be above current ask ${ask} for a buy position`;
      }
      if (stopLoss != null && stopLoss >= bid) {
        return `stopLoss ${stopLoss} must be below current bid ${bid} for a buy position`;
      }
    } else {
      if (takeProfit != null && takeProfit >= bid) {
        return `takeProfit ${takeProfit} must be below current bid ${bid} for a sell position`;
      }
      if (stopLoss != null && stopLoss <= ask) {
        return `stopLoss ${stopLoss} must be above current ask ${ask} for a sell position`;
      }
    }
    return null;
  }

  // ── Per-Bar Processing ─────────────────────────────────────────────────────────

  beginBar(bar: Candle, barIndex: number, intrabars?: Candle[]): void {
    const prevBar = this.lastBar;
    this.currentBarIndex = barIndex;
    this.lastBar = bar;
    this.barTimeMap.set(barIndex, bar.time);

    // Detect day boundary transitions for risk management
    this.updateDayTransition(prevBar);

    // A replayed bar already has a snapshot. Marking today's positions at
    // its historical price would rewrite the equity peak and drawdown.
    if (this.isForwardtestModeOldBar()) return;

    if (barIndex === this.lastProcessedBarIndex) {
      this.updateEquitySnapshot(bar, barIndex);
      return;
    }
    this.lastProcessedBarIndex = barIndex;

    // Live mode: no fill simulation. Orders remain pending for the BrokerStateSync
    // to collect and dispatch to the real broker. Trailing stops are still updated
    // so that exit levels are current for the coordinator to construct broker orders.
    if (this.isLiveMode()) {
      this.updateTrailingStops(bar);
      this.updateEquitySnapshot(bar, barIndex);
      return;
    }

    // Intrabar simulation: step through the finer-timeframe sub-bars composing
    // this bar so fills/exits trigger on the actual intra-bar price sequence.
    // Only meaningful for the bar-touch fill model; other fill models define
    // their own timing (bar-close/mark-price) and would change meaning.
    const spreadAware = this.strategy.fill.model === 'bar-touch' || this.strategy.fill.model === 'bar-wake';
    if ((this.config.spread ?? 0) > 0 && !spreadAware && !this.warnedSpreadIgnored) {
      this.warnedSpreadIgnored = true;
      this.logWarn(`[TE] spread ignored: spread simulation requires fill_model "bar-touch" or "bar-wake" (current: "${this.strategy.fill.model}")`);
    }
    if (intrabars && intrabars.length > 0) {
      if (this.strategy.fill.model === 'bar-touch') {
        for (const sub of intrabars) {
          this.processExits(sub, barIndex);
          this.checkMarginLiquidation(sub, barIndex);
          this.processOrders(sub, barIndex);
          this.updateTrailingStops(sub);
        }
        this.updateEquitySnapshot(bar, barIndex);
        return;
      }
      if (!this.warnedIntrabarIgnored) {
        this.warnedIntrabarIgnored = true;
        this.logWarn(`[TE] fill_timeframe ignored: intrabar simulation requires fill_model "bar-touch" (current: "${this.strategy.fill.model}")`);
      }
    }

    this.processExits(bar, barIndex, prevBar);
    this.checkMarginLiquidation(bar, barIndex);
    this.processOrders(bar, barIndex);
    this.updateTrailingStops(bar);
    this.updateEquitySnapshot(bar, barIndex);
  }

  /** Alias for beginBar — process a single bar (SDK convenience; absent from the lang engine). */
  processBar(bar: Candle): void {
    this.beginBar(bar, this.currentBarIndex + 1);
  }

  /**
   * Check margin requirements and liquidate positions if needed.
   * Loops until no more liquidations are triggered (cascading margin).
   */
  private checkMarginLiquidation(bar: Candle, barIndex: number): void {
    let safetyCounter = 0;
    while (safetyCounter++ < 50) {
      const equity = this.getAccountEquity(bar);
      const liquidation = this.strategy.margin.checkLiquidation(
        equity, this.openTrades, bar, this.config.leverage, barIndex,
      );
      if (!liquidation) break;

      const liqDirection = liquidation.trade.direction === 'buy' ? 'sell' : 'buy';
      const liqCommission = this.feeFor(liquidation.trade.symbol, liquidation.liquidationPrice, liquidation.trade.qty, liqDirection);
      const closedLeg = this.closeTrade(liquidation.trade, liquidation.liquidationPrice, liquidation.trade.qty, barIndex, liqCommission);
      if (closedLeg) {
        this.stopOutCount++;
        const legQty = closedLeg.closeQty ?? closedLeg.qty;
        this.emitEvent('exit_filled', barIndex, closedLeg.entryId, closedLeg.direction, liquidation.liquidationPrice, legQty,
          `Liquidation (${liquidation.reason}) ticket ${closedLeg.seqId} "${closedLeg.entryId}" @ ${liquidation.liquidationPrice.toFixed(2)}, PnL: ${closedLeg.pnl.toFixed(2)}`, closedLeg.pnl, liqCommission);
        this.logDebug(
          `[TE bar ${barIndex}] LIQUIDATION (${liquidation.reason}): ` +
          `ticket ${closedLeg.seqId} "${closedLeg.entryId}" ` +
          `${closedLeg.direction} @ ${this.formatPrice(liquidation.liquidationPrice, closedLeg.symbol)}`
        );
        this.runLogger?.emit('position.closed', 'WARN', 'engine', {
          ticket: closedLeg.seqId,
          orderId: closedLeg.entryId,
          side: closedLeg.direction,
          qty: legQty,
          price: liquidation.liquidationPrice,
          pnl: closedLeg.pnl,
          reason: `liquidation:${liquidation.reason}`,
          barIndex,
        });
        this.runLogger?.emit('trade.filled', 'INFO', 'engine', {
          kind: 'liquidation',
          ticket: closedLeg.seqId,
          orderId: closedLeg.entryId,
          side: closedLeg.direction,
          qty: legQty,
          price: liquidation.liquidationPrice,
          pnl: closedLeg.pnl,
          comment: closedLeg.comment ?? null,
          barIndex,
        });
      }
    }
  }

  // ── Finalize ────────────────────────────────────────────────────────────────────

  finalize(): TradingResult {
    const allOpenTrades = [...this.openTrades];
    const openCount = allOpenTrades.length;
    let endOfDataAutoCloseCount = 0;

    // ── Pre-close diagnostic: show floating state at end of chart ─────────────
    if (this.lastBar && openCount > 0) {
      const floatingPnl = this.getOpenProfit(this.lastBar);
      const buyCount  = allOpenTrades.filter(t => t.direction === 'buy').length;
      const sellCount = allOpenTrades.filter(t => t.direction === 'sell').length;
      const posSize    = this.getPositionSize();
      this.logDebug(`[TE] End of data: ${openCount} open trade(s) — ${buyCount} buy, ${sellCount} sell, net qty=${posSize.toFixed(4)}`);
      this.logDebug(`[TE] Floating PnL: ${floatingPnl.toFixed(2)} (unrealized, before auto-close)`);

      const justClosed: Trade[] = [];
      for (const trade of allOpenTrades) {
        // Close at the exit-side price: longs at bid, shorts at ask.
        const exitPrice = this.exitMarkPrice(trade.direction, this.lastBar.close);
        const exitCommission = this.feeFor(trade.symbol, exitPrice, trade.qty,
          trade.direction === 'buy' ? 'sell' : 'buy');
        const closedLeg = this.closeTrade(trade, exitPrice, trade.qty, this.currentBarIndex, exitCommission);
        if (closedLeg) {
          justClosed.push(closedLeg);
          this.emitEvent('exit_filled', this.currentBarIndex, closedLeg.entryId, closedLeg.direction, exitPrice, closedLeg.closeQty ?? closedLeg.qty,
            `End-of-data auto-close ticket ${closedLeg.seqId} "${closedLeg.entryId}" @ ${exitPrice.toFixed(2)}, PnL: ${closedLeg.pnl.toFixed(2)}`, closedLeg.pnl, exitCommission);
        }
      }
      endOfDataAutoCloseCount = openCount;

      // Classify the just-closed trades
      const winners = justClosed.filter(t => t.pnl > MONEY_EPSILON);
      const losers  = justClosed.filter(t => t.pnl <= MONEY_EPSILON);
      const winPnl  = winners.reduce((s, t) => s + t.pnl, 0);
      const lossPnl = losers.reduce((s, t) => s + t.pnl, 0);
      this.logDebug(`[TE] Auto-closed ${openCount} trade(s): ${winners.length} winner(s) +${winPnl.toFixed(2)}, ${losers.length} loser(s) ${lossPnl.toFixed(2)}`);

      // Journal: one warning noting the auto-close, plus per-trade close events
      this.runLogger?.emit('broker.warning', 'NOTICE', 'engine', {
        message: `End of data: auto-closed ${openCount} open trade(s) at last bar close`,
        floatingPnlBeforeClose: floatingPnl,
        barIndex: this.currentBarIndex,
      });
      for (const ct of justClosed) {
        this.runLogger?.emit('position.closed', 'NOTICE', 'engine', {
          ticket: ct.seqId,
          orderId: ct.entryId,
          side: ct.direction,
          qty: ct.closeQty ?? ct.qty,
          price: ct.exitPrice ?? null,
          pnl: ct.pnl,
          reason: 'end_of_data_auto_close',
          barIndex: this.currentBarIndex,
        });
        this.runLogger?.emit('trade.filled', 'INFO', 'engine', {
          kind: 'end_of_data',
          ticket: ct.seqId,
          orderId: ct.entryId,
          side: ct.direction,
          qty: ct.closeQty ?? ct.qty,
          price: ct.exitPrice ?? null,
          pnl: ct.pnl,
          comment: ct.comment ?? null,
          barIndex: this.currentBarIndex,
        });
      }
    } else {
      this.logDebug(`[TE] End of data: no open trades — all positions already closed.`);
    }

    // Always push a fresh equity snapshot after all positions are closed.
    // This ensures finalEquity reflects only realized P&L (consistent with metrics).
    // Remove a stale snapshot for the same bar to avoid duplicates in the equity curve.
    if (this.lastBar) {
      if (
        this.equityHistory.length > 0 &&
        this.equityHistory[this.equityHistory.length - 1].barIndex === this.currentBarIndex
      ) {
        this.equityHistory.pop();
      }
      this.updateEquitySnapshot(this.lastBar, this.currentBarIndex);
    }

    // Emit final-day account snapshot (covers the last partial day)
    if (this.runLogger && this.equityHistory.length > 0) {
      const snap = this.equityHistory[this.equityHistory.length - 1];
      this.runLogger.emit('account.snapshot', 'INFO', 'engine', {
        time: snap.time,
        equity: snap.equity,
        cash: snap.cash,
        openProfit: snap.openProfit,
        netProfit: snap.netProfit,
        drawdown: snap.drawdown,
        positionSize: snap.positionSize,
        notional: snap.notional,
        marginUsed: snap.marginUsed,
      });
    }

    const metrics = computeMetrics(this.closedTrades, this.equityHistory, this.config.initialCapital);
    const lastSnapshot = this.equityHistory.length > 0
      ? this.equityHistory[this.equityHistory.length - 1]
      : null;

    return {
      trades: [...this.closedTrades].sort((a, b) => a.seqId - b.seqId),
      equityCurve: [...this.equityHistory],
      metrics,
      openTrades: [],
      closedTrades: [...this.closedTrades],
      finalEquity: lastSnapshot ? lastSnapshot.equity : this.cash,
      finalPositionSize: 0,
      initialCapital: this.config.initialCapital,
      stopOutCount: this.stopOutCount,
      endOfDataAutoCloseCount,
      activity: {
        ordersPlaced: {
          total: this.activityOrders.market + this.activityOrders.limit + this.activityOrders.stop,
          market: this.activityOrders.market,
          limit: this.activityOrders.limit,
          stop: this.activityOrders.stop,
        },
        rejected: {
          total: this.activityRejected.total,
          topReason: this.topRejectionReason(),
        },
        fills: {
          total: this.activityFills.market + this.activityFills.limit + this.activityFills.stop + this.activityFills.sl + this.activityFills.tp,
          market: this.activityFills.market,
          limit: this.activityFills.limit,
          stop: this.activityFills.stop,
          sl: this.activityFills.sl,
          tp: this.activityFills.tp,
        },
        volume: { ...this.activityVolume },
      },
    };
  }

  // ── Getters (most inherited from AbstractTradeEngine) ─────────────────────────────

  /** Max runup: peak open profit during a closed trade. */
  getClosedTradeMaxRunup(index: number): number | undefined {
    const trade = this.closedTrades[index];
    if (!trade) return undefined;
    return this.computePeakMetric(trade, 'runup');
  }

  /** Max drawdown: peak open loss during a closed trade. */
  getClosedTradeMaxDrawdown(index: number): number | undefined {
    const trade = this.closedTrades[index];
    if (!trade) return undefined;
    return this.computePeakMetric(trade, 'drawdown');
  }

  /** Terminal outcomes of orders that left the working book, in completion order. */
  getOrderOutcomes(): OrderOutcomeRecord[] {
    return this.orderOutcomes.map(r => ({ order: { ...r.order }, outcome: r.outcome }));
  }

  // ── Bar Time Lookup (inherited: getBarTime, getOpenTrade*, getClosedTrade*) ──────

  /**
   * Reset all mutable state for re-use across executions.
   * Retains the config and logFn, but clears trades, orders, history, and counters.
   */
  reset(): void {
    this.cash = this.config.initialCapital;
    this.openTrades = [];
    this.closedTrades = [];
    this.pendingOrders = [];
    this.pendingExits = [];
    this.equityHistory = [];
    this.tradeEvents = [];
    this.orderOutcomes = [];
    this.barTimeMap = new Map();
    this.stopOutCount = 0;
    this.netProfitSum = 0;
    this.winTradeCount = 0;
    this.lossTradeCount = 0;
    this.evenTradeCount = 0;
    this.totalSwapCharged = 0;
    this.activityOrders = { market: 0, limit: 0, stop: 0 };
    this.activityRejected = { total: 0, reasons: new Map() };
    this.activityFills = { market: 0, limit: 0, stop: 0, sl: 0, tp: 0 };
    this.activityVolume = { lots: 0, units: 0, notional: 0 };
    // Reset risk state
    this.riskAllowedBuy = true;
    this.riskAllowedSell = true;
    this.riskHalted = false;
    this.riskAllowEntryInValue = null;
    this.riskMaxConsLossDays = null;
    this.riskMaxDrawdownValue = null;
    this.riskMaxIntradayFilledLossValue = null;
    this.riskMaxIntradayLossValue = null;
    this.intradayRealizedPnl = 0;
    this.lastDayKey = '';
    this.consecutiveLossDays = 0;
    this.currentDayTradeCount = 0;
    this.currentDayLossCount = 0;
    this.currentDayWinCount = 0;
    this.currentBarIndex = -1;
    this.lastProcessedBarIndex = -1;
    this.lastBar = null;
    this.nextSeqId = 1;
    this.peakEquity = this.config.initialCapital;
    for (const listener of this.resetListeners) listener();
  }

  // ── Getters inherited from AbstractTradeEngine ──────────────────────────────────
  // getPositionAvgPrice, getWinTradeCount, getLossTradeCount, getEvents,
  // getOpenTrades, getPendingOrders, getPendingExits, clearAllPending,
  // setExternalCash, syncExternalPositions, emitEvent, log

  // ── Live Mode: Broker State Injection ──────────────────────────────────────────
  // These methods are called by the BrokerStateSync to reconcile engine state
  // with broker-authoritative data. In live mode, the engine does not simulate fills;
  // open positions are synced from the broker via syncExternalPositions().

  /**
   * Record that a broker-side order was cancelled or rejected.
   * Removes the corresponding pending order from the engine.
   */
  recordExternalCancel(orderId: string): void {
    const pendingOrder = this.pendingOrders.find(o => o.id === orderId);
    const pendingExit = pendingOrder ? undefined : this.pendingExits.find(e => e.id === orderId);
    const before = this.pendingOrders.length;
    this.pendingOrders = this.pendingOrders.filter(o => o.id !== orderId);
    const cancelled = before - this.pendingOrders.length;
    this.pendingExits = this.pendingExits.filter(e => e.id !== orderId);
    if (cancelled > 0) {
      const direction = pendingOrder?.direction ?? pendingExit?.direction ?? 'buy';
      if (pendingOrder) this.orderOutcomes.push({ order: { ...pendingOrder }, outcome: 'cancelled' });
      this.emitEvent('order_cancelled', this.currentBarIndex, orderId, direction, 0, 0,
        `External cancel "${orderId}"`);
      this.logDebug(`[TE] External cancel: "${orderId}"`);
    }
  }

  // setExternalCash and syncExternalPositions inherited from AbstractTradeEngine

  /**
   * Record a closed trade from broker trade history.
   * Adds to closedTrades for metrics computation.
   */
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
  ): void {
    const priceDiff = direction === 'buy' ? exitPrice - entryPrice : entryPrice - exitPrice;
    const grossPnl = priceDiff * qty;
    const rawNetPnl = grossPnl - commission;
    const netPnl = Math.abs(rawNetPnl) <= MONEY_EPSILON ? 0 : rawNetPnl;

    const trade: Trade = {
      ticket: this.nextSeqId++,
      entryId,
      symbol,
      direction,
      entryPrice,
      exitPrice,
      qty,
      closeQty: qty,
      entryBar,
      exitBar,
      pnl: netPnl,
      grossPnl,
      commission,
      status: 'closed',
      seqId: this.nextSeqId - 1,
    };
    this.closedTrades.push(trade);

    // Track intraday realized PnL and daily trade stats
    this.intradayRealizedPnl += netPnl;
    this.currentDayTradeCount++;
    if (netPnl > MONEY_EPSILON) this.currentDayWinCount++;
    else this.currentDayLossCount++;

    // Update cash
    if (direction === 'buy') {
      this.cash += exitPrice * qty - commission;
    } else {
      this.cash -= exitPrice * qty + commission;
    }

    this.emitEvent('exit_filled', exitBar, entryId, direction, exitPrice, qty,
      `External close "${entryId}" at ${exitPrice.toFixed(2)}, PnL: ${netPnl.toFixed(2)}`, netPnl, commission);
    this.logDebug(`[TE] External close: "${entryId}" ${direction} ${qty} @ ${this.formatPrice(exitPrice, symbol)}, PnL: ${netPnl.toFixed(2)}`);
  }

  // ── Risk Management API (called by risk.* builtins) ────────────────────

  /** Set direction-specific intraday loss limit. */
  setRiskAllowEntryIn(direction: Direction, value: number, valueType: RiskValueType): void {
    this.riskAllowEntryInValue = value;
    this.riskAllowEntryInType = valueType;
    // Reset direction flags — they'll be checked on next entry
    if (direction === 'buy' || direction === 'sell') {
      this.riskAllowedBuy = direction !== 'buy' ? true : this.riskAllowedBuy;
      this.riskAllowedSell = direction !== 'sell' ? true : this.riskAllowedSell;
    }
  }

  /** Set max consecutive losing days before trading halts. */
  setRiskMaxConsLossDays(value: number): void {
    this.riskMaxConsLossDays = value;
  }

  /** Set max equity drawdown before trading halts. */
  setRiskMaxDrawdown(value: number, valueType: RiskValueType): void {
    this.riskMaxDrawdownValue = value;
    this.riskMaxDrawdownType = valueType;
  }

  /** Set max intraday realized loss before all entries are blocked. */
  setRiskMaxIntradayFilledLoss(value: number, valueType: RiskValueType): void {
    this.riskMaxIntradayFilledLossValue = value;
    this.riskMaxIntradayFilledLossType = valueType;
  }

  /** Set max intraday total loss (realized + unrealized) before all entries are blocked. */
  setRiskMaxIntradayLoss(value: number, valueType: RiskValueType): void {
    this.riskMaxIntradayLossValue = value;
    this.riskMaxIntradayLossType = valueType;
  }

  /** Resolve a risk threshold to an absolute cash amount. */
  private resolveRiskValue(value: number, valueType: RiskValueType, bar?: Candle): number {
    if (valueType === 'percent_of_equity') {
      const equity = bar ? this.getEquity(bar) : this.config.initialCapital;
      return (value / 100) * equity;
    }
    return value;
  }

  /** Check all risk constraints. Returns false if entry should be blocked. */
  checkRiskAllowed(direction: Direction): boolean {
    if (this.riskHalted) return false;

    // Max drawdown check (halts all trading)
    if (this.riskMaxDrawdownValue != null) {
      const threshold = this.resolveRiskValue(this.riskMaxDrawdownValue, this.riskMaxDrawdownType, this.lastBar ?? undefined);
      const drawdown = this.peakEquity - this.getAccountEquity(this.lastBar ?? { time: 0, open: 0, high: 0, low: 0, close: 0, volume: null });
      if (drawdown >= threshold - MONEY_EPSILON) {
        if (!this.riskHalted) {
          this.riskHalted = true;
          this.logWarn(`[TE] RISK: Max drawdown breached (${drawdown.toFixed(2)} >= ${threshold.toFixed(2)}). Trading halted.`);
        }
        return false;
      }
    }

    // Consecutive loss days check (halts all trading)
    if (this.riskMaxConsLossDays != null && this.consecutiveLossDays >= this.riskMaxConsLossDays) {
      this.logWarn(`[TE] RISK: ${this.consecutiveLossDays} consecutive loss days (limit: ${this.riskMaxConsLossDays}). Trading halted.`);
      this.riskHalted = true;
      return false;
    }

    // Max intraday filled loss check (blocks all entries)
    if (this.riskMaxIntradayFilledLossValue != null) {
      const threshold = this.resolveRiskValue(this.riskMaxIntradayFilledLossValue, this.riskMaxIntradayFilledLossType, this.lastBar ?? undefined);
      if (this.intradayRealizedPnl <= -threshold + MONEY_EPSILON) {
        this.logDebug(`[TE] RISK: Intraday filled loss (${this.intradayRealizedPnl.toFixed(2)}) exceeded limit (${(-threshold).toFixed(2)}). All entries blocked.`);
        return false;
      }
    }

    // Max intraday total loss check (blocks all entries)
    if (this.riskMaxIntradayLossValue != null) {
      const threshold = this.resolveRiskValue(this.riskMaxIntradayLossValue, this.riskMaxIntradayLossType, this.lastBar ?? undefined);
      const totalIntradayLoss = -this.intradayRealizedPnl - this.getOpenProfit(this.lastBar ?? { time: 0, open: 0, high: 0, low: 0, close: 0, volume: null });
      if (totalIntradayLoss >= threshold - MONEY_EPSILON) {
        this.logDebug(`[TE] RISK: Intraday total loss (${totalIntradayLoss.toFixed(2)}) exceeded limit (${threshold.toFixed(2)}). All entries blocked.`);
        return false;
      }
    }

    // Direction-specific allow_entry_in check
    if (this.riskAllowEntryInValue != null) {
      const threshold = this.resolveRiskValue(this.riskAllowEntryInValue, this.riskAllowEntryInType, this.lastBar ?? undefined);
      if (this.intradayRealizedPnl <= -threshold + MONEY_EPSILON) {
        if (direction === 'buy') this.riskAllowedBuy = false;
        if (direction === 'sell') this.riskAllowedSell = false;
      }
    }

    if (direction === 'buy' && !this.riskAllowedBuy) {
      this.logDebug(`[TE] RISK: Buy entries blocked by allow_entry_in (intraday loss limit breached).`);
      return false;
    }
    if (direction === 'sell' && !this.riskAllowedSell) {
      this.logDebug(`[TE] RISK: Sell entries blocked by allow_entry_in (intraday loss limit breached).`);
      return false;
    }

    return true;
  }

  /** Detect day boundary transitions and reset intraday risk state. */
  private updateDayTransition(prevBar: Candle | null): void {
    // Replaying history must not rewind the rollover clock or reset daily risk.
    if (!this.lastBar || this.isForwardtestModeOldBar()) return;
    const dayKey = new Date(this.lastBar.time * 1000).toISOString().slice(0, 10);
    if (this.lastDayKey && dayKey !== this.lastDayKey) {
      // Charge MT5-style swap on positions carried across the day boundary,
      // before this day's orders process.
      this.chargeSwaps(prevBar);
      // Emit account snapshot to journal at configured frequency
      if (this.runLogger && this.equityHistory.length > 0) {
        const freq = this.runLogger.config.snapshotFrequency ?? 'daily';
        const isMonthBoundary = dayKey.slice(0, 7) !== this.lastDayKey.slice(0, 7);
        if (freq === 'monthly' ? isMonthBoundary : true) {
          const snap = this.equityHistory[this.equityHistory.length - 1];
          this.runLogger.emit('account.snapshot', 'INFO', 'engine', {
            time: snap.time,
            equity: snap.equity,
            cash: snap.cash,
            openProfit: snap.openProfit,
            netProfit: snap.netProfit,
            drawdown: snap.drawdown,
            positionSize: snap.positionSize,
            notional: snap.notional,
            marginUsed: snap.marginUsed,
          });
        }
      }
      // Day transition: evaluate previous day for consecutive loss tracking
      if (this.currentDayTradeCount > 0 && this.currentDayLossCount === this.currentDayTradeCount && this.currentDayWinCount === 0) {
        this.consecutiveLossDays++;
      } else if (this.currentDayTradeCount > 0) {
        this.consecutiveLossDays = 0;
      }
      // Reset intraday state
      this.intradayRealizedPnl = 0;
      this.currentDayTradeCount = 0;
      this.currentDayLossCount = 0;
      this.currentDayWinCount = 0;
      // Reset per-bar direction flags (they're re-evaluated each day)
      this.riskAllowedBuy = true;
      this.riskAllowedSell = true;
    }
    this.lastDayKey = dayKey;
  }

  /**
   * Charge MT5-style swap on all open positions at a calendar-day rollover.
   * Signed rates follow the MT5 convention: negative = the trader pays (cash
   * debited), positive = the trader earns (cash credited). Unit depends on
   * swapMode (MT5 EnSwapMode):
   *   'points'   — rate in points per 1.0 lot per day: lots * rate * pointValue
   *   'money'    — rate in deposit currency per 1.0 lot per day: lots * rate
   *   'interest' — annual % on position notional, prorated by swapYearDays
   * The OUTGOING day's weekday picks the multiplier from MT5's
   * SwapRate{Sunday..Saturday} table (default: 1x daily, 3x on Swap3Day).
   */
  private chargeSwaps(prevBar: Candle | null): void {
    const { swapLong, swapShort, swap3Day, swapMode, swapYearDays } = this.config;
    const mode = swapMode ?? 'points';
    if (mode === 'disabled' || (swapLong === 0 && swapShort === 0) || this.openTrades.length === 0) return;

    // MT5 SwapRate{Sunday..Saturday}: explicit per-weekday table, else all 1x
    // except the Swap3Day rollover (outgoing Wed→Thu carries Sat+Sun) at 3x.
    const weekdayMultipliers = this.config.swapWeekdayMultipliers ?? buildSwapWeekdayMultipliers(swap3Day);
    const outgoingWeekday = new Date(this.lastDayKey + 'T00:00:00Z').getUTCDay();
    const multiplier = weekdayMultipliers[outgoingWeekday] ?? 1;

    let dayTotal = 0;
    let chargedCount = 0;
    for (const trade of this.openTrades) {
      const rate = trade.direction === 'buy' ? swapLong : swapShort;
      if (rate === 0) continue;
      const defaults = getSymbolDefaults(trade.symbol ?? '');
      const lots = trade.qty / defaults.contractSize;
      let delta: number;
      if (mode === 'money') {
        // MT5 SWAP_MODE_MONEY: deposit currency per 1.0 lot per day.
        delta = lots * rate * multiplier;
      } else if (mode === 'interest') {
        // MT5 interest modes: annual % on position notional, prorated daily by
        // SwapYearDays (360/365). Notional in deposit currency (sim quotes
        // deposit-currency symbols; cross-currency conversion is not modeled).
        // Interest is based on the last close before the rollover, never on a
        // price reached after the day boundary (the new bar may already be flat).
        const price = prevBar?.close ?? trade.entryPrice;
        delta = (rate / 100) * (trade.qty * price) * (1 / swapYearDays) * multiplier;
      } else {
        // MT5 SWAP_MODE_POINTS: rate in points per 1.0 lot per day;
        // money = lots * rate * pointValue.
        delta = lots * rate * (defaults.point * defaults.contractSize) * multiplier;
      }
      if (delta === 0) continue;
      this.cash += delta;
      trade.swap = (trade.swap ?? 0) + delta;
      dayTotal += delta;
      chargedCount++;
    }

    if (chargedCount > 0) {
      this.totalSwapCharged += dayTotal;
      this.runLogger?.emit('swap.charge', 'DEBUG', 'engine', {
        day: this.lastDayKey,
        multiplier,
        positions: chargedCount,
        swap: dayTotal,
      });
    }
  }

  // ── Private: Activity Counters ──────────────────────────────────────────────────

  /** Count one executed fill (entry, close, or bracket exit) into the report stats. */
  private addActivityFill(orderType: OrderType, symbol: string | undefined, qty: number, price: number): void {
    this.activityFills[orderType === 'stop_limit' ? 'stop' : orderType]++;
    this.addActivityVolume(symbol, qty, price);
  }

  /**
   * Accumulate one fill's volume. `qty` is always in BASE UNITS — the engine
   * resolves order size through contractSize before it reaches the fill path.
   *
   * `lots` therefore has to be derived by dividing `qty` back out by the symbol's
   * contractSize. This counter originally added `qty` to `lots` AND `units`, which
   * made the report line "X lots / X units" tautologically self-equal and
   * understated lots by the contract multiplier on every symbol whose contractSize
   * is not 1 (XAUUSD 100, ETHUSD/SOLUSD 10, XRPUSD/DOGEUSD 1000) — so the
   * per-lot commission and the reported lot count never reconciled.
   *
   * Genuine fills only: stop-out liquidations and the end-of-data auto-close are
   * surfaced through stopOutCount / endOfDataAutoCloseCount instead.
   */
  private addActivityVolume(symbol: string | undefined, qty: number, price: number): void {
    const contractSize = getSymbolDefaults(symbol ?? '').contractSize || 1;
    this.activityVolume.units += qty;
    this.activityVolume.lots += qty / contractSize;
    this.activityVolume.notional += qty * price;
  }

  // ── Private: Order Processing ───────────────────────────────────────────────────

  private processOrders(bar: Candle, barIndex: number): void {
    const results = this.strategy.fill.processBar(bar, this.pendingOrders, this.config);
    const filledSet = new Set<Order>();

    for (const result of results) {
      result.order.status = 'filled';
      filledSet.add(result.order);
      const outcome = this.fillOrder(result.order, result.fillPrice, bar, barIndex);
      this.orderOutcomes.push({ order: { ...result.order }, outcome });
    }

    this.pendingOrders = this.pendingOrders.filter(o => !filledSet.has(o));
  }

  private fillOrder(order: Order, fillPrice: number, bar: Candle, barIndex: number): OrderOutcomeKind {
    const qty = this.resolveQuantity(order.qty, order.qtyType, fillPrice);

    const isClosing = order.id.startsWith('close:');

    if (isClosing) {
      // Parse ticket from close order id: "close:{entryId}:{seqId}" or "close:ticket:{seqId}"
      const parts = order.id.split(':');
      const seqIdStr = parts[parts.length - 1];
      const seqId = parseInt(seqIdStr, 10);
      const trade = this.openTrades.find(t => t.seqId === seqId);
      if (trade) {
        // Cap to the remaining position BEFORE computing the fee: overlapping
        // close requests each carried the full pre-cap quantity, so the second
        // fill was charged for units that no longer existed.
        const closeQty = Math.min(qty, trade.qty);
        const exitCommission = this.feeFor(trade.symbol, fillPrice, closeQty, order.direction);
        const closedLeg = this.closeTrade(trade, fillPrice, closeQty, barIndex, exitCommission);
        if (closedLeg) {
          this.addActivityFill('market', closedLeg.symbol, closedLeg.closeQty ?? closedLeg.qty, fillPrice);
          this.emitEvent('exit_filled', barIndex, closedLeg.entryId, closedLeg.direction, fillPrice, closedLeg.closeQty ?? closedLeg.qty,
            `Closed ticket ${closedLeg.seqId} ${closedLeg.direction} "${closedLeg.entryId}" at ${fillPrice.toFixed(2)}, PnL: ${closedLeg.pnl.toFixed(2)}`, closedLeg.pnl, exitCommission);
          this.logDebug(`[TE bar ${barIndex}] FILL close ticket ${closedLeg.seqId} "${closedLeg.entryId}" ${closedLeg.direction} ${closedLeg.closeQty ?? closedLeg.qty} @ ${this.formatPrice(fillPrice, closedLeg.symbol)}, PnL: ${closedLeg.pnl.toFixed(2)}`);
          this.runLogger?.emit('trade.filled', 'INFO', 'engine', {
            kind: 'close',
            ticket: closedLeg.seqId,
            orderId: closedLeg.entryId,
            side: closedLeg.direction,
            qty: closedLeg.closeQty ?? closedLeg.qty,
            price: fillPrice,
            pnl: closedLeg.pnl,
            comment: closedLeg.comment ?? null,
            barIndex,
          });
        }
      }
      return 'filled';
    }

    // A limit order that rested through at least one complete bar provides
    // liquidity (maker); market orders and same-bar fills take it (taker). A
    // stop-limit is maker only once it has triggered AND rested past the trigger bar.
    const isMaker = this.isMakerFill(order, barIndex, bar);
    const entryCommission = this.feeFor(order.symbol, fillPrice, qty, order.direction, isMaker);

    // Consult position strategy for how to handle this entry. Netting is one
    // position per symbol, so only this order's symbol participates (#162).
    const symbolTrades = this.openTrades.filter(t => t.symbol === order.symbol);
    const resolution = this.strategy.position.resolveOpposingOrder(symbolTrades, order);

    if (resolution === 'reject') {
      this.recordRejectedOrder('position model');
      this.emitBrokerWarning(
        `order("${order.id}") rejected at fill: ${this.strategy.position.model} position model does not allow this entry`,
        { orderId: order.id, side: order.direction, qty, price: fillPrice, barIndex, reason: 'position-model' },
      );
      this.logDebug(`[TE bar ${barIndex}] order("${order.id}") rejected by position model`);
      return 'rejected';
    }

    if (resolution === 'close') {
      // Netting: opposing order closes/reduces existing position(s)
      return this.resolveNettingEntry(order, fillPrice, qty, bar, barIndex, isMaker);
    }

    if (resolution === 'add') {
      // Netting: same-direction order adds volume to the existing position (#166).
      return this.resolveNettingAdd(order, fillPrice, qty, bar, barIndex, entryCommission);
    }

    // resolution === 'hedge': open new position alongside existing ones
    if (!this.cashCoversEntry(order.direction, fillPrice, qty, entryCommission, order.symbol)) {
      this.rejectForInsufficientCash(order, fillPrice, qty, barIndex);
      return 'rejected';
    }
    if (!this.marginCoversEntry(order, fillPrice, qty, bar)) {
      this.rejectForInsufficientMargin(order, fillPrice, qty, bar, barIndex);
      return 'rejected';
    }
    const hedgeTrade = this.openTrade(order.id, order.direction, fillPrice, qty, barIndex, entryCommission, order.comment, order.symbol);
    this.addActivityFill(order.orderType, order.symbol, qty, fillPrice);
    this.emitEvent('entry_filled', barIndex, order.id, order.direction, fillPrice, qty,
      `Opened ${order.direction} "${order.id}" at ${fillPrice.toFixed(2)}, qty: ${qty}`, undefined, entryCommission);
    this.logDebug(`[TE bar ${barIndex}] FILL entry "${order.id}" ${order.direction} ${qty} @ ${this.formatPrice(fillPrice, order.symbol)}`);
    if (order.stopLoss != null || order.takeProfit != null) {
      this.createBracketExits(order, hedgeTrade, barIndex, fillPrice);
    }
    return 'filled';
  }

  /**
   * Netting: an entry order fills against existing opposing position(s).
   * Closes opposing trades in order (default: FIFO) until order qty is consumed.
   * Any remaining qty opens a new position in the order's direction.
   */
  private resolveNettingEntry(order: Order, fillPrice: number, qty: number, bar: Candle, barIndex: number, isMaker: boolean): OrderOutcomeKind {
    const opposingTrades = this.openTrades.filter(t => t.symbol === order.symbol && t.direction !== order.direction);
    const selected = this.strategy.position.selectTradesToClose(opposingTrades, qty, 'FIFO');

    // Validate the residual BEFORE closing anything: an unaffordable reversal is
    // rejected atomically, leaving the existing position and cash untouched (#163).
    const plan = this.planNettingClose(order, selected, qty, fillPrice, isMaker);
    if (plan.residualQty > QTY_EPSILON) {
      const entryCommission = this.feeFor(order.symbol, fillPrice, plan.residualQty, order.direction, isMaker);
      const projected = { cash: plan.cash, trades: plan.trades };
      if (!this.cashCoversEntry(order.direction, fillPrice, plan.residualQty, entryCommission, order.symbol, projected)) {
        this.rejectForInsufficientCash(order, fillPrice, plan.residualQty, barIndex);
        return 'rejected';
      }
      if (!this.marginCoversEntry(order, fillPrice, plan.residualQty, bar, projected)) {
        this.rejectForInsufficientMargin(order, fillPrice, plan.residualQty, bar, barIndex);
        return 'rejected';
      }
    }

    let remainingQty = qty;
    for (const trade of selected) {
      if (remainingQty <= 0) break;
      const closeQty = Math.min(remainingQty, trade.qty);
      // One order, so the resting-limit maker flag applies to the closing leg too.
      const closeCommission = this.feeFor(trade.symbol, fillPrice, closeQty, order.direction, isMaker);
      const closedLeg = this.closeTrade(trade, fillPrice, closeQty, barIndex, closeCommission);
      if (closedLeg) {
        // Netting executes one order as N close legs (plus the residual below). Each
        // leg emits its own trade.filled record, so count them the same way — the
        // Fills counter is leg-based throughout this report (entries, closes, SL/TP).
        const legQty = closedLeg.closeQty ?? closedLeg.qty;
        this.addActivityFill(order.orderType, closedLeg.symbol, legQty, fillPrice);
        this.emitEvent('exit_filled', barIndex, closedLeg.entryId, closedLeg.direction, fillPrice, legQty,
          `Netting close ticket ${closedLeg.seqId} ${closedLeg.direction} "${closedLeg.entryId}" @ ${fillPrice.toFixed(2)}, PnL: ${closedLeg.pnl.toFixed(2)}`, closedLeg.pnl, closeCommission);
        this.logDebug(`[TE bar ${barIndex}] FILL netting close ticket ${closedLeg.seqId} "${closedLeg.entryId}" ${closedLeg.direction} ${legQty} @ ${this.formatPrice(fillPrice, closedLeg.symbol ?? order.symbol)}, PnL: ${closedLeg.pnl.toFixed(2)}`);
        this.runLogger?.emit('trade.filled', 'INFO', 'engine', {
          kind: 'netting_close',
          ticket: closedLeg.seqId,
          orderId: closedLeg.entryId,
          side: closedLeg.direction,
          qty: legQty,
          price: fillPrice,
          pnl: closedLeg.pnl,
          comment: closedLeg.comment ?? null,
          barIndex,
        });
      }
      remainingQty -= closeQty;
    }

    // Any remaining qty opens a new position in the order's direction. A
    // remainder below QTY_EPSILON is float dust from a unit->lot conversion
    // (or a full offset), not a position in the opposite direction.
    if (remainingQty > QTY_EPSILON) {
      // Only the residual opens a new position, so only it pays the entry fee.
      // Affordability was validated atomically before any close above (#163).
      const entryCommission = this.feeFor(order.symbol, fillPrice, remainingQty, order.direction, isMaker);
      const netTrade = this.openTrade(order.id, order.direction, fillPrice, remainingQty, barIndex, entryCommission, order.comment, order.symbol);
      this.addActivityFill(order.orderType, order.symbol, remainingQty, fillPrice);
      this.emitEvent('entry_filled', barIndex, order.id, order.direction, fillPrice, remainingQty,
        `Opened ${order.direction} "${order.id}" at ${fillPrice.toFixed(2)}, qty: ${remainingQty}`, undefined, entryCommission);
      this.logDebug(`[TE bar ${barIndex}] FILL entry "${order.id}" ${order.direction} ${remainingQty} @ ${this.formatPrice(fillPrice, order.symbol)}`);
      if (order.stopLoss != null || order.takeProfit != null) {
        this.createBracketExits(order, netTrade, barIndex, fillPrice);
      }
    }
    return 'filled';
  }

  /**
   * Plan a netting reversal without mutating state: the residual qty and the
   * projected post-close cash/open trades. Lets residual affordability be checked
   * BEFORE any close, so an unaffordable reversal is rejected atomically (#163).
   */
  private planNettingClose(
    order: Order, selected: Trade[], qty: number, fillPrice: number, isMaker: boolean,
  ): { residualQty: number; cash: number; trades: Trade[] } {
    const trades = this.openTrades.map(t => ({ ...t }));
    let cash = this.cash;
    let remaining = qty;
    for (const trade of selected) {
      if (remaining <= 0) break;
      const closeQty = Math.min(remaining, trade.qty);
      const closeCommission = this.feeFor(trade.symbol, fillPrice, closeQty, order.direction, isMaker);
      // Cash delta mirrors closeTrade: long +proceeds-fee, short -proceeds-fee.
      if (trade.direction === 'buy') cash += fillPrice * closeQty - closeCommission;
      else cash -= fillPrice * closeQty + closeCommission;
      const projected = trades.find(t => t.seqId === trade.seqId);
      if (projected) projected.qty -= closeQty;
      remaining -= closeQty;
    }
    return { residualQty: remaining, cash, trades: trades.filter(t => t.qty > QTY_EPSILON) };
  }

  /**
   * Netting: a same-direction order adds volume to the single net position
   * (MT5 semantics: qty sums, entryPrice becomes the volume-weighted average;
   * ticket/entryId/entryBar are preserved; commission is per deal).
   */
  private resolveNettingAdd(order: Order, fillPrice: number, qty: number, bar: Candle, barIndex: number, entryCommission: number): OrderOutcomeKind {
    const target = this.openTrades
      .filter(t => t.symbol === order.symbol && t.direction === order.direction)
      .sort((a, b) => a.seqId - b.seqId)[0];

    // The existing position is already in usedMargin and its cost is already
    // debited from cash, so live-state checks with the add-on qty test exactly
    // the increment. No projection needed (unlike the reversal pre-check, #163).
    if (!this.cashCoversEntry(order.direction, fillPrice, qty, entryCommission, order.symbol)) {
      this.rejectForInsufficientCash(order, fillPrice, qty, barIndex);
      return 'rejected';
    }
    if (!this.marginCoversEntry(order, fillPrice, qty, bar)) {
      this.rejectForInsufficientMargin(order, fillPrice, qty, bar, barIndex);
      return 'rejected';
    }

    const totalQty = target.qty + qty;
    target.entryPrice = (target.entryPrice * target.qty + fillPrice * qty) / totalQty;
    target.qty = totalQty;
    target.commission += entryCommission;

    const cost = fillPrice * qty;
    if (order.direction === 'buy') {
      this.cash -= cost + entryCommission;
      if (this.cash < 0 && this.cash > -MONEY_EPSILON) this.cash = 0;
    } else {
      this.cash += cost - entryCommission;
    }

    this.rearmNettingBrackets(target, order, barIndex);

    this.addActivityFill(order.orderType, order.symbol, qty, fillPrice);
    this.emitEvent('entry_filled', barIndex, order.id, order.direction, fillPrice, qty,
      `Added ${order.direction} "${order.id}" to net position "${target.entryId}" @ ${fillPrice.toFixed(2)}, qty: ${qty}, total: ${totalQty}, avg: ${target.entryPrice.toFixed(2)}`, undefined, entryCommission);
    this.logDebug(`[TE bar ${barIndex}] FILL netting add "${order.id}" ${order.direction} ${qty} @ ${this.formatPrice(fillPrice, order.symbol)}, total ${totalQty} @ ${this.formatPrice(target.entryPrice, order.symbol)}`);
    return 'filled';
  }

  /**
   * Re-arm brackets at the merged qty after a netting add. Mirrors
   * modifyPosition's remove+recreate pattern:
   *  - Per-leg replacement: a leg the add-on specifies replaces the position's
   *    level, an unspecified leg keeps the existing level.
   *  - An add-on-supplied level is validated against the merged VWAP entry; an
   *    inverted level is rejected with a broker.warning and the existing leg
   *    (if any) is kept. Preserved levels skip that guard (refPrice null):
   *    a level moved by modifyPosition may legitimately cross the new VWAP.
   *  - Trailing-stop fields on a preserved leg carry over to the re-armed exit.
   */
  private rearmNettingBrackets(trade: Trade, addOn: Order, barIndex: number): void {
    const attached = (e: ExitOrder): boolean =>
      (e.fromTicket != null ? e.fromTicket === trade.ticket : e.fromEntryId === trade.entryId)
      && (e.id.startsWith('bracket-sl:') || e.id.startsWith('bracket-tp:'));
    const existing = this.pendingExits.filter(attached);
    if (existing.length === 0 && addOn.stopLoss == null && addOn.takeProfit == null) return;

    const isBuy = trade.direction === 'buy';
    const rejectAddOnLeg = (leg: 'SL' | 'TP', level: number): void => {
      const msg = `Bracket ${leg} ${this.formatPrice(level, trade.symbol)} rejected on netting add for ${trade.direction} "${trade.entryId}" @ ${this.formatPrice(trade.entryPrice, trade.symbol)}: ` +
        (leg === 'SL'
          ? (isBuy ? 'stopLoss must be below the merged average entry price' : 'stopLoss must be above the merged average entry price')
          : (isBuy ? 'takeProfit must be above the merged average entry price' : 'takeProfit must be below the merged average entry price')) +
        ' — add-on leg ignored (MT5 would reject with retcode 10016: Invalid stops)';
      this.logWarn(`[TE bar ${barIndex}] ${msg}`);
      this.runLogger?.emit('broker.warning', 'WARN', 'engine', {
        message: msg,
        ticket: trade.seqId,
        orderId: addOn.id,
        side: trade.direction,
        leg,
        level,
        fillPrice: trade.entryPrice,
        barIndex,
      });
    };

    const existingSl = existing.find(e => e.id.startsWith('bracket-sl:'));
    const existingTp = existing.find(e => e.id.startsWith('bracket-tp:'));
    let sl = existingSl?.stopPrice;
    if (addOn.stopLoss != null) {
      const valid = isBuy ? addOn.stopLoss < trade.entryPrice : addOn.stopLoss > trade.entryPrice;
      if (valid) sl = addOn.stopLoss;
      else rejectAddOnLeg('SL', addOn.stopLoss);
    }
    let tp = existingTp?.limitPrice;
    if (addOn.takeProfit != null) {
      const valid = isBuy ? addOn.takeProfit > trade.entryPrice : addOn.takeProfit < trade.entryPrice;
      if (valid) tp = addOn.takeProfit;
      else rejectAddOnLeg('TP', addOn.takeProfit);
    }

    this.pendingExits = this.pendingExits.filter(e => !attached(e));
    if (sl == null && tp == null) return;

    const syntheticOrder: Order = {
      id: trade.entryId,
      direction: trade.direction,
      qty: trade.qty,
      qtyType: 'fixed',
      orderType: 'market',
      stopLoss: sl,
      takeProfit: tp,
      barIndex,
      status: 'pending',
      seqId: trade.seqId,
    };
    this.createBracketExits(syntheticOrder, trade, barIndex, null);

    const carryTrailing = (source: ExitOrder | undefined, prefix: string): void => {
      if (!source || (source.trailPoints == null && source.trailOffset == null && source.trailingStopPrice == null)) return;
      const created = this.pendingExits.find(e => e.id.startsWith(prefix) && attached(e));
      if (!created) return;
      if (source.trailPoints != null) created.trailPoints = source.trailPoints;
      if (source.trailOffset != null) created.trailOffset = source.trailOffset;
      if (source.trailingStopPrice != null) created.trailingStopPrice = source.trailingStopPrice;
    };
    carryTrailing(existingSl, 'bracket-sl:');
    carryTrailing(existingTp, 'bracket-tp:');
  }

  /** Cash-only accounts must cover the full notional + fee on buys; MT5 rejects with retcode 10019 (no money). */
  private cashCoversEntry(direction: Direction, price: number, qty: number, commission: number, symbol?: string, state?: { cash: number; trades: Trade[] }): boolean {
    if (this.strategy.margin.model !== 'none') return true;
    const cash = state?.cash ?? this.cash;
    const trades = state?.trades ?? this.openTrades;
    if (direction === 'buy') return price * qty + commission <= cash + MONEY_EPSILON;
    // Spot accounts can only sell what they hold — no naked shorts.
    let held = 0;
    for (const t of trades) {
      if (t.symbol !== symbol) continue;
      held += t.direction === 'buy' ? t.qty : -t.qty;
    }
    return qty <= held;
  }

  private rejectForInsufficientCash(order: Order, price: number, qty: number, barIndex: number): void {
    const isSell = order.direction === 'sell';
    this.recordRejectedOrder(isSell ? 'insufficient holdings' : 'insufficient cash');
    this.emitBrokerWarning(
      isSell
        ? `order("${order.id}") rejected at fill: cash-only account cannot sell ${qty} ${order.symbol ?? ''} it does not hold`
        : `order("${order.id}") rejected at fill: cash-only account cannot cover ${qty} @ ${this.formatPrice(price, order.symbol)} (cash ${this.cash.toFixed(2)})`,
      { orderId: order.id, side: order.direction, qty, price, cash: this.cash, barIndex, reason: isSell ? 'insufficient-holdings' : 'insufficient-cash' },
    );
  }

  /** Leveraged accounts must fit the new position's margin into free margin (equity - used margin). */
  private marginCoversEntry(order: Order, fillPrice: number, qty: number, bar: Candle, state?: { cash: number; trades: Trade[] }): boolean {
    if (this.strategy.margin.model === 'none') return true;
    const trades = state?.trades ?? this.openTrades;
    const cash = state?.cash ?? this.cash;
    const leverage = this.config.leverage ?? 1;
    let usedMargin = 0;
    for (const t of trades) {
      usedMargin += this.strategy.margin.calculateMargin(t, bar.close, leverage);
    }
    const required = this.strategy.margin.calculateMargin({ qty } as Trade, fillPrice, leverage);
    return usedMargin + required <= this.equityOf(cash, trades, bar) + MONEY_EPSILON;
  }

  private rejectForInsufficientMargin(order: Order, price: number, qty: number, bar: Candle, barIndex: number): void {
    const leverage = this.config.leverage ?? 1;
    let usedMargin = 0;
    for (const t of this.openTrades) {
      usedMargin += this.strategy.margin.calculateMargin(t, bar.close, leverage);
    }
    const required = this.strategy.margin.calculateMargin({ qty } as Trade, price, leverage);
    const freeMargin = this.getAccountEquity(bar) - usedMargin;
    this.recordRejectedOrder('insufficient margin');
    this.emitBrokerWarning(
      `order("${order.id}") rejected at fill: required margin ${required.toFixed(2)} exceeds free margin ${freeMargin.toFixed(2)}`,
      { orderId: order.id, side: order.direction, qty, price, requiredMargin: required, freeMargin, barIndex, reason: 'insufficient-margin' },
    );
  }

  private openTrade(id: string, direction: Direction, price: number, qty: number, barIndex: number, commission: number, comment?: string, symbol?: string): Trade {
    const ticket = this.nextSeqId++;
    const trade: Trade = {
      ticket, entryId: id, symbol, direction, entryPrice: price, qty, entryBar: barIndex,
      pnl: 0, grossPnl: 0, commission, status: 'open', comment, seqId: ticket,
    };
    this.openTrades.push(trade);
    const cost = price * qty;
    if (direction === 'buy') {
      this.cash -= cost + commission;
      // A fill accepted at the MONEY_EPSILON boundary can leave a tiny negative
      // residue (110 - 110.00000000000001); the balance is actually zero.
      if (this.cash < 0 && this.cash > -MONEY_EPSILON) this.cash = 0;
    } else {
      this.cash += cost - commission;
    }
    return trade;
  }

  /**
   * Auto-create ExitOrders for bracket SL/TP when an entry order with SL/TP fills.
   * Converts absolute SL/TP prices to offset-based ExitOrder values.
   *
   * refPrice semantics:
   *  - number (fill path): directional validation against the fill price. An
   *    inverted leg would trigger immediately, which MT5 refuses to arm
   *    (retcode 10016 "Invalid stops"). The position stays open but the
   *    offending leg is NOT created, and a loud broker.warning is journaled —
   *    never a silent drop.
   *  - null (modifyPosition path): levels were already validated against the
   *    current market quote; they may legitimately cross the entry price
   *    (e.g. a shared basket TP above an old short's entry), so no re-guard.
   */
  private createBracketExits(order: Order, trade: Trade, barIndex: number, refPrice: number | null): void {
    const exitDirection: Direction = trade.direction === 'buy' ? 'sell' : 'buy';
    const rejectAtFill = (leg: 'SL' | 'TP', level: number): void => {
      const msg = `Bracket ${leg} ${this.formatPrice(level, trade.symbol)} rejected at fill for ${trade.direction} "${order.id}" @ ${this.formatPrice(refPrice!, trade.symbol)}: ` +
        (trade.direction === 'buy'
          ? (leg === 'SL' ? 'stopLoss must be below fill price' : 'takeProfit must be above fill price')
          : (leg === 'SL' ? 'stopLoss must be above fill price' : 'takeProfit must be below fill price')) +
        ' — position opened without this leg (MT5 would reject with retcode 10016: Invalid stops)';
      this.logWarn(`[TE bar ${barIndex}] ${msg}`);
      this.runLogger?.emit('broker.warning', 'WARN', 'engine', {
        message: msg,
        ticket: trade.seqId,
        orderId: trade.entryId,
        side: trade.direction,
        leg,
        level,
        fillPrice: refPrice,
        barIndex,
      });
    };

    if (order.stopLoss != null) {
      const slInvalidAtFill = refPrice != null && (trade.direction === 'buy'
        ? order.stopLoss >= refPrice
        : order.stopLoss <= refPrice);
      if (slInvalidAtFill) {
        rejectAtFill('SL', order.stopLoss);
      } else {
        const slPoints = trade.direction === 'buy'
          ? trade.entryPrice - order.stopLoss
          : order.stopLoss - trade.entryPrice;
        const exit: ExitOrder = {
          id: `bracket-sl:${trade.entryId}:${trade.seqId}`,
          fromEntryId: trade.entryId,
          fromTicket: trade.ticket,
          direction: exitDirection,
          qty: trade.qty,
          qtyType: 'fixed',
          orderType: 'stop',
          stopPrice: order.stopLoss,
          stopLoss: slPoints,
          comment: `Bracket SL for "${trade.entryId}"`,
          barIndex,
          status: 'pending',
          seqId: this.nextSeqId++,
        };
        this.pendingExits.push(exit);
        this.logDebug(`[TE] Bracket SL created for "${trade.entryId}" @ ${this.formatPrice(order.stopLoss, trade.symbol)}`);
      }
    }

    if (order.takeProfit != null) {
      const tpInvalidAtFill = refPrice != null && (trade.direction === 'buy'
        ? order.takeProfit <= refPrice
        : order.takeProfit >= refPrice);
      if (tpInvalidAtFill) {
        rejectAtFill('TP', order.takeProfit);
      } else {
        const tpPoints = trade.direction === 'buy'
          ? order.takeProfit - trade.entryPrice
          : trade.entryPrice - order.takeProfit;
        const exit: ExitOrder = {
          id: `bracket-tp:${trade.entryId}:${trade.seqId}`,
          fromEntryId: trade.entryId,
          fromTicket: trade.ticket,
          direction: exitDirection,
          qty: trade.qty,
          qtyType: 'fixed',
          orderType: 'limit',
          limitPrice: order.takeProfit,
          profitTarget: tpPoints,
          comment: `Bracket TP for "${trade.entryId}"`,
          barIndex,
          status: 'pending',
          seqId: this.nextSeqId++,
        };
        this.pendingExits.push(exit);
        this.logDebug(`[TE] Bracket TP created for "${trade.entryId}" @ ${this.formatPrice(order.takeProfit, trade.symbol)}`);
      }
    }
  }

  /**
   * Close all or part of a trade. Returns the closed trade record (the original
   * trade for a full close, or a newly-created closed-leg record for a partial
   * close). Returns null for a duplicate close or zero-qty no-op.
   */
  private closeTrade(trade: Trade, exitPrice: number, qty: number, barIndex: number, exitCommission: number): Trade | null {
    // Guard: a trade may already be closed this bar (e.g. both bracket legs
    // triggered on the same coarse bar). A second close would double-credit
    // cash, double-push into closedTrades, and overwrite the real exit.
    if (trade.status === 'closed') {
      this.logWarn(`[TE bar ${barIndex}] Duplicate close ignored for ticket ${trade.seqId} "${trade.entryId}" (already closed @ ${trade.exitPrice != null ? this.formatPrice(trade.exitPrice, trade.symbol) : 'n/a'})`);
      return null;
    }
    // Guard: zero-qty close is a no-op.
    const closeQty = Math.min(qty, trade.qty);
    if (closeQty <= 0) return null;

    const priceDiff = trade.direction === 'buy' ? exitPrice - trade.entryPrice : trade.entryPrice - exitPrice;
    const grossPnl = priceDiff * closeQty;
    const proportion = closeQty / trade.qty;
    const entryCommissionPortion = trade.commission * proportion;
    const totalCommission = entryCommissionPortion + exitCommission;
    // Realize the accrued swap slice with the close (negative = charged).
    const swapPortion = (trade.swap ?? 0) * proportion;
    const rawNetPnl = grossPnl - totalCommission + swapPortion;
    const netPnl = Math.abs(rawNetPnl) <= MONEY_EPSILON ? 0 : rawNetPnl;
    const remainingQty = trade.qty - closeQty;
    // Unit→lot→unit conversion leaves float dust (7 → 7.000000000000001); a
    // remainder below QTY_EPSILON is a full close, not a phantom partial.
    const isPartial = remainingQty > QTY_EPSILON;

    // ── Partial close: split closed-leg record, keep remainder open ─────────
    if (isPartial) {
      const legSeqId = this.nextSeqId++;
      const closedLeg: Trade = {
        ticket: legSeqId,
        entryId: trade.entryId,
        symbol: trade.symbol,
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        exitPrice,
        qty: closeQty,
        closeQty,
        entryBar: trade.entryBar,
        exitBar: barIndex,
        pnl: netPnl,
        grossPnl,
        commission: totalCommission,
        swap: swapPortion,
        status: 'closed',
        comment: trade.comment,
        seqId: legSeqId,
      };

      // Reduce the open trade's quantities; same ticket & seqId
      trade.qty = remainingQty;
      trade.commission = trade.commission - entryCommissionPortion;
      trade.swap = (trade.swap ?? 0) - swapPortion;
      trade.realizedPnl = (trade.realizedPnl ?? 0) + netPnl;

      this.closedTrades.push(closedLeg);
      this.updateClosedTradeStats(closedLeg);

      // Reduce attached bracket exits' qty instead of cancelling.
      for (const exit of this.pendingExits) {
        const attached = exit.fromTicket != null
          ? exit.fromTicket === trade.ticket
          : exit.fromEntryId === trade.entryId;
        if (attached && exit.status === 'pending') {
          exit.qty = Math.max(0, exit.qty - closeQty);
          if (exit.qty <= 0) exit.status = 'cancelled';
        }
      }
      this.pendingExits = this.pendingExits.filter(e => e.status !== 'cancelled');

      // Cash: move only the closed notional
      if (trade.direction === 'buy') {
        this.cash += exitPrice * closeQty - exitCommission;
      } else {
        this.cash -= exitPrice * closeQty + exitCommission;
      }

      // Intraday PnL tracking
      this.intradayRealizedPnl += netPnl;
      this.currentDayTradeCount++;
      if (netPnl > 0) this.currentDayWinCount++;
      else this.currentDayLossCount++;

      const eq = this.equityHistory.length > 0
        ? this.equityHistory[this.equityHistory.length - 1].equity
        : this.config.initialCapital;
      if (eq > this.peakEquity) this.peakEquity = eq;

      return closedLeg;
    }

    // ── Full close (existing behaviour) ─────────────────────────────────────
    trade.exitPrice = exitPrice;
    trade.exitBar = barIndex;
    trade.grossPnl = grossPnl;
    trade.pnl = netPnl;
    trade.commission = totalCommission;
    trade.swap = swapPortion;
    trade.status = 'closed';
    trade.closeQty = closeQty;

    const idx = this.openTrades.indexOf(trade);
    if (idx >= 0) this.openTrades.splice(idx, 1);
    this.closedTrades.push(trade);
    this.updateClosedTradeStats(trade);

    // Cancel and remove any bracket exits attached to this position (OCO).
    // Matched by unique ticket so sibling positions sharing an entryId keep
    // their brackets; falls back to entryId for legacy exits without a ticket.
    this.pendingExits = this.pendingExits.filter(exit => {
      const attached = exit.fromTicket != null
        ? exit.fromTicket === trade.ticket
        : exit.fromEntryId === trade.entryId;
      if (attached && exit.status === 'pending') {
        exit.status = 'cancelled';
      }
      return !attached;
    });

    // Track intraday realized PnL and daily trade stats
    this.intradayRealizedPnl += netPnl;
    this.currentDayTradeCount++;
    if (netPnl > MONEY_EPSILON) this.currentDayWinCount++;
    else this.currentDayLossCount++;

    if (trade.direction === 'buy') {
      this.cash += exitPrice * closeQty - exitCommission;
    } else {
      this.cash -= exitPrice * closeQty + exitCommission;
    }

    const equity = this.equityHistory.length > 0
      ? this.equityHistory[this.equityHistory.length - 1].equity
      : this.config.initialCapital;
    if (equity > this.peakEquity) this.peakEquity = equity;

    return trade;
  }

  // ── Private: Exit Order Processing ──────────────────────────────────────────────

  private processExits(bar: Candle, barIndex: number, prevBar?: Candle | null): void {
    const results = this.strategy.fill.processExits(
      bar, this.pendingExits, this.openTrades, this.config, prevBar ?? undefined,
    );

    for (const result of results) {
      // A trade can appear in two results when both its bracket legs (separate
      // ExitOrders) trigger inside one bar's range. Honor only the first fill;
      // cancel the losing leg so it doesn't linger as a pending exit.
      if (result.trade.status === 'closed') {
        result.exit.status = 'cancelled';
        this.logWarn(`[TE bar ${barIndex}] EXIT "${result.exit.id}" skipped: ticket ${result.trade.seqId} already closed this bar`);
        continue;
      }
      // Log intra-bar conflict resolution warnings from the strategy fill model
      result.exit.status = 'filled';
      const closeQty = Math.min(result.exit.qty, result.trade.qty);
      const exitCommission = this.feeFor(result.trade.symbol, result.fillPrice, closeQty,
        result.trade.direction === 'buy' ? 'sell' : 'buy');
      const closedLeg = this.closeTrade(result.trade, result.fillPrice, closeQty, barIndex, exitCommission);
      if (closedLeg) {
        const legQty = closedLeg.closeQty ?? closedLeg.qty;
        if (result.exit.id.startsWith('bracket-sl:')) this.activityFills.sl++;
        else if (result.exit.id.startsWith('bracket-tp:')) this.activityFills.tp++;
        this.addActivityVolume(closedLeg.symbol, legQty, result.fillPrice);
        this.emitEvent('exit_filled', barIndex, closedLeg.entryId, closedLeg.direction, result.fillPrice, legQty,
          `Exit "${result.exit.id}" triggered at ${result.fillPrice.toFixed(2)}, PnL: ${closedLeg.pnl.toFixed(2)}`, closedLeg.pnl, exitCommission);
        this.logDebug(`[TE bar ${barIndex}] EXIT "${result.exit.id}" for "${closedLeg.entryId}" @ ${this.formatPrice(result.fillPrice, closedLeg.symbol)}, PnL: ${closedLeg.pnl.toFixed(2)}`);
        this.runLogger?.emit('trade.filled', 'INFO', 'engine', {
          kind: result.exit.id.startsWith('bracket-sl:') ? 'bracket_sl' : 'bracket_tp',
          ticket: closedLeg.seqId,
          orderId: closedLeg.entryId,
          side: closedLeg.direction,
          qty: legQty,
          price: result.fillPrice,
          pnl: closedLeg.pnl,
          comment: closedLeg.comment ?? null,
          barIndex,
        });
      }
    }

    this.pendingExits = this.pendingExits.filter(e => e.status === 'pending');
  }

  private updateTrailingStops(bar: Candle): void {
    this.strategy.fill.updateTrailingStops?.(bar, this.pendingExits, this.openTrades, this.config);
  }

  // ── Private: Quantity & Commission ──────────────────────────────────────────────

  private resolveQuantity(qty: number, qtyType: QtyType, price: number): number {
    switch (qtyType) {
      case 'fixed': return qty;
      case 'cash': return price > 0 ? qty / price : 0;
      case 'percent_of_equity': {
        const equity = this.equityHistory.length > 0
          ? this.equityHistory[this.equityHistory.length - 1].equity : this.config.initialCapital;
        return price > 0 ? (qty / 100) * equity / price : 0;
      }
    }
  }

  /**
   * Commission for a fill via the configured fee model. Consulted on BOTH
   * entry and exit fills. The fee axis is the only fee mechanism; presets are
   * fee-neutral (NoFee) unless a fee_model override is declared.
   * @param direction - The fill's own direction (for closing fills, the side
   *                    OPPOSITE the trade being closed).
   */
  private feeFor(symbol: string | undefined, fillPrice: number, fillQty: number, direction?: Direction, isMaker = false): number {
    return this.strategy.fee.calculateFee(symbol, fillPrice, fillQty, isMaker, this.config, direction);
  }

  /** A fill provides liquidity (maker) only when the order was already resting. */
  private isMakerFill(order: Order, barIndex: number, bar: Candle): boolean {
    if (order.orderType === 'limit') return barIndex > order.barIndex;
    if (order.orderType === 'stop_limit') {
      return order.triggered === true && order.triggeredTime != null && bar.time > order.triggeredTime;
    }
    return false;
  }

  // ── Private: Equity Tracking ────────────────────────────────────────────────────

  /**
   * Account equity = cash + signed mark-to-market value of open positions.
   *
   * Entry fills move full notional through `cash` (buys debit, sells credit).
   * For BUY positions: positionValue = mark·qty, so equity = (cash₀ − entry·qty) + mark·qty
   *   = cash₀ when mark = entry. Correct.
   * For SELL positions: the old formula used positionValue = −mark·qty, giving
   *   equity = (cash₀ + entry·qty) − mark·qty, which understated equity by
   *   entry·qty (the short proceeds were credited to cash AND deducted as
   *   positionValue). The fix uses positionValue = entry·qty − mark·qty = openPnL.
   */
  private getAccountEquity(bar: Candle): number {
    return this.equityOf(this.cash, this.openTrades, bar);
  }

  private equityOf(cash: number, trades: Trade[], bar: Candle): number {
    let positionValue = 0;
    for (const t of trades) {
      const qty = t.qty ?? 0;
      if (t.direction === 'buy') {
        // Long: position value = mark-to-market of the asset held
        positionValue += this.exitMarkPrice('buy', bar.close) * qty;
      } else {
        // Short: cash already holds the short proceeds (entry·qty was credited
        // at open). The position's value is the liability (−mark·qty), NOT the
        // open PnL. Using (entry−mark)·qty would double-count the entry proceeds
        // already in cash, inflating equity by the full short notional.
        // Correct: equity = (cash₀ + entry·qty) + (−mark·qty) = cash₀ + (entry−mark)·qty
        const markPrice = this.exitMarkPrice('sell', bar.close);
        positionValue -= markPrice * qty;
      }
    }
    const equity = cash + positionValue;
    return Number.isFinite(equity) ? equity : cash;
  }

  private updateEquitySnapshot(bar: Candle, barIndex: number): void {
    const openProfit = this.getOpenProfit(bar);
    const equity = this.getAccountEquity(bar);
    const netProfit = this.getNetProfit();
    if (equity > this.peakEquity) this.peakEquity = equity;
    const drawdown = this.peakEquity - equity;
    // Notional and margin
    let notional = 0;
    for (const t of this.openTrades) notional += t.entryPrice * t.qty;
    const leverage = this.config.leverage ?? 1;
    const marginUsed = notional / leverage;
    this.equityHistory.push({
      barIndex, time: bar.time, equity, cash: this.cash,
      openProfit, netProfit, drawdown, positionSize: this.getPositionSize(),
      notional, marginUsed,
    });
  }

  // ── Private: Helpers ────────────────────────────────────────────────────────────
  // emitEvent, log inherited from AbstractTradeEngine

  private logNotice(message: string): void {
    if (this.logFn) this.logFn(message, LogLevel.NOTICE, 'trade');
  }

  private formatPrice(price: number, symbol?: string): string {
    return price.toFixed(getSymbolDefaults(symbol ?? '').digits);
  }

  private logDebug(message: string): void {
    if (this.logFn) this.logFn(message, LogLevel.DEBUG, 'trade');
  }

  private logWarn(message: string): void {
    if (this.logFn) this.logFn(message, LogLevel.WARN, 'trade');
  }

  /** Compute peak open runup or drawdown for a closed trade
   *  by walking the equity snapshots between entry and exit bars. */
  private computePeakMetric(trade: Trade, kind: 'runup' | 'drawdown'): number {
    const entryBar = trade.entryBar;
    const exitBar = trade.exitBar ?? entryBar;
    let peak = 0, trough = 0;

    const entrySnap = this.equityHistory.find(s => s.barIndex === entryBar);
    const entryEquity = entrySnap ? entrySnap.equity : this.config.initialCapital;

    for (const snap of this.equityHistory) {
      if (snap.barIndex < entryBar || snap.barIndex > exitBar) continue;
      const openPnl = snap.equity - entryEquity;
      if (openPnl > peak) peak = openPnl;
      if (openPnl < trough) trough = openPnl;
    }

    return kind === 'runup' ? peak : -trough;
  }

  // ── State Export / Import ──────────────────────────────────────────────────────

  /** Register a listener fired after importState() replaces engine state. */
  onStateImported(listener: () => void): void {
    this.stateImportListeners.push(listener);
  }

  private stateImportListeners: Array<() => void> = [];

  /** Register a listener fired after reset() clears engine state. */
  onReset(listener: () => void): void {
    this.resetListeners.push(listener);
  }

  private resetListeners: Array<() => void> = [];

  /**
   * Export engine state as a JSON-serializable snapshot.
   * Captures all mutable state: trades, orders, cash, risk, bar tracking.
   */
  exportState(): TradingEngineSnapshot {
    // Convert barTimeMap (Map) to a plain object for JSON serialization
    const barTimeMapObj: Record<number, number> = {};
    for (const [k, v] of this.barTimeMap) {
      barTimeMapObj[k] = v;
    }

    return {
      type: 'sim',
      executionMode: this.executionMode,
      config: { ...this.config },
      cash: this.cash,
      openTrades: this.openTrades.map(t => ({ ...t })),
      closedTrades: this.closedTrades.map(t => ({ ...t })),
      pendingOrders: this.pendingOrders.map(o => ({ ...o })),
      pendingExits: this.pendingExits.map(e => ({ ...e })),
      tradeEvents: this.tradeEvents.map(e => ({ ...e })),
      barTimeMap: barTimeMapObj,
      currentBarIndex: this.currentBarIndex,
      lastBar: this.lastBar ? { ...this.lastBar } : null,
      nextSeqId: this.nextSeqId,
      totalSwapCharged: this.totalSwapCharged,
      forwardtestModeProcessedBarCount: this.forwardtestModeProcessedBarCount,
      lastProcessedBarIndex: this.lastProcessedBarIndex,
      stopOutCount: this.stopOutCount,
      equityHistory: this.equityHistory.map(e => ({ ...e })),
      activity: {
        orders: { ...this.activityOrders },
        rejected: { total: this.activityRejected.total, reasons: Object.fromEntries(this.activityRejected.reasons) },
        fills: { ...this.activityFills },
        volume: { ...this.activityVolume },
      },
      risk: {
        allowedBuy: this.riskAllowedBuy,
        allowedSell: this.riskAllowedSell,
        halted: this.riskHalted,
        allowEntryInValue: this.riskAllowEntryInValue,
        allowEntryInType: this.riskAllowEntryInType,
        maxConsLossDays: this.riskMaxConsLossDays,
        maxDrawdownValue: this.riskMaxDrawdownValue,
        maxDrawdownType: this.riskMaxDrawdownType,
        maxIntradayFilledLossValue: this.riskMaxIntradayFilledLossValue,
        maxIntradayFilledLossType: this.riskMaxIntradayFilledLossType,
        maxIntradayLossValue: this.riskMaxIntradayLossValue,
        maxIntradayLossType: this.riskMaxIntradayLossType,
        intradayRealizedPnl: this.intradayRealizedPnl,
        lastDayKey: this.lastDayKey,
        consecutiveLossDays: this.consecutiveLossDays,
        currentDayTradeCount: this.currentDayTradeCount,
        currentDayLossCount: this.currentDayLossCount,
        currentDayWinCount: this.currentDayWinCount,
        peakEquity: this.peakEquity,
      },
    };
  }

  /**
   * Restore engine state from a previously exported snapshot.
   * Clears all current mutable state and replaces with snapshot contents.
   * Config and strategy are NOT replaced (they are set at construction time).
   */
  importState(snap: TradingEngineSnapshot): void {
    this.executionMode = snap.executionMode;
    this.cash = snap.cash;
    this.openTrades = snap.openTrades.map(t => ({ ...t }));
    this.closedTrades = snap.closedTrades.map(t => ({ ...t }));
    this.recomputeClosedTradeStats();
    this.pendingOrders = snap.pendingOrders.map(o => ({ ...o }));
    this.pendingExits = snap.pendingExits.map(e => ({ ...e }));
    this.tradeEvents = snap.tradeEvents.map(e => ({ ...e }));
    // Outcomes belong to the replaced run; a resumed interpreter is primed from
    // the restored state and must not replay old reject/cancel notices.
    this.orderOutcomes = [];
    this.currentBarIndex = snap.currentBarIndex;
    this.lastBar = snap.lastBar ? { ...snap.lastBar } : null;
    this.nextSeqId = snap.nextSeqId;
    this.totalSwapCharged = snap.totalSwapCharged ?? 0;
    this.forwardtestModeProcessedBarCount = snap.forwardtestModeProcessedBarCount;
    // Without this the next beginBar() treats the restored bar as unprocessed
    // (or skips it as a duplicate) and its orders never fill.
    this.lastProcessedBarIndex = snap.lastProcessedBarIndex ?? snap.currentBarIndex;
    this.stopOutCount = snap.stopOutCount ?? 0;
    this.equityHistory = snap.equityHistory.map(e => ({ ...e }));

    // Report counters describe the restored run: a resumed report must not show
    // zero orders placed for orders the snapshot already carried (#140).
    const activity = snap.activity;
    this.activityOrders = activity ? { ...activity.orders } : { market: 0, limit: 0, stop: 0 };
    this.activityRejected = activity
      ? { total: activity.rejected.total, reasons: new Map(Object.entries(activity.rejected.reasons)) }
      : { total: 0, reasons: new Map() };
    this.activityFills = activity
      ? { ...activity.fills }
      : { market: 0, limit: 0, stop: 0, sl: 0, tp: 0 };
    this.activityVolume = activity
      ? { ...activity.volume }
      : { lots: 0, units: 0, notional: 0 };

    // Restore barTimeMap from plain object
    this.barTimeMap.clear();
    for (const [k, v] of Object.entries(snap.barTimeMap)) {
      this.barTimeMap.set(Number(k), v);
    }

    // Restore risk management state
    const r = snap.risk;
    this.riskAllowedBuy = r.allowedBuy;
    this.riskAllowedSell = r.allowedSell;
    this.riskHalted = r.halted;
    this.riskAllowEntryInValue = r.allowEntryInValue;
    this.riskAllowEntryInType = r.allowEntryInType;
    this.riskMaxConsLossDays = r.maxConsLossDays;
    this.riskMaxDrawdownValue = r.maxDrawdownValue;
    this.riskMaxDrawdownType = r.maxDrawdownType;
    this.riskMaxIntradayFilledLossValue = r.maxIntradayFilledLossValue;
    this.riskMaxIntradayFilledLossType = r.maxIntradayFilledLossType;
    this.riskMaxIntradayLossValue = r.maxIntradayLossValue;
    this.riskMaxIntradayLossType = r.maxIntradayLossType;
    this.intradayRealizedPnl = r.intradayRealizedPnl;
    this.lastDayKey = r.lastDayKey;
    this.consecutiveLossDays = r.consecutiveLossDays;
    this.currentDayTradeCount = r.currentDayTradeCount;
    this.currentDayLossCount = r.currentDayLossCount;
    this.currentDayWinCount = r.currentDayWinCount;
    this.peakEquity = r.peakEquity;

    for (const listener of this.stateImportListeners) listener();
  }
}

// ── Strategy Axis Resolvers ────────────────────────────────────────────────────────
// Resolve individual strategy models by name for mode() axis overrides.

function resolveFillStrategy(name: string): FillStrategy | undefined {
  switch (name) {
    case 'bar-touch': return new BarTouchFill();
    case 'bar-wake': return new BarWakeFill();
    case 'bar-close': return new BarCloseFill();
    case 'mark-price': return new MarkPriceFill();
    default: return undefined;
  }
}

function resolvePositionStrategy(name: string): PositionStrategy | undefined {
  switch (name) {
    case 'netting': return new NettingPosition();
    case 'hedging': return new HedgingPosition();
    case 'isolated': return new IsolatedMarginPosition();
    case 'cross': return new CrossMarginPosition();
    default: return undefined;
  }
}

function resolveFeeStrategy(name: string, overrides?: Record<string, unknown>): FeeStrategy | undefined {
  switch (name) {
    case 'none': return new NoFee();
    case 'per-lot': {
      const perLot = typeof overrides?.per_lot_fee === 'number' && overrides.per_lot_fee >= 0 ? overrides.per_lot_fee : 10;
      return new PerLotFee({ perLot });
    }
    case 'percent': {
      if (typeof overrides?.fee_percent !== 'number' || !(overrides.fee_percent >= 0)) {
        throw new Error('fee_model: "percent" requires fee_percent: <number> in the broker config');
      }
      return new PercentFee({ percent: overrides.fee_percent });
    }
    case 'maker-taker': {
      const maker = typeof overrides?.maker_fee === 'number' && overrides.maker_fee >= 0 ? overrides.maker_fee : 0.001;
      const taker = typeof overrides?.taker_fee === 'number' && overrides.taker_fee >= 0 ? overrides.taker_fee : 0.001;
      return new MakerTakerFee({ maker, taker });
    }
    case 'per-share': return new PerShareFee({ perShare: 0.005, minFee: 1 });
    default: return undefined;
  }
}

function resolveMarginStrategy(name: string, opts: { stopOutPercent?: number } = {}): MarginStrategy | undefined {
  switch (name) {
    case 'none': return new NoMargin();
    case 'simple': return new SimpleMargin({ stopOutPercent: opts.stopOutPercent ?? 0.5 });
    case 'reg-t': return new RegTMargin();
    case 'funding-rate': return new FundingRateMargin({ stopOutPercent: opts.stopOutPercent ?? 0.5 });
    case 'portfolio': return new PortfolioMargin({ stopOutPercent: opts.stopOutPercent ?? 0.5 });
    default: return undefined;
  }
}
