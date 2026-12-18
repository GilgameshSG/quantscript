import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// Issue #73: stop_out_level was parsed into executionOverrides but the engine
// hardcoded 50%, so any configured level behaved like 50%.

const T0 = 1735689600;

function makeBar(i: number, close: number, low = close): Candle {
  return { time: T0 + 3600 * i, open: 100, high: 100, low, close, volume: null };
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100,
    leverage: 2,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  });
  engine.setExecutionMode('backtest');
  return engine;
}

// Buy 2 @ 100 (margin 100 at 2x), then a drop bar, then recovery to 100.
// At close 75: equity = 100 + 2*(75-100) = 50, used margin = 2*75/2 = 75.
function runDropScenario(executionOverrides: Record<string, unknown> | undefined, dropClose: number) {
  const engine = createEngine({
    executionOverrides: { fee_model: 'none', fill_model: 'bar-touch', ...executionOverrides },
  });
  engine.beginBar(makeBar(0, 100), 0);
  engine.order('entry', 'buy', 2, 'fixed');
  engine.beginBar(makeBar(1, 100), 1); // entry fills @ 100
  engine.beginBar(makeBar(2, dropClose, dropClose), 2);
  engine.beginBar(makeBar(3, 100), 3); // recovery
  return engine.finalize();
}

describe('stop_out_level override (issue #73)', () => {
  it('80% liquidates at 75: 1 stop-out, final equity 50', () => {
    const result = runDropScenario({ margin_model: 'simple', stop_out_level: 80 }, 75);
    expect(result.stopOutCount).toBe(1);
    expect(result.finalEquity).toBeCloseTo(50, 10);
    expect(result.closedTrades).toHaveLength(1);
    expect(result.closedTrades[0].pnl).toBeCloseTo(-50, 10);
  });

  it('50% survives the drop to 75: 0 stop-outs, final equity 100', () => {
    const result = runDropScenario({ margin_model: 'simple', stop_out_level: 50 }, 75);
    expect(result.stopOutCount).toBe(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
  });

  it('25% survives a drop to 60 where 50% liquidates', () => {
    // At close 60: equity 20, used margin 60 → 25% threshold 15, 50% threshold 30.
    const at25 = runDropScenario({ margin_model: 'simple', stop_out_level: 25 }, 60);
    expect(at25.stopOutCount).toBe(0);
    expect(at25.finalEquity).toBeCloseTo(100, 10);

    const at50 = runDropScenario({ margin_model: 'simple', stop_out_level: 50 }, 60);
    expect(at50.stopOutCount).toBe(1);
    expect(at50.finalEquity).toBeCloseTo(20, 10);
  });

  it('applies without margin_model (default preset margin)', () => {
    const result = runDropScenario({ stop_out_level: 80 }, 75);
    expect(result.stopOutCount).toBe(1);
    expect(result.finalEquity).toBeCloseTo(50, 10);
  });

  it('defaults to 50% when stop_out_level is not set', () => {
    const result = runDropScenario({ margin_model: 'simple' }, 75);
    expect(result.stopOutCount).toBe(0);
    expect(result.finalEquity).toBeCloseTo(100, 10);
  });
});