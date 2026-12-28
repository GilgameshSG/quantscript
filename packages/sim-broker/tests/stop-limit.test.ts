// Regression for #161: stop_limit orders must wait for the stop price before
// working as a limit, in every price-aware fill model and in both hedging and
// netting position modes.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price = 100) {
  return { time: T0 + 900 * i, open: price, high: price, low: price, close: price, volume: 100 };
}
function rangeBar(i: number, o: number, h: number, l: number, c: number) {
  return { time: T0 + 900 * i, open: o, high: h, low: l, close: c, volume: 100 };
}

function broker(strategy = 'bar-match-hedging', overrides: Record<string, unknown> = {}) {
  const b = new SimBroker({
    symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
    config: { slippage: 0, executionStrategy: strategy, executionOverrides: overrides },
  });
  b.setExecutionMode('backtest');
  return b;
}

describe('#161 stop_limit waits for the stop price (reporter repro, hedging default)', () => {
  for (const cfg of [
    { label: 'buy_stop_limit', side: 'buy' as const, stopPrice: 110, price: 112 },
    { label: 'sell_stop_limit', side: 'sell' as const, stopPrice: 90, price: 88 },
  ]) {
    it(`${cfg.label} stays pending while the bar never touches the stop`, () => {
      const b = broker();
      b.beginBar(flatBar(0, 100), 0);
      b.trade.createOrder({ symbol: 'XAUUSD', side: cfg.side, type: 'stop_limit', qty: 1, stopPrice: cfg.stopPrice, price: cfg.price });
      b.beginBar(rangeBar(1, 100, 101, 99, 100), 1);
      expect(b.capabilities().stopLimitOrders).toBe(true);
      expect(b.trade.orders().length).toBe(1);
      expect(b.trade.fills()).toEqual([]);
    });
  }
});

describe('#161 trigger then fill at a trigger-aware price', () => {
  it('buy stop-limit fills at the stop, never at the pre-trigger open', () => {
    const b = broker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(rangeBar(1, 100, 115, 99, 114), 1);
    expect(b.trade.orders().length).toBe(0);
    expect(b.trade.fills().map(f => ({ side: f.side, price: f.price }))).toEqual([{ side: 'buy', price: 110 }]);
  });

  it('sell stop-limit fills at the stop, never at the pre-trigger open', () => {
    const b = broker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'sell', type: 'stop_limit', qty: 1, stopPrice: 90, price: 88 });
    b.beginBar(rangeBar(1, 100, 101, 85, 86), 1);
    expect(b.trade.fills().map(f => ({ side: f.side, price: f.price }))).toEqual([{ side: 'sell', price: 90 }]);
  });

  it('latches: once triggered it rests as a limit and fills on a later bar', () => {
    const b = broker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    // Bar 1 gaps above the limit: stop touched, but the limit is not marketable -> rests.
    b.beginBar(rangeBar(1, 113, 115, 109, 114), 1);
    expect(b.trade.fills()).toEqual([]);
    expect(b.trade.orders().length).toBe(1);
    // Bar 2 dips to the limit -> resting limit fills.
    b.beginBar(rangeBar(2, 111, 112, 110, 111), 2);
    expect(b.trade.fills().map(f => f.price)).toEqual([111]);
  });

  it('a limit below the stop triggers but rests until the limit is reached', () => {
    const b = broker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 108 });
    b.beginBar(rangeBar(1, 100, 115, 99, 114), 1);
    expect(b.trade.fills()).toEqual([]);
    b.beginBar(rangeBar(2, 107, 108, 106, 107), 2);
    expect(b.trade.fills().map(f => f.price)).toEqual([107]);
  });
});

describe('#161 maker/taker classification', () => {
  it('fill on the trigger bar is taker', () => {
    const b = broker('bar-match-hedging', { fee_model: 'maker-taker', maker_fee: 0.001, taker_fee: 0.004 });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(rangeBar(1, 100, 115, 99, 114), 1);
    const r = b.finalize();
    // position stays open: the entry fill at 110 pays taker fee 0.004 * 110 * 1
    expect(r.openTrades).toHaveLength(1);
    expect(r.openCommission).toBeCloseTo(0.44, 6);
    expect(r.metrics.totalCommission).toBe(0);
  });

  it('fill resting past the trigger bar is maker', () => {
    const b = broker('bar-match-hedging', { fee_model: 'maker-taker', maker_fee: 0.001, taker_fee: 0.004 });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(rangeBar(1, 113, 115, 109, 114), 1); // trigger, rests
    b.beginBar(rangeBar(2, 111, 112, 110, 111), 2); // resting fill 111
    const r = b.finalize();
    // position stays open: the resting entry fill at 111 pays maker fee 0.001 * 111 * 1
    expect(r.openTrades).toHaveLength(1);
    expect(r.openCommission).toBeCloseTo(0.111, 6);
    expect(r.metrics.totalCommission).toBe(0);
  });
});

describe('#161 works in netting mode (reversal via stop-limit)', () => {
  it('a triggered sell stop-limit closes the long and opens the residual short', () => {
    const b = broker('bar-match-netting');
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 4 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'sell', type: 'stop_limit', qty: 6, stopPrice: 95, price: 94 });
    // Bar 2 never touches 95 on bar 1; bar 2 drops through the stop.
    expect(b.trade.orders().length).toBe(1);
    b.beginBar(rangeBar(2, 100, 101, 93, 94), 2);
    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty }))).toEqual([{ side: 'sell', qty: 2 }]);
  });
});

describe('#161 across price-aware fill models', () => {
  it('bar-wake: triggers on the execution-side close', () => {
    const b = broker('bar-wake-hedging');
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(rangeBar(1, 100, 101, 99, 100), 1);
    expect(b.trade.fills()).toEqual([]);
    b.beginBar(rangeBar(2, 100, 112, 99, 111), 2);
    expect(b.trade.fills().map(f => f.price)).toEqual([111]);
  });

  it('mark-price: triggers on the close mark', () => {
    const b = broker('bar-match-hedging', { fill_model: 'mark-price' });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.createOrder({ symbol: 'XAUUSD', side: 'buy', type: 'stop_limit', qty: 1, stopPrice: 110, price: 112 });
    b.beginBar(rangeBar(1, 100, 101, 99, 100), 1);
    expect(b.trade.fills()).toEqual([]);
    b.beginBar(rangeBar(2, 100, 112, 99, 111), 2);
    expect(b.trade.fills().map(f => f.price)).toEqual([111]);
  });
});
