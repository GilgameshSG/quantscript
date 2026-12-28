// Regressions for #164 (modifying a triggered stop-limit dropped its trigger
// latch and submission time) and #165 (stop-limit placement validated its
// bracket against the limit price only, accepting a stop-loss that was then
// dropped at fill).

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

const T0 = 1735689600;

const mkBar = (i: number, o: number, h: number, l: number, c: number) => ({
  time: T0 + 900 * i, open: o, high: h, low: l, close: c, volume: 100,
});

function broker(strategy = 'bar-match-hedging', overrides: Record<string, unknown> = {}) {
  const b = new SimBroker({
    symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
    config: { slippage: 0, executionStrategy: strategy, executionOverrides: overrides },
  });
  b.setExecutionMode('backtest');
  return b;
}

describe('#164 modifying a triggered stop-limit keeps its trigger and submission time', () => {
  for (const tc of [
    {
      label: 'buy', side: 'buy' as const, stopPrice: 110, price: 112, modPrice: 112.5,
      triggerBar: mkBar(1, 113, 115, 113, 114),
      limitOnlyBar: mkBar(2, 113, 114, 112, 112.5),
    },
    {
      label: 'sell', side: 'sell' as const, stopPrice: 90, price: 88, modPrice: 87.5,
      triggerBar: mkBar(1, 87, 87, 85, 86),
      limitOnlyBar: mkBar(2, 87, 88, 86, 87),
    },
  ]) {
    it(`${tc.label}: fills at the updated limit without price returning to the stop`, () => {
      const b = broker();
      b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
      const placed = b.trade.createOrder({
        symbol: 'XAUUSD', side: tc.side, type: 'stop_limit', qty: 1,
        stopPrice: tc.stopPrice, price: tc.price,
      });
      expect(placed.success).toBe(true);
      b.beginBar(tc.triggerBar, 1);
      const mod = b.trade.modifyOrder({ orderId: placed.orderId!, price: tc.modPrice });
      expect(mod.success).toBe(true);
      expect(b.trade.orders().map(o => o.createdAt)).toEqual([T0]);
      b.beginBar(tc.limitOnlyBar, 2);
      expect(b.trade.orders()).toEqual([]);
      expect(b.trade.fills().map(f => ({ side: f.side, price: f.price }))).toEqual([{ side: tc.side, price: tc.modPrice }]);
    });
  }

  it('netting: a triggered buy stop-limit modified at its limit still fills', () => {
    const b = broker('bar-match-netting');
    b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
    const placed = b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(mkBar(1, 113, 115, 113, 114), 1);
    expect(b.trade.modifyOrder({ orderId: placed.orderId!, price: 112.5 }).success).toBe(true);
    b.beginBar(mkBar(2, 113, 114, 112, 112.5), 2);
    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ side: 'buy', qty: 1, avgEntryPrice: 112.5 }]);
  });

  it('keeps the maker classification of an order triggered on an earlier bar', () => {
    const b = broker('bar-match-hedging', { fee_model: 'maker-taker', maker_fee: 0.001, taker_fee: 0.004 });
    b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
    const placed = b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(mkBar(1, 113, 115, 113, 114), 1); // trigger, rests
    expect(b.trade.modifyOrder({ orderId: placed.orderId!, price: 112.5 }).success).toBe(true);
    b.beginBar(mkBar(2, 113, 114, 112, 112.5), 2); // resting limit fills maker
    const r = b.finalize();
    // position stays open: the resting entry fill at 112.5 pays maker fee 0.1125
    expect(r.openTrades).toHaveLength(1);
    expect(r.openCommission).toBeCloseTo(0.1125, 6);
    expect(r.metrics.totalCommission).toBe(0);
  });

  it('an invalid modify leaves the triggered order and its latch intact', () => {
    const b = broker();
    b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
    const placed = b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(mkBar(1, 113, 115, 113, 114), 1);
    expect(b.trade.modifyOrder({ orderId: placed.orderId!, qty: -1 }).success).toBe(false);
    b.beginBar(mkBar(2, 113, 114, 111.5, 112), 2);
    expect(b.trade.fills().map(f => f.price)).toEqual([112]);
  });
});

describe('#165 stop-limit brackets must hold across stop and limit prices', () => {
  for (const tc of [
    {
      label: 'buy', side: 'buy' as const, stopPrice: 110, price: 112, stopLoss: 111, takeProfit: 120,
      validSL: 109, validTP: 115,
      triggerFillBar: mkBar(1, 100, 115, 99, 114),
      adverseBar: mkBar(2, 110, 110, 80, 80),
    },
    {
      label: 'sell', side: 'sell' as const, stopPrice: 90, price: 88, stopLoss: 89, takeProfit: 80,
      validSL: 91, validTP: 85,
      triggerFillBar: mkBar(1, 100, 101, 85, 86),
      adverseBar: mkBar(2, 90, 120, 90, 120),
    },
  ]) {
    it(`${tc.label}: rejects a stop-loss between stopPrice and price at placement`, () => {
      const b = broker();
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      b.setRunLogger({ emit: (type: string, _lvl: string, _src: string, data: Record<string, unknown>) => { events.push({ type, data }); } } as never);
      b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
      const placed = b.trade.createOrder({
        symbol: 'XAUUSD', side: tc.side, type: 'stop_limit', qty: 1,
        stopPrice: tc.stopPrice, price: tc.price, stopLoss: tc.stopLoss, takeProfit: tc.takeProfit,
      });
      expect(placed.success).toBe(false);
      expect(placed.error?.code).toBe('INVALID_STOP');
      expect(b.trade.orders()).toEqual([]);
      expect(events.find(e => e.type === 'broker.warning')?.data.code).toBe('INVALID_STOP');
      b.beginBar(tc.triggerFillBar, 1);
      expect(b.trade.fills()).toEqual([]);
      expect(b.finalize().activity.rejected.total).toBe(1);
    });

    it(`${tc.label}: accepts a bracket beyond the stop and arms it at fill`, () => {
      const b = broker();
      b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
      const placed = b.trade.createOrder({
        symbol: 'XAUUSD', side: tc.side, type: 'stop_limit', qty: 1,
        stopPrice: tc.stopPrice, price: tc.price, stopLoss: tc.validSL, takeProfit: tc.validTP,
      });
      expect(placed.success).toBe(true);
      b.beginBar(tc.triggerFillBar, 1);
      expect(b.trade.positions().map(p => ({ stopLoss: p.stopLoss, takeProfit: p.takeProfit })))
        .toEqual([{ stopLoss: tc.validSL, takeProfit: tc.validTP }]);
      b.beginBar(tc.adverseBar, 2);
      const closed = b.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(tc.validSL);
    });

    it(`${tc.label}: rejects a bracket sitting on the stop price boundary`, () => {
      const b = broker();
      b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
      for (const req of [
        { stopLoss: tc.stopPrice },
        { takeProfit: tc.price },
      ]) {
        const placed = b.trade.createOrder({
          symbol: 'XAUUSD', side: tc.side, type: 'stop_limit', qty: 1,
          stopPrice: tc.stopPrice, price: tc.price, ...req,
        });
        expect(placed.success).toBe(false);
        expect(placed.error?.code).toBe('INVALID_STOP');
      }
      expect(b.trade.orders()).toEqual([]);
    });

    it(`${tc.label}: modifyOrder rejects adding an invalid bracket and keeps the order`, () => {
      const b = broker();
      b.beginBar(mkBar(0, 100, 100, 100, 100), 0);
      const placed = b.trade.createOrder({
        symbol: 'XAUUSD', side: tc.side, type: 'stop_limit', qty: 1,
        stopPrice: tc.stopPrice, price: tc.price,
      });
      expect(placed.success).toBe(true);
      const bad = b.trade.modifyOrder({ orderId: placed.orderId!, stopLoss: tc.stopLoss });
      expect(bad.success).toBe(false);
      expect(bad.error?.code).toBe('INVALID_STOP');
      expect(b.trade.orders().map(o => o.id)).toEqual([placed.orderId]);
      const good = b.trade.modifyOrder({ orderId: placed.orderId!, stopLoss: tc.validSL });
      expect(good.success).toBe(true);
      expect(b.trade.orders().map(o => o.id)).toEqual([good.orderId]);
      b.beginBar(tc.triggerFillBar, 1);
      expect(b.trade.positions().map(p => p.stopLoss)).toEqual([tc.validSL]);
    });
  }
});
