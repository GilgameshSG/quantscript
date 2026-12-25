// Canonical symbol catalog: pinned mechanics, identity, sessions, user layer and
// the resolver's precedence (user > venue > catalog).

import { beforeEach, describe, expect, it } from 'vitest';
import {
  CANONICAL_SESSION_DAYS,
  NO_SESSIONS,
  getCatalogSymbol,
  getRegisteredSymbols,
  getSymbolDefaults,
  listCatalogSymbols,
  normalizeSymbolKey,
  registerSymbol,
  registerUserSymbol,
  resetUserSymbols,
  resolveSymbol,
  sessionStatusAt,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
} from '../src/index.ts';

/** The pre-catalog registry values, pinned field-by-field. */
const PINNED_DEFAULTS: Record<string, {
  point: number; digits: number; contractSize: number; tickValue: number;
  lotStep: number; minLot: number; maxLot: number;
  currencyBase: string; currencyProfit: string; currencyMargin: string; defaultSpread: number;
}> = {
  BTCUSD: { point: 0.01, digits: 2, contractSize: 1, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 10_000, currencyBase: 'BTC', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 2500 },
  ETHUSD: { point: 0.01, digits: 2, contractSize: 10, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 50_000, currencyBase: 'ETH', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 285 },
  SOLUSD: { point: 0.001, digits: 3, contractSize: 100, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 200_000, currencyBase: 'SOL', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 350 },
  XRPUSD: { point: 0.0001, digits: 4, contractSize: 10_000, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 200_000, currencyBase: 'XRP', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 55 },
  BNBUSD: { point: 0.01, digits: 2, contractSize: 100, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 50_000, currencyBase: 'BNB', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 150 },
  DOGEUSD: { point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 200_000, currencyBase: 'DOGE', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 140 },
  EURUSD: { point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 10, lotStep: 0.01, minLot: 0.01, maxLot: 100, currencyBase: 'EUR', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 10 },
  GBPUSD: { point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 10, lotStep: 0.01, minLot: 0.01, maxLot: 100, currencyBase: 'GBP', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 15 },
  XAUUSD: { point: 0.01, digits: 2, contractSize: 100, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 100, currencyBase: 'XAU', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 30 },
  AAPL: { point: 0.01, digits: 2, contractSize: 1, tickValue: 1, lotStep: 1, minLot: 1, maxLot: 100_000, currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 1 },
  SPY: { point: 0.01, digits: 2, contractSize: 1, tickValue: 1, lotStep: 1, minLot: 1, maxLot: 100_000, currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 1 },
};

function schedule(
  days: Partial<Record<CanonicalSessionDay, CanonicalSessionInterval[]>>,
  timeZoneOffset = '+00:00',
): CanonicalSymbolSessions {
  const payload = { timeZoneOffset } as CanonicalSymbolSessions;
  for (const day of CANONICAL_SESSION_DAYS) payload[day] = days[day] ?? [];
  return payload;
}

beforeEach(() => {
  resetUserSymbols();
});

describe('catalog mechanics — pinned against the pre-catalog registry', () => {
  it('lists exactly the eleven starting symbols', () => {
    expect(listCatalogSymbols()).toEqual(Object.keys(PINNED_DEFAULTS));
  });

  for (const [symbol, expected] of Object.entries(PINNED_DEFAULTS)) {
    it(`${symbol} mechanics are unchanged`, () => {
      expect(getSymbolDefaults(symbol)).toEqual(expected);
    });
  }

  it('falls back to generic defaults for an unknown symbol', () => {
    expect(getSymbolDefaults('NOSUCHSYMBOL')).toEqual({
      point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
      lotStep: 0.01, minLot: 0.01, maxLot: 100_000,
      currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD',
      defaultSpread: 10,
    });
  });

  it('is case-insensitive', () => {
    expect(getSymbolDefaults('xauusd')).toEqual(PINNED_DEFAULTS.XAUUSD);
  });

  it('resolves the slash-separated spelling to the same contract', () => {
    expect(normalizeSymbolKey('xau/usd')).toBe('XAUUSD');
    expect(normalizeSymbolKey('  btc/usd ')).toBe('BTCUSD');
    expect(getSymbolDefaults('XAU/USD').contractSize).toBe(100);
    expect(getSymbolDefaults('BTC/USD')).toEqual(PINNED_DEFAULTS.BTCUSD);
  });
});

describe('catalog identity', () => {
  it('assigns the canonical lowercase asset class per instrument', () => {
    expect(getCatalogSymbol('BTCUSD')!.assetClass).toBe('crypto');
    expect(getCatalogSymbol('EURUSD')!.assetClass).toBe('forex');
    expect(getCatalogSymbol('XAUUSD')!.assetClass).toBe('commodity');
    expect(getCatalogSymbol('AAPL')!.assetClass).toBe('equity');
  });

  it('marks CFD-shaped rows and not stock-shaped rows', () => {
    expect(getCatalogSymbol('XAUUSD')!.isCfd).toBe(true);
    expect(getCatalogSymbol('EURUSD')!.isCfd).toBe(true);
    expect(getCatalogSymbol('BTCUSD')!.isCfd).toBe(true);
    expect(getCatalogSymbol('AAPL')!.isCfd).toBe(false);
    expect(getCatalogSymbol('SPY')!.isCfd).toBe(false);
  });

  it('carries provenance on every row', () => {
    for (const symbol of listCatalogSymbols()) {
      const row = getCatalogSymbol(symbol)!;
      expect(row.provenance.source).toBe('catalog');
    }
    expect(getCatalogSymbol('BTCUSD')!.provenance.venue).toBe('demotrader.net');
    expect(getCatalogSymbol('BTCUSD')!.provenance.asOf).toBe('2026-09-06');
  });

  it('looks up slash spellings too', () => {
    expect(getCatalogSymbol('XAU/USD')?.symbol).toBe('XAUUSD');
    expect(getCatalogSymbol('NOPE')).toBeNull();
  });
});

describe('catalog sessions', () => {
  it('ships the verified XAUUSD quote schedule and nothing invented elsewhere', () => {
    const xau = getCatalogSymbol('XAUUSD')!.sessions;
    expect(xau.quotes).not.toBeNull();
    expect(xau.quotes!.timeZoneOffset).toBe('+03:00');
    expect(xau.quotes!.mon).toEqual([{ start: '01:00', end: '23:59' }]);
    expect(xau.quotes!.fri).toEqual([{ start: '01:00', end: '23:59' }]);
    expect(xau.quotes!.sat).toEqual([]);
    expect(xau.quotes!.sun).toEqual([]);
    expect(xau.tradable).toBeNull();

    for (const symbol of ['ETHUSD', 'SOLUSD', 'XRPUSD', 'BNBUSD', 'DOGEUSD', 'EURUSD', 'GBPUSD', 'AAPL', 'SPY']) {
      expect(getCatalogSymbol(symbol)!.sessions).toEqual(NO_SESSIONS);
    }
  });

  it('ships the verified BTCUSD 24/7 schedule', () => {
    const btc = getCatalogSymbol('BTCUSD')!.sessions;
    expect(btc.quotes).not.toBeNull();
    for (const day of CANONICAL_SESSION_DAYS) {
      expect(btc.quotes![day]).toEqual([{ start: '00:00', end: '23:59' }]);
    }
  });
});

describe('resolveSymbol — unknown symbols', () => {
  it('reports known:false with generic mechanics and no provenance', () => {
    const r = resolveSymbol('XNOUSD');
    expect(r.known).toBe(false);
    expect(r.key).toBe('XNOUSD');
    expect(r.identity.assetClass).toBe('unknown');
    expect(r.identity.isCfd).toBe(false);
    expect(r.mechanics.contractSize).toBe(1);
    expect(r.provenance).toBeNull();
  });

  it('resolves the catalog rows as known', () => {
    const r = resolveSymbol('xau/usd');
    expect(r.known).toBe(true);
    expect(r.key).toBe('XAUUSD');
    expect(r.symbol).toBe('XAUUSD');
    expect(r.identity.assetClass).toBe('commodity');
    expect(r.mechanics.contractSize).toBe(100);
    expect(r.provenance?.source).toBe('catalog');
  });
});

describe('resolveSymbol — user layer', () => {
  it('lets a user definition supply a symbol the catalog does not carry', () => {
    registerUserSymbol('XNOUSD', {
      mechanics: { point: 0.01, digits: 2, contractSize: 100, lotStep: 0.01, minLot: 0.01, maxLot: 50, tickValue: 1 },
      identity: { assetClass: 'crypto', isCfd: true, currencyBase: 'XNO', currencyProfit: 'USD' },
      sessions: {
        quotes: schedule({ mon: [{ start: '00:00', end: '23:59' }], tue: [{ start: '00:00', end: '23:59' }] }),
        tradable: null,
      },
    });

    const r = resolveSymbol('XNOUSD');
    expect(r.known).toBe(true);
    expect(r.mechanics.contractSize).toBe(100);
    expect(r.mechanics.maxLot).toBe(50);
    expect(r.identity.assetClass).toBe('crypto');
    expect(r.identity.isCfd).toBe(true);
    expect(r.identity.currencyBase).toBe('XNO');
    expect(r.identity.currencyQuote).toBe('USD');
    expect(r.sessions.quotes).not.toBeNull();
    expect(r.provenance?.source).toBe('user');
    expect(getSymbolDefaults('XNOUSD').contractSize).toBe(100);
  });

  it('overrides catalog mechanics field-by-field and keeps catalog identity', () => {
    registerUserSymbol('XAUUSD', { mechanics: { contractSize: 50, point: 0.02 } });

    const r = resolveSymbol('XAUUSD');
    expect(r.mechanics.contractSize).toBe(50);
    expect(r.mechanics.point).toBe(0.02);
    expect(r.mechanics.digits).toBe(2); // untouched catalog value
    expect(r.identity.assetClass).toBe('commodity'); // catalog identity kept
    expect(r.identity.isCfd).toBe(true);
    expect(r.sessions.quotes).not.toBeNull(); // catalog sessions kept
    expect(getSymbolDefaults('XAUUSD').contractSize).toBe(50);
  });

  it('supports aliases', () => {
    registerUserSymbol('XNOUSD', {
      mechanics: { contractSize: 100 },
      aliases: ['NANO'],
    });
    expect(resolveSymbol('nano').key).toBe('NANO');
    expect(resolveSymbol('nano').symbol).toBe('XNOUSD');
    expect(resolveSymbol('nano').mechanics.contractSize).toBe(100);
    expect(getSymbolDefaults('NANO').contractSize).toBe(100);
  });

  it('isolates runs through resetUserSymbols()', () => {
    registerUserSymbol('XNOUSD', { mechanics: { contractSize: 100 } });
    expect(resolveSymbol('XNOUSD').known).toBe(true);

    resetUserSymbols();
    expect(resolveSymbol('XNOUSD').known).toBe(false);
    expect(resolveSymbol('XAUUSD').mechanics.contractSize).toBe(100);
  });

  it('re-registering replaces previous aliases', () => {
    registerUserSymbol('XNOUSD', { mechanics: { contractSize: 100 }, aliases: ['NANO'] });
    registerUserSymbol('XNOUSD', { mechanics: { contractSize: 100 } });
    expect(resolveSymbol('NANO').known).toBe(false);
  });

  it('keeps the legacy registerSymbol API working', () => {
    registerSymbol('CUSTOM', {
      point: 0.5, digits: 1, contractSize: 7, tickValue: 2,
      lotStep: 1, minLot: 1, maxLot: 10,
      currencyBase: 'AAA', currencyProfit: 'BBB', currencyMargin: 'BBB',
      defaultSpread: 3,
    });

    expect(getSymbolDefaults('CUSTOM')).toEqual({
      point: 0.5, digits: 1, contractSize: 7, tickValue: 2,
      lotStep: 1, minLot: 1, maxLot: 10,
      currencyBase: 'AAA', currencyProfit: 'BBB', currencyMargin: 'BBB',
      defaultSpread: 3,
    });
    expect(resolveSymbol('CUSTOM').identity.currencyQuote).toBe('BBB');
    expect(resolveSymbol('CUSTOM').identity.assetClass).toBe('unknown');
    expect(getRegisteredSymbols()).toContain('CUSTOM');
    expect(getRegisteredSymbols()).toContain('XAUUSD');
  });
});

describe('resolveSymbol — venue overlay', () => {
  it('lets venue mechanics win over the catalog while identity stays catalog-first', () => {
    const r = resolveSymbol('XAUUSD', {
      venue: { point: 0.02, contractSize: 10, assetClass: undefined, currencyBase: undefined },
    });
    expect(r.mechanics.point).toBe(0.02);
    expect(r.mechanics.contractSize).toBe(10);
    expect(r.mechanics.digits).toBe(2);
    expect(r.identity.assetClass).toBe('commodity');
    expect(r.identity.currencyBase).toBe('XAU');
    expect(r.provenance?.source).toBe('venue');
  });

  it('normalises a venue asset class into the canonical vocabulary', () => {
    const r = resolveSymbol('XYZ', { venue: { symbol: 'XYZ', assetClass: 'CRYPTO', point: 0.1 } });
    expect(r.known).toBe(true);
    expect(r.identity.assetClass).toBe('crypto');
    expect(r.mechanics.point).toBe(0.1);
  });

  it('lets a venue sessions pair override the catalog schedules', () => {
    const venueTradable = schedule({
      mon: [{ start: '08:00', end: '17:00' }],
    });
    const r = resolveSymbol('XAUUSD', { venue: { sessions: { tradable: venueTradable } } });
    expect(r.sessions.tradable).toBe(venueTradable);
    expect(r.sessions.quotes).not.toBeNull();
  });

  it('lets a user definition beat the venue', () => {
    registerUserSymbol('XAUUSD', { mechanics: { contractSize: 77 } });
    const r = resolveSymbol('XAUUSD', { venue: { contractSize: 10 } });
    expect(r.mechanics.contractSize).toBe(77);
  });
});

describe('sessionStatusAt', () => {
  // 2026-09-02 is a Wednesday, 09-05 a Saturday.
  const WED_2 = Date.UTC(2026, 8, 2);
  const SAT_5 = Date.UTC(2026, 8, 5);

  it('reports XAUUSD open on a Wednesday and closed on a Saturday', () => {
    const xau = getCatalogSymbol('XAUUSD')!.sessions;
    expect(sessionStatusAt(xau, WED_2 + 12 * 3600_000)).toBe('open');
    expect(sessionStatusAt(xau, SAT_5 + 12 * 3600_000)).toBe('closed');
  });

  it('reports a 24/7 symbol open all week (the midnight artifact is filtered)', () => {
    const btc = getCatalogSymbol('BTCUSD')!.sessions;
    expect(sessionStatusAt(btc, SAT_5 + 12 * 3600_000)).toBe('open');
  });

  it('treats a missing pair or schedule as always open', () => {
    expect(sessionStatusAt(null, WED_2)).toBe('open');
    expect(sessionStatusAt(NO_SESSIONS, WED_2)).toBe('open');
  });

  it('prefers the tradable schedule when present', () => {
    const quotes = schedule(
      Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [d, [{ start: '00:00', end: '23:59' }]])) as
        Record<CanonicalSessionDay, CanonicalSessionInterval[]>,
    );
    const tradable = schedule({
      mon: [{ start: '08:00', end: '17:00' }],
      tue: [{ start: '08:00', end: '17:00' }],
      wed: [{ start: '08:00', end: '17:00' }],
      thu: [{ start: '08:00', end: '17:00' }],
      fri: [{ start: '08:00', end: '17:00' }],
    });
    const pair = { quotes, tradable };
    expect(sessionStatusAt(pair, WED_2 + 12 * 3600_000)).toBe('open');
    expect(sessionStatusAt(pair, SAT_5 + 12 * 3600_000)).toBe('closed');
  });
});
