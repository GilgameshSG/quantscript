// ── SimBroker — The canonical trading facade over SimEngine ──────────────────────
//
// SimBroker implements the QuantScript canonical trading model (QS* types,
// validateQSOrderRequest, resolveQSOrderSize) directly — it is the SINGLE
// trading semantics used by both .qs (via the interpreter binding) and .mjs
// (direct) strategies. No adapters, no parallel implementations.
//
// The engine.order() 12-param positional call is encapsulated HERE — the single
// place in the codebase that knows the param order. No consumer of SimBroker
// needs to know about it.

import type { Candle } from '@quantscript/data';
import { getSymbolDefaults, resolveSymbol } from '@quantscript/data';
import type {
  Direction, Order, StrategyConfig, TradingResult,
} from './types.ts';
import { SimEngine } from './sim-engine.ts';
import type { SwapMode } from './types.ts';
import type { ExecutionStrategy, FillStrategy, FeeStrategy, MarginStrategy, PositionStrategy } from './strategies/types.ts';
import type { LogTag } from '@quantscript/data';
import { LogLevel } from '@quantscript/data';
import type { RunLogger } from '@quantscript/journal';
import type {
  QSOrderRequest, QSOrderParams, QSSizeSpec, QSOrder, QSFill, QSPosition,
  QSAccountView, QSSymbolInfoView, QSTradeResult, BrokerCapabilities,
} from './canonical/canonical-types.ts';
import { validateQSOrderRequest } from './canonical/canonical-types.ts';
import {
  validateCanonicalOrder,
  finalizeCanonicalOrderPrep,
} from './canonical/prepare-order.ts';
import type { SizeResolutionContext } from './canonical/resolve-size.ts';
import type {
  CanonicalBroker, QSCancelOrderParams, QSModifyOrderParams,
  QSModifyPositionParams, QSClosePositionParams,
} from './canonical/canonical-broker.ts';

// ── Order Param Types (canonical — identical to what .qs trade.* receives) ───────

/** Alias kept for import compatibility — the canonical size spec. */
export type SimSizeSpec = QSSizeSpec;

/** Market/limit/stop convenience params: QSOrderRequest minus side/type. */
export type SimOrderParams = QSOrderParams;

export type SimLimitOrderParams = QSOrderParams & { price: number };

export type SimStopOrderParams = QSOrderParams & { stopPrice: number };

export interface SimClosePositionParams {
  positionId: string;
  qty?: number;
  reason?: string;
}

export interface SimModifyPositionParams {
  positionId: string;
  stopLoss?: number;
  takeProfit?: number;
}

export interface SimCancelOrderParams {
  orderId: string;
}

export interface SimModifyOrderParams {
  orderId: string;
  qty?: number;
  price?: number;
  stopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
}

// ── SimBroker Options ─────────────────────────────────────────────────────────────

export interface SimBrokerOptions {
  /**
   * Full or partial engine config, merged over DEFAULT_STRATEGY_CONFIG and the
   * convenience fields below (takes precedence on conflict). Used by the
   * interpreter to construct the sim broker from the backtest CLI config.
   */
  config?: Partial<StrategyConfig>;
  // Convenience shortcuts (mapped into config):
  initialCapital?: number;
  /** Spread in price units (e.g. 0.30 for XAUUSD). */
  spread?: number;
  candlePrice?: 'mid' | 'bid';
  swapLong?: number;
  swapShort?: number;
  swapMode?: SwapMode;
  swapYearDays?: number;
  swapWeekdayMultipliers?: number[];
  /** Default symbol for quote resolution and instrument info. */
  symbol?: string;
  /** Account identifier reported by account(). */
  accountId?: string;
  /** Forwarded to SimEngine: */
  position?: PositionStrategy;
  fill?: FillStrategy;
  fee?: FeeStrategy;
  margin?: MarginStrategy;
  /** Pre-built execution strategy (takes precedence over individual position/fill/fee/margin). */
  strategy?: import('./strategies/types.ts').ExecutionStrategy;
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

// ── Trade Namespace Interface ─────────────────────────────────────────────────────

export interface TradeNamespace {
  createOrder(req: QSOrderRequest): QSTradeResult;
  buy(params: SimOrderParams): QSTradeResult;
  sell(params: SimOrderParams): QSTradeResult;
  buyLimit(params: SimLimitOrderParams): QSTradeResult;
  sellLimit(params: SimLimitOrderParams): QSTradeResult;
  buyStop(params: SimStopOrderParams): QSTradeResult;
  sellStop(params: SimStopOrderParams): QSTradeResult;
  cancelOrder(params: SimCancelOrderParams): QSTradeResult;
  modifyOrder(params: SimModifyOrderParams): QSTradeResult;
  closePosition(params: SimClosePositionParams): QSTradeResult;
  modifyPosition(params: SimModifyPositionParams): QSTradeResult;
  positions(filter?: EntityFilter): QSPosition[];
  orders(filter?: EntityFilter): QSOrder[];
  fills(): QSFill[];
  bid(symbol?: string): number;
  ask(symbol?: string): number;
  last(symbol?: string): number;
  execPrice(side: 'buy' | 'sell', symbol?: string): number;
  contractSize(symbol?: string): number | null;
  cancelAll(orders: QSOrder[]): { success: boolean; cancelled: number; cancelFailed: number };
  closeAll(positions: QSPosition[], meta?: { reason?: string; tags?: string[] }): { success: boolean; closed: number; closeFailed: number };
  account(): QSAccountView;
  symbolInfo(symbol?: string): QSSymbolInfoView;
  formingCandle(symbol?: string): Candle | null;
}

/** Filter object for positions/orders introspection. */
export interface EntityFilter {
  tag?: string;
  symbol?: string;
  side?: string;
  type?: string;
  includeTerminal?: boolean;
}

// ── SimBroker Class ───────────────────────────────────────────────────────────────

export class SimBroker implements CanonicalBroker {
  /** CanonicalBroker identity. */
  readonly id = 'sim';

  private engine: SimEngine;
  private defaultSymbol: string;
  private accountId: string;
  private nextOrderId = 1;
  private formingBar: Candle | null = null;
  private logFn: ((message: string, level: LogLevel, tag?: LogTag) => void) | null = null;
  private runLogger: RunLogger | null = null;

  // Incremental fills cache — the engine event log is append-only, so we
  // convert only events appended since the last read (cursor-based). Rebuilt
  // from scratch when the log is truncated (engine.reset()/reconfigure()) or
  // replaced (engine.importState()).
  private fillsCache: QSFill[] = [];
  private fillsEventCursor = 0;
  private fillIds: Set<string> = new Set();

  // Client-assigned order IDs, keyed by the engine order id this broker minted.
  // The engine's positional order() API does not carry clientOrderId, so the
  // canonical QSOrder.clientOrderId is tracked here and surfaced by orderToQS.
  // Cleared on reset/import alongside the fills cache.
  private clientOrderIds = new Map<string, string>();

  /** Cached trade namespace object (created once, returned on every access). */
  private _trade: TradeNamespace;

  constructor(options: SimBrokerOptions = {}) {
    this.defaultSymbol = options.symbol ?? '';
    this.accountId = options.accountId ?? 'sim-account-1';
    this.logFn = options.log ?? null;

    // Build StrategyConfig: defaults ← convenience fields ← explicit config.
    const config: Partial<StrategyConfig> = {};
    if (options.initialCapital != null) config.initialCapital = options.initialCapital;
    if (options.spread != null) config.spread = options.spread;
    if (options.candlePrice != null) config.candlePrice = options.candlePrice;
    if (options.swapLong != null) config.swapLong = options.swapLong;
    if (options.swapShort != null) config.swapShort = options.swapShort;
    if (options.swapMode != null) config.swapMode = options.swapMode;
    if (options.swapYearDays != null) config.swapYearDays = options.swapYearDays;
    if (options.swapWeekdayMultipliers != null) config.swapWeekdayMultipliers = options.swapWeekdayMultipliers;
    if (options.config) Object.assign(config, options.config);

    // Build execution strategy: pre-built > individual components > default
    let executionStrategy: ExecutionStrategy | undefined;
    if (options.strategy) {
      executionStrategy = options.strategy;
    } else if (options.position || options.fill || options.fee || options.margin) {
      executionStrategy = {
        position: options.position,
        fill: options.fill,
        fee: options.fee,
        margin: options.margin,
      } as ExecutionStrategy;
    }

    this.engine = new SimEngine(config, this.logFn ?? undefined, executionStrategy);
    // Engine snapshots can be restored directly via engine_.importState(), which
    // bypasses this wrapper — resync the order ID counter so new orders never
    // reuse an ID already present in the restored state (#109).
    this.engine.onStateImported(() => {
      this.resyncNextOrderId();
      // importState replaces the event log instead of truncating it, so the
      // cursor check in getFills() cannot see the swap — rebuild from scratch.
      this.fillsCache = [];
      this.fillsEventCursor = 0;
      this.fillIds.clear();
      this.clientOrderIds.clear();
      // The forming bar belongs to the run that was replaced; quotes must fall
      // back to the restored lastBar until the next beginBar().
      this.formingBar = null;
    });
    // reset() truncates the event log, and the next run can regrow it past the
    // old cursor before the next read, so the length check in getFills() cannot
    // see the swap (#156).
    this.engine.onReset(() => {
      this.fillsCache = [];
      this.fillsEventCursor = 0;
      this.fillIds.clear();
      this.clientOrderIds.clear();
    });

    // Pre-bind the trade namespace
    this._trade = {
      createOrder: (req) => this.placeOrder(req.side, req.type, req),
      buy: (p) => this.placeOrder('buy', 'market', p),
      sell: (p) => this.placeOrder('sell', 'market', p),
      buyLimit: (p) => this.placeOrder('buy', 'limit', p),
      sellLimit: (p) => this.placeOrder('sell', 'limit', p),
      buyStop: (p) => this.placeOrder('buy', 'stop', p),
      sellStop: (p) => this.placeOrder('sell', 'stop', p),
      cancelOrder: (p) => this.cancelOrderSync(p),
      modifyOrder: (p) => this.modifyOrderSync(p),
      closePosition: (p) => this.closePositionSync(p),
      modifyPosition: (p) => this.modifyPositionSync(p),
      positions: (filter?) => this.getPositions(filter),
      orders: (filter?) => this.getOrders(filter),
      fills: () => this.getFills(),
      bid: (sym?) => this.getQuotes().bid,
      ask: (sym?) => this.getQuotes().ask,
      last: (sym?) => this.getQuotes().last,
      execPrice: (side, sym?) => side === 'buy' ? this.getQuotes().ask : this.getQuotes().bid,
      contractSize: (sym?) => {
        const symbol = sym ?? this.defaultSymbol;
        const info = this.getSymbolInfo(symbol);
        return info.contractSize ?? null;
      },
      cancelAll: (orders) => this.cancelAllOrders(orders),
      closeAll: (positions, meta?) => this.closeAllPositions(positions, meta),
      account: () => this.getAccount(),
      symbolInfo: (sym?) => this.getSymbolInfo(sym ?? this.defaultSymbol),
      formingCandle: () => this.getFormingCandle(),
    };
  }

  // ── Trade Namespace ─────────────────────────────────────────────────────────────

  /** Advance nextOrderId past every numeric order/entry/trade ID in engine state. */
  private resyncNextOrderId(): void {
    let maxId = this.nextOrderId - 1;
    const consider = (id: string | undefined) => {
      if (!id) return;
      const n = Number(id);
      if (Number.isInteger(n) && n > maxId) maxId = n;
    };
    for (const o of this.engine.getPendingOrders()) consider(o.id);
    for (const t of this.engine.getOpenTrades()) consider(t.entryId);
    for (const e of this.engine.getEvents()) consider(e.tradeId);
    this.nextOrderId = maxId + 1;
  }

  /** The trade.*-compatible API. Use this in .mjs strategies exactly like .qs trade.*. */
  get trade(): TradeNamespace {
    return this._trade;
  }

  // ── CanonicalBroker Implementation ──────────────────────────────────────────────
  // Thin async wrappers over the synchronous trade namespace internals. The
  // .mjs TradeNamespace surface above stays synchronous and unchanged.

  async createOrder(req: QSOrderRequest): Promise<QSTradeResult> {
    return this.placeOrder(req.side, req.type, req);
  }

  async modifyOrder(p: QSModifyOrderParams): Promise<QSTradeResult> {
    return this.modifyOrderSync(p);
  }

  async cancelOrder(p: QSCancelOrderParams): Promise<QSTradeResult> {
    return this.cancelOrderSync(p);
  }

  async closePosition(p: QSClosePositionParams): Promise<QSTradeResult> {
    return this.closePositionSync(p);
  }

  async modifyPosition(p: QSModifyPositionParams): Promise<QSTradeResult> {
    return this.modifyPositionSync(p);
  }

  // getOrderStatus intentionally unimplemented — trade.orderStatus reports
  // NOT_SUPPORTED in backtest/forwardtest.

  async positions(filter?: EntityFilter): Promise<QSPosition[]> {
    return this.getPositions(filter);
  }

  async orders(filter?: EntityFilter): Promise<QSOrder[]> {
    return this.getOrders(filter);
  }

  async fills(): Promise<QSFill[]> {
    return this.getFills();
  }

  async account(): Promise<QSAccountView> {
    return this.getAccount();
  }

  async symbolInfo(symbol?: string): Promise<QSSymbolInfoView | null> {
    return this.getSymbolInfo(symbol || this.defaultSymbol);
  }

  async instruments(): Promise<QSSymbolInfoView[]> {
    // Sim trades one symbol — report the strategy symbol's instrument info.
    return this.defaultSymbol ? [this.getSymbolInfo(this.defaultSymbol)] : [];
  }

  async quotes(_symbol?: string): Promise<{ bid: number; ask: number; last: number }> {
    return this.getQuotes();
  }

  async formingCandle(_symbol?: string): Promise<Candle | null> {
    return this.getFormingCandle();
  }

  capabilities(): BrokerCapabilities {
    return this.getCapabilities();
  }

  // ── Engine Access (for advanced use / interpreter integration) ──────────────────

  /** Direct access to the underlying SimEngine. */
  get engine_(): SimEngine {
    return this.engine;
  }

  /** Pass-through to engine config. */
  get config() { return this.engine.config; }

  /** Pass-through to engine strategy. */
  get strategy() { return this.engine.strategy; }

  /** Set the default symbol (used when order params omit symbol, and for quotes). */
  setDefaultSymbol(symbol: string): void {
    this.defaultSymbol = symbol;
  }

  // ── Bar Processing (pass-through to engine) ─────────────────────────────────────

  beginBar(bar: Candle, barIndex: number, intrabars?: Candle[]): void {
    this.engine.beginBar(bar, barIndex, intrabars);
    this.formingBar = { ...bar, incomplete: true } as Candle;
  }

  finalize(): TradingResult {
    return this.engine.finalize();
  }

  setExecutionMode(mode: 'backtest' | 'forwardtest' | 'live'): void {
    this.engine.setExecutionMode(mode);
  }

  setRunLogger(logger: RunLogger | null): void {
    this.runLogger = logger;
    this.engine.setRunLogger(logger);
  }

  // ── Order Placement ─────────────────────────────────────────────────────────────

  private placeOrder(
    side: Direction,
    type: 'market' | 'limit' | 'stop' | 'stop_limit',
    params: QSOrderParams,
  ): QSTradeResult {
    const symbol = params.symbol || this.defaultSymbol;
    const req: QSOrderRequest = { ...params, symbol, side, type };

    // Shared canonical raw validation (before size resolution / symbol guard).
    const rawError = validateCanonicalOrder(req);
    if (rawError) {
      this.engine.recordRejectedOrder(rawError.message);
      return { success: false, error: rawError };
    }

    // SimBroker is single-symbol: every fill is priced from the one candle feed
    // bound to defaultSymbol. An order for a different symbol used to fill
    // silently at that feed's price with the other symbol's contract specs
    // (e.g. --symbol BTCUSD + XAUUSD order → 100x XAU notional at BTC prices).
    // Reject it up front instead of returning a fabricated backtest.
    if (this.defaultSymbol && symbol !== this.defaultSymbol) {
      const msg = `Cannot trade ${symbol}: SimBroker is single-symbol and simulating ${this.defaultSymbol}`;
      this.engine.recordRejectedOrder(msg);
      return { success: false, error: { code: 'VALIDATION_ERROR', message: msg } };
    }

    // Sim-specific size-resolution context: catalog defaults + engine state.
    let sizeContext: SizeResolutionContext | undefined;
    if (req.size) {
      const defaults = getSymbolDefaults(symbol);
      const lastBar = this.formingBar ?? this.engine.getLastBar();
      sizeContext = {
        contractSize: defaults.contractSize,
        lotStep: defaults.lotStep,
        minLot: defaults.minLot,
        maxLot: defaults.maxLot,
        minNotional: defaults.minNotional,
        price: this.getQuotes().last || req.price || 0,
        equity: lastBar ? this.engine.getEquity(lastBar) : this.engine.getInitialCapital(),
      };
    }

    // Shared canonical size resolution + re-validation.
    const sizeError = finalizeCanonicalOrderPrep(req, sizeContext);
    if (sizeError) {
      this.engine.recordRejectedOrder(sizeError.message);
      return { success: false, error: sizeError };
    }

    // Directional bracket validation, mirroring MT5: an inverted stop is
    // rejected with retcode 10016 (TRADE_RETCODE_INVALID, "Invalid stops").
    // Surfacing the rejection here lets the strategy handle it instead of
    // the engine silently arming nothing at fill time.
    if (req.stopLoss != null || req.takeProfit != null) {
      const bracketError = this.validateBracketPlacement(side, type, req);
      if (bracketError) {
        const msg = `${bracketError} (MT5 retcode 10016: Invalid stops)`;
        // Journal even if the caller ignores the returned error result.
        this.engine.emitBrokerWarning(`Bracket rejected for ${side} ${type} ${symbol}: ${msg}`, {
          code: 'INVALID_STOP',
          side,
          type,
          symbol,
          stopLoss: req.stopLoss ?? null,
          takeProfit: req.takeProfit ?? null,
        });
        this.engine.recordRejectedOrder(msg);
        return { success: false, error: { code: 'INVALID_STOP', message: msg } };
      }
    }

    const id = String(this.nextOrderId++);
    if (req.clientOrderId) this.clientOrderIds.set(id, req.clientOrderId);
    const limit = type === 'limit' || type === 'stop_limit' ? req.price : undefined;
    const stop = type === 'stop' || type === 'stop_limit' ? req.stopPrice : undefined;

    // THE single place in the codebase that knows engine.order() param order:
    // order(id, direction, qty, qtyType, limit, stop, comment, symbol, stopLoss, takeProfit)
    // stopLoss/takeProfit are passed through so bracket orders behave exactly
    // like the canonical (.qs) pipeline — attached at entry, not via a
    // separate modifyPosition call.
    this.engine.order(
      id, side, req.qty!, 'fixed',
      limit, stop,
      req.comment, symbol,
      req.stopLoss, req.takeProfit,
    );

    const result: QSTradeResult = {
      success: true,
      orderId: id,
      status: 'pending',
      symbol,
      side,
      type,
      qty: req.qty,
      filledQty: 0,
    };
    if (req.price != null) result.price = req.price;
    if (req.clientOrderId) result.clientOrderId = req.clientOrderId;
    return result;
  }

  /**
   * Directional validation of attached SL/TP at placement time.
   * Market orders are checked against the current quote; pending orders
   * (limit/stop) against their trigger/limit price, which is the assumed
   * fill price; stop-limit orders against the whole range between stop and
   * limit, so the bracket holds wherever the fill lands (#165). Returns an
   * error message, or null when valid.
   */
  private validateBracketPlacement(side: 'buy' | 'sell', type: string, req: QSOrderRequest): string | null {
    let refLow: number;
    let refHigh: number;
    if (type === 'market') {
      const q = this.getQuotes();
      if (q.last <= 0) return null; // no quote yet — nothing to validate against
      refLow = q.bid;
      refHigh = q.ask;
    } else if (type === 'stop_limit') {
      const stop = req.stopPrice;
      const limit = req.price;
      if (stop == null || stop <= 0 || limit == null || limit <= 0) return null; // canonical validation reports these separately
      refLow = Math.min(stop, limit);
      refHigh = Math.max(stop, limit);
    } else {
      const ref = type === 'stop' ? req.stopPrice : req.price;
      if (ref == null || ref <= 0) return null; // canonical validation reports this separately
      refLow = ref;
      refHigh = ref;
    }
    const priceLabel = type === 'stop_limit' ? 'stop-limit price' : 'order price';
    if (side === 'buy') {
      if (req.takeProfit != null && req.takeProfit <= refHigh) {
        return `takeProfit ${req.takeProfit} must be above the ${type === 'market' ? 'current ask' : priceLabel} ${refHigh} for a buy order`;
      }
      if (req.stopLoss != null && req.stopLoss >= refLow) {
        return `stopLoss ${req.stopLoss} must be below the ${type === 'market' ? 'current bid' : priceLabel} ${refLow} for a buy order`;
      }
    } else {
      if (req.takeProfit != null && req.takeProfit >= refLow) {
        return `takeProfit ${req.takeProfit} must be below the ${type === 'market' ? 'current bid' : priceLabel} ${refLow} for a sell order`;
      }
      if (req.stopLoss != null && req.stopLoss <= refHigh) {
        return `stopLoss ${req.stopLoss} must be above the ${type === 'market' ? 'current ask' : priceLabel} ${refHigh} for a sell order`;
      }
    }
    return null;
  }

  // ── Order Management ────────────────────────────────────────────────────────────

  private cancelOrderSync(params: SimCancelOrderParams): QSTradeResult {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new Error('trade.cancelOrder() expects a single object argument, e.g. trade.cancelOrder({ orderId })');
    }
    if (typeof params.orderId !== 'string' || params.orderId.length === 0) {
      return { success: false, error: { code: 'INVALID_PARAM', message: 'orderId is required' } };
    }
    const existing = this.findPendingOrder(params.orderId);
    if (!existing) {
      return { success: false, error: { code: 'NOT_FOUND', message: `Order ${params.orderId} not found or not pending` } };
    }
    this.engine.cancel(existing.id);
    return { success: true, orderId: existing.id, status: 'cancelled' };
  }

  /**
   * Cancel-and-replace: cancel the old order, place a new one with updated
   * params, and carry over the original submission bar and stop-limit trigger
   * latch (#164).
   */
  private modifyOrderSync(params: SimModifyOrderParams): QSTradeResult {
    const existing = this.findPendingOrder(params.orderId);
    if (!existing) {
      return { success: false, error: { code: 'NOT_FOUND', message: `Order ${params.orderId} not found or not pending` } };
    }

    const qty = params.qty ?? existing.qty;
    const limit = params.price ?? existing.limitPrice;
    const stop = params.stopPrice ?? existing.stopPrice;
    const stopLoss = params.stopLoss ?? existing.stopLoss;
    const takeProfit = params.takeProfit ?? existing.takeProfit;

    const type = this.engineOrderType({ ...existing, limitPrice: limit, stopPrice: stop });
    const merged: QSOrderRequest = {
      symbol: existing.symbol ?? this.defaultSymbol,
      side: existing.direction,
      type,
      qty,
      price: limit,
      stopPrice: stop,
      stopLoss,
      takeProfit,
    };

    // Validate the merged quantity/prices BEFORE cancelling, with the same
    // canonical rules as placement: a modify to zero/negative qty or price
    // must leave the original order intact instead of replacing it.
    const validation = validateQSOrderRequest(merged);
    if (!validation.valid) {
      const msg = `Canonical validation failed: ${validation.errors.join('; ')}`;
      this.engine.recordRejectedOrder(msg);
      return { success: false, error: { code: 'VALIDATION_ERROR', message: msg } };
    }

    // Validate the merged brackets BEFORE cancelling so a rejected modify
    // leaves the original order intact (same INVALID_STOP contract as placement).
    if (stopLoss != null || takeProfit != null) {
      const bracketError = this.validateBracketPlacement(existing.direction, type, merged);
      if (bracketError) {
        const msg = `${bracketError} (MT5 retcode 10016: Invalid stops)`;
        this.engine.emitBrokerWarning(`Bracket rejected for modifyOrder ${params.orderId} (${existing.direction} ${type} ${merged.symbol}): ${msg}`, {
          code: 'INVALID_STOP',
          side: existing.direction,
          type,
          symbol: merged.symbol,
          stopLoss: stopLoss ?? null,
          takeProfit: takeProfit ?? null,
        });
        return { success: false, error: { code: 'INVALID_STOP', message: msg } };
      }
    }

    this.engine.cancel(existing.id);

    const id = String(this.nextOrderId++);
    // Cancel-and-replace keeps the same order intent, so carry the client ID over.
    const carriedClientOrderId = this.clientOrderIds.get(existing.id);
    if (carriedClientOrderId) this.clientOrderIds.set(id, carriedClientOrderId);
    this.engine.order(
      id, existing.direction, qty, 'fixed',
      limit, stop,
      existing.comment, existing.symbol,
      stopLoss, takeProfit,
    );
    this.engine.restoreOrderState(id, existing);

    return { success: true, orderId: id, status: 'pending' };
  }

  // ── Position Management ─────────────────────────────────────────────────────────

  private closePositionSync(params: SimClosePositionParams): QSTradeResult {
    const ticket = parseInt(params.positionId, 10);
    if (isNaN(ticket)) {
      return { success: false, error: { code: 'INVALID_PARAM', message: `Invalid positionId: ${params.positionId}` } };
    }
    const trade = this.engine.getOpenTrades().find(t => t.ticket === ticket);
    if (!trade) {
      return { success: false, error: { code: 'NOT_FOUND', message: `Position ${params.positionId} not found` } };
    }
    if (params.qty != null && params.qty <= 0) {
      return { success: false, error: { code: 'INVALID_PARAM', message: `closePosition qty must be > 0 (got ${params.qty}) — omit qty to close the full position` } };
    }
    const closeQty = params.qty ?? trade.qty;
    this.engine.closeByTicket(ticket, closeQty, params.reason ?? `Close position ${params.positionId}`);
    return { success: true };
  }

  private modifyPositionSync(params: SimModifyPositionParams): QSTradeResult {
    const ticket = parseInt(params.positionId, 10);
    if (isNaN(ticket)) {
      return { success: false, error: { code: 'INVALID_PARAM', message: `Invalid positionId: ${params.positionId}` } };
    }
    const trade = this.engine.getOpenTrades().find(t => t.ticket === ticket);
    if (!trade) {
      this.engine.emitBrokerWarning(`modifyPosition: position ${params.positionId} not found`, {
        code: 'NOT_FOUND',
        positionId: params.positionId,
      });
      return { success: false, error: { code: 'NOT_FOUND', message: `Position ${params.positionId} not found` } };
    }
    const outcome = this.engine.modifyPosition(trade.ticket, {
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
    });
    if (!outcome.ok) {
      return { success: false, error: outcome.error };
    }
    return { success: true };
  }

  // ── Bulk Operations ─────────────────────────────────────────────────────────────

  private cancelAllOrders(orders: QSOrder[]): { success: boolean; cancelled: number; cancelFailed: number } {
    let cancelled = 0;
    let cancelFailed = 0;
    for (const order of orders) {
      const result = this.cancelOrderSync({ orderId: order.id });
      if (result.success) {
        cancelled++;
      } else {
        cancelFailed++;
      }
    }
    return { success: true, cancelled, cancelFailed };
  }

  private closeAllPositions(positions: QSPosition[], meta?: { reason?: string; tags?: string[] }): { success: boolean; closed: number; closeFailed: number } {
    let closed = 0;
    let closeFailed = 0;
    for (const position of positions) {
      const result = this.closePositionSync({
        positionId: position.id,
        reason: meta?.reason,
      });
      if (result.success) {
        closed++;
      } else {
        closeFailed++;
      }
    }
    return { success: true, closed, closeFailed };
  }

  // ── Introspection (canonical QS shapes) ─────────────────────────────────────────

  private getPositions(filter?: EntityFilter): QSPosition[] {
    const trades = this.engine.getOpenTrades();
    const pendingExits = this.engine.getPendingExits();
    const last = this.getQuotes().last;
    const leverage = this.engine.config.leverage;
    const now = this.currentBarTime();

    let positions = trades.map(t => {
      // Resolve TP/SL from pending bracket exits attached to this position
      // (matched by unique ticket; entryId fallback for legacy exits)
      let takeProfit: number | null = null;
      let stopLoss: number | null = null;
      for (const exit of pendingExits) {
        const attached = exit.fromTicket != null ? exit.fromTicket === t.ticket : exit.fromEntryId === t.entryId;
        if (attached) {
          if (exit.orderType === 'limit' && exit.limitPrice != null) {
            takeProfit = exit.limitPrice;
          } else if (exit.orderType === 'stop' && exit.stopPrice != null) {
            stopLoss = exit.stopPrice;
          }
        }
      }

      // Spread-adjusted exit-side mark (longs at bid, shorts at ask) — the same
      // mark the engine uses for equity, so position.openPnl and account.equity
      // are consistent.
      const markPrice = this.exitMark(t.direction, last);
      const priceDiff = t.direction === 'buy'
        ? markPrice - t.entryPrice
        : t.entryPrice - markPrice;
      const openPnl = priceDiff * t.qty;
      const notional = t.entryPrice * t.qty;

      return {
        id: String(t.ticket),
        symbol: t.symbol ?? this.defaultSymbol,
        side: t.direction,
        qty: t.qty,
        avgEntryPrice: t.entryPrice,
        markPrice,
        openPnl,
        closedPnl: t.realizedPnl ?? 0,
        marginUsed: leverage > 0 ? notional / leverage : notional,
        leverage: leverage > 0 ? leverage : null,
        liquidationPrice: null,
        stopLoss,
        takeProfit,
        deploymentId: null,
        strategyId: null,
        comment: t.comment ?? null,
        openedAt: this.engine.getBarTime(t.entryBar) ?? t.entryBar,
        updatedAt: now,
        rawBrokerPayload: null,
      };
    });

    // Apply filter if provided
    if (filter) {
      positions = positions.filter(p => {
        if (filter.tag && !(p.comment ?? '').startsWith(filter.tag)) return false;
        if (filter.symbol && p.symbol !== filter.symbol) return false;
        if (filter.side && p.side !== filter.side) return false;
        return true;
      });
    }

    return positions;
  }

  private getOrders(filter?: EntityFilter): QSOrder[] {
    let orders = this.engine.getPendingOrders().map(o => this.orderToQS(o, 'acknowledged', 0));

    // Apply filter if provided
    if (filter) {
      const TERMINAL_STATUSES = new Set(['filled', 'cancelled', 'canceled', 'rejected', 'expired']);
      orders = orders.filter(o => {
        if (filter.tag && !(o.comment ?? '').startsWith(filter.tag)) return false;
        if (filter.symbol && o.symbol !== filter.symbol) return false;
        if (filter.side && o.side !== filter.side) return false;
        if (filter.type && o.type !== filter.type) return false;
        // Exclude terminal statuses by default when filtering
        if (filter.includeTerminal !== true && TERMINAL_STATUSES.has(o.status)) return false;
        return true;
      });
    }

    return orders;
  }

  /**
   * Terminal order outcomes (filled / rejected / cancelled) in completion order,
   * in canonical QS shape. Authoritative record for lifecycle events so an order
   * that left the working book between polls is reported by what actually
   * happened, not inferred from its disappearance.
   */
  getOrderOutcomes(): QSOrder[] {
    return this.engine.getOrderOutcomes().map(({ order, outcome }) => {
      if (outcome === 'filled') return this.orderToQS(order, 'filled', order.qty);
      if (outcome === 'rejected') return this.orderToQS(order, 'rejected_by_broker', 0);
      return this.orderToQS(order, 'cancelled', 0);
    });
  }

  private orderToQS(order: Order, status: QSOrder['status'], filledQty: number): QSOrder {
    const now = this.currentBarTime();
    return {
      id: order.id,
      clientOrderId: this.clientOrderIds.get(order.id) ?? '',
      brokerOrderId: order.id,
      symbol: order.symbol ?? this.defaultSymbol,
      side: order.direction,
      type: this.engineOrderType(order),
      status,
      qty: order.qty,
      filledQty,
      remainingQty: Math.max(0, order.qty - filledQty),
      avgFillPrice: null,
      price: order.limitPrice ?? null,
      stopPrice: order.stopPrice ?? null,
      timeInForce: 'GTC',
      deploymentId: null,
      strategyId: null,
      runId: null,
      comment: order.comment ?? null,
      tags: {},
      createdAt: this.engine.getBarTime(order.barIndex) ?? now,
      updatedAt: now,
      expiresAt: null,
      rawBrokerPayload: null,
      brokerErrors: [],
    };
  }

  private getFills(): QSFill[] {
    const eventCount = this.engine.getEventCount();
    // Self-heal: engine.reset()/reconfigure() truncates the event log, so a
    // cursor beyond the log length means the cache is stale — rebuild.
    if (this.fillsEventCursor > eventCount) {
      this.fillsCache = [];
      this.fillsEventCursor = 0;
      this.fillIds.clear();
    }
    const newEvents = this.engine.getEventsSince(this.fillsEventCursor);
    for (const e of newEvents) {
      if (e.kind !== 'entry_filled' && e.kind !== 'exit_filled') continue;
      // entry_filled reports the open side; exit_filled reports the position's
      // direction, but a closing fill executes on the opposite side.
      const side = e.kind === 'exit_filled'
        ? (e.direction === 'buy' ? 'sell' : 'buy')
        : e.direction;
      // Deterministic ID — the EventDispatcher diffs fills by this key, so
      // each fill is announced exactly once as the engine event log grows.
      // An entry and its exit can complete on the same bar with the same trade
      // id, so a collision gets a numbered suffix instead of repeating the key.
      const baseId = `trade-${e.barIndex}-${e.tradeId}`;
      let id = baseId;
      let suffix = 2;
      while (this.fillIds.has(id)) id = `${baseId}-${suffix++}`;
      this.fillIds.add(id);
      this.fillsCache.push({
        id,
        brokerFillId: String(e.tradeId),
        orderId: '',
        brokerOrderId: null,
        positionId: null,
        symbol: this.defaultSymbol,
        side,
        qty: e.qty,
        price: e.price,
        fee: e.commission ?? 0,
        feeCurrency: (e.commission ?? 0) !== 0 ? (this.engine.config.currency ?? null) : null,
        liquidityRole: 'unknown',
        timestamp: e.time,
        deploymentId: null,
        strategyId: null,
        comment: null,
        entryType: e.kind === 'entry_filled' ? 'IN' : 'OUT',
        pnl: e.pnl,
        rawBrokerPayload: null,
      });
    }
    this.fillsEventCursor = eventCount;
    return this.fillsCache;
  }

  private getAccount(): QSAccountView {
    const bar = this.formingBar ?? this.engine.getLastBar();
    const cashOnly = this.engine.strategy.margin.model === 'none';
    const leverage = this.engine.config.leverage;
    const initialCapital = this.engine.getInitialCapital();
    const realizedPnl = this.engine.getNetProfit();
    const balance = initialCapital + realizedPnl;

    // Used margin: sum of (position notional / leverage). A cash-only account
    // posts no margin — holdings are paid for in full out of cash.
    let usedMargin = 0;
    if (!cashOnly) {
      for (const t of this.engine.getOpenTrades()) {
        const notional = t.entryPrice * t.qty;
        usedMargin += leverage > 0 ? notional / leverage : notional;
      }
    }

    // Equity via the engine's spread-adjusted mark-to-market (getEquity =
    // cash + floating PnL marked at the exit-side price).
    const equity = bar ? this.engine.getEquity(bar) : balance;
    const openPnl = equity - balance;
    // Cash-only: only free cash is spendable — holdings must be sold first.
    const cash = cashOnly ? this.engine.getCash() : balance;
    const freeMargin = Math.max(0, cashOnly ? cash : equity - usedMargin);

    return {
      id: this.accountId,
      name: `Sim Account (${this.accountId})`,
      currency: this.engine.config.currency,
      balance,
      equity,
      cash,
      buyingPower: freeMargin,
      marginUsed: usedMargin,
      marginAvailable: freeMargin,
      openPnl,
      closedPnl: realizedPnl,
      leverage: cashOnly ? 1 : leverage,
      positions: this.engine.getOpenTrades().length,
      marginLevel: usedMargin > 0 ? equity / usedMargin : 0,
    };
  }

  private getSymbolInfo(symbol: string): QSSymbolInfoView {
    const sym = symbol || this.defaultSymbol;
    const defaults = getSymbolDefaults(sym);
    const resolved = resolveSymbol(sym);
    const leverage = this.engine.config.leverage;
    const spread = this.engine.config.spread ?? 0;
    const q = this.getQuotes();

    return {
      symbol: resolved.symbol,
      description: resolved.symbol,
      minTick: defaults.point,
      lotSize: defaults.contractSize,
      minLot: defaults.minLot,
      maxLot: defaults.maxLot,
      minNotional: defaults.minNotional,
      lotStep: defaults.lotStep,
      contractSize: defaults.contractSize,
      marginRate: leverage > 0 ? 1 / leverage : 1,
      currency: defaults.currencyProfit ?? defaults.currencyMargin ?? 'USD',
      digits: defaults.digits,
      point: defaults.point,
      // Spread in points, consistent with the sim quote model (config.spread)
      spread: defaults.point > 0 ? spread / defaults.point : 0,
      bid: q.bid,
      ask: q.ask,
      last: q.last,
      assetClass: resolved.identity.assetClass,
      isCfd: resolved.identity.isCfd,
    };
  }

  // ── Capabilities ────────────────────────────────────────────────────────────────

  getCapabilities(): BrokerCapabilities {
    const strategy = this.engine.strategy;
    const positionModel = strategy.position.model;
    const marginModel = strategy.margin.model;

    const capabilities: BrokerCapabilities = {
      // Order types
      marketOrders: true,
      limitOrders: true,
      stopOrders: true,
      stopLimitOrders: true,
      bracketOrders: true,

      // Order features
      attachedStopLoss: true,
      attachedTakeProfit: true,
      reduceOnly: false,
      postOnly: false,
      clientOrderIds: true,
      orderModification: true,
      partialFills: false,

      // Quantity models
      fractionalQty: true,

      // Direction
      shorting: true,

      // Leverage & margin — derived from strategy's margin model
      leverage: marginModel !== 'none',
      isolatedMargin: positionModel === 'isolated',
      crossMargin: positionModel === 'cross',

      // Position modes — derived from strategy's position model
      hedging: positionModel === 'hedging' || positionModel === 'isolated' || positionModel === 'cross',
      netting: positionModel === 'netting',

      // Data & streaming
      historicalFills: true,
      liveAccountStream: false,
      pollingOnly: true,

      // Account types
      paperMode: true,
    };
    // Profile-pinned venue facts (PresetCapabilities excludes derived keys).
    return { ...capabilities, ...strategy.capabilities };
  }

  // ── Forming Candle ──────────────────────────────────────────────────────────────

  private getFormingCandle(): Candle | null {
    return this.formingBar;
  }

  // ── Quote Model ─────────────────────────────────────────────────────────────────
  // Single sim quote model: last = forming-bar close when a forming bar is active
  // (else last confirmed close); bid/ask derived from config.spread/candlePrice
  // ('mid' → last ∓ spread/2; 'bid' → candle is bid, ask = bid + spread).

  private getQuotes(): { bid: number; ask: number; last: number } {
    const last = this.formingBar?.close ?? this.engine.getLastBar()?.close ?? 0;
    if (last <= 0) return { bid: 0, ask: 0, last: 0 }; // No price yet — no quotes
    const s = this.engine.config.spread ?? 0;
    if (this.engine.config.candlePrice === 'bid') {
      return { bid: last, ask: last + s, last };
    }
    return { bid: last - s / 2, ask: last + s / 2, last };
  }

  /**
   * Exit-side execution price for a position: longs close at bid, shorts at ask.
   * Mirrors AbstractTradeEngine.exitMarkPrice (which is protected) so position
   * openPnl uses the same spread-adjusted mark as engine equity.
   */
  private exitMark(direction: Direction, price: number): number {
    const s = this.engine.config.spread ?? 0;
    if (s <= 0) return price;
    if (direction === 'buy') {
      return this.engine.config.candlePrice === 'bid' ? price : price - s / 2;
    }
    return this.engine.config.candlePrice === 'bid' ? price + s : price + s / 2;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────────

  private findPendingOrder(orderId: string): Order | undefined {
    return this.engine.getPendingOrders().find(o => o.id === orderId);
  }

  /** Infer canonical order type from engine order price fields. */
  private engineOrderType(order: Order): 'market' | 'limit' | 'stop' | 'stop_limit' {
    if (order.limitPrice != null && order.stopPrice != null) return 'stop_limit';
    if (order.limitPrice != null) return 'limit';
    if (order.stopPrice != null) return 'stop';
    return 'market';
  }

  /** Current bar timestamp (forming bar, else last confirmed bar). */
  private currentBarTime(): number {
    return this.formingBar?.time ?? this.engine.getLastBar()?.time ?? 0;
  }
}
