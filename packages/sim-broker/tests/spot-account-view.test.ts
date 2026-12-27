// Spot cash-account honesty in account() (docs/crypto-execution-design.md §5.2).
// Engine cash accounting already enforces affordability; this pins the view:
// cash is free spendable cash, no margin is posted, leverage reports 1.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1735689600;

function bar(i: number, price: number): Candle {
  return { time: T0 + 3600 * i, open: price, high: price, low: price, close: price, volume: null };
}

function spotBroker() {
  return new SimBroker({
    symbol: 'BTCUSDT',
    initialCapital: 10_000,
    spread: 0,
    config: { executionStrategy: 'crypto-spot', currency: 'USDT' },
  });
}

describe('spot account view (crypto-spot)', () => {
  it('reports free cash, zero margin and leverage 1 after a buy', () => {
    const broker = spotBroker();
    broker.trade.buy({ symbol: 'BTCUSDT', size: { units: 0.1 } }); // 0.1 BTC @ 50,000 = 5,000
    broker.beginBar(bar(0, 50_000), 0);

    const acc = broker.trade.account();
    const takerFee = 5_000 * 0.001; // maker-taker default 0.1%
    expect(acc.cash).toBeCloseTo(10_000 - 5_000 - takerFee, 6);
    expect(acc.balance).toBeCloseTo(10_000, 6);
    expect(acc.equity).toBeCloseTo(10_000 - takerFee, 6);
    expect(acc.openPnl).toBeCloseTo(-takerFee, 6);
    expect(acc.marginUsed).toBe(0);
    expect(acc.marginAvailable).toBeCloseTo(acc.cash, 6);
    expect(acc.buyingPower).toBeCloseTo(acc.cash, 6);
    expect(acc.leverage).toBe(1);
    expect(acc.marginLevel).toBe(0);
    expect(acc.positions).toBe(1);
  });

  it('equity tracks cash + marked position value as the price moves', () => {
    const broker = spotBroker();
    broker.trade.buy({ symbol: 'BTCUSDT', size: { units: 0.1 } });
    broker.beginBar(bar(0, 50_000), 0);
    broker.beginBar(bar(1, 55_000), 1);

    const acc = broker.trade.account();
    const cash = acc.cash;
    expect(cash).toBeCloseTo(10_000 - 5_000 - 5, 6);
    expect(acc.equity).toBeCloseTo(cash + 0.1 * 55_000, 6);
    expect(acc.openPnl).toBeCloseTo(acc.equity - acc.balance, 6);
  });

  it('returns to cash === balance after the position is closed', () => {
    const broker = spotBroker();
    broker.trade.buy({ symbol: 'BTCUSDT', size: { units: 0.1 } });
    broker.beginBar(bar(0, 50_000), 0);
    const positionId = broker.trade.positions()[0].id;
    broker.trade.closePosition({ positionId });
    broker.beginBar(bar(1, 55_000), 1);

    const acc = broker.trade.account();
    // Round turn: entry fee 5 + exit fee 5.5 on 5,500 proceeds; gross +500.
    expect(acc.balance).toBeCloseTo(10_000 + 500 - 5 - 5.5, 6);
    expect(acc.cash).toBeCloseTo(acc.balance, 6);
    expect(acc.equity).toBeCloseTo(acc.balance, 6);
    expect(acc.marginUsed).toBe(0);
    expect(acc.positions).toBe(0);
  });
});

describe('margin account view is unchanged', () => {
  it('keeps cash === balance and posts notional/leverage as used margin', () => {
    const broker = new SimBroker({
      symbol: 'XAUUSD',
      initialCapital: 20_000,
      spread: 0,
      config: { executionStrategy: 'bar-match-hedging', leverage: 100 },
    });
    broker.trade.buy({ symbol: 'XAUUSD', size: { units: 10 } });
    broker.beginBar(bar(0, 2_000), 0);

    const acc = broker.trade.account();
    expect(acc.cash).toBe(acc.balance);
    expect(acc.marginUsed).toBeCloseTo((10 * 2_000) / 100, 6);
    expect(acc.leverage).toBe(100);
    expect(acc.buyingPower).toBeCloseTo(Math.max(0, acc.equity - acc.marginUsed), 6);
  });
});
