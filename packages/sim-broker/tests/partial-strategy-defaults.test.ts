// Regressions for #149: supplying only some execution components (or a partial
// strategy object) left the other axes undefined and crashed on the first candle.
// Total assembly must inherit every missing axis from the config-resolved preset,
// and explicit-undefined scalar config must never clobber a default.

import { describe, it, expect } from 'vitest';
import {
  SimBroker, PerLotFee, NoFee, NettingPosition, MarkPriceFill, NoMargin,
  BarMatchHedging, BarMatchNetting,
} from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price: number, step = 900, t0 = T0) {
  return { time: t0 + step * i, open: price, high: price, low: price, close: price, volume: 100 };
}

function axes(b: SimBroker) {
  const s = b.engine_.strategy;
  return { name: s.name, position: s.position?.model, fill: s.fill?.model, fee: s.fee?.model, margin: s.margin?.model };
}

describe('#149 partial execution components inherit the preset defaults', () => {
  it('fee-only starts and keeps hedging/bar-touch/simple defaults', () => {
    const fee = new PerLotFee({ perLot: 3 });
    const b = new SimBroker({ symbol: 'XAUUSD', fee });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'per-lot', margin: 'simple' });
    expect(b.engine_.strategy.fee).toBe(fee);
  });

  it('position-only inherits fill/fee/margin', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', position: new NettingPosition() });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'netting', fill: 'bar-touch', fee: 'none', margin: 'simple' });
  });

  it('fill-only inherits position/fee/margin', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', fill: new MarkPriceFill() });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'hedging', fill: 'mark-price', fee: 'none', margin: 'simple' });
  });

  it('margin-only inherits position/fill/fee', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', margin: new NoMargin() });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'none', margin: 'none' });
  });

  it('two supplied axes inherit the other two', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', position: new NettingPosition(), fee: new PerLotFee({ perLot: 5 }) });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'netting', fill: 'bar-touch', fee: 'per-lot', margin: 'simple' });
  });

  it('a partial pre-built strategy object is completed', () => {
    const fee = new PerLotFee({ perLot: 2 });
    const b = new SimBroker({ symbol: 'XAUUSD', strategy: { fee } as any });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'per-lot', margin: 'simple' });
  });

  it('a partial config.executionStrategy object is completed', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', config: { executionStrategy: { margin: new NoMargin() } as any } });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'none', margin: 'none' });
  });
});

describe('#149 partial components respect the configured preset and overrides', () => {
  it('fee-only on a netting preset keeps netting, not hardcoded hedging', () => {
    const fee = new PerLotFee({ perLot: 3 });
    const b = new SimBroker({ symbol: 'XAUUSD', config: { executionStrategy: 'bar-match-netting' }, fee });
    b.setExecutionMode('backtest');
    expect(() => b.beginBar(flatBar(0, 2500), 0)).not.toThrow();
    expect(axes(b)).toEqual({ name: 'bar-match-netting', position: 'netting', fill: 'bar-touch', fee: 'per-lot', margin: 'simple' });
    expect(b.engine_.strategy.fee).toBe(fee);
  });

  it('an explicit fee component beats a fee_model override', () => {
    const fee = new PerLotFee({ perLot: 7 });
    const b = new SimBroker({
      symbol: 'XAUUSD',
      config: { executionStrategy: 'bar-match-hedging', executionOverrides: { fee_model: 'none' } },
      fee,
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 2500), 0);
    expect(b.engine_.strategy.fee).toBe(fee);
    expect(b.engine_.strategy.fee.model).toBe('per-lot');
  });
});

describe('#149 explicit-undefined scalar config never clobbers a default', () => {
  it('slippage/spread undefined fall back to 0 and fills stay finite', () => {
    const b = new SimBroker({ symbol: 'BTCUSD', initialCapital: 10000, config: { slippage: undefined, spread: undefined } as any });
    b.setExecutionMode('backtest');
    expect(b.engine_.config.slippage).toBe(0);
    expect(b.engine_.config.spread).toBe(0);
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    const r = b.finalize();
    expect(r.closedTrades.length).toBe(1);
    expect(Number.isFinite(r.closedTrades[0].entryPrice)).toBe(true);
    expect(Number.isFinite(r.closedTrades[0].commission)).toBe(true);
  });

  it('reconfigure also drops explicit undefined', () => {
    const b = new SimBroker({ symbol: 'BTCUSD', initialCapital: 10000 });
    b.engine_.reconfigure({ slippage: undefined, spread: 0.5 } as any);
    expect(b.engine_.config.slippage).toBe(0);
    expect(b.engine_.config.spread).toBe(0.5);
  });
});

describe('#149 controls: complete and empty inputs are unchanged', () => {
  it('no components yields the full default preset', () => {
    const b = new SimBroker({ symbol: 'XAUUSD' });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 2500), 0);
    expect(axes(b)).toEqual({ name: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'none', margin: 'simple' });
  });

  it('a complete strategy is used verbatim', () => {
    const b = new SimBroker({ symbol: 'XAUUSD', strategy: BarMatchNetting });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 2500), 0);
    const s = b.engine_.strategy;
    expect(s.position).toBe(BarMatchNetting.position);
    expect(s.fill).toBe(BarMatchNetting.fill);
    expect(s.fee).toBe(BarMatchNetting.fee);
    expect(s.margin).toBe(BarMatchNetting.margin);
    expect(axes(b)).toEqual({ name: 'bar-match-netting', position: 'netting', fill: 'bar-touch', fee: 'none', margin: 'simple' });
  });

  it('all four components are used verbatim', () => {
    const position = new NettingPosition();
    const fill = new MarkPriceFill();
    const fee = new NoFee();
    const margin = new NoMargin();
    const b = new SimBroker({ symbol: 'XAUUSD', position, fill, fee, margin });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 2500), 0);
    const s = b.engine_.strategy;
    expect(s.position).toBe(position);
    expect(s.fill).toBe(fill);
    expect(s.fee).toBe(fee);
    expect(s.margin).toBe(margin);
  });
});
