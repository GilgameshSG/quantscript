// ── Fill Strategy Implementations ─────────────────────────────────────────────────
// Defines how orders match against market data:
// - BarTouchFill: fill if price touches level within bar OHLC (current behavior)
// - BarCloseFill: fill only at next bar's open
// - MarkPriceFill: fill at mark price (for crypto futures)
// - OrderBookFill: placeholder for L2 depth matching (future)

import { getSymbolDefaults, type Candle } from '@quantscript/data';
import type { Order, ExitOrder, Trade, StrategyConfig } from '../types.ts';
import type { FillStrategy, FillResult, ExitResult } from './types.ts';

// Spread shifting adds prices as floats, so an exact level can land a few ULPs
// away (1.06722 + 0.00008 = 1.0673000000000001). Tolerance is far below the
// smallest point size (0.00001), so one-point misses still do not trigger.
const PRICE_TOUCH_EPSILON = 1e-9;

// ── Exit/Trade Lookup Helpers ─────────────────────────────────────────────────────
// Bracket exits are attached to a position by its unique ticket. entryId is
// user-supplied and NOT unique (multiple positions may share one id), so it
// is only a fallback for legacy exits that carry no ticket.

interface TradeMaps {
  byTicket: Map<number, Trade>;
  byEntryId: Map<string, Trade>;
}

/** Build per-bar open-trade lookup maps — O(1) per exit instead of O(trades). */
function buildTradeMaps(trades: Trade[]): TradeMaps {
  const byTicket = new Map<number, Trade>();
  const byEntryId = new Map<string, Trade>();
  for (const t of trades) {
    if (t.status === 'open') {
      byTicket.set(t.ticket, t);
      byEntryId.set(t.entryId, t);
    }
  }
  return { byTicket, byEntryId };
}

/** Resolve an exit's parent position: unique ticket first, entryId fallback. */
function resolveParentTrade(exit: ExitOrder, maps: TradeMaps): Trade | undefined {
  if (exit.fromTicket != null) return maps.byTicket.get(exit.fromTicket);
  return maps.byEntryId.get(exit.fromEntryId);
}

// ── Bar Touch Fill ────────────────────────────────────────────────────────────────

/**
 * Bar touch fill model: fill if price touches level within bar OHLC.
 * This is the current SimEngine behavior (Pine Script-like).
 * 
 * Market orders: fill at bar open with slippage
 * Limit orders: fill if bar low/high touches limit price
 * Stop orders: fill if bar high/low touches stop price
 *
 * Spread model: when config.spread > 0 the candle series is treated as bid or
 * mid (config.candlePrice) and each order/exit is evaluated against a shifted
 * "execution bar": buys trigger and fill on the ask series, sells on the bid
 * series. Exits execute on the opposite side of the position.
 */
export class BarTouchFill implements FillStrategy {
  readonly model = 'bar-touch' as const;

  processBar(
    bar: Candle,
    pendingOrders: Order[],
    config: StrategyConfig,
  ): FillResult[] {
    const results: FillResult[] = [];

    for (const order of pendingOrders) {
      if (order.status !== 'pending') continue;

      const fillPrice = this.tryFillOrder(order, bar, config);
      if (fillPrice != null) {
        results.push({
          order,
          fillPrice,
          fillQty: 0, // Qty resolved by engine based on qtyType
          partial: false,
        });
      }
    }

    return results;
  }

  processExits(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    config: StrategyConfig,
    _prevBar?: Candle,
  ): ExitResult[] {
    if (exits.length === 0 || trades.length === 0) return [];

    // Build trade lookup maps once per bar — O(1) per exit instead of O(trades)
    const maps = buildTradeMaps(trades);

    // Cache execution bars (only 2 possible sides: bid and ask)
    const hasSpread = (config.spread ?? 0) > 0;
    const bidBar = hasSpread ? this.execBar(bar, 'bid', config) : bar;
    const askBar = hasSpread ? this.execBar(bar, 'ask', config) : bar;

    // ── Phase 1: Evaluate triggers for every exit ──────────────────────────────
    // Collect per-trade trigger candidates so that cross-exit conflicts (e.g.
    // bracket SL and bracket TP for the same trade) can be resolved using the
    // bar-direction heuristic instead of depending on array order.
    type TriggerInfo = {
      exit: ExitOrder;
      trade: Trade;
      stopTrigger: { type: 'stop' | 'loss' | 'trailing'; price: number } | null;
      limitTrigger: { type: 'limit' | 'profit'; price: number } | null;
    };

    // Group triggers by the unique position ticket so each position resolves
    // its own SL-vs-TP conflicts independently — positions sharing an entryId
    // must never be merged.
    const tradeTriggers = new Map<number, TriggerInfo[]>();

    for (const exit of exits) {
      if (exit.status !== 'pending') continue;

      const trade = resolveParentTrade(exit, maps);
      if (!trade) continue;

      // Exits execute on the opposite side: longs close at bid, shorts at ask.
      const xbar = trade.direction === 'buy' ? bidBar : askBar;
      const isBuy = trade.direction === 'buy';

      // Check stop-like triggers first (stop, loss, trailing)
      let stopTrigger: TriggerInfo['stopTrigger'] = null;

      if (exit.stopPrice != null) {
        if (isBuy && xbar.low <= exit.stopPrice + PRICE_TOUCH_EPSILON) {
          stopTrigger = { type: 'stop', price: Math.min(exit.stopPrice, xbar.open) };
        } else if (!isBuy && xbar.high >= exit.stopPrice - PRICE_TOUCH_EPSILON) {
          stopTrigger = { type: 'stop', price: Math.max(exit.stopPrice, xbar.open) };
        }
      }

      if (!stopTrigger && exit.stopLoss != null && exit.stopLoss > 0) {
        const stopPrice = isBuy
          ? trade.entryPrice - exit.stopLoss
          : trade.entryPrice + exit.stopLoss;
        if (isBuy && xbar.low <= stopPrice + PRICE_TOUCH_EPSILON) {
          stopTrigger = { type: 'loss', price: stopPrice };
        } else if (!isBuy && xbar.high >= stopPrice - PRICE_TOUCH_EPSILON) {
          stopTrigger = { type: 'loss', price: stopPrice };
        }
      }

      if (!stopTrigger && exit.trailingStopPrice != null) {
        if (isBuy && xbar.low <= exit.trailingStopPrice + PRICE_TOUCH_EPSILON) {
          stopTrigger = { type: 'trailing', price: exit.trailingStopPrice };
        } else if (!isBuy && xbar.high >= exit.trailingStopPrice - PRICE_TOUCH_EPSILON) {
          stopTrigger = { type: 'trailing', price: exit.trailingStopPrice };
        }
      }

      // Check limit-like triggers
      let limitTrigger: TriggerInfo['limitTrigger'] = null;

      if (exit.limitPrice != null) {
        if (isBuy && xbar.high >= exit.limitPrice - PRICE_TOUCH_EPSILON) {
          limitTrigger = { type: 'limit', price: Math.max(exit.limitPrice, xbar.open) };
        } else if (!isBuy && xbar.low <= exit.limitPrice + PRICE_TOUCH_EPSILON) {
          limitTrigger = { type: 'limit', price: Math.min(exit.limitPrice, xbar.open) };
        }
      }

      if (!limitTrigger && exit.profitTarget != null && exit.profitTarget > 0) {
        const targetPrice = isBuy
          ? trade.entryPrice + exit.profitTarget
          : trade.entryPrice - exit.profitTarget;
        if (isBuy && xbar.high >= targetPrice - PRICE_TOUCH_EPSILON) {
          limitTrigger = { type: 'profit', price: targetPrice };
        } else if (!isBuy && xbar.low <= targetPrice + PRICE_TOUCH_EPSILON) {
          limitTrigger = { type: 'profit', price: targetPrice };
        }
      }

      if (stopTrigger || limitTrigger) {
        const key = trade.ticket;
        if (!tradeTriggers.has(key)) tradeTriggers.set(key, []);
        tradeTriggers.get(key)!.push({ exit, trade, stopTrigger, limitTrigger });
      }
    }

    // ── Phase 2: Resolve conflicts across exits for the same trade ─────────────
    // When bracket SL and bracket TP (separate ExitOrders) both trigger on the
    // same bar, apply the bar-direction heuristic to pick the winner — matching
    // the intra-exit conflict resolution that already exists for single exits
    // with both stop and limit levels. The heuristic is deterministic: a bar
    // closing in the trade's favor favors the TP, otherwise the SL; on a doji
    // (close == open) close >= open is true, so buys resolve to TP and sells
    // to SL. The losing leg is cancelled (OCO).
    const results: ExitResult[] = [];

    for (const triggers of tradeTriggers.values()) {
      // Merge all stop and limit triggers across exits for this trade
      let bestStop: TriggerInfo | null = null;
      let bestLimit: TriggerInfo | null = null;

      for (const t of triggers) {
        if (t.stopTrigger) {
          if (!bestStop || (t.trade.direction === 'buy'
            ? t.stopTrigger.price > bestStop.stopTrigger!.price   // higher SL = tighter
            : t.stopTrigger.price < bestStop.stopTrigger!.price)) { // lower SL = tighter
            bestStop = t;
          }
        }
        if (t.limitTrigger) {
          if (!bestLimit || (t.trade.direction === 'buy'
            ? t.limitTrigger.price < bestLimit.limitTrigger!.price  // lower TP = conservative
            : t.limitTrigger.price > bestLimit.limitTrigger!.price)) { // higher TP = conservative
            bestLimit = t;
          }
        }
      }

      // Cross-exit conflict resolution: both SL and TP triggered for same trade
      if (bestStop && bestLimit) {
        if (bestStop === bestLimit) {
          // Same exit has both stop and limit triggers — resolve within the exit
          // using the bar-direction heuristic (same logic as the old single-exit path)
          const xbar = bestStop.trade.direction === 'buy' ? bidBar : askBar;
          const isBuy = bestStop.trade.direction === 'buy';
          const barFavorsTrade = (xbar.close >= xbar.open) === isBuy;
          const winner = barFavorsTrade ? bestLimit.limitTrigger! : bestStop.stopTrigger!;
          results.push(this.makeResult(bestStop.exit, bestStop.trade, winner));
        } else {
          // Different exits: bar-direction heuristic picks the winner
          const xbar = bestStop.trade.direction === 'buy' ? bidBar : askBar;
          const isBuy = bestStop.trade.direction === 'buy';
          const barFavorsTrade = (xbar.close >= xbar.open) === isBuy;

          if (barFavorsTrade) {
            // Bar favors trade direction → TP wins, cancel SL exit
            bestStop.exit.status = 'cancelled';
            results.push(this.makeResult(bestLimit.exit, bestLimit.trade, bestLimit.limitTrigger!));
          } else {
            // Bar opposes trade direction → SL wins, cancel TP exit
            bestLimit.exit.status = 'cancelled';
            results.push(this.makeResult(bestStop.exit, bestStop.trade, bestStop.stopTrigger!));
          }
        }
      } else if (bestStop) {
        results.push(this.makeResult(bestStop.exit, bestStop.trade, bestStop.stopTrigger!));
      } else if (bestLimit) {
        results.push(this.makeResult(bestLimit.exit, bestLimit.trade, bestLimit.limitTrigger!));
      }

      // Cancel any non-winning exits for this trade (shouldn't normally occur,
      // but guards against edge cases with >2 exits per trade)
      for (const t of triggers) {
        if (t !== bestStop && t !== bestLimit && t.exit.status === 'pending') {
          t.exit.status = 'cancelled';
        }
      }
    }

    return results;
  }

  /** Helper: build an ExitResult from a trigger. */
  private makeResult(
    exit: ExitOrder,
    trade: Trade,
    trigger: { type: string; price: number },
  ): ExitResult {
    return {
      exit,
      trade,
      triggerType: trigger.type as ExitResult['triggerType'],
      triggerPrice: trigger.price,
      fillPrice: trigger.price,
      fillQty: 0,
    };
  }

  updateTrailingStops(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    config: StrategyConfig,
  ): void {
    if (exits.length === 0 || trades.length === 0) return;

    // Build trade lookup maps once — O(1) per exit instead of O(trades)
    const maps = buildTradeMaps(trades);

    // Cache execution bars (only 2 possible sides: bid and ask)
    const hasSpread = (config.spread ?? 0) > 0;
    const bidBar = hasSpread ? this.execBar(bar, 'bid', config) : bar;
    const askBar = hasSpread ? this.execBar(bar, 'ask', config) : bar;

    for (const exit of exits) {
      if (exit.trailPoints == null && exit.trailOffset == null) continue;
      const trade = resolveParentTrade(exit, maps);
      if (!trade) continue;
      // Trail from the exit-side series: longs exit at bid, shorts at ask.
      const xbar = trade.direction === 'buy' ? bidBar : askBar;
      const trailAmount = (exit.trailPoints ?? exit.trailOffset ?? 0) * getSymbolDefaults(trade.symbol ?? '').point;
      if (trade.direction === 'buy') {
        const newStop = xbar.high - trailAmount;
        if (exit.trailingStopPrice == null || newStop > exit.trailingStopPrice) {
          exit.trailingStopPrice = newStop;
        }
      } else {
        const newStop = xbar.low + trailAmount;
        if (exit.trailingStopPrice == null || newStop < exit.trailingStopPrice) {
          exit.trailingStopPrice = newStop;
        }
      }
    }
  }

  // ── Private helpers ─────────────────────────────────────────────────────────────

  /**
   * Shift the candle to the execution side implied by the spread config.
   * Candles are 'mid' (ask = candle + s/2, bid = candle − s/2) or 'bid'
   * (MT5 convention: ask = candle + s, bid = candle). spread = 0 returns
   * the bar untouched so default behavior is unchanged.
   */
  private execBar(bar: Candle, side: 'ask' | 'bid', config: StrategyConfig): Candle {
    const s = config.spread ?? 0;
    if (s <= 0) return bar;
    const off = side === 'ask'
      ? (config.candlePrice === 'bid' ? s : s / 2)
      : (config.candlePrice === 'bid' ? 0 : -s / 2);
    if (off === 0) return bar;
    return { ...bar, open: bar.open + off, high: bar.high + off, low: bar.low + off, close: bar.close + off };
  }

  private tryFillOrder(order: Order, bar: Candle, config: StrategyConfig): number | null {
    // Buys execute against the ask series, sells against the bid series.
    const xbar = this.execBar(bar, order.direction === 'buy' ? 'ask' : 'bid', config);
    switch (order.orderType) {
      case 'market':
        return this.resolveMarketFillPrice(order, xbar, config);
      case 'limit': {
        if (order.limitPrice == null) return null;
        if (order.direction === 'buy') {
          if (xbar.low <= order.limitPrice + PRICE_TOUCH_EPSILON) return Math.min(xbar.open, order.limitPrice);
        } else {
          if (xbar.high >= order.limitPrice - PRICE_TOUCH_EPSILON) return Math.max(xbar.open, order.limitPrice);
        }
        return null;
      }
      case 'stop': {
        if (order.stopPrice == null) return null;
        if (order.direction === 'buy') {
          if (xbar.high >= order.stopPrice - PRICE_TOUCH_EPSILON) return Math.max(xbar.open, order.stopPrice);
        } else {
          if (xbar.low <= order.stopPrice + PRICE_TOUCH_EPSILON) return Math.min(xbar.open, order.stopPrice);
        }
        return null;
      }
      case 'stop_limit': {
        if (order.limitPrice == null || order.stopPrice == null) return null;
        const stop = order.stopPrice;
        const limit = order.limitPrice;
        const isBuy = order.direction === 'buy';
        if (order.triggered !== true) {
          const touched = isBuy
            ? xbar.high >= stop - PRICE_TOUCH_EPSILON
            : xbar.low <= stop + PRICE_TOUCH_EPSILON;
          if (!touched) return null;
          order.triggered = true;
          order.triggeredTime = bar.time;
          // Trigger bar: fill only if the limit is marketable at the trigger price;
          // never better than the stop (a buy cannot fill below the stop it just hit).
          const triggerFill = isBuy ? Math.max(xbar.open, stop) : Math.min(xbar.open, stop);
          const marketable = isBuy
            ? triggerFill <= limit + PRICE_TOUCH_EPSILON
            : triggerFill >= limit - PRICE_TOUCH_EPSILON;
          return marketable ? triggerFill : null;
        }
        // Already triggered: rests and fills as a plain limit.
        if (isBuy) {
          if (xbar.low <= limit + PRICE_TOUCH_EPSILON) return Math.min(xbar.open, limit);
        } else {
          if (xbar.high >= limit - PRICE_TOUCH_EPSILON) return Math.max(xbar.open, limit);
        }
        return null;
      }
    }
  }

  private resolveMarketFillPrice(order: Order, bar: Candle, config: StrategyConfig): number {
    const slip = config.slippage * getSymbolDefaults(order.symbol ?? '').point;
    let price = bar.open;
    price += order.direction === 'buy' ? slip : -slip;
    return Math.max(bar.low, Math.min(bar.high, price));
  }
}

// ── Bar Close Fill ────────────────────────────────────────────────────────────────

/**
 * Bar close fill model: fill only at next bar's open.
 * Orders submitted on bar N are filled at bar N+1's open.
 */
export class BarCloseFill implements FillStrategy {
  readonly model = 'bar-close' as const;

  processBar(
    bar: Candle,
    pendingOrders: Order[],
    _config: StrategyConfig,
  ): FillResult[] {
    const results: FillResult[] = [];

    for (const order of pendingOrders) {
      if (order.status !== 'pending') continue;

      // All orders fill at bar open (next bar's open after submission)
      results.push({
        order,
        fillPrice: bar.open,
        fillQty: 0,
        partial: false,
      });
    }

    return results;
  }

  processExits(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    _config: StrategyConfig,
    prevBar?: Candle,
  ): ExitResult[] {
    const results: ExitResult[] = [];
    if (!prevBar || exits.length === 0 || trades.length === 0) return results;

    // Build trade lookup maps once per bar — O(1) per exit instead of O(trades)
    const maps = buildTradeMaps(trades);

    for (const exit of exits) {
      if (exit.status !== 'pending') continue;

      const trade = resolveParentTrade(exit, maps);
      if (!trade) continue;

      // Decide on the previous bar's close, execute at this bar's open — the
      // current bar's close is unknown at the open and must not trigger an exit
      // priced earlier in the same candle.
      const shouldExit = this.checkExitConditions(exit, trade, prevBar);
      if (shouldExit) {
        results.push({
          exit,
          trade,
          triggerType: shouldExit,
          triggerPrice: bar.open,
          fillPrice: bar.open,
          fillQty: 0,
        });
      }
    }

    return results;
  }

  private checkExitConditions(
    exit: ExitOrder,
    trade: Trade,
    bar: Candle,
  ): 'stop' | 'limit' | 'profit' | 'loss' | 'trailing' | null {
    // Check stop loss
    if (exit.stopLoss != null && exit.stopLoss > 0) {
      const stopPrice = trade.direction === 'buy'
        ? trade.entryPrice - exit.stopLoss
        : trade.entryPrice + exit.stopLoss;
      if ((trade.direction === 'buy' && bar.close <= stopPrice) ||
          (trade.direction === 'sell' && bar.close >= stopPrice)) {
        return 'loss';
      }
    }

    // Check profit target
    if (exit.profitTarget != null && exit.profitTarget > 0) {
      const targetPrice = trade.direction === 'buy'
        ? trade.entryPrice + exit.profitTarget
        : trade.entryPrice - exit.profitTarget;
      if ((trade.direction === 'buy' && bar.close >= targetPrice) ||
          (trade.direction === 'sell' && bar.close <= targetPrice)) {
        return 'profit';
      }
    }

    // Check trailing stop
    if (exit.trailingStopPrice != null) {
      if ((trade.direction === 'buy' && bar.close <= exit.trailingStopPrice) ||
          (trade.direction === 'sell' && bar.close >= exit.trailingStopPrice)) {
        return 'trailing';
      }
    }

    return null;
  }
}

// ── Mark Price Fill ───────────────────────────────────────────────────────────────

/**
 * Mark price fill model: fill at mark price.
 * Used for crypto futures where mark price is the reference for fills and liquidation.
 * In simulation, we approximate mark price as bar close (or could use index + basis).
 */
export class MarkPriceFill implements FillStrategy {
  readonly model = 'mark-price' as const;

  processBar(
    bar: Candle,
    pendingOrders: Order[],
    _config: StrategyConfig,
  ): FillResult[] {
    const results: FillResult[] = [];
    // Mark price approximation: use bar close as mark price
    const markPrice = bar.close;

    for (const order of pendingOrders) {
      if (order.status !== 'pending') continue;

      // Check if order would be filled at mark price
      const shouldFill = this.checkOrderAtMarkPrice(order, bar);
      if (shouldFill) {
        results.push({
          order,
          fillPrice: markPrice,
          fillQty: 0,
          partial: false,
        });
      }
    }

    return results;
  }

  processExits(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    _config: StrategyConfig,
  ): ExitResult[] {
    const results: ExitResult[] = [];
    if (exits.length === 0 || trades.length === 0) return results;
    const markPrice = bar.close;

    // Build trade lookup maps once per bar — O(1) per exit instead of O(trades)
    const maps = buildTradeMaps(trades);

    for (const exit of exits) {
      if (exit.status !== 'pending') continue;

      const trade = resolveParentTrade(exit, maps);
      if (!trade) continue;

      const triggerType = this.checkExitAtMarkPrice(exit, trade, markPrice);
      if (triggerType) {
        results.push({
          exit,
          trade,
          triggerType,
          triggerPrice: markPrice,
          fillPrice: markPrice,
          fillQty: 0,
        });
      }
    }

    return results;
  }

  private checkOrderAtMarkPrice(order: Order, bar: Candle): boolean {
    const markPrice = bar.close;
    switch (order.orderType) {
      case 'market':
        return true;
      case 'limit':
        if (order.limitPrice == null) return false;
        return order.direction === 'buy'
          ? markPrice <= order.limitPrice
          : markPrice >= order.limitPrice;
      case 'stop':
        if (order.stopPrice == null) return false;
        return order.direction === 'buy'
          ? markPrice >= order.stopPrice
          : markPrice <= order.stopPrice;
      case 'stop_limit': {
        if (order.limitPrice == null || order.stopPrice == null) return false;
        const isBuy = order.direction === 'buy';
        if (order.triggered !== true) {
          const touched = isBuy ? markPrice >= order.stopPrice : markPrice <= order.stopPrice;
          if (!touched) return false;
          order.triggered = true;
          order.triggeredTime = bar.time;
        }
        return isBuy ? markPrice <= order.limitPrice : markPrice >= order.limitPrice;
      }
    }
  }

  private checkExitAtMarkPrice(
    exit: ExitOrder,
    trade: Trade,
    markPrice: number,
  ): 'stop' | 'limit' | 'profit' | 'loss' | 'trailing' | null {
    // Check stop loss
    if (exit.stopLoss != null && exit.stopLoss > 0) {
      const stopPrice = trade.direction === 'buy'
        ? trade.entryPrice - exit.stopLoss
        : trade.entryPrice + exit.stopLoss;
      if ((trade.direction === 'buy' && markPrice <= stopPrice) ||
          (trade.direction === 'sell' && markPrice >= stopPrice)) {
        return 'loss';
      }
    }

    // Check profit target
    if (exit.profitTarget != null && exit.profitTarget > 0) {
      const targetPrice = trade.direction === 'buy'
        ? trade.entryPrice + exit.profitTarget
        : trade.entryPrice - exit.profitTarget;
      if ((trade.direction === 'buy' && markPrice >= targetPrice) ||
          (trade.direction === 'sell' && markPrice <= targetPrice)) {
        return 'profit';
      }
    }

    // Check trailing stop
    if (exit.trailingStopPrice != null) {
      if ((trade.direction === 'buy' && markPrice <= exit.trailingStopPrice) ||
          (trade.direction === 'sell' && markPrice >= exit.trailingStopPrice)) {
        return 'trailing';
      }
    }

    return null;
  }
}

// ── Order Book Fill (Placeholder) ─────────────────────────────────────────────────

/**
 * Order book fill model: match against L2 depth.
 * This is a placeholder for future implementation when tick/book data is available.
 * Currently falls back to bar-touch behavior.
 */
export class OrderBookFill implements FillStrategy {
  readonly model = 'orderbook' as const;
  // Delegate to BarTouchFill for now (placeholder behavior)
  private readonly fallback = new BarTouchFill();

  processBar(bar: Candle, pendingOrders: Order[], config: StrategyConfig): FillResult[] {
    return this.fallback.processBar(bar, pendingOrders, config);
  }

  processExits(bar: Candle, exits: ExitOrder[], trades: Trade[], config: StrategyConfig, prevBar?: Candle): ExitResult[] {
    return this.fallback.processExits(bar, exits, trades, config, prevBar);
  }

  updateTrailingStops(bar: Candle, exits: ExitOrder[], trades: Trade[], config: StrategyConfig): void {
    this.fallback.updateTrailingStops?.(bar, exits, trades, config);
  }
  // TODO: Implement L2 depth matching when tick data is available
}
