// ── QuantScript — Event Dispatcher ─────────────────────────────────────────────────
// Manages event handler registration and dispatch for event-driven strategies.
// Uses polling + diff approach to detect order/fill/position lifecycle events.
// Trade entities use canonical types (QSOrder, QSFill, QSPosition).

import type { QSValue, QSCallable, ExecutionContext } from '../environment.ts';
import type { Environment } from '../environment.ts';
import { qsNumber, qsNull, qsString, toNumber } from '../environment.ts';
import { ExitSignal, QuantScriptFailClosedError } from '../errors.ts';
import type { LogLevel, LogTag } from '../logger.ts';
import type { BrokerAPI } from '../broker/broker-api.ts';
import type { BrokerOrder, BrokerTrade, BrokerPosition, BrokerAccountInfo, BrokerInstrumentInfo } from '../broker/types.ts';
import type { MqlCandle } from '../trading/event-types.ts';
import { candleToMql } from '../trading/event-types.ts';
import type { QSOrder, QSFill, QSPosition } from '../trading/canonical-types.ts';
import { brokerOrderToQSOrder, brokerTradeToQSFill, brokerPositionToQSPosition } from '../trading/canonical-mappers.ts';
import type { Candle } from '../types.ts';
import type { SelectionState } from '../builtins/trade.ts';
import { type BuiltinDef } from '../builtins/types.ts';
import type { TickEvent, FormingBarSnapshot } from '../tick-engine/types.ts';


// ── Event Names ───────────────────────────────────────────────────────────────────

export const EVENT_NAMES = {
  ON_TICK: 'onTick',
  ON_CANDLE: 'onNewCandle',
  ON_DATA_FRAME: 'onCandle',
  ON_TIMER: 'onTimer',
  ON_FILL: 'onFill',
  ON_REJECT: 'onReject',
  ON_CANCEL: 'onCancel',
  ON_POSITION_OPENED: 'onPositionOpened',
  ON_POSITION_CHANGED: 'onPositionChanged',
  ON_POSITION_CLOSED: 'onPositionClosed',
} as const;

export type EventName = typeof EVENT_NAMES[keyof typeof EVENT_NAMES];

/**
 * Handler errors are isolated so one bad bar does not kill the run — except for
 * fail-closed errors, which exist precisely to stop the run and are already
 * logged at their origin. Re-throwing here is what makes the Fail-Closed
 * Principle reach event handlers, where live strategy logic actually lives.
 */
function rethrowIfFatal(e: unknown): void {
  if (e instanceof ExitSignal) throw e;
  if (e instanceof QuantScriptFailClosedError) throw e;
}

// ── Tick Payload ─────────────────────────────────────────────────────────────────

export interface TickPayload {
  symbol: string;
  bid: number;
  ask: number;
  last: number;
  volume: number | null;
  time: number;
  formingBar?: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    tickCount: number;
  };
}

// ── Event Queue Entry ──────────────────────────────────────────────────────────────

interface QueuedEvent {
  event: string;
  entity: QSValue;
}

// ── EventDispatcher ────────────────────────────────────────────────────────────────

export class EventDispatcher {
  private handlers: Map<string, QSCallable> = new Map();

  // Polling state — uses canonical types keyed by string id
  private knownOrders: Map<string, QSOrder> = new Map();
  private knownFills: Map<string, QSFill> = new Map();
  private knownPositions: Map<string, QSPosition> = new Map();
  // Fills are immutable and append-only, so the sim path only diffs the tail
  // beyond this index instead of rescanning the whole history every bar.
  private knownFillTail = 0;

  private eventQueue: QueuedEvent[] = [];

  private timerIntervalMs: number = 0;
  private lastTimerFireTime: number = 0;
  private timerHandler: QSCallable | null = null;

  private selection: SelectionState;

  constructor(selection: SelectionState) {
    this.selection = selection;
  }

  registerHandler(name: string, fn: QSCallable): void {
    this.handlers.set(name, fn);
  }

  hasHandlers(): boolean {
    return this.handlers.size > 0;
  }

  getHandlerNames(): string[] {
    return Array.from(this.handlers.keys());
  }

  hasHandler(eventName: string): boolean {
    return this.handlers.has(eventName);
  }

  /** Whether any broker-entity event handler (onFill, onReject, onCancel, onPosition*)
   *  is registered. Standing demand for per-cycle broker polling — scripts
   *  without these handlers skip the poll entirely (demand-driven model). */
  hasEntityHandlers(): boolean {
    const entityEvents: string[] = [
      EVENT_NAMES.ON_FILL, EVENT_NAMES.ON_REJECT, EVENT_NAMES.ON_CANCEL,
      EVENT_NAMES.ON_POSITION_OPENED, EVENT_NAMES.ON_POSITION_CHANGED, EVENT_NAMES.ON_POSITION_CLOSED,
    ];
    return entityEvents.some(name => this.handlers.has(name));
  }

  async pollAndDispatch(broker: BrokerAPI, symbol?: string): Promise<void> {
    const fetches: Promise<any>[] = [
      broker.getOrders(),
      broker.getTrades(),
      broker.getPositions(),
      broker.getAccountInfo(),
    ];
    if (symbol) {
      fetches.push(broker.getInstrumentInfo(symbol));
    }
    const results = await Promise.all(fetches);
    const [brokerOrders, brokerTrades, brokerPositions, accountInfo] = results;
    const instrumentInfo = symbol ? results[4] : null;
    this.applyPollResults(brokerOrders, brokerTrades, brokerPositions, accountInfo, symbol, instrumentInfo);
  }

  /**
   * Lightweight poll for live mode — fetches orders and instrument info.
   * Positions and account info are synced by BrokerStateSync.syncBeforeBar().
   *
   * Fill reconciliation: when a pending order disappears between polls,
   * we fetch its deals via getOrderStatus() and merge them into selection.fills.
   * This captures fill metadata (deal ID, price, fee) for orders that filled
   * outside the initial pollUntilResolved() window (e.g., limit/stop orders).
   */
  async pollOrdersAndInstrumentInfo(broker: BrokerAPI, symbol?: string): Promise<void> {
    const fetches: Promise<any>[] = [broker.getOrders()];
    if (symbol) {
      fetches.push(broker.getInstrumentInfo(symbol));
    }
    const results = await Promise.all(fetches);
    const brokerOrders = results[0];
    const instrumentInfo = symbol ? results[1] : null;

    // Only update orders — positions/accountInfo are already up-to-date
    // from order responses and syncBeforeBar.
    const currentOrders = brokerOrders.map(brokerOrderToQSOrder);
    this.selection.orders = currentOrders;

    // Detect disappeared orders BEFORE updating knownOrders
    const currentOrderIds = new Set(currentOrders.map((o: QSOrder) => o.id));
    const disappearedOrders: QSOrder[] = [];
    for (const [id, order] of this.knownOrders) {
      if (!currentOrderIds.has(id)) {
        disappearedOrders.push(order);
      }
    }

    // Diff orders — custom logic: detect rejects from status changes
    this.diffOrders(this.knownOrders, currentOrders);
    this.knownOrders = new Map(currentOrders.map((o: QSOrder) => [o.id, o] as [string, QSOrder]));

    // Reconcile fills for disappeared orders — fetch deals to determine
    // whether the order was filled, cancelled, or partially filled.
    if (disappearedOrders.length > 0) {
      await this.reconcileDisappearedOrders(broker, disappearedOrders);
    }

    // Update instrument info
    if (symbol && instrumentInfo) {
      this.selection.instrumentCache.set(symbol, instrumentInfo);
    }
  }

  /**
   * For each disappeared order, determine if it was filled or cancelled.
   * If the last-known status was already "filled", skip (onFill fires from deal diff).
   * Otherwise, fetch final status from broker:
   *   - Deals found → emit onFill for each new deal
   *   - No deals → emit onCancel
   */
  private async reconcileDisappearedOrders(broker: BrokerAPI, orders: QSOrder[]): Promise<void> {
    for (const order of orders) {
      // If we already knew it was filled, the deal diff handles onFill — skip
      if (order.status === 'filled') continue;

      // Try to fetch final status from broker
      if (broker.getOrderStatus) {
        try {
          const statusResult = await broker.getOrderStatus(order.id);
          if (statusResult?.deals && statusResult.deals.length > 0) {
            // Order was filled — merge deals and emit onFill
            let newFills = 0;
            for (const deal of statusResult.deals) {
              const qsFill = brokerTradeToQSFill(deal);
              const existing = this.selection.fills.findIndex(f => f.brokerFillId === deal.id);
              if (existing >= 0) {
                this.selection.fills[existing] = qsFill;
              } else {
                this.selection.fills.push(qsFill);
                newFills++;
              }
            }
            if (newFills > 0) {
              for (const deal of statusResult.deals) {
                const qsFill = brokerTradeToQSFill(deal);
                if (!this.knownFills.has(qsFill.id)) {
                  this.eventQueue.push({ event: EVENT_NAMES.ON_FILL, entity: this.fillToQS(qsFill) });
                  this.knownFills.set(qsFill.id, qsFill);
                }
              }
            }
            continue;
          }
        } catch {
          // getOrderStatus may fail for synthetic IDs or already-purged orders
        }
      }

      // No deals found — order was cancelled/expired
      this.eventQueue.push({ event: EVENT_NAMES.ON_CANCEL, entity: this.orderToQS(order) });
    }
  }

  async pollAndDispatchSync(broker: BrokerAPI, symbol?: string): Promise<void> {
    const fetches: Promise<any>[] = [
      broker.getOrders(),
      broker.getTrades(),
      broker.getPositions(),
      broker.getAccountInfo(),
    ];
    if (symbol) {
      fetches.push(broker.getInstrumentInfo(symbol));
    }
    const results = await Promise.all(fetches);
    const [brokerOrders, brokerTrades, brokerPositions, accountInfo] = results;
    const instrumentInfo = symbol ? results[4] : undefined;
    this.applyPollResults(brokerOrders, brokerTrades, brokerPositions, accountInfo, symbol, instrumentInfo);
  }

  /**
   * Update selection state from SimBroker canonical snapshots (backtest/forwardtest).
   * Entities arrive already in canonical QS shape — no broker mapping, only diffing.
   */
  updateFromSim(orders: QSOrder[], fills: QSFill[], positions: QSPosition[]): void {
    this.selection.orders = orders;
    this.selection.fills = fills;
    this.selection.positions = positions;

    // Diff orders — custom logic (reject detection, no create/update noise)
    this.diffOrders(this.knownOrders, orders);

    // Diff fills — only new fills matter (onFill). Fills are append-only, so
    // scan only the tail we haven't seen; the knownFills Map grows in place
    // and is never rebuilt (rescan-on-shrink guarded below for engine reset).
    if (fills.length < this.knownFillTail) {
      this.knownFillTail = 0;
      this.knownFills.clear();
    }
    for (let i = this.knownFillTail; i < fills.length; i++) {
      const fill = fills[i];
      if (!this.knownFills.has(fill.id)) {
        this.eventQueue.push({ event: EVENT_NAMES.ON_FILL, entity: this.fillToQS(fill) });
      }
      this.knownFills.set(fill.id, fill);
    }
    this.knownFillTail = fills.length;

    // Diff positions
    this.diffEntities(
      this.knownPositions, positions,
      (p) => p.id,
      EVENT_NAMES.ON_POSITION_OPENED,
      EVENT_NAMES.ON_POSITION_CHANGED,
      EVENT_NAMES.ON_POSITION_CLOSED,
      (p) => this.positionToQS(p),
    );

    this.knownOrders = new Map(orders.map(o => [o.id, o]));
    this.knownPositions = new Map(positions.map(p => [p.id, p]));
  }

  private applyPollResults(brokerOrders: BrokerOrder[], brokerTrades: BrokerTrade[], brokerPositions: BrokerPosition[], accountInfo?: BrokerAccountInfo, symbol?: string, instrumentInfo?: BrokerInstrumentInfo): void {
    const currentOrders = brokerOrders.map(brokerOrderToQSOrder);
    const currentFills = brokerTrades.map(brokerTradeToQSFill);
    const currentPositions = brokerPositions.map(brokerPositionToQSPosition);

    this.selection.orders = currentOrders;
    this.selection.fills = currentFills;
    this.selection.positions = currentPositions;

    // Diff orders — custom logic (reject detection, no create/update noise)
    this.diffOrders(this.knownOrders, currentOrders);

    // Diff fills — only new fills matter (onFill)
    for (const fill of currentFills) {
      if (!this.knownFills.has(fill.id)) {
        this.eventQueue.push({ event: EVENT_NAMES.ON_FILL, entity: this.fillToQS(fill) });
      }
    }

    // Diff positions
    this.diffEntities(
      this.knownPositions, currentPositions,
      (p) => p.id,
      EVENT_NAMES.ON_POSITION_OPENED,
      EVENT_NAMES.ON_POSITION_CHANGED,
      EVENT_NAMES.ON_POSITION_CLOSED,
      (p) => this.positionToQS(p),
    );

    this.knownOrders = new Map(currentOrders.map(o => [o.id, o]));
    this.knownFills = new Map(currentFills.map(f => [f.id, f]));
    this.knownPositions = new Map(currentPositions.map(p => [p.id, p]));

    if (accountInfo) {
      this.selection.accountInfo = accountInfo;
    }
    if (symbol && instrumentInfo) {
      this.selection.instrumentCache.set(symbol, instrumentInfo);
    }
  }

  async dispatchReactiveTick(
    event: TickEvent,
    env: Environment,
    logFn: (message: string, level: LogLevel, tag?: LogTag) => void,
    ctx: ExecutionContext,
  ): Promise<void> {
    const handler = this.handlers.get(EVENT_NAMES.ON_TICK);
    if (!handler) return;
    const qsVal = this.tickEventToQS(event);
    try {
      const result = handler([qsVal], ctx);
      if (result instanceof Promise) await result;
    } catch (e) {
      rethrowIfFatal(e);
      const msg = e instanceof Error ? e.message : String(e);
      logFn(`[ERR] Event handler onTick error: ${msg}`, 3);
    }
  }

  enqueueCandle(candle: Candle): void {
    const mql = candleToMql(candle);
    this.eventQueue.push({ event: EVENT_NAMES.ON_CANDLE, entity: this.mqlCandleToQS(mql) });
  }

  enqueueEvent(event: string, entity: QSValue): void {
    this.eventQueue.push({ event, entity });
  }

  registerTimer(callback: QSCallable, intervalMs: number): void {
    this.timerHandler = callback;
    this.timerIntervalMs = intervalMs;
    this.handlers.set(EVENT_NAMES.ON_TIMER, callback);
  }

  checkTimer(currentTimeMs: number): void {
    if (!this.timerHandler || this.timerIntervalMs <= 0) return;
    if (this.lastTimerFireTime === 0) {
      this.lastTimerFireTime = currentTimeMs;
      return;
    }
    if (currentTimeMs - this.lastTimerFireTime >= this.timerIntervalMs) {
      this.eventQueue.push({ event: EVENT_NAMES.ON_TIMER, entity: qsNull() });
      this.lastTimerFireTime = currentTimeMs;
    }
  }

  async fireTimer(env: Environment, logFn: (message: string, level: LogLevel, tag?: LogTag) => void, ctx: ExecutionContext): Promise<void> {
    const handler = this.handlers.get(EVENT_NAMES.ON_TIMER);
    if (!handler) return;
    try {
      const result = handler([qsNull()], ctx);
      if (result instanceof Promise) await result;
    } catch (e) {
      rethrowIfFatal(e);
      const msg = e instanceof Error ? e.message : String(e);
      logFn(`[ERR] Event handler onTimer error: ${msg}`, 3);
    }
  }

  hasTimer(): boolean {
    return this.timerHandler !== null;
  }

  getTimerIntervalMs(): number {
    return this.timerIntervalMs;
  }

  async flushEvents(env: Environment, logFn: (message: string, level: LogLevel, tag?: LogTag) => void, ctx: ExecutionContext): Promise<void> {
    const lifecycleEvents = this.eventQueue.filter(e =>
      e.event !== EVENT_NAMES.ON_CANDLE && e.event !== EVENT_NAMES.ON_TIMER
    );
    const candleEvents = this.eventQueue.filter(e => e.event === EVENT_NAMES.ON_CANDLE);
    const timerEvents = this.eventQueue.filter(e => e.event === EVENT_NAMES.ON_TIMER);

    for (const { event, entity } of lifecycleEvents) {
      const handler = this.handlers.get(event);
      if (handler) {
        try {
          const result = handler([entity], ctx);
          if (result instanceof Promise) await result;
        } catch (e) {
          rethrowIfFatal(e);
          const msg = e instanceof Error ? e.message : String(e);
          logFn(`[ERR] Event handler ${event} error: ${msg}`, 3);
        }
      }
    }

    for (const { event, entity } of candleEvents) {
      const handler = this.handlers.get(event);
      if (handler) {
        try {
          const result = handler([entity], ctx);
          if (result instanceof Promise) await result;
        } catch (e) {
          rethrowIfFatal(e);
          const msg = e instanceof Error ? e.message : String(e);
          logFn(`[ERR] Event handler ${event} error: ${msg}`, 3);
        }
      }
    }

    for (const { event, entity } of timerEvents) {
      const handler = this.handlers.get(event);
      if (handler) {
        try {
          const result = handler([entity], ctx);
          if (result instanceof Promise) await result;
        } catch (e) {
          rethrowIfFatal(e);
          const msg = e instanceof Error ? e.message : String(e);
          logFn(`[ERR] Event handler ${event} error: ${msg}`, 3);
        }
      }
    }

    this.eventQueue = [];
  }

  reset(): void {
    this.knownOrders.clear();
    this.knownFills.clear();
    this.knownPositions.clear();
    this.knownFillTail = 0;
    this.eventQueue = [];
    this.timerIntervalMs = 0;
    this.lastTimerFireTime = 0;
    this.timerHandler = null;
  }

  async dispatchReactiveCandles(
    candles: Candle[],
    env: Environment,
    logFn: (message: string, level: LogLevel, tag?: LogTag) => void,
    ctx: ExecutionContext,
  ): Promise<void> {
    const handler = this.handlers.get(EVENT_NAMES.ON_CANDLE);
    if (!handler) return;

    for (const candle of candles) {
      if (candle.incomplete) continue;
      const mql = candleToMql(candle);
      const qsVal = this.mqlCandleToQS(mql);
      try {
        const result = handler([qsVal], ctx);
        if (result instanceof Promise) await result;
      } catch (e) {
        rethrowIfFatal(e);
        const msg = e instanceof Error ? e.message : String(e);
        logFn(`[ERR] Event handler onNewCandle error: ${msg}`, 3);
      }
    }
  }

  async dispatchDataFrame(
    row: QSValue,
    env: Environment,
    logFn: (message: string, level: LogLevel, tag?: LogTag) => void,
    ctx: ExecutionContext,
  ): Promise<void> {
    const handler = this.handlers.get(EVENT_NAMES.ON_DATA_FRAME);
    if (!handler) return;
    try {
      const result = handler([row], ctx);
      if (result instanceof Promise) await result;
    } catch (e) {
      // ExitSignal propagates to the frame loop; a fail-closed error propagates
      // all the way out so the host can stop the deployment.
      rethrowIfFatal(e);
      const msg = e instanceof Error ? e.message : String(e);
      logFn(`[ERR] Event handler onCandle error: ${msg}`, 3);
    }
  }

  // ── Private: Diff Logic ──────────────────────────────────────────────────────

  /**
   * Custom order diff — interprets order lifecycle with trading semantics:
   * - Status changed to "rejected_by_broker" → emit onReject
   * - Order disappeared and last-known status was "filled" → skip (onFill covers via deal diff)
   * - Order disappeared and NOT "filled" → emit onCancel
   * - New orders / other field changes → no event (silent)
   */
  private diffOrders(known: Map<string, QSOrder>, current: QSOrder[]): void {
    const currentIds = new Set(current.map(o => o.id));

    // Detect rejects: order still present but status changed to "rejected_by_broker"
    for (const order of current) {
      const prev = known.get(order.id);
      if (prev && prev.status !== 'rejected_by_broker' && order.status === 'rejected_by_broker') {
        this.eventQueue.push({ event: EVENT_NAMES.ON_REJECT, entity: this.orderToQS(order) });
      }
    }

    // Detect disappeared orders: emit onCancel unless last-known status was "filled"
    for (const [id, order] of known) {
      if (!currentIds.has(id) && order.status !== 'filled') {
        this.eventQueue.push({ event: EVENT_NAMES.ON_CANCEL, entity: this.orderToQS(order) });
      }
    }
  }

  private diffEntities<T>(
    known: Map<string, T>,
    current: T[],
    getId: (entity: T) => string,
    createEvent: string,
    updateEvent: string,
    deleteEvent: string,
    toQS: (entity: T) => QSValue,
  ): void {
    const currentIds = new Set(current.map(getId));

    for (const entity of current) {
      const id = getId(entity);
      if (!known.has(id)) {
        this.eventQueue.push({ event: createEvent, entity: toQS(entity) });
      }
    }

    for (const entity of current) {
      const id = getId(entity);
      const prev = known.get(id);
      if (prev && !this.entitiesEqual(prev, entity)) {
        this.eventQueue.push({ event: updateEvent, entity: toQS(entity) });
      }
    }

    for (const [id, entity] of known) {
      if (!currentIds.has(id)) {
        this.eventQueue.push({ event: deleteEvent, entity: toQS(entity) });
      }
    }
  }

  private entitiesEqual<T>(a: T, b: T): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  // ── Private: QSValue Converters ──────────────────────────────────────────────

  private orderToQS(order: QSOrder): QSValue {
    const fields = new Map<string, QSValue>();
    fields.set('id', qsString(order.id));
    fields.set('clientOrderId', qsString(order.clientOrderId));
    fields.set('brokerOrderId', order.brokerOrderId ? qsString(order.brokerOrderId) : qsNull());
    fields.set('symbol', qsString(order.symbol));
    fields.set('side', qsString(order.side));
    fields.set('type', qsString(order.type));
    fields.set('status', qsString(order.status));
    fields.set('qty', qsNumber(order.qty));
    fields.set('filledQty', qsNumber(order.filledQty));
    fields.set('remainingQty', qsNumber(order.remainingQty));
    fields.set('avgFillPrice', order.avgFillPrice != null ? qsNumber(order.avgFillPrice) : qsNull());
    fields.set('price', order.price != null ? qsNumber(order.price) : qsNull());
    fields.set('stopPrice', order.stopPrice != null ? qsNumber(order.stopPrice) : qsNull());
    fields.set('timeInForce', qsString(order.timeInForce));
    fields.set('comment', order.comment ? qsString(order.comment) : qsNull());
    fields.set('createdAt', qsNumber(order.createdAt));
    fields.set('updatedAt', qsNumber(order.updatedAt));
    return { kind: 'object', fields };
  }

  private fillToQS(fill: QSFill): QSValue {
    const fields = new Map<string, QSValue>();
    fields.set('id', qsString(fill.id));
    fields.set('brokerFillId', fill.brokerFillId ? qsString(fill.brokerFillId) : qsNull());
    fields.set('orderId', qsString(fill.orderId));
    fields.set('brokerOrderId', fill.brokerOrderId ? qsString(fill.brokerOrderId) : qsNull());
    fields.set('positionId', fill.positionId ? qsString(fill.positionId) : qsNull());
    fields.set('symbol', qsString(fill.symbol));
    fields.set('side', qsString(fill.side));
    fields.set('qty', qsNumber(fill.qty));
    fields.set('price', qsNumber(fill.price));
    fields.set('fee', qsNumber(fill.fee));
    fields.set('feeCurrency', fill.feeCurrency ? qsString(fill.feeCurrency) : qsNull());
    fields.set('liquidityRole', qsString(fill.liquidityRole));
    fields.set('timestamp', qsNumber(fill.timestamp));
    fields.set('strategyId', fill.strategyId ? qsString(fill.strategyId) : qsNull());
    fields.set('comment', fill.comment ? qsString(fill.comment) : qsNull());
    return { kind: 'object', fields };
  }

  private positionToQS(pos: QSPosition): QSValue {
    const fields = new Map<string, QSValue>();
    fields.set('id', qsString(pos.id));
    fields.set('symbol', qsString(pos.symbol));
    fields.set('side', qsString(pos.side));
    fields.set('qty', qsNumber(pos.qty));
    fields.set('avgEntryPrice', qsNumber(pos.avgEntryPrice));
    fields.set('markPrice', pos.markPrice != null ? qsNumber(pos.markPrice) : qsNull());
    fields.set('openPnl', qsNumber(pos.openPnl));
    fields.set('closedPnl', qsNumber(pos.closedPnl));
    fields.set('marginUsed', qsNumber(pos.marginUsed));
    fields.set('stopLoss', pos.stopLoss != null ? qsNumber(pos.stopLoss) : qsNull());
    fields.set('takeProfit', pos.takeProfit != null ? qsNumber(pos.takeProfit) : qsNull());
    fields.set('openedAt', qsNumber(pos.openedAt));
    fields.set('updatedAt', qsNumber(pos.updatedAt));
    return { kind: 'object', fields };
  }

  private mqlCandleToQS(candle: MqlCandle): QSValue {
    const fields = new Map<string, QSValue>();
    fields.set('time', qsNumber(candle.time));
    fields.set('open', qsNumber(candle.open));
    fields.set('high', qsNumber(candle.high));
    fields.set('low', qsNumber(candle.low));
    fields.set('close', qsNumber(candle.close));
    fields.set('volume', candle.volume !== null ? qsNumber(candle.volume) : qsNull());
    fields.set('incomplete', { kind: 'boolean', value: candle.incomplete } as QSValue);
    fields.set('isCurrent', { kind: 'boolean', value: candle.isCurrent } as QSValue);
    return { kind: 'object', fields };
  }

  private tickEventToQS(event: TickEvent): QSValue {
    const fields = new Map<string, QSValue>();
    fields.set('symbol', { kind: 'string', value: event.symbol });
    fields.set('bid', qsNumber(event.quote.bid));
    fields.set('ask', qsNumber(event.quote.ask));
    fields.set('last', qsNumber(event.quote.last));
    fields.set('volume', event.quote.volume !== null ? qsNumber(event.quote.volume) : qsNull());
    fields.set('time', qsNumber(event.quote.timestamp));
    if (event.formingBar) {
      const barFields = new Map<string, QSValue>();
      barFields.set('open', qsNumber(event.formingBar.open));
      barFields.set('high', qsNumber(event.formingBar.high));
      barFields.set('low', qsNumber(event.formingBar.low));
      barFields.set('close', qsNumber(event.formingBar.close));
      barFields.set('volume', qsNumber(event.formingBar.volume));
      barFields.set('tickCount', qsNumber(event.formingBar.tickCount));
      fields.set('formingBar', { kind: 'object', fields: barFields });
    }
    return { kind: 'object', fields };
  }
}

// ── Event Builtins Factory ──────────────────────────────────────────────────────────

export function getEventBuiltins(dispatcher: EventDispatcher): BuiltinDef[] {
  const builtins: BuiltinDef[] = [];

  const eventNames: Array<{ name: string; eventName: string }> = [
    { name: 'onTick', eventName: EVENT_NAMES.ON_TICK },
    { name: 'onNewCandle', eventName: EVENT_NAMES.ON_CANDLE },
    { name: 'onCandle', eventName: EVENT_NAMES.ON_DATA_FRAME },
    { name: 'onFill', eventName: EVENT_NAMES.ON_FILL },
    { name: 'onReject', eventName: EVENT_NAMES.ON_REJECT },
    { name: 'onCancel', eventName: EVENT_NAMES.ON_CANCEL },
    { name: 'onPositionOpened', eventName: EVENT_NAMES.ON_POSITION_OPENED },
    { name: 'onPositionChanged', eventName: EVENT_NAMES.ON_POSITION_CHANGED },
    { name: 'onPositionClosed', eventName: EVENT_NAMES.ON_POSITION_CLOSED },
  ];

  for (const { name, eventName } of eventNames) {
    builtins.push({
      name,
      namespace: 'event',
      params: ['callback'],
      handler: (args: QSValue[], _ctx: ExecutionContext) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') {
          return qsNull();
        }
        dispatcher.registerHandler(eventName, callback.fn);
        return qsNull();
      },
    });
  }

  builtins.push({
    name: 'onTimer',
    namespace: 'event',
    params: ['callback', 'intervalMs'],
    handler: (args: QSValue[], _ctx: ExecutionContext) => {
      const callback = args[0];
      if (!callback || callback.kind !== 'function') {
        return qsNull();
      }
      const intervalMs = args[1] ? toNumber(args[1]) : 60_000;
      if (intervalMs <= 0) {
        return qsNull();
      }
      dispatcher.registerTimer(callback.fn, intervalMs);
      return qsNull();
    },
  });

  return builtins;
}
