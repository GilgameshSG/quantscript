// Regressions for the 2026-12-24 critical batch: #141 (fee on capped close qty),
// #142 (summary drawdown peak), #146 (position closedPnl), #148 (full-close float
// dust), #153 (modifyOrder validation), #154 (maker fee for resting limits).

import { describe, it, expect } from 'vitest';
import { SimBroker, SimEngine, BarMatchHedging, PerLotFee } from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price = 100, step = 60) {
  return { time: T0 + step * i, open: price, high: price, low: price, close: price, volume: 100 };
}

describe('#141 overlapping close requests charge the capped fill quantity', () => {
  for (const last of [2, 4, undefined]) {
    it(`second close qty=${last} still costs $1.20 total`, () => {
      const b = new SimBroker({
        symbol: 'XAUUSD', spread: 0, initialCapital: 10000,
        config: { executionStrategy: 'bar-match-hedging', executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 } },
      });
      b.setExecutionMode('backtest');
      b.beginBar(flatBar(0), 0);
      b.trade.buy({ symbol: 'XAUUSD', qty: 6 });
      b.beginBar(flatBar(1), 1);
      const positionId = b.trade.positions()[0].id;
      b.trade.closePosition({ positionId, qty: 4 });
      b.trade.closePosition({ positionId, qty: last });
      b.beginBar(flatBar(2), 2);
      const r = b.finalize();
      expect(r.closedTrades.map(t => t.qty)).toEqual([4, 2]);
      expect(r.metrics.totalCommission).toBeCloseTo(1.2, 10);
      expect(r.finalEquity).toBeCloseTo(9998.8, 10);
    });
  }
});

describe('#142 summary drawdown keeps the initial-capital peak', () => {
  it('reports $2 / 90 bars / RF -1 when the entry fee lands before the first snapshot', () => {
    const b = new SimBroker({
      symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
      config: { leverage: 100, slippage: 0, executionStrategy: 'bar-match-hedging', executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 } },
    });
    b.setExecutionMode('backtest');
    b.trade.buy({ symbol: 'XAUUSD', qty: 10 });
    for (let i = 0; i < 90; i++) b.beginBar(flatBar(i, 100, 86400), i);
    const { metrics: m, equityCurve: c } = b.finalize();
    expect(c[0].equity).toBe(9999);
    expect(c.at(-1)!.equity).toBe(9998);
    expect(m.maxDrawdownOpen).toBeCloseTo(2, 10);
    expect(m.maxDrawdownOpenPercent).toBeCloseTo(0.02, 10);
    expect(m.maxDrawdownDurationBars).toBe(90);
    expect(m.recoveryFactor).toBeCloseTo(-1, 10);
    expect(m.daily!.maxDrawdown).toBeCloseTo(2, 10);
    expect(m.daily!.maxDrawdownDurationPeriods).toBe(90);
  });
});

describe('#146 position closedPnl carries partial-close realized P&L', () => {
  function broker() {
    const b = new SimBroker({
      symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
      config: { executionStrategy: 'bar-match-hedging', executionOverrides: { fee_model: 'none' } },
    });
    b.setExecutionMode('backtest');
    return b;
  }

  it('shows $6 booked after selling half at a profit', async () => {
    const b = broker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    const positionId = (await b.positions())[0].id;
    b.trade.closePosition({ positionId, qty: 2 });
    b.beginBar(flatBar(2, 103), 2);
    b.beginBar(flatBar(3, 104), 3);
    const [p] = await b.positions();
    const a = await b.account();
    expect(p.qty).toBe(2);
    expect(p.openPnl).toBe(8);
    expect(p.closedPnl).toBe(6);
    expect(a.closedPnl).toBe(6);
    expect(a.balance).toBe(10006);
    expect(a.equity).toBe(10014);
  });

  it('shows -$6 booked after selling half at a loss', async () => {
    const b = broker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    const positionId = (await b.positions())[0].id;
    b.trade.closePosition({ positionId, qty: 2 });
    b.beginBar(flatBar(2, 97), 2);
    const [p] = await b.positions();
    expect(p.closedPnl).toBe(-6);
  });
});

describe('#148 closing all units leaves no float-dust position', () => {
  for (const explicit of [true, false]) {
    it(`explicit=${explicit}: one trade, $2 fees, no forced close`, () => {
      const sim = new SimBroker({
        symbol: 'XAUUSD', initialCapital: 10000, spread: 0, config: { slippage: 0 },
        strategy: { ...BarMatchHedging, fee: new PerLotFee({ perLot: 3, minFee: 1 }) },
      });
      const t = sim.trade;
      const bar = (i: number) => sim.beginBar({ time: 1800000000 + 900 * i, volume: 100, open: 2500, high: 2500, low: 2500, close: 2500 }, i);
      bar(0);
      expect(t.buy({ symbol: 'XAUUSD', size: { units: 7 } }).success).toBe(true);
      bar(1);
      const positionId = t.positions()[0].id;
      expect(t.closePosition(explicit ? { positionId, qty: 7 } : { positionId }).success).toBe(true);
      bar(2);
      expect(t.positions()).toHaveLength(0);
      const r = sim.finalize();
      expect(r.endOfDataAutoCloseCount).toBe(0);
      expect(r.metrics.totalTrades).toBe(1);
      expect(r.metrics.totalCommission).toBe(2);
      expect(r.finalEquity).toBeCloseTo(9998, 10);
    });
  }
});

describe('#153 modifyOrder rejects invalid qty/price and keeps the original', () => {
  function setup() {
    const b = new SimBroker({
      symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
      config: { executionOverrides: { fee_model: 'percent', fee_percent: 0.1 } },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 105, 900), 0);
    const a = b.trade.buyLimit({ symbol: 'XAUUSD', qty: 2, price: 100 });
    b.beginBar(flatBar(1, 104, 900), 1);
    return { b, orderId: a.orderId! };
  }

  for (const qty of [0, -1]) {
    it(`qty=${qty} is rejected, order 1 stays pending and fills 2 units`, () => {
      const { b, orderId } = setup();
      const m = b.trade.modifyOrder({ orderId, qty });
      expect(m.success).toBe(false);
      const pending = b.trade.orders()[0];
      expect(pending.id).toBe('1');
      expect(pending.qty).toBe(2);
      b.beginBar(flatBar(2, 100, 900), 2);
      expect(b.trade.fills()[0].qty).toBe(2);
      expect(b.trade.account().equity).toBeCloseTo(9999.8, 10);
    });
  }

  it('price=0 is rejected and the original limit still fills at 100', () => {
    const { b, orderId } = setup();
    const m = b.trade.modifyOrder({ orderId, price: 0 });
    expect(m.success).toBe(false);
    const pending = b.trade.orders()[0];
    expect(pending.id).toBe('1');
    expect(pending.qty).toBe(2);
    b.beginBar(flatBar(2, 100, 900), 2);
    expect(b.trade.fills()[0].qty).toBe(2);
  });

  it('a valid qty change still cancel-and-replaces', () => {
    const { b, orderId } = setup();
    const m = b.trade.modifyOrder({ orderId, qty: 3 });
    expect(m.success).toBe(true);
    const pending = b.trade.orders()[0];
    expect(pending.id).toBe('2');
    expect(pending.qty).toBe(3);
    b.beginBar(flatBar(2, 100, 900), 2);
    expect(b.trade.fills()[0].qty).toBe(3);
    expect(b.trade.account().equity).toBeCloseTo(9999.7, 10);
  });
});

describe('#154 resting limit orders pay the maker fee', () => {
  it('limit waiting two bars costs $1 entry, market exit stays taker', () => {
    const e = new SimEngine({
      initialCapital: 10000, spread: 0, slippage: 0,
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { fee_model: 'maker-taker', maker_fee: 0.001, taker_fee: 0.004 },
    });
    e.setExecutionMode('backtest');
    const prices = [102, 102, 101, 100, 100];
    for (const [i, p] of prices.entries()) {
      e.beginBar(flatBar(i, p, 900), i);
      if (i === 0) e.order('A', 'buy', 10, 'fixed', 100, undefined, undefined, undefined, 'test', 'XAUUSD');
      if (i === 3) {
        const t = e.getOpenTrades()[0];
        expect(t.commission).toBeCloseTo(1, 10);
        e.closeByTicket(t.seqId);
      }
    }
    const r = e.finalize();
    expect(r.metrics.totalCommission).toBeCloseTo(5, 10);
    expect(r.metrics.netProfit).toBeCloseTo(-5, 10);
    expect(r.finalEquity).toBeCloseTo(9995, 10);
  });
});