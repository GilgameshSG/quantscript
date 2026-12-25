import { describe, it, expect } from 'vitest';
import { SimEngine } from '@quantscript/sim-broker';
import type { Candle } from '../src/types.ts';
import type { StrategyConfig } from '../src/trading/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/trading/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return {
    time: 1000000,
    open: 100,
    high: 110,
    low: 90,
    close: 100,
    volume: null,
    ...overrides,
  };
}

function createEngine(strategyName: string, overrides?: Partial<StrategyConfig>): SimEngine {
  const config: Partial<StrategyConfig> = {
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100_000,
    slippage: 0,
    leverage: 100,
    ...overrides,
    executionStrategy: strategyName as any,
  };
  return new SimEngine(config);
}

// ── Hedging Mode ─────────────────────────────────────────────────────────────────

describe('SimEngine Strategy Delegation — Hedging Mode', () => {
  it('allows parallel positions in same direction', () => {
    const engine = createEngine('bar-match-hedging');
    engine.setExecutionMode('backtest');

    // Bar 0: submit first long limit
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('long-1', 'buy', 1, 'fixed', 95);

    // Bar 1: fill first long
    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Bar 1: submit second long limit
    engine.order('long-2', 'buy', 1, 'fixed', 92);

    // Bar 2: fill second long
    engine.beginBar(makeBar({ open: 100, high: 105, low: 90, close: 100 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(2);
  });

  it('allows opposing positions to coexist', () => {
    const engine = createEngine('bar-match-hedging');
    engine.setExecutionMode('backtest');

    // Open long
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('long-1', 'buy', 1, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].direction).toBe('buy');

    // Open short (should coexist in hedging mode)
    engine.order('short-1', 'sell', 1, 'fixed', 105);

    engine.beginBar(makeBar({ open: 100, high: 107, low: 95, close: 100 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(2);
    const directions = engine.getOpenTrades().map(t => t.direction).sort();
    expect(directions).toEqual(['buy', 'sell']);
  });

  it('closes specific position by ticket', () => {
    const engine = createEngine('bar-match-hedging');
    engine.setExecutionMode('backtest');

    // Open two longs
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('long-1', 'buy', 1, 'fixed', 95);
    engine.order('long-2', 'buy', 1, 'fixed', 93);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 90, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(2);

    // Close first long by ticket
    const firstTrade = engine.getOpenTrades()[0];
    engine.closeByTicket(firstTrade.seqId);

    // Process the close on next bar
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryId).toBe('long-2');
  });
});

// ── Netting Mode ─────────────────────────────────────────────────────────────────

describe('SimEngine Strategy Delegation — Netting Mode', () => {
  it('opposing order closes existing position', () => {
    const engine = createEngine('bar-match-netting');
    engine.setExecutionMode('backtest');

    // Open long
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('pos-1', 'buy', 1, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].direction).toBe('buy');

    // Send opposing short order — should close the long in netting mode
    engine.order('pos-2', 'sell', 1, 'fixed', 105);

    engine.beginBar(makeBar({ open: 100, high: 107, low: 95, close: 100 }), 2);

    // In netting mode, the long should be closed and a new short should NOT exist
    // (the short order consumed the long position)
    const openTrades = engine.getOpenTrades();
    expect(openTrades).toHaveLength(0);
  });

  it('opposing order larger than position opens remainder in new direction', () => {
    const engine = createEngine('bar-match-netting');
    engine.setExecutionMode('backtest');

    // Open long with qty=1
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('pos-1', 'buy', 1, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Send opposing short with qty=3 (larger than the long)
    engine.order('pos-2', 'sell', 3, 'fixed', 105);

    engine.beginBar(makeBar({ open: 100, high: 107, low: 95, close: 100 }), 2);

    // Long should be closed, remainder (3-1=2) should open as new short
    const openTrades = engine.getOpenTrades();
    expect(openTrades).toHaveLength(1);
    expect(openTrades[0].direction).toBe('sell');
    expect(openTrades[0].qty).toBe(2);
  });

  it('merges a same-direction order into the net position at VWAP (MT5 netting)', () => {
    const engine = createEngine('bar-match-netting');
    engine.setExecutionMode('backtest');

    // Open long: buy limit 1 @ 95 fills on bar 1
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('pos-1', 'buy', 1, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Add another long: buy limit 1 @ 93 fills on bar 2 -> merged into pos-1
    engine.order('pos-2', 'buy', 1, 'fixed', 93);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 90, close: 100 }), 2);
    const openTrades = engine.getOpenTrades();
    expect(openTrades).toHaveLength(1);
    expect(openTrades[0].entryId).toBe('pos-1');
    expect(openTrades[0].qty).toBe(2);
    expect(openTrades[0].entryPrice).toBe(94);
    expect(engine.getPendingOrders()).toHaveLength(0);
  });
});

// ── Margin Liquidation ───────────────────────────────────────────────────────────

describe('SimEngine Strategy Delegation — Margin Liquidation', () => {
  it('liquidates position when equity drops below stop-out level', () => {
    // Use simple margin with low leverage to trigger liquidation
    const engine = createEngine('bar-match-hedging', {
      leverage: 10,
      initialCapital: 1000,
    });
    engine.setExecutionMode('backtest');

    // Open a long far larger than capital: 100 @ 95 = $9,500 notional on
    // $1,000. Equity = cash + mark-to-market position value, so only a
    // genuinely insolvent account (not merely notional > cash) may stop out.
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('pos-1', 'buy', 100, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Price halves: equity = -8500 + 100*50 = -3500, well below the
    // stop-out level (50% of 500 margin) — should trigger liquidation
    engine.beginBar(makeBar({ open: 50, high: 55, low: 45, close: 50 }), 2);

    // Position should be liquidated (closed by margin check)
    expect(engine.getOpenTrades()).toHaveLength(0);
  });

  it('does not liquidate a solvent position even when notional exceeds cash', () => {
    const engine = createEngine('bar-match-hedging', {
      leverage: 10,
      initialCapital: 1000,
    });
    engine.setExecutionMode('backtest');

    // 10 @ 95 = $950 notional; cash drops to ~$50 but the position value
    // backs the account. The old cash+PnL equity formula read this as
    // insolvent after any adverse move and fired phantom stop-outs.
    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('pos-1', 'buy', 10, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Price crashes to 50: true equity = 50 + 10*50 = $550, far above the
    // stop-out level (50% of $50 margin) — must NOT liquidate
    engine.beginBar(makeBar({ open: 50, high: 55, low: 45, close: 50 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);
  });

  it('does not liquidate when margin model is none', () => {
    // Crypto-spot uses NoMargin — no liquidation
    const engine = createEngine('crypto-spot', {
      initialCapital: 1000,
    });
    engine.setExecutionMode('backtest');

    engine.beginBar(makeBar({ open: 100, high: 105, low: 95, close: 100 }), 0);
    engine.order('pos-1', 'buy', 1, 'fixed', 95);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 93, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Price crashes — but NoMargin means no liquidation
    engine.beginBar(makeBar({ open: 10, high: 15, low: 5, close: 10 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);
  });
});

// ── Fill Strategy Delegation ─────────────────────────────────────────────────────

describe('SimEngine Strategy Delegation — Fill Models', () => {
  it('bar-touch fills limit orders within bar OHLC', () => {
    const engine = createEngine('bar-match-hedging');
    engine.setExecutionMode('backtest');

    engine.beginBar(makeBar({ open: 100, high: 110, low: 90, close: 100 }), 0);
    engine.order('limit-long', 'buy', 1, 'fixed', 92);

    // Bar touches 92 (low=90 < 92) → should fill
    engine.beginBar(makeBar({ open: 100, high: 108, low: 90, close: 98 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBe(92);
  });

  it('bar-touch does not fill when price does not touch', () => {
    const engine = createEngine('bar-match-hedging');
    engine.setExecutionMode('backtest');

    engine.beginBar(makeBar({ open: 100, high: 110, low: 95, close: 100 }), 0);
    engine.order('limit-long', 'buy', 1, 'fixed', 90);

    // Bar low=95, limit=90 → does not touch
    engine.beginBar(makeBar({ open: 100, high: 108, low: 95, close: 98 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);
  });
});

// ── Axis Override ────────────────────────────────────────────────────────────────

describe('SimEngine Strategy Delegation — Axis Overrides', () => {
  it('applies fill_model override', () => {
    const config: Partial<StrategyConfig> = {
      ...DEFAULT_STRATEGY_CONFIG,
      initialCapital: 100_000,
      executionStrategy: 'bar-match-hedging' as any,
      executionOverrides: { fill_model: 'bar-close' },
    };
    const engine = new SimEngine(config);
    expect(engine.strategy.fill.model).toBe('bar-close');
    // Position should still be hedging (from the preset)
    expect(engine.strategy.position.model).toBe('hedging');
  });

  it('applies fee_model override', () => {
    const config: Partial<StrategyConfig> = {
      ...DEFAULT_STRATEGY_CONFIG,
      executionStrategy: 'bar-match-netting' as any,
      executionOverrides: { fee_model: 'maker-taker' },
    };
    const engine = new SimEngine(config);
    expect(engine.strategy.fee.model).toBe('maker-taker');
    // Position should still be netting (from the preset)
    expect(engine.strategy.position.model).toBe('netting');
  });

  it('applies per_lot_fee rate to the per-lot fee model', () => {
    const engine = createEngine('bar-match-hedging', {
      executionOverrides: { fee_model: 'per-lot', per_lot_fee: 3 },
    });
    engine.setExecutionMode('backtest');
    expect(engine.strategy.fee.model).toBe('per-lot');

    // 100 XAUUSD base units = 1 lot (contractSize 100) → $3 per side
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 100, 'fixed', undefined, undefined, undefined, 'XAUUSD');
    engine.beginBar(makeBar(), 1);
    expect(engine.getOpenTrades()[0].commission).toBe(3);
  });

  it('per_lot_fee alone implies per-lot and replaces the preset $10 rate', () => {
    const engine = createEngine('bar-match-hedging', {
      executionOverrides: { per_lot_fee: 3 },
    });
    engine.setExecutionMode('backtest');
    expect(engine.strategy.fee.model).toBe('per-lot');

    // 1 XAUUSD base unit = 0.01 lot → $0.03 per side
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 1, 'fixed', undefined, undefined, undefined, 'XAUUSD');
    engine.beginBar(makeBar(), 1);
    expect(engine.getOpenTrades()[0].commission).toBeCloseTo(0.03, 10);
  });

  it('applies margin_model override', () => {
    const config: Partial<StrategyConfig> = {
      ...DEFAULT_STRATEGY_CONFIG,
      executionStrategy: 'bar-match-hedging' as any,
      executionOverrides: { margin_model: 'reg-t' },
    };
    const engine = new SimEngine(config);
    expect(engine.strategy.margin.model).toBe('reg-t');
  });

  it('applies multiple axis overrides simultaneously', () => {
    const config: Partial<StrategyConfig> = {
      ...DEFAULT_STRATEGY_CONFIG,
      executionStrategy: 'bar-match-hedging' as any,
      executionOverrides: {
        fill_model: 'bar-close',
        fee_model: 'none',
        margin_model: 'none',
      },
    };
    const engine = new SimEngine(config);
    expect(engine.strategy.fill.model).toBe('bar-close');
    expect(engine.strategy.fee.model).toBe('none');
    expect(engine.strategy.margin.model).toBe('none');
    // Position model unchanged from preset
    expect(engine.strategy.position.model).toBe('hedging');
  });
});
