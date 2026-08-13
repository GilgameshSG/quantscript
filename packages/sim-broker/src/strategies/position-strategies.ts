// ── Position Strategy Implementations ─────────────────────────────────────────────
// Defines how positions are tracked per symbol:
// - NettingPosition: one position per symbol, opposing orders close/reduce
// - HedgingPosition: multiple positions per symbol allowed
// - IsolatedMarginPosition: hedging with independent margin per position
// - CrossMarginPosition: shared equity across positions

import type { Direction, Order, Trade } from '../types.ts';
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
 * Netting position model: one position per symbol.
 * Opposing orders close or reduce the existing position.
 */
export class NettingPosition implements PositionStrategy {
  readonly model = 'netting' as const;

  canOpenParallelPosition(_direction: Direction, trades: Trade[]): boolean {
    // Netting: only one position per symbol per direction
    return trades.length === 0;
  }

  resolveOpposingOrder(existing: Trade[], newOrder: Order): 'close' | 'hedge' | 'reject' {
    const hasOpposing = existing.some(t => t.direction !== newOrder.direction);
    const hasSameDirection = existing.some(t => t.direction === newOrder.direction);
    
    if (hasOpposing) return 'close';
    if (hasSameDirection) return 'reject'; // Netting: reject same-direction orders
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

  canOpenParallelPosition(_direction: Direction, _trades: Trade[]): boolean {
    // Hedging allows unlimited positions per direction
    return true;
  }

  resolveOpposingOrder(_existing: Trade[], _newOrder: Order): 'close' | 'hedge' | 'reject' {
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

  canOpenParallelPosition(_direction: Direction, _trades: Trade[]): boolean {
    // Isolated margin allows multiple positions, each with independent margin
    return true;
  }

  resolveOpposingOrder(_existing: Trade[], _newOrder: Order): 'close' | 'hedge' | 'reject' {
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

  canOpenParallelPosition(_direction: Direction, _trades: Trade[]): boolean {
    // Cross margin allows multiple positions, sharing equity
    return true;
  }

  resolveOpposingOrder(_existing: Trade[], _newOrder: Order): 'close' | 'hedge' | 'reject' {
    // Opposing orders can either hedge or net depending on broker
    // Default to hedging for flexibility
    return 'hedge';
  }

  selectTradesToClose(trades: Trade[], _qty: number, rule: 'FIFO' | 'LIFO' | 'ANY'): Trade[] {
    return selectTradesToCloseByRule(trades, rule);
  }
}
