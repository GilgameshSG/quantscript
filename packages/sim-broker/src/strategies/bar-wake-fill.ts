// ── Bar Wake Fill ─────────────────────────────────────────────────────────────────

import { getSymbolDefaults, type Candle } from '@quantscript/data';
import type { Order, ExitOrder, Trade, StrategyConfig } from '../types.ts';
import type { FillStrategy, FillResult, ExitResult } from './types.ts';

// Spread shifting adds prices as floats, so an exact level can land a few ULPs
// away (1.18659 + 0.00005 = 1.1866400000000001). Tolerance is far below the
// smallest point size (0.00001), so one-point misses still do not trigger.
const PRICE_TOUCH_EPSILON = 1e-9;

// ── Exit/Trade Lookup Helpers ─────────────────────────────────────────────────────

interface TradeMaps {
  byTicket: Map<number, Trade>;
  byEntryId: Map<string, Trade>;
}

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

function resolveParentTrade(exit: ExitOrder, maps: TradeMaps): Trade | undefined {
  if (exit.fromTicket != null) return maps.byTicket.get(exit.fromTicket);
  return maps.byEntryId.get(exit.fromEntryId);
}

/**
 * Bar wake fill model: fill at bar close only (matches live DO deployment).
 * 
 * In live deployment, the strategy wakes up every N minutes, sees the current
 * price (bar close via trade.bid()/trade.ask()), places orders, and goes back
 * to sleep. This fill model matches that behavior exactly.
 * 
 * Market orders: fill at the close of the side they execute against, plus slippage
 * Limit orders: fill if that side's close crosses the limit price
 * Stop orders: fill if that side's close crosses the stop price
 * Exits (TP/SL): evaluate only at bar close, no intra-bar conflict resolution
 * 
 * This is MORE REALISTIC than BarTouchFill for live deployment backtests because
 * the strategy never sees the bar's open/high/low — only the close (current price).
 *
 * Spread model: when config.spread > 0 the candle series is treated as bid or mid
 * (config.candlePrice) and every comparison uses the close of the execution side —
 * buys (entries and short closes) on ask, sells (exits of longs) on bid — exactly
 * what trade.ask()/trade.bid() return to a live strategy at the wake.
 */
export class BarWakeFill implements FillStrategy {
  readonly model = 'bar-wake' as const;

  processBar(
    bar: Candle,
    pendingOrders: Order[],
    config: StrategyConfig,
  ): FillResult[] {
    const results: FillResult[] = [];

    for (const order of pendingOrders) {
      if (order.status !== 'pending') continue;

      const fillPrice = this.tryFillOrderAtClose(order, bar, config);
      if (fillPrice != null) {
        results.push({
          order,
          fillPrice,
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
    config: StrategyConfig,
  ): ExitResult[] {
    if (exits.length === 0 || trades.length === 0) return [];

    const maps = buildTradeMaps(trades);
    const results: ExitResult[] = [];

    // At bar close, evaluate each exit independently
    for (const exit of exits) {
      if (exit.status !== 'pending') continue;

      const trade = resolveParentTrade(exit, maps);
      if (!trade) continue;

      const isBuy = trade.direction === 'buy';
      // Exits execute on the opposite side: longs close at bid, shorts at ask.
      const exitPrice = this.execClose(bar, isBuy ? 'bid' : 'ask', config);

      // Check stop-like exits
      if (exit.stopPrice != null) {
        const triggered = isBuy
          ? exitPrice <= exit.stopPrice + PRICE_TOUCH_EPSILON
          : exitPrice >= exit.stopPrice - PRICE_TOUCH_EPSILON;
        if (triggered) {
          results.push({
            exit,
            trade,
            triggerType: 'stop',
            triggerPrice: exit.stopPrice,
            fillPrice: exitPrice,
            fillQty: 0,
          });
          continue;
        }
      }

      if (!results.find(r => r.exit === exit) && exit.stopLoss != null && exit.stopLoss > 0) {
        const stopPrice = isBuy
          ? trade.entryPrice - exit.stopLoss
          : trade.entryPrice + exit.stopLoss;
        const triggered = isBuy
          ? exitPrice <= stopPrice + PRICE_TOUCH_EPSILON
          : exitPrice >= stopPrice - PRICE_TOUCH_EPSILON;
        if (triggered) {
          results.push({
            exit,
            trade,
            triggerType: 'loss',
            triggerPrice: stopPrice,
            fillPrice: exitPrice,
            fillQty: 0,
          });
          continue;
        }
      }

      if (!results.find(r => r.exit === exit) && exit.trailingStopPrice != null) {
        const triggered = isBuy
          ? exitPrice <= exit.trailingStopPrice + PRICE_TOUCH_EPSILON
          : exitPrice >= exit.trailingStopPrice - PRICE_TOUCH_EPSILON;
        if (triggered) {
          results.push({
            exit,
            trade,
            triggerType: 'trailing',
            triggerPrice: exit.trailingStopPrice,
            fillPrice: exitPrice,
            fillQty: 0,
          });
          continue;
        }
      }

      // Check limit-like exits
      if (exit.limitPrice != null) {
        const triggered = isBuy
          ? exitPrice >= exit.limitPrice - PRICE_TOUCH_EPSILON
          : exitPrice <= exit.limitPrice + PRICE_TOUCH_EPSILON;
        if (triggered) {
          results.push({
            exit,
            trade,
            triggerType: 'limit',
            triggerPrice: exit.limitPrice,
            fillPrice: exitPrice,
            fillQty: 0,
          });
          continue;
        }
      }

      if (!results.find(r => r.exit === exit) && exit.profitTarget != null && exit.profitTarget > 0) {
        const targetPrice = isBuy
          ? trade.entryPrice + exit.profitTarget
          : trade.entryPrice - exit.profitTarget;
        const triggered = isBuy
          ? exitPrice >= targetPrice - PRICE_TOUCH_EPSILON
          : exitPrice <= targetPrice + PRICE_TOUCH_EPSILON;
        if (triggered) {
          results.push({
            exit,
            trade,
            triggerType: 'profit',
            triggerPrice: targetPrice,
            fillPrice: exitPrice,
            fillQty: 0,
          });
          continue;
        }
      }
    }

    return results;
  }

  updateTrailingStops(
    bar: Candle,
    exits: ExitOrder[],
    trades: Trade[],
    config: StrategyConfig,
  ): void {
    if (exits.length === 0 || trades.length === 0) return;

    const maps = buildTradeMaps(trades);

    for (const exit of exits) {
      if (exit.trailPoints == null && exit.trailOffset == null) continue;
      const trade = resolveParentTrade(exit, maps);
      if (!trade) continue;

      const trailAmount = (exit.trailPoints ?? exit.trailOffset ?? 0) * getSymbolDefaults(trade.symbol ?? '').point;
      // Trail from the exit-side close: longs exit at bid, shorts at ask.
      const closePrice = this.execClose(bar, trade.direction === 'buy' ? 'bid' : 'ask', config);

      if (trade.direction === 'buy') {
        const newStop = closePrice - trailAmount;
        if (exit.trailingStopPrice == null || newStop > exit.trailingStopPrice) {
          exit.trailingStopPrice = newStop;
        }
      } else {
        const newStop = closePrice + trailAmount;
        if (exit.trailingStopPrice == null || newStop < exit.trailingStopPrice) {
          exit.trailingStopPrice = newStop;
        }
      }
    }
  }

  // ── Private helpers ─────────────────────────────────────────────────────────────

  /**
   * Close of the execution side implied by the spread config. Candles are 'mid'
   * (ask = candle + s/2, bid = candle − s/2) or 'bid' (MT5 convention:
   * ask = candle + s, bid = candle). spread = 0 returns the close untouched.
   */
  private execClose(bar: Candle, side: 'ask' | 'bid', config: StrategyConfig): number {
    const s = config.spread ?? 0;
    if (s <= 0) return bar.close;
    const off = side === 'ask'
      ? (config.candlePrice === 'bid' ? s : s / 2)
      : (config.candlePrice === 'bid' ? 0 : -s / 2);
    return bar.close + off;
  }

  private tryFillOrderAtClose(order: Order, bar: Candle, config: StrategyConfig): number | null {
    const slip = config.slippage * getSymbolDefaults(order.symbol ?? '').point;
    // Buys execute against the ask close, sells against the bid close.
    const xclose = this.execClose(bar, order.direction === 'buy' ? 'ask' : 'bid', config);

    switch (order.orderType) {
      case 'market': {
        // Market orders fill at the execution-side close with slippage
        return xclose + (order.direction === 'buy' ? slip : -slip);
      }
      case 'limit': {
        if (order.limitPrice == null) return null;
        // Limit orders only fill if the execution-side close crosses the limit
        if (order.direction === 'buy') {
          if (xclose <= order.limitPrice + PRICE_TOUCH_EPSILON) return Math.min(xclose, order.limitPrice);
        } else {
          if (xclose >= order.limitPrice - PRICE_TOUCH_EPSILON) return Math.max(xclose, order.limitPrice);
        }
        return null;
      }
      case 'stop': {
        if (order.stopPrice == null) return null;
        // Stop orders only fill if the execution-side close crosses the stop
        if (order.direction === 'buy') {
          if (xclose >= order.stopPrice - PRICE_TOUCH_EPSILON) return Math.max(xclose, order.stopPrice);
        } else {
          if (xclose <= order.stopPrice + PRICE_TOUCH_EPSILON) return Math.min(xclose, order.stopPrice);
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
            ? xclose >= stop - PRICE_TOUCH_EPSILON
            : xclose <= stop + PRICE_TOUCH_EPSILON;
          if (!touched) return null;
          order.triggered = true;
          order.triggeredTime = bar.time;
          // Trigger bar: the close already crossed the stop; fill only if the limit
          // is marketable at that close, otherwise rest as a limit.
          const marketable = isBuy
            ? xclose <= limit + PRICE_TOUCH_EPSILON
            : xclose >= limit - PRICE_TOUCH_EPSILON;
          return marketable ? xclose : null;
        }
        if (isBuy) {
          if (xclose <= limit + PRICE_TOUCH_EPSILON) return Math.min(xclose, limit);
        } else {
          if (xclose >= limit - PRICE_TOUCH_EPSILON) return Math.max(xclose, limit);
        }
        return null;
      }
    }
  }
}