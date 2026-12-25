// ── Position Strategy Implementations ─────────────────────────────────────────────
// Defines how positions are tracked per symbol:
// - NettingPosition: one position per symbol; opposing orders close/reduce, same-direction orders add
// - HedgingPosition: multiple positions per symbol allowed
// - IsolatedMarginPosition: hedging with independent margin per position
// - CrossMarginPosition: shared equity across positions

import type { Order, Trade } from '../types.ts';
import type { PositionStrategy } from './types.ts';

// ── Shared Helper ────────────────────────────────────────────────────────────────

/**
 * Select trades to close based on FIFO/LIFO/ANY rule.
 * Shared by all position strategy implementations.
 */
function selectTradesToCloseByRule(trades: Trade[], rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[] {
  if (trades.length === 0) return [];

  if (rule === 'FIFO') {
    const sorted = [...trades].sort((a, b) => a.seqId - b.seqId);
    return [sorted[0]];
  }

  if (rule === 'LIFO') {
    const sorted = [...trades].sort((a, b) => b.seqId - a.seqId);
    return [sorted[0]];
  }

  // ANY: return all matching trades
  return [...trades];
}

// ── Netting Position ──────────────────────────────────────────────────────────────

/**
 * Netting position model: one position per symbol (MT5 netting semantics).
 * Opposing orders close or reduce the existing position; same-direction
 * orders add volume to it at a volume-weighted average entry price.
 */
export class NettingPosition implements PositionStrategy {
  readonly model = 'netting' as const;

  resolveOpposingOrder(existing: Trade[], newOrder: Order): 'close' | 'hedge' | 'reject' | 'add' {
    const hasOpposing = existing.some(t => t.direction !== newOrder.direction);
    const hasSameDirection = existing.some(t => t.direction === newOrder.direction);

    if (hasOpposing) return 'close';
    if (hasSameDirection) return 'add'; // MT5 netting: add volume, VWAP entry (#166)
    return 'hedge'; // No existing positions, open new
  }

  selectTradesToClose(trades: Trade[], _qty: number, rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[] {
    return selectTradesToCloseByRule(trades, rule);
  }
}

// ── Hedging Position ──────────────────────────────────────────────────────────────

/**
 * Hedging position model: multiple positions per symbol allowed.
 * Both buy and sell positions can coexist independently.
 * This is typical for MT5 hedging accounts.
 */
export class HedgingPosition implements PositionStrategy {
  readonly model = 'hedging' as const;

  resolveOpposingOrder(_existing: Trade[], _newOrder: Order): 'close' | 'hedge' | 'reject' | 'add' {
    // In hedging mode, opposing orders always open a new position
    return 'hedge';
  }

  selectTradesToClose(trades: Trade[], _qty: number, rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[] {
    return selectTradesToCloseByRule(trades, rule);
  }
}

// ── Isolated Margin Position ──────────────────────────────────────────────────────

/**
 * Isolated margin position model: hedging with independent margin per position.
 * Each position has its own margin requirement and liquidation price.
 * Typical for crypto futures (Binance isolated mode).
 */
export class IsolatedMarginPosition implements PositionStrategy {
  readonly model = 'isolated' as const;

  resolveOpposingOrder(_existing: Trade[], _newOrder: Order): 'close' | 'hedge' | 'reject' | 'add' {
    // Opposing orders open a new isolated position
    return 'hedge';
  }

  selectTradesToClose(trades: Trade[], _qty: number, rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[] {
    return selectTradesToCloseByRule(trades, rule);
  }
}

// ── Cross Margin Position ─────────────────────────────────────────────────────────

/**
 * Cross margin position model: shared equity across all positions.
 * All positions share the same margin pool. Liquidation affects all positions.
 * Typical for crypto futures (Binance cross mode) and IBKR portfolio margin.
 */
export class CrossMarginPosition implements PositionStrategy {
  readonly model = 'cross' as const;

  resolveOpposingOrder(_existing: Trade[], _newOrder: Order): 'close' | 'hedge' | 'reject' | 'add' {
    // Opposing orders can either hedge or net depending on broker
    // Default to hedging for flexibility
    return 'hedge';
  }

  selectTradesToClose(trades: Trade[], _qty: number, rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[] {
    return selectTradesToCloseByRule(trades, rule);
  }
}
