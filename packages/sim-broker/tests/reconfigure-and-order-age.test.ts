// Regressions for #143 (reconfigure must rebuild execution rules exactly like a
// freshly constructed engine) and #155 (an order's createdAt must be its
// submission bar time, not the bar it happens to be read on).

import { describe, it, expect } from 'vitest';
import { SimEngine, SimBroker } from '../src/index.ts';

const T0 = 1735689600;

const cfg = (cash: number, fee: number) => ({
  initialCapital: cash, leverage: 100, spread: 0, slippage: 0,
  executionStrategy: 'bar-match-hedging',
  executionOverrides: { fee_model: 'per-lot', per_lot_fee: fee },
});

function flatBar(i: number, step = 60) {
  return { time: T0 + step * i, open: 100, high: 100, low: 100, close: 100, volume: 100 };
}

// One 0.10-lot round trip on flat 100 bars: entry + exit fee, no price P&L.
function runOnce(e: SimEngine) {
  e.setExecutionMode('backtest');
  e.beginBar(flatBar(0), 0);
  e.order('one', 'buy', 10, 'fixed', undefined, undefined, undefined, undefined, '', 'XAUUSD');
  e.beginBar(flatBar(1), 1);
  return e.finalize();
}

describe('#143 reconfigure charges the new fee like a fresh engine', () => {
  it('10→20 per lot doubles the commission on the reused engine', () => {
    const engine = new SimEngine(cfg(10000, 10));
    let r = runOnce(engine);
    expect(engine.config.initialCapital).toBe(10000);
    expect(r.trades.length).toBe(1);
    expect(r.metrics.totalCommission).toBeCloseTo(2, 10);
    expect(r.finalEquity).toBeCloseTo(9998, 10);

    engine.reconfigure(cfg(20000, 20));
    r = runOnce(engine);
    expect(engine.config.initialCapital).toBe(20000);
    expect(r.trades.length).toBe(1);
    expect(r.metrics.totalCommission).toBeCloseTo(4, 10);
    expect(r.finalEquity).toBeCloseTo(19996, 10);

    const fresh = runOnce(new SimEngine(cfg(20000, 20)));
    expect(fresh.trades.length).toBe(1);
    expect(fresh.metrics.totalCommission).toBeCloseTo(4, 10);
    expect(fresh.finalEquity).toBeCloseTo(19996, 10);
  });

  it('selecting zero fees after a paid run removes both sides', () => {
    const engine = new SimEngine(cfg(10000, 10));
    runOnce(engine);
    engine.reconfigure({ ...cfg(10000, 0), executionOverrides: { fee_model: 'none' } });
    const r = runOnce(engine);
    expect(r.metrics.totalCommission).toBeCloseTo(0, 10);
    expect(r.finalEquity).toBeCloseTo(10000, 10);
  });

  it('rebuilds every execution axis to match a fresh engine (position/fill/fee/margin)', () => {
    const engine = new SimEngine({
      initialCapital: 10000, leverage: 100, spread: 0, slippage: 0,
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10, fill_model: 'bar-close', margin_model: 'simple' },
    });
    const before = {
      position: engine.strategy.position.model,
      fill: engine.strategy.fill.model,
      fee: engine.strategy.fee.model,
      margin: engine.strategy.margin.model,
    };
    const target = {
      initialCapital: 20000, leverage: 100, spread: 0, slippage: 0,
      executionStrategy: 'bar-match-netting',
      executionOverrides: { fill_model: 'bar-touch', fee_model: 'none', margin_model: 'none' },
    };
    engine.reconfigure(target);
    const fresh = new SimEngine(target);

    expect(engine.strategy.position.model).toBe(fresh.strategy.position.model);
    expect(engine.strategy.fill.model).toBe(fresh.strategy.fill.model);
    expect(engine.strategy.fee.model).toBe(fresh.strategy.fee.model);
    expect(engine.strategy.margin.model).toBe(fresh.strategy.margin.model);

    // Each axis actually moved off the stale constructor-time rule.
    expect(engine.strategy.position.model).not.toBe(before.position);
    expect(engine.strategy.fill.model).not.toBe(before.fill);
    expect(engine.strategy.fee.model).not.toBe(before.fee);
    expect(engine.strategy.margin.model).not.toBe(before.margin);
    expect(engine.strategy.position.model).toBe('netting');
    expect(engine.strategy.fill.model).toBe('bar-touch');
    expect(engine.strategy.margin.model).toBe('none');
  });
});

describe('#155 a resting order keeps its submission time so age-based cancel fires', () => {
  it('a 15-minute-old limit reports age 900 and is cancelled before it can fill', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', initialCapital: 10000, spread: 0 });
    b.setExecutionMode('backtest');
    const ages: number[] = [];
    for (let i = 0; i < 3; i++) {
      const time = T0 + 900 * i;
      b.beginBar({ time, open: 100, high: 100, low: i === 2 ? 95 : 100, close: 100, volume: 10 }, i);
      if (!i) b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 95 });
      for (const o of b.trade.orders()) {
        ages.push(time - o.createdAt);
        if (time - o.createdAt >= 900) b.trade.cancelOrder({ orderId: o.id });
      }
    }
    expect(ages).toEqual([0, 900]);
    expect(b.trade.fills().length).toBe(0);
  });
});