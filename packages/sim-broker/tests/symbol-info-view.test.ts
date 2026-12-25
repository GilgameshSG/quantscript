import { describe, it, expect, afterAll } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { NoMargin } from '../src/strategies/margin-strategies.ts';
import {
  registerUserSymbol,
  resetUserSymbols,
  CANONICAL_SESSION_DAYS,
  type Candle,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
} from '@quantscript/data';

function makeBroker(symbol: string): SimBroker {
  return new SimBroker({ initialCapital: 20_000, symbol, margin: new NoMargin() });
}

function barAt(iso: string): Candle {
  return { time: Math.floor(Date.parse(iso) / 1000), open: 2000, high: 2010, low: 1990, close: 2000, volume: null };
}

function schedule(
  timeZoneOffset: string,
  days: Partial<Record<CanonicalSessionDay, CanonicalSessionInterval[]>>,
): CanonicalSymbolSessions {
  const out = { timeZoneOffset } as CanonicalSymbolSessions;
  for (const day of CANONICAL_SESSION_DAYS) out[day] = days[day] ?? [];
  return out;
}

const FULL_DAY = [{ start: '00:00', end: '23:59' }];

registerUserSymbol('XNOS', {
  mechanics: {
    point: 0.01, digits: 2, contractSize: 100, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 50, defaultSpread: 10,
  },
  identity: { assetClass: 'crypto', isCfd: true, currencyProfit: 'USD' },
  sessions: {
    quotes: schedule('+02:00', Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [d, FULL_DAY]))),
    tradable: schedule('+02:00', {
      mon: [{ start: '09:00', end: '17:00' }],
      tue: [{ start: '09:00', end: '17:00' }],
      wed: [{ start: '09:00', end: '17:00' }],
      thu: [{ start: '09:00', end: '17:00' }],
      fri: [{ start: '09:00', end: '17:00' }],
    }),
  },
});

afterAll(() => {
  resetUserSymbols();
});

describe('SimBroker symbolInfo — canonical identity', () => {
  it('reports XAUUSD as a commodity CFD with its catalog sessions', () => {
    const info = makeBroker('XAUUSD').trade.symbolInfo('XAUUSD');
    expect(info.assetClass).toBe('commodity');
    expect(info.isCfd).toBe(true);
    expect(info.sessions?.quotes?.timeZoneOffset).toBe('+03:00');
    expect(info.sessions?.quotes?.mon).toEqual([{ start: '01:00', end: '23:59' }]);
    expect(info.sessions?.quotes?.sun).toEqual([]);
    expect(info.sessions?.tradable).toBeNull();
    expect(info.sessionStatus).toBe('open'); // no bar seen yet
  });

  it('reports BTCUSD as a crypto CFD that is open every day', () => {
    const broker = makeBroker('BTCUSD');
    broker.beginBar(barAt('2026-01-04T12:00:00Z'), 0); // Sunday 15:00 local (+03:00)
    const info = broker.trade.symbolInfo('BTCUSD');
    expect(info.assetClass).toBe('crypto');
    expect(info.isCfd).toBe(true);
    expect(info.sessions?.quotes?.sun).toEqual(FULL_DAY);
    expect(info.sessionStatus).toBe('open');
  });

  it('reports AAPL as a non-CFD equity with no declared sessions', () => {
    const broker = makeBroker('AAPL');
    broker.beginBar(barAt('2026-01-04T12:00:00Z'), 0);
    const info = broker.trade.symbolInfo('AAPL');
    expect(info.assetClass).toBe('equity');
    expect(info.isCfd).toBe(false);
    expect(info.sessions).toEqual({ quotes: null, tradable: null });
    expect(info.sessionStatus).toBe('open');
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

describe('SimBroker symbolInfo — session status at bar time', () => {
  it('XAUUSD is open on Monday midday UTC and closed on Sunday', () => {
    const broker = makeBroker('XAUUSD');
    broker.beginBar(barAt('2026-01-05T12:00:00Z'), 0); // Monday 15:00 local
    expect(broker.trade.symbolInfo('XAUUSD').sessionStatus).toBe('open');
    broker.beginBar(barAt('2026-01-04T12:00:00Z'), 1); // Sunday 15:00 local
    expect(broker.trade.symbolInfo('XAUUSD').sessionStatus).toBe('closed');
    broker.beginBar(barAt('2026-01-03T12:00:00Z'), 2); // Saturday 15:00 local
    expect(broker.trade.symbolInfo('XAUUSD').sessionStatus).toBe('closed');
  });

  it('uses the tradable schedule over quotes for a declared symbol', () => {
    const broker = makeBroker('XNOS');
    const info0 = broker.trade.symbolInfo('XNOS');
    expect(info0.assetClass).toBe('crypto');
    expect(info0.contractSize).toBe(100);
    expect(info0.sessionStatus).toBe('open'); // no bar yet

    // 2026-01-05 is a Monday: 10:00 local (+02:00) is inside 09:00-17:00.
    broker.beginBar(barAt('2026-01-05T08:00:00Z'), 0);
    expect(broker.trade.symbolInfo('XNOS').sessionStatus).toBe('open');

    // Monday 20:00 local: quotes are published 24/7, but tradable is closed.
    broker.beginBar(barAt('2026-01-05T18:00:00Z'), 1);
    expect(broker.trade.symbolInfo('XNOS').sessionStatus).toBe('closed');

    // Saturday 12:00 local: tradable has no Saturday session.
    broker.beginBar(barAt('2026-01-03T10:00:00Z'), 2);
    expect(broker.trade.symbolInfo('XNOS').sessionStatus).toBe('closed');
  });
});
