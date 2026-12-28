// Regressions for #159 (netting reversal fee charged on the full order qty and
// losing the maker flag on the close leg) and #160 (float-dust residual after a
// netting offset opens a phantom opposing position).

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price: number, step = 900, t0 = T0) {
  return { time: t0 + step * i, open: price, high: price, low: price, close: price, volume: 100 };
}

describe('#159 netting reversal fee applies to the residual and keeps the maker flag', () => {
  it('per-lot: +4 to -2 charges $40 close + $20 residual entry, not $40 on 6 units', () => {
    const b = new SimBroker({
      symbol: 'BTCUSD', initialCapital: 10000, spread: 0,
      config: {
        slippage: 0,
        executionStrategy: 'bar-match-netting',
        executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 },
      },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 6 });
    b.beginBar(flatBar(2, 100), 2);
    const r = b.finalize();
    expect(r.closedTrades.map(t => t.commission)).toEqual([80]);
    expect(r.metrics.totalCommission).toBeCloseTo(80, 10);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].commission).toBeCloseTo(20, 10);
    expect(r.finalEquity).toBeCloseTo(9900, 10);
  });

  it('maker-taker: resting limit reversal pays maker on the close leg and on the residual only', () => {
    const b = new SimBroker({
      symbol: 'BTCUSD', initialCapital: 10000, spread: 0,
      config: {
        slippage: 0,
        executionStrategy: 'bar-match-netting',
        executionOverrides: { fee_model: 'maker-taker', maker_fee: 0.001, taker_fee: 0.004 },
      },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sellLimit({ symbol: 'BTCUSD', qty: 6, price: 100 });
    b.beginBar(flatBar(2, 99), 2);
    b.beginBar(flatBar(3, 100), 3);
    const r = b.finalize();
    expect(r.closedTrades.map(t => Number(t.commission.toFixed(6)))).toEqual([2.0]);
    expect(r.metrics.totalCommission).toBeCloseTo(2.0, 10);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].commission).toBeCloseTo(0.2, 10);
  });

  it('hedging mode control: an opposing sell opens a full 6-unit short and pays fee on all 6', () => {
    const b = new SimBroker({
      symbol: 'BTCUSD', initialCapital: 10000, spread: 0,
      config: {
        slippage: 0,
        executionStrategy: 'bar-match-hedging',
        executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 },
      },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 6 });
    b.beginBar(flatBar(2, 100), 2);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(0);
    expect(r.openTrades.map(t => t.qty).sort((a, b) => a - b)).toEqual([4, 6]);
    expect(r.openCommission).toBeCloseTo(100, 10);
    expect(r.metrics.totalCommission).toBe(0);
  });
});

describe('#160 lot-sizing close leaves no phantom opposing position', () => {
  it('closing 7 XAUUSD units with 0.07 lots is a full close', () => {
    const b = new SimBroker({
      symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
      config: {
        slippage: 0,
        executionStrategy: 'bar-match-netting',
        executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 },
      },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 2500, 900, 1800000000), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 7 });
    b.beginBar(flatBar(1, 2500, 900, 1800000000), 1);
    b.trade.sell({ symbol: 'XAUUSD', size: { lots: 0.07 } });
    b.beginBar(flatBar(2, 2500, 900, 1800000000), 2);
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.endOfDataAutoCloseCount).toBe(0);
    expect(r.metrics.totalTrades).toBe(1);
    expect(r.closedTrades.map(t => t.qty)).toEqual([7]);
    expect(r.metrics.totalCommission).toBeCloseTo(1.4, 10);
    expect(r.finalEquity).toBeCloseTo(9998.6, 10);
  });

  it('fee_model none: dust still leaves no phantom position or extra trade', () => {
    const b = new SimBroker({
      symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
      config: {
        slippage: 0,
        executionStrategy: 'bar-match-netting',
        executionOverrides: { fee_model: 'none' },
      },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 2500, 900, 1800000000), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 7 });
    b.beginBar(flatBar(1, 2500, 900, 1800000000), 1);
    b.trade.sell({ symbol: 'XAUUSD', size: { lots: 0.07 } });
    b.beginBar(flatBar(2, 2500, 900, 1800000000), 2);
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.metrics.totalTrades).toBe(1);
    expect(r.endOfDataAutoCloseCount).toBe(0);
  });
});
