// ── Bar Wake Fill ─────────────────────────────────────────────────────────────────

import { getSymbolDefaults, type Candle } from '@quantscript/data';
import type { Order, ExitOrder, Trade, StrategyConfig } from '../types.ts';
import type { FillStrategy, FillResult, ExitResult } from './types.ts';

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
 * Market orders: fill at bar close (what trade.bid()/trade.ask() return)
 * Limit orders: fill if bar close crosses limit price
 * Stop orders: fill if bar close crosses stop price
 * Exits (TP/SL): evaluate only at bar close, no intra-bar conflict resolution
 * 
 * This is MORE REALISTIC than BarTouchFill for live deployment backtests because
 * the strategy never sees the bar's open/high/low — only the close (current price).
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

      // Use bar close for evaluation (what trade.bid()/trade.ask() return)
      const closePrice = bar.close;
      const isBuy = trade.direction === 'buy';

      // Apply spread adjustment for exit-side pricing
      const s = config.spread ?? 0;
      const exitPrice = isBuy
        ? (config.candlePrice === 'bid' ? closePrice : closePrice - s / 2)
        : (config.candlePrice === 'bid' ? closePrice + s : closePrice + s / 2);

      // Check stop-like exits
      if (exit.stopPrice != null) {
        const triggered = isBuy ? exitPrice <= exit.stopPrice : exitPrice >= exit.stopPrice;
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
        const triggered = isBuy ? exitPrice <= stopPrice : exitPrice >= stopPrice;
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
        const triggered = isBuy ? exitPrice <= exit.trailingStopPrice : exitPrice >= exit.trailingStopPrice;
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
        const triggered = isBuy ? exitPrice >= exit.limitPrice : exitPrice <= exit.limitPrice;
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
        const triggered = isBuy ? exitPrice >= targetPrice : exitPrice <= targetPrice;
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
      const closePrice = bar.close;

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

  private tryFillOrderAtClose(order: Order, bar: Candle, config: StrategyConfig): number | null {
    const closePrice = bar.close;
    const slip = config.slippage * getSymbolDefaults(order.symbol ?? '').point;

    switch (order.orderType) {
      case 'market': {
        // Market orders fill at bar close with slippage
        let price = closePrice;
        price += order.direction === 'buy' ? slip : -slip;
        return price;
      }
      case 'limit': {
        if (order.limitPrice == null) return null;
        // Limit orders only fill if bar close crosses the limit price
        if (order.direction === 'buy') {
          if (closePrice <= order.limitPrice) return closePrice;
        } else {
          if (closePrice >= order.limitPrice) return closePrice;
        }
        return null;
      }
      case 'stop': {
        if (order.stopPrice == null) return null;
        // Stop orders only fill if bar close crosses the stop price
        if (order.direction === 'buy') {
          if (closePrice >= order.stopPrice) return closePrice;
        } else {
          if (closePrice <= order.stopPrice) return closePrice;
        }
        return null;
      }
    }
  }
}
