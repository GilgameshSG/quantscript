// ── Trailing stop / slippage point size (QS-024) ────────────────────────────────
// trailPoints is measured in the instrument's points, not a hardcoded 0.01.
// On EURUSD (point 0.00001) 100 points must move the stop 0.001, not 1.0.

import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

const T0 = 1_600_000_000;

function bar(overrides: Partial<Candle>): Candle {
  return { time: T0, open: 0, high: 0, low: 0, close: 0, volume: null, ...overrides };
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  return new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 10_000,
    leverage: 100,
    slippage: 0,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  });
}

// Issue repro candles: EURUSD entry bar and a bar whose high is 1.12410.
const B0 = bar({ time: T0, open: 1.12, high: 1.121, low: 1.1195, close: 1.1205 });
const B1 = bar({ time: T0 + 900, open: 1.1205, high: 1.125, low: 1.12, close: 1.124 });
const B2 = bar({ time: T0 + 1800, open: 1.124, high: 1.1241, low: 1.1235, close: 1.124 });

describe('trailing stop point size', () => {
  it('bar-touch: 100 trailPoints on EURUSD trails 0.001, not 1.0', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');
    engine.beginBar(B0, 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'EURUSD', 0.5);
    engine.beginBar(B1, 1);

    const exit = engine.getPendingExits()[0];
    expect(exit).toBeDefined();
    exit.trailPoints = 100;

    engine.beginBar(B2, 2);

    expect(exit.trailingStopPrice).toBeCloseTo(1.1231, 10);
  });

  it('bar-wake: 100 trailPoints on EURUSD trails 0.001 from bar close', () => {
    const engine = createEngine({ executionStrategy: 'bar-wake-hedging' });
    engine.setExecutionMode('backtest');
    engine.beginBar(B0, 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'EURUSD', 0.5);
    engine.beginBar(B1, 1);

    const exit = engine.getPendingExits()[0];
    expect(exit).toBeDefined();
    exit.trailPoints = 100;

    engine.beginBar(B2, 2);

    // Trail from bar close 1.124 − 0.001
    expect(exit.trailingStopPrice).toBeCloseTo(1.123, 10);
  });

  it('keeps the 0.01 point fallback for symbol-less orders (generic instrument)', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');
    engine.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 50);
    engine.beginBar(bar({ time: T0 + 900, open: 100, high: 100.5, low: 99.5, close: 100 }), 1);

    const exit = engine.getPendingExits()[0];
    exit.trailPoints = 100;

    engine.beginBar(bar({ time: T0 + 1800, open: 104, high: 105, low: 103.5, close: 104 }), 2);
    expect(exit.trailingStopPrice).toBeCloseTo(104, 10);
  });
});

describe('slippage point size', () => {
  it('applies slippage in the order symbol points', () => {
    const engine = createEngine({ slippage: 1 });
    engine.setExecutionMode('backtest');
    engine.beginBar(B0, 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'EURUSD', 0.5);
    engine.beginBar(B1, 1);

    // 1 point on EURUSD = 0.00001, so the fill is B1.open + 0.00001.
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(1.12051, 10);
  });

  it('keeps the 0.01 fallback for symbol-less orders', () => {
    const engine = createEngine({ slippage: 1 });
    engine.setExecutionMode('backtest');
    engine.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
    engine.order('entry', 'buy', 1, 'fixed');
    engine.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(100.01, 10);
  });
});
