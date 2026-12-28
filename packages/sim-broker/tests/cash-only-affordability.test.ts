import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// Issue #74: cash-only (margin_model "none") filled orders whose notional
// exceeded available cash, driving cash negative and inflating equity.

const T0 = 1735689600;

function makeBar(i: number, close = 100): Candle {
  return { time: T0 + 3600 * i, open: 100, high: Math.max(100, close), low: Math.min(100, close), close, volume: null };
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100,
    leverage: 1,
    executionStrategy: 'bar-match-hedging',
    executionOverrides: { margin_model: 'none', fee_model: 'none', fill_model: 'bar-touch' },
    ...overrides,
  });
  engine.setExecutionMode('backtest');
  return engine;
}

describe('cash-only affordability (issue #74)', () => {
  it('rejects a buy whose notional exceeds cash: 0 trades, equity stays 100', () => {
    const engine = createEngine();
    engine.beginBar(makeBar(0), 0);
    engine.order('entry', 'buy', 2, 'fixed');
    engine.beginBar(makeBar(1), 1); // fill attempt @ 100: cost 200 > cash 100
    engine.beginBar(makeBar(2, 110), 2);
    engine.beginBar(makeBar(3, 110), 3);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient cash');
    for (const snap of result.equityCurve) {
      expect(snap.cash).toBeGreaterThanOrEqual(0);
    }
  });

  it('fills an affordable buy: 1 trade, equity 110 after the rise', () => {
    const engine = createEngine();
    engine.beginBar(makeBar(0), 0);
    engine.order('entry', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1);
    engine.beginBar(makeBar(2, 110), 2);
    engine.beginBar(makeBar(3, 110), 3);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
    expect(result.finalEquity).toBeCloseTo(110, 10);
    expect(result.activity.rejected.total).toBe(0);
  });

  it('counts commission against available cash', () => {
    const engine = createEngine({
      executionOverrides: { margin_model: 'none', fee_model: 'per-lot', per_lot_fee: 5, fill_model: 'bar-touch' },
    });
    engine.beginBar(makeBar(0), 0);
    engine.order('entry', 'buy', 1, 'fixed'); // cost 100 + $5 fee = 105 > cash 100
    engine.beginBar(makeBar(1), 1);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
    expect(result.activity.rejected.total).toBe(1);
  });

  it('second order in the same bar is rejected once cash is spent', () => {
    const engine = createEngine({ initialCapital: 150 });
    engine.beginBar(makeBar(0), 0);
    engine.order('first', 'buy', 1, 'fixed');
    engine.order('second', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1); // first fills (cash 50), second rejected
    engine.beginBar(makeBar(2, 110), 2);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.finalEquity).toBeCloseTo(50 + 110, 10);
  });

  it('leveraged margin accounts are unaffected by the cash guard', () => {
    const engine = createEngine({
      leverage: 2,
      executionOverrides: { margin_model: 'simple', fee_model: 'none', fill_model: 'bar-touch' },
    });
    engine.beginBar(makeBar(0), 0);
    engine.order('entry', 'buy', 2, 'fixed'); // margin 100 fits capital 100 at 2x
    engine.beginBar(makeBar(1), 1);
    engine.beginBar(makeBar(2, 110), 2);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
    expect(result.activity.rejected.total).toBe(0);
    expect(result.finalEquity).toBeCloseTo(120, 10);
  });

  it('netting: close legs execute, but a naked-short residual is rejected', () => {
    const engine = createEngine({ executionStrategy: 'crypto-spot' });
    engine.beginBar(makeBar(0), 0);
    engine.order('B', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1); // B fills, cash 0, long 1
    engine.order('S', 'sell', 3, 'fixed');
    engine.beginBar(makeBar(2), 2); // S nets 1 against B (cash 100), residual 2 would be a naked short

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0); // reversal rejected atomically; B stays open
    expect(result.openTrades).toHaveLength(1);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient holdings');
    expect(result.finalEquity).toBeCloseTo(100, 10);
    for (const snap of result.equityCurve) {
      expect(snap.cash).toBeGreaterThanOrEqual(0);
      expect(snap.positionSize).toBeGreaterThanOrEqual(0);
    }
  });

  it('netting: cash freed by a close is reusable on a later bar', () => {
    const engine = createEngine({ executionStrategy: 'crypto-spot' });
    engine.beginBar(makeBar(0), 0);
    engine.order('A', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1); // A fills, cash 0
    engine.order('C', 'sell', 1, 'fixed');
    engine.beginBar(makeBar(2), 2); // C nets against A, cash 100 again
    engine.order('D', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(3), 3); // D fills

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(1); // A closed by C; D stays open
    expect(result.openTrades).toHaveLength(1);
    expect(result.activity.rejected.total).toBe(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
  });
});