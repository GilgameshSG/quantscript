import { describe, it, expect, afterAll } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { NoMargin } from '../src/strategies/margin-strategies.ts';
import { registerUserSymbol, resetUserSymbols, type Candle } from '@quantscript/data';

function makeBroker(symbol: string): SimBroker {
  return new SimBroker({ initialCapital: 20_000, symbol, margin: new NoMargin() });
}

function barAt(iso: string): Candle {
  return { time: Math.floor(Date.parse(iso) / 1000), open: 2000, high: 2010, low: 1990, close: 2000, volume: null };
}

registerUserSymbol('XNOS', {
  mechanics: {
    point: 0.01, digits: 2, contractSize: 100, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 50, defaultSpread: 10,
  },
  identity: { assetClass: 'crypto', isCfd: true, currencyProfit: 'USD' },
});

afterAll(() => {
  resetUserSymbols();
});

describe('SimBroker symbolInfo — canonical identity', () => {
  it('reports XAUUSD as a commodity CFD', () => {
    const info = makeBroker('XAUUSD').trade.symbolInfo('XAUUSD');
    expect(info.assetClass).toBe('commodity');
    expect(info.isCfd).toBe(true);
  });

  it('reports BTCUSD as a crypto CFD', () => {
    const broker = makeBroker('BTCUSD');
    broker.beginBar(barAt('2026-01-04T12:00:00Z'), 0); // Sunday 15:00 local (+03:00)
    const info = broker.trade.symbolInfo('BTCUSD');
    expect(info.assetClass).toBe('crypto');
    expect(info.isCfd).toBe(true);
  });

  it('reports AAPL as a non-CFD equity', () => {
    const broker = makeBroker('AAPL');
    broker.beginBar(barAt('2026-01-04T12:00:00Z'), 0);
    const info = broker.trade.symbolInfo('AAPL');
    expect(info.assetClass).toBe('equity');
    expect(info.isCfd).toBe(false);
  });

  it('normalises slash and case variants to the canonical symbol', () => {
    const broker = makeBroker('XAU/USD');
    const info = broker.trade.symbolInfo('xau/usd');
    expect(info.symbol).toBe('XAUUSD');
    expect(info.description).toBe('XAUUSD');
    expect(info.contractSize).toBe(100);
    expect(info.point).toBe(0.01);
  });
});

describe('SimBroker symbolInfo — exchange filters', () => {
  it('reports the Binance minNotional on a top-20 USDT pair', () => {
    const broker = makeBroker('BTCUSDT');
    broker.beginBar(barAt('2026-01-05T12:00:00Z'), 0);
    const info = broker.trade.symbolInfo('BTCUSDT');
    expect(info.minNotional).toBe(5);
    expect(info.lotStep).toBe(0.00001);
    expect(info.lotSize).toBe(1);
    expect(info.currency).toBe('USDT');
  });

  it('reports minNotional 0 for rows without an exchange minimum', () => {
    const broker = makeBroker('XAUUSD');
    broker.beginBar(barAt('2026-01-05T12:00:00Z'), 0);
    expect(broker.trade.symbolInfo('XAUUSD').minNotional).toBe(0);
  });
});

describe('SimBroker symbolInfo — sessions are live-only', () => {
  it('omits sessions and sessionStatus for catalog symbols, before and after a bar', () => {
    const broker = makeBroker('XAUUSD');
    const before = broker.trade.symbolInfo('XAUUSD');
    expect(before.sessions).toBeUndefined();
    expect(before.sessionStatus).toBeUndefined();

    broker.beginBar(barAt('2026-01-05T12:00:00Z'), 0); // Monday midday UTC
    const after = broker.trade.symbolInfo('XAUUSD');
    expect(after.sessions).toBeUndefined();
    expect(after.sessionStatus).toBeUndefined();
  });

  it('omits them for a script-declared symbol too, keeping identity and mechanics', () => {
    const broker = makeBroker('XNOS');
    broker.beginBar(barAt('2026-01-05T08:00:00Z'), 0);
    const info = broker.trade.symbolInfo('XNOS');
    expect(info.assetClass).toBe('crypto');
    expect(info.contractSize).toBe(100);
    expect(info.sessions).toBeUndefined();
    expect(info.sessionStatus).toBeUndefined();
  });
});
