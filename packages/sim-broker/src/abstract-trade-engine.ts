// ── AbstractTradeEngine — Shared base for SimEngine and LiveEngine ────────────────
// Contains ~25 identical getter/introspection methods and shared order management
// logic. Subclasses implement mode-specific order submission, bar processing,
// external state injection, and risk management.

import type { Candle } from '@quantscript/data';
import { LogLevel, type LogTag } from '@quantscript/data';
import type {
  Direction, Order, ExitOrder, Trade,
  StrategyConfig, TradeEvent,
} from './types.ts';
import { MONEY_EPSILON } from './types.ts';
import type { ExecutionStrategy } from './strategies/types.ts';

export abstract class AbstractTradeEngine {
  abstract config: StrategyConfig;
  abstract readonly strategy: ExecutionStrategy;

  // ── Subclass-accessible state (protected) ──────────────────────────────────────

  protected abstract cash: number;
  protected abstract openTrades: Trade[];
  protected abstract closedTrades: Trade[];
  protected abstract pendingOrders: Order[];
  protected abstract pendingExits: ExitOrder[];
  protected abstract tradeEvents: TradeEvent[];
  protected abstract barTimeMap: Map<number, number>;
  protected abstract currentBarIndex: number;
  protected abstract lastBar: Candle | null;
  protected abstract nextSeqId: number;
  protected abstract logFn: ((message: string, level: LogLevel, tag?: LogTag) => void) | null;

  // ── Closed-trade accumulators ─────────────────────────────────────────────────
  // Running totals kept in sync with closedTrades so the getters below are O(1).
  // They are read every bar (strategy.* properties, equity snapshots), so
  // rescanning closedTrades each call made backtests O(bars × closedTrades).
  // Note: winTradeCount and lossTradeCount mirror the historical filter
  // semantics (pnl > 0 / pnl <= 0), so a pnl === 0 trade increments BOTH
  // lossTradeCount and evenTradeCount.
  // Subclasses must call updateClosedTradeStats() on each close and
  // recomputeClosedTradeStats() after bulk replacement (reset/importState).
  protected netProfitSum = 0;
  protected winTradeCount = 0;
  protected lossTradeCount = 0;
  protected evenTradeCount = 0;

  /** Fold one freshly closed trade into the accumulators (call at close time). */
  protected updateClosedTradeStats(trade: Trade): void {
    this.netProfitSum += trade.pnl ?? 0;
    // Classify with the shared money tolerance so a trade whose net P&L is
    // float dust around zero stays even: win = pnl > EPS, loss = pnl <= EPS,
    // even = |pnl| <= EPS. A non-numeric pnl counts in no bucket.
    const p = trade.pnl;
    if (typeof p === 'number' && p > MONEY_EPSILON) this.winTradeCount++;
    if (typeof p === 'number' && p <= MONEY_EPSILON) this.lossTradeCount++;
    if (typeof p === 'number' && Math.abs(p) <= MONEY_EPSILON) this.evenTradeCount++;
  }

  /** Rebuild accumulators from closedTrades (after reset/importState). */
  protected recomputeClosedTradeStats(): void {
    this.netProfitSum = 0;
    this.winTradeCount = 0;
    this.lossTradeCount = 0;
    this.evenTradeCount = 0;
    for (const t of this.closedTrades) {
      this.updateClosedTradeStats(t);
    }
  }

  // ── Account & Position Getters ──────────────────────────────────────────────────

  getPositionSize(): number {
    let size = 0;
    for (const t of this.openTrades) {
      size += t.direction === 'buy' ? t.qty : -t.qty;
    }
    return size;
  }

  getEquity(bar: Candle): number {
    // equity = cash + positionValue (NOT cash + openPnl).
    // The engine's cash already reflects position costs (debits for buys,
    // credits for sells), so adding openPnl would double-count entry proceeds
    // for shorts and double-debit entry cost for longs.
    // Long:  positionValue = +mark·qty  (asset you hold)
    // Short: positionValue = −mark·qty  (liability you owe)
    let positionValue = 0;
    for (const t of this.openTrades) {
      const qty = t.qty ?? 0;
      const markPrice = this.exitMarkPrice(t.direction, bar.close);
      positionValue += t.direction === 'buy' ? markPrice * qty : -markPrice * qty;
    }
    const eq = (this.cash ?? 0) + positionValue;
    return Number.isFinite(eq) ? eq : 0;
  }

  getCash(): number { return this.cash ?? 0; }

  /**
   * Exit-side execution price for a position: longs close at bid, shorts at ask.
   * Derived from config.spread/candlePrice ('mid' → ±spread/2, 'bid' → candle is
   * bid so only shorts pay the full spread). spread = 0 → price unchanged.
   */
  protected exitMarkPrice(direction: Direction, price: number): number {
    const s = this.config.spread ?? 0;
    if (s <= 0) return price;
    if (direction === 'buy') {
      // Close long at bid
      return this.config.candlePrice === 'bid' ? price : price - s / 2;
    }
    // Close short at ask
    return this.config.candlePrice === 'bid' ? price + s : price + s / 2;
  }

  getOpenProfit(bar: Candle): number {
    let profit = 0;
    for (const t of this.openTrades) {
      const entryPrice = t.entryPrice ?? 0;
      const markPrice = this.exitMarkPrice(t.direction, bar.close);
      const priceDiff = t.direction === 'buy'
        ? markPrice - entryPrice
        : entryPrice - markPrice;
      profit += priceDiff * (t.qty ?? 0);
    }
    return Number.isFinite(profit) ? profit : 0;
  }

  getNetProfit(): number {
    return Number.isFinite(this.netProfitSum) ? this.netProfitSum : 0;
  }

  getPositionAvgPrice(): number {
    if (this.openTrades.length === 0) return 0;
    let totalQty = 0;
    let totalCost = 0;
    for (const t of this.openTrades) {
      totalQty += (t.qty ?? 0);
      totalCost += (t.entryPrice ?? 0) * (t.qty ?? 0);
    }
    const avg = totalQty > 0 ? totalCost / totalQty : 0;
    return Number.isFinite(avg) ? avg : 0;
  }

  getPositionSide(): string {
    const size = this.getPositionSize();
    if (size > 0) return 'buy';
    if (size < 0) return 'sell';
    return 'flat';
  }

  getInitialCapital(): number { return this.config.initialCapital; }

  getLastBar(): Candle | null { return this.lastBar; }

  getBarTime(barIndex: number): number | undefined {
    return this.barTimeMap.get(barIndex);
  }

  // ── Open Trade Introspection ────────────────────────────────────────────────────

  getOpenTradeCount(): number { return this.openTrades.length; }

  getOpenTrades(): Trade[] { return [...this.openTrades]; }

  getOpenTradeProfit(index: number, bar?: Candle): number | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    const trade = this.openTrades[index];
    if (!bar) return 0;
    const diff = trade.direction === 'buy'
      ? bar.close - trade.entryPrice
      : trade.entryPrice - bar.close;
    return diff * trade.qty;
  }

  getOpenTradeEntryPrice(index: number): number | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.openTrades[index].entryPrice;
  }

  getOpenTradeEntryBar(index: number): number | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.openTrades[index].entryBar;
  }

  getOpenTradeEntryTime(index: number): number | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.barTimeMap.get(this.openTrades[index].entryBar);
  }

  getOpenTradeSize(index: number): number | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.openTrades[index].qty;
  }

  getOpenTradeId(index: number): string | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.openTrades[index].entryId;
  }

  getOpenTradeComment(index: number): string | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.openTrades[index].comment;
  }

  getOpenTradeDirection(index: number): Direction | undefined {
    if (index < 0 || index >= this.openTrades.length) return undefined;
    return this.openTrades[index].direction;
  }

  // ── Closed Trade Introspection ──────────────────────────────────────────────────

  getClosedTradeCount(): number { return this.closedTrades.length; }

  getClosedTradeProfit(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].pnl;
  }

  getClosedTradeEntryPrice(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].entryPrice;
  }

  getClosedTradeExitPrice(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].exitPrice;
  }

  getClosedTradeEntryBar(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].entryBar;
  }

  getClosedTradeExitBar(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].exitBar;
  }

  getClosedTradeEntryTime(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.barTimeMap.get(this.closedTrades[index].entryBar);
  }

  getClosedTradeExitTime(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    const exitBar = this.closedTrades[index].exitBar;
    return exitBar != null ? this.barTimeMap.get(exitBar) : undefined;
  }

  getClosedTradeSize(index: number): number | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].closeQty ?? this.closedTrades[index].qty;
  }

  getClosedTradeComment(index: number): string | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].comment;
  }

  getClosedTradeDirection(index: number): Direction | undefined {
    if (index < 0 || index >= this.closedTrades.length) return undefined;
    return this.closedTrades[index].direction;
  }

  getWinTradeCount(): number {
    return this.winTradeCount;
  }

  getLossTradeCount(): number {
    return this.lossTradeCount;
  }

  getEvenTradeCount(): number {
    return this.evenTradeCount;
  }

  // ── Orders & Events ─────────────────────────────────────────────────────────────

  getPendingOrders(): Order[] { return [...this.pendingOrders]; }

  getPendingExits(): ExitOrder[] { return [...this.pendingExits]; }

  getEvents(): TradeEvent[] { return [...this.tradeEvents]; }

  getEventsSince(offset: number): TradeEvent[] { return this.tradeEvents.slice(offset); }

  getEventCount(): number { return this.tradeEvents.length; }

  // ── Shared Helpers (protected, for subclass use) ────────────────────────────────

  protected isDirectionAllowed(_direction: Direction): boolean {
    // Direction restriction removed — all directions allowed
    return true;
  }

  protected emitEvent(kind: TradeEvent['kind'], barIndex: number, tradeId: string, direction: Direction, price: number, qty: number, message: string, pnl?: number): void {
    this.tradeEvents.push({ kind, barIndex, time: this.lastBar?.time ?? 0, tradeId, direction, price, qty, pnl, message });
  }

  protected log(message: string): void {
    if (this.logFn) this.logFn(message, LogLevel.INFO, 'trade');
  }

  /** Clear all pending orders and exit orders unconditionally. */
  clearAllPending(): void {
    this.pendingOrders = [];
    this.pendingExits = [];
  }

  /** Override the engine's cash balance with an external value. */
  setExternalCash(cash: number): void {
    this.cash = cash ?? 0;
  }

  /**
   * Sync open trades with externally-reported positions.
   * Removes trades no longer present; adds/updates trades from the external source.
   */
  syncExternalPositions(positions: Array<{
    entryId: string;
    direction: Direction;
    entryPrice: number;
    qty: number;
    openedAt: number;
    symbol?: string;
  }>): void {
    const brokerIds = new Set(positions.map(p => p.entryId));

    // Remove engine trades that are no longer on the broker
    this.openTrades = this.openTrades.filter(t => brokerIds.has(t.entryId));

    // Add or update trades from the broker
    for (const pos of positions) {
      const existing = this.openTrades.find(t => t.entryId === pos.entryId);
      if (existing) {
        existing.qty = pos.qty;
        existing.entryPrice = pos.entryPrice;
      } else {
        const ticket = this.nextSeqId++;
        const trade: Trade = {
          ticket,
          entryId: pos.entryId,
          symbol: pos.symbol,
          direction: pos.direction,
          entryPrice: pos.entryPrice,
          qty: pos.qty,
          entryBar: this.currentBarIndex,
          pnl: 0,
          grossPnl: 0,
          commission: 0,
          status: 'open',
          seqId: ticket,
        };
        this.openTrades.push(trade);
      }
    }
  }
}
