import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// Issue #77: cash-only accounts could open naked shorts (sell with no holdings).
// Issue #78: leveraged accounts could open positions beyond free margin.
// Issue #79: position-model rejections were not counted or reported.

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
    executionOverrides: { fee_model: 'none', fill_model: 'bar-touch' },
    ...overrides,
  });
  engine.setExecutionMode('backtest');
  return engine;
}

describe('cash-only holdings guard (issue #77)', () => {
  const spot = { margin_model: 'none', fee_model: 'none', fill_model: 'bar-touch' } as const;

  it('rejects a sell with no holdings: 0 trades, equity stays 100', () => {
    const engine = createEngine({ executionOverrides: { ...spot } });
    engine.beginBar(makeBar(0), 0);
    engine.order('short', 'sell', 1, 'fixed');
    engine.beginBar(makeBar(1), 1);
    engine.beginBar(makeBar(2, 90), 2); // a naked short would profit here

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient holdings');
    for (const snap of result.equityCurve) {
      expect(snap.positionSize).toBeGreaterThanOrEqual(0);
      expect(snap.cash).toBeLessThanOrEqual(100);
    }
  });

  it('allows a sell covered by held units', () => {
    const engine = createEngine({ executionOverrides: { ...spot } });
    engine.beginBar(makeBar(0), 0);
    engine.order('long', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1); // long fills, cash 0
    engine.order('cover', 'sell', 1, 'fixed');
    engine.beginBar(makeBar(2), 2); // covered by the long

    const result = engine.finalize();
    expect(result.activity.rejected.total).toBe(0);
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(2); // long + covering short stay open
    expect(result.finalEquity).toBeCloseTo(100, 10);
  });

  it('rejects a sell larger than holdings', () => {
    const engine = createEngine({ executionOverrides: { ...spot } });
    engine.beginBar(makeBar(0), 0);
    engine.order('long', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1);
    engine.order('over', 'sell', 2, 'fixed');
    engine.beginBar(makeBar(2), 2);

    const result = engine.finalize();
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient holdings');
  });
});

describe('free-margin pre-trade check (issue #78)', () => {
  it('rejects an entry whose required margin exceeds equity (ticket repro)', () => {
    const engine = createEngine({ leverage: 2 });
    engine.beginBar(makeBar(0), 0);
    engine.order('big', 'buy', 4, 'fixed'); // notional 400, margin 200 > equity 100
    engine.beginBar(makeBar(1), 1);
    engine.beginBar(makeBar(2), 2);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient margin');
  });

  it('fills an entry whose margin exactly fits equity', () => {
    const engine = createEngine({ leverage: 2 });
    engine.beginBar(makeBar(0), 0);
    engine.order('fit', 'buy', 2, 'fixed'); // margin 100 = equity 100
    engine.beginBar(makeBar(1), 1);

    const result = engine.finalize();
    expect(result.activity.rejected.total).toBe(0);
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
  });

  it('rejects a second entry once free margin is used up', () => {
    const engine = createEngine({ leverage: 2 });
    engine.beginBar(makeBar(0), 0);
    engine.order('first', 'buy', 2, 'fixed'); // margin 100, free margin 0
    engine.beginBar(makeBar(1), 1);
    engine.order('second', 'buy', 1, 'fixed'); // needs 50 more
    engine.beginBar(makeBar(2), 2);

    const result = engine.finalize();
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient margin');
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
  });

  it('applies to leveraged shorts too', () => {
    const engine = createEngine({ leverage: 2 });
    engine.beginBar(makeBar(0), 0);
    engine.order('short', 'sell', 4, 'fixed'); // margin 200 > equity 100
    engine.beginBar(makeBar(1), 1);

    const result = engine.finalize();
    expect(result.closedTrades).toHaveLength(0);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient margin');
  });

  it('uses the margin model requirement (reg-t 50% initial)', () => {
    const engine = createEngine({
      executionOverrides: { margin_model: 'reg-t', fee_model: 'none', fill_model: 'bar-touch' },
    });
    engine.beginBar(makeBar(0), 0);
    engine.order('big', 'buy', 3, 'fixed'); // reg-t: 300 * 0.5 = 150 > equity 100
    engine.beginBar(makeBar(1), 1);
    engine.order('fit', 'buy', 2, 'fixed'); // 200 * 0.5 = 100 fits
    engine.beginBar(makeBar(2), 2);

    const result = engine.finalize();
    expect(result.activity.rejected.total).toBe(1);
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
  });
});

describe('rejected-order reporting (issue #79)', () => {
  // A netting same-direction order now adds to the position (#166); the netting
  // rejection that still exists is an unaffordable reversal, which must be
  // counted and reasoned like any other fill-time rejection.
  it('counts and reasons a netting unaffordable-reversal rejection', () => {
    const engine = createEngine({ initialCapital: 100, leverage: 1, executionStrategy: 'bar-match-netting' });
    engine.beginBar(makeBar(0), 0);
    engine.order('first', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(1), 1); // first fills: margin 100 = equity 100
    engine.order('second', 'sell', 3, 'fixed');
    engine.beginBar(makeBar(2), 2); // residual short 2 needs margin 200 > equity 100 -> rejected atomically

    const result = engine.finalize();
    expect(result.activity.ordersPlaced.total).toBe(2);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient margin');
    // Reversal rejected atomically: the long stays open; finalize no longer closes it.
    expect(result.endOfDataAutoCloseCount).toBe(0);
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
  });
});