import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1735689600;

const flat = (i: number, p: number): Candle =>
  ({ time: T0 + 3600 * i, open: p, high: p, low: p, close: p, volume: null });

function createEngine(): SimEngine {
  const engine: SimEngine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100,
    leverage: 1,
    executionStrategy: 'bar-match-hedging',
    executionOverrides: { margin_model: 'none', fee_model: 'none', fill_model: 'bar-touch' },
  });
  engine.setExecutionMode('backtest');
  engine.setRiskMaxDrawdown(0.1, 'cash');
  return engine;
}

describe('max-drawdown halt at an exact limit tie (issue #102)', () => {
  it('halts when drawdown equals the 0.10 limit', () => {
    const engine = createEngine();
    engine.beginBar(flat(0, 1.0), 0);
    engine.order('long', 'buy', 1, 'fixed');
    engine.beginBar(flat(1, 1.0), 1);
    engine.beginBar(flat(2, 0.9), 2);
    expect(engine.checkRiskAllowed('buy')).toBe(false);
    expect(engine.riskHalted).toBe(true);
  });

  it('allows trading while drawdown stays below the limit', () => {
    const engine = createEngine();
    engine.beginBar(flat(0, 1.0), 0);
    engine.order('long', 'buy', 1, 'fixed');
    engine.beginBar(flat(1, 1.0), 1);
    engine.beginBar(flat(2, 0.905), 2);
    expect(engine.checkRiskAllowed('buy')).toBe(true);
    expect(engine.riskHalted).toBe(false);
  });

  it('blocks new entries when intraday realized loss is exactly the limit', () => {
    const engine: SimEngine = new SimEngine({
      ...DEFAULT_STRATEGY_CONFIG,
      initialCapital: 100,
      leverage: 1,
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { margin_model: 'none', fee_model: 'none', fill_model: 'bar-touch' },
    });
    engine.setExecutionMode('backtest');
    engine.setRiskMaxIntradayFilledLoss(0.1, 'cash');
    engine.beginBar(flat(0, 1.0), 0);
    engine.order('long', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 0.9);
    engine.beginBar(flat(1, 1.0), 1);
    engine.beginBar(flat(2, 0.9), 2);
    expect(engine.checkRiskAllowed('buy')).toBe(false);
  });
});
