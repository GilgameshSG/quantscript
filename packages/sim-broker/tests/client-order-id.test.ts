import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1704067200; // 2024-01-01T00:00:00Z

function bar(close = 100): Candle {
  return { time: T0, open: close, high: close, low: close, close, volume: null };
}

function makeBroker(): SimBroker {
  const b = new SimBroker({ symbol: 'XAUUSD', config: { initialCapital: 100_000, spread: 0 } });
  b.setExecutionMode('backtest');
  return b;
}

describe('SimBroker clientOrderId fidelity', () => {
  it('surfaces the client-assigned id in the placement result and in orders()', () => {
    const b = makeBroker();
    b.beginBar(bar(), 0);
    const res = b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 50, clientOrderId: 'entry-1' });
    expect(res.success).toBe(true);
    expect(res.clientOrderId).toBe('entry-1');

    b.beginBar(bar(), 1); // limit 50 not reached → still working
    const orders = b.trade.orders();
    expect(orders).toHaveLength(1);
    expect(orders[0].clientOrderId).toBe('entry-1');
  });

  it('reports an empty clientOrderId when none was supplied', () => {
    const b = makeBroker();
    b.beginBar(bar(), 0);
    b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 50 });
    b.beginBar(bar(), 1);
    expect(b.trade.orders()[0].clientOrderId).toBe('');
  });

  it('keeps each order\'s own clientOrderId (no cross-contamination)', () => {
    const b = makeBroker();
    b.beginBar(bar(), 0);
    b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 50, clientOrderId: 'a' });
    b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 40, clientOrderId: 'b' });
    b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 30 }); // no client id
    b.beginBar(bar(), 1);

    const byPrice = new Map(b.trade.orders().map(o => [o.price, o.clientOrderId]));
    expect(byPrice.get(50)).toBe('a');
    expect(byPrice.get(40)).toBe('b');
    expect(byPrice.get(30)).toBe('');
  });

  it('carries the clientOrderId over a cancel-and-replace modify', () => {
    const b = makeBroker();
    b.beginBar(bar(), 0);
    const res = b.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 50, clientOrderId: 'mod-1' });
    b.beginBar(bar(), 1);

    const mod = b.trade.modifyOrder({ orderId: res.orderId!, price: 45 });
    expect(mod.success).toBe(true);
    b.beginBar(bar(), 2);

    const orders = b.trade.orders();
    expect(orders).toHaveLength(1); // old cancelled, replacement working
    expect(orders[0].id).toBe(mod.orderId);
    expect(orders[0].clientOrderId).toBe('mod-1');
  });

  it('retains the clientOrderId on the filled order outcome', () => {
    const b = makeBroker();
    b.beginBar(bar(), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 1, clientOrderId: 'mkt-1' });
    b.beginBar(bar(), 1); // market order fills

    const filled = b.getOrderOutcomes().find(o => o.status === 'filled');
    expect(filled).toBeDefined();
    expect(filled!.clientOrderId).toBe('mkt-1');
  });
});