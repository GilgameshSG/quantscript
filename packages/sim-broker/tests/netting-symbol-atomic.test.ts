// Regressions for #162 (netting shares openTrades across symbols) and #163
// (an unaffordable netting reversal closes the position before the affordability
// check, then reports rejected_by_broker with filledQty 0).

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price: number, step = 900, t0 = T0) {
  return { time: t0 + step * i, open: price, high: price, low: price, close: price, volume: 100 };
}

function nettingBroker(opts: { capital?: number; leverage?: number; fee?: number } = {}) {
  const b = new SimBroker({
    initialCapital: opts.capital ?? 10000,
    spread: 0,
    config: {
      slippage: 0,
      leverage: opts.leverage ?? 100,
      executionStrategy: 'bar-match-netting',
      ...(opts.fee != null ? { executionOverrides: { fee_model: 'per-lot', per_lot_fee: opts.fee } } : {}),
    },
  });
  b.setExecutionMode('backtest');
  return b;
}

describe('#162 netting is scoped to the order symbol', () => {
  it('an opposing order on another symbol does not close the held position', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sell({ symbol: 'XAUUSD', qty: 6 });
    b.beginBar(flatBar(2, 100), 2);
    expect(b.trade.positions().map(p => ({ symbol: p.symbol, side: p.side, qty: p.qty })))
      .toEqual([{ symbol: 'BTCUSD', side: 'buy', qty: 4 }, { symbol: 'XAUUSD', side: 'sell', qty: 6 }]);
    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(0);
  });

  it('a same-direction order on a fresh symbol is not rejected by another symbol position', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'XAUUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2);
    expect(b.trade.positions().map(p => ({ symbol: p.symbol, side: p.side, qty: p.qty })))
      .toEqual([{ symbol: 'BTCUSD', side: 'buy', qty: 1 }, { symbol: 'XAUUSD', side: 'buy', qty: 1 }]);
    expect(b.finalize().activity.rejected.total).toBe(0);
  });

  it('same-symbol netting still closes and reverses', () => {
    const b = nettingBroker({ fee: 10 });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 6 });
    b.beginBar(flatBar(2, 100), 2);
    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty }))).toEqual([{ side: 'sell', qty: 2 }]);
    const r = b.finalize();
    expect(r.closedTrades.map(t => t.qty)).toEqual([4]); // close 4; residual 2 stays open
    expect(r.openTrades.map(t => ({ side: t.direction, qty: t.qty }))).toEqual([{ side: 'sell', qty: 2 }]);
    expect(r.activity.rejected.total).toBe(0);
  });
});

describe('#163 unaffordable netting reversal is rejected atomically', () => {
  it('margin reversal beyond free margin leaves the long open and books nothing', () => {
    const b = nettingBroker({ capital: 1000, leverage: 10 });
    b.beginBar(flatBar(0, 1000), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 8 });
    b.beginBar(flatBar(1, 1000), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 20 }); // residual 12 needs $1200 margin > $1000
    b.beginBar(flatBar(2, 1000), 2);
    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty }))).toEqual([{ side: 'buy', qty: 8 }]);
    expect(b.trade.fills().length).toBe(1); // only the original buy; reversal booked nothing
    const ord2 = b.getOrderOutcomes()[1];
    expect(ord2.status).toBe('rejected_by_broker');
    expect(ord2.filledQty).toBe(0);
    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(1);
    expect(r.activity.rejected.topReason).toBe('insufficient margin');
    expect(r.endOfDataAutoCloseCount).toBe(0);
    expect(r.openTrades.map(t => t.qty)).toEqual([8]); // long stays open at end of data
  });

  it('cash-spot sell beyond holdings leaves the holding open and charges no fee', () => {
    const b = new SimBroker({
      symbol: 'BTCUSD', initialCapital: 500, spread: 0,
      config: { slippage: 0, executionStrategy: 'crypto-spot', executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 } },
    });
    b.setExecutionMode('backtest');
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 6 }); // residual short 2 disallowed on cash spot
    b.beginBar(flatBar(2, 100), 2);
    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty }))).toEqual([{ side: 'buy', qty: 4 }]);
    expect(b.trade.fills().length).toBe(1); // only the original buy; reversal booked nothing
    const ord2 = b.getOrderOutcomes()[1];
    expect(ord2.status).toBe('rejected_by_broker');
    expect(ord2.filledQty).toBe(0);
    const r = b.finalize();
    expect(r.activity.rejected.topReason).toBe('insufficient holdings');
    expect(r.endOfDataAutoCloseCount).toBe(0);
    expect(r.openTrades.map(t => t.qty)).toEqual([4]); // holding stays open at end of data
  });

  it('an affordable margin reversal still closes and opens the residual', () => {
    const b = nettingBroker({ capital: 10000, leverage: 10 });
    b.beginBar(flatBar(0, 1000), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 8 });
    b.beginBar(flatBar(1, 1000), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 12 }); // residual 4 affordable
    b.beginBar(flatBar(2, 1000), 2);
    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty }))).toEqual([{ side: 'sell', qty: 4 }]);
    const r = b.finalize();
    expect(r.closedTrades.map(t => ({ side: t.direction, qty: t.qty }))).toEqual([{ side: 'buy', qty: 8 }]);
    expect(r.openTrades.map(t => ({ side: t.direction, qty: t.qty }))).toEqual([{ side: 'sell', qty: 4 }]);
    expect(r.activity.rejected.total).toBe(0);
  });

  it('a rejected reversal does not corrupt later orders', () => {
    const b = nettingBroker({ capital: 1000, leverage: 10 });
    b.beginBar(flatBar(0, 1000), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 8 });
    b.beginBar(flatBar(1, 1000), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 20 }); // rejected
    b.beginBar(flatBar(2, 1000), 2);
    b.trade.sell({ symbol: 'BTCUSD', qty: 8 }); // exact close, affordable
    b.beginBar(flatBar(3, 1000), 3);
    const r = b.finalize();
    expect(r.closedTrades.map(t => t.qty)).toEqual([8]);
    expect(b.trade.positions()).toEqual([]);
    expect(r.activity.rejected.total).toBe(1);
  });
});
