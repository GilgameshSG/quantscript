// Execution-axis overrides: position_model and bar-wake fill resolution.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price: number, step = 900, t0 = T0) {
  return { time: t0 + step * i, open: price, high: price, low: price, close: price, volume: 100 };
}

function axes(b: SimBroker) {
  const s = b.engine_.strategy;
  return { position: s.position.model, fill: s.fill.model, fee: s.fee.model, margin: s.margin.model };
}

function makeBroker(config: Record<string, unknown>) {
  const b = new SimBroker({ symbol: 'XAUUSD', config: config as any });
  b.setExecutionMode('backtest');
  return b;
}

describe('execution axis overrides', () => {
  it('fill_model bar-wake resolves BarWakeFill', () => {
    const b = makeBroker({
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { fill_model: 'bar-wake' },
    });
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(b.engine_.strategy.fill.model).toBe('bar-wake');
  });

  it('position_model netting overrides a hedging preset', () => {
    const b = makeBroker({
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { position_model: 'netting' },
    });
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ position: 'netting', fill: 'bar-touch', fee: 'none', margin: 'simple' });
  });

  it('position_model isolated and cross resolve', () => {
    for (const model of ['isolated', 'cross']) {
      const b = makeBroker({
        executionStrategy: 'bar-match-hedging',
        executionOverrides: { position_model: model },
      });
      b.beginBar(flatBar(0, 2500), 0);
      expect(b.engine_.strategy.position.model).toBe(model);
    }
  });

  it('unknown position_model keeps the preset axis', () => {
    const b = makeBroker({
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { position_model: 'bogus' },
    });
    b.beginBar(flatBar(0, 2500), 0);
    expect(b.engine_.strategy.position.model).toBe('hedging');
  });

  it('reconfigure produces the same axes as a fresh construction', () => {
    const config = {
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { position_model: 'netting', fill_model: 'bar-wake' },
    };
    const fresh = makeBroker(config);
    fresh.beginBar(flatBar(0, 2500), 0);

    const b = new SimBroker({ symbol: 'XAUUSD' });
    b.setExecutionMode('backtest');
    b.engine_.reconfigure(config as any);

    expect(axes(b)).toEqual(axes(fresh));
  });
});
