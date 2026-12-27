// Canonical symbol catalog: pinned mechanics, identity, user layer and the
// resolver's precedence (user > venue > catalog). Sessions are venue-only.

import { beforeEach, describe, expect, it } from 'vitest';
import {
  CANONICAL_SESSION_DAYS,
  NO_SESSIONS,
  getCatalogSymbol,
  getRegisteredSymbols,
  getSymbolDefaults,
  listCatalogSymbols,
  normalizeSymbolKey,
  registerHostSymbol,
  registerSymbol,
  registerUserSymbol,
  resetUserSymbols,
  resolveBaseSymbol,
  resolveSymbol,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
} from '../src/index.ts';

/** The catalog rows, pinned field-by-field. */
const PINNED_DEFAULTS: Record<string, {
  point: number; digits: number; contractSize: number; tickValue: number;
  lotStep: number; minLot: number; maxLot: number; minNotional: number;
  currencyBase: string; currencyProfit: string; currencyMargin: string; defaultSpread: number;
}> = {
  BTCUSD: { point: 0.01, digits: 2, contractSize: 1, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 10_000, minNotional: 0, currencyBase: 'BTC', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 2500 },
  ETHUSD: { point: 0.01, digits: 2, contractSize: 10, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 50_000, minNotional: 0, currencyBase: 'ETH', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 285 },
  SOLUSD: { point: 0.001, digits: 3, contractSize: 100, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 200_000, minNotional: 0, currencyBase: 'SOL', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 350 },
  XRPUSD: { point: 0.0001, digits: 4, contractSize: 10_000, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 200_000, minNotional: 0, currencyBase: 'XRP', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 55 },
  BNBUSD: { point: 0.01, digits: 2, contractSize: 100, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 50_000, minNotional: 0, currencyBase: 'BNB', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 150 },
  DOGEUSD: { point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 200_000, minNotional: 0, currencyBase: 'DOGE', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 140 },
  EURUSD: { point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 10, lotStep: 0.01, minLot: 0.01, maxLot: 100, minNotional: 0, currencyBase: 'EUR', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 10 },
  GBPUSD: { point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 10, lotStep: 0.01, minLot: 0.01, maxLot: 100, minNotional: 0, currencyBase: 'GBP', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 15 },
  XAUUSD: { point: 0.01, digits: 2, contractSize: 100, tickValue: 1, lotStep: 0.01, minLot: 0.01, maxLot: 100, minNotional: 0, currencyBase: 'XAU', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 30 },
  AAPL: { point: 0.01, digits: 2, contractSize: 1, tickValue: 1, lotStep: 1, minLot: 1, maxLot: 100_000, minNotional: 0, currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 1 },
  SPY: { point: 0.01, digits: 2, contractSize: 1, tickValue: 1, lotStep: 1, minLot: 1, maxLot: 100_000, minNotional: 0, currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD', defaultSpread: 1 },
  // Binance spot USDT pairs — top-20 by 24h quoteVolume, pulled 2026-12-27.
  BTCUSDT: { point: 0.01, digits: 2, contractSize: 1, tickValue: 0.01, lotStep: 0.00001, minLot: 0.00001, maxLot: 9000, minNotional: 5, currencyBase: 'BTC', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  ETHUSDT: { point: 0.01, digits: 2, contractSize: 1, tickValue: 0.01, lotStep: 0.0001, minLot: 0.0001, maxLot: 9000, minNotional: 5, currencyBase: 'ETH', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  SOLUSDT: { point: 0.01, digits: 2, contractSize: 1, tickValue: 0.01, lotStep: 0.001, minLot: 0.001, maxLot: 90000, minNotional: 5, currencyBase: 'SOL', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  ZECUSDT: { point: 0.1, digits: 1, contractSize: 1, tickValue: 0.1, lotStep: 0.001, minLot: 0.001, maxLot: 90000, minNotional: 5, currencyBase: 'ZEC', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  XRPUSDT: { point: 0.0001, digits: 4, contractSize: 1, tickValue: 0.0001, lotStep: 0.1, minLot: 0.1, maxLot: 9222449, minNotional: 5, currencyBase: 'XRP', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  BNBUSDT: { point: 0.1, digits: 1, contractSize: 1, tickValue: 0.1, lotStep: 0.001, minLot: 0.001, maxLot: 900000, minNotional: 5, currencyBase: 'BNB', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  TAOUSDT: { point: 0.1, digits: 1, contractSize: 1, tickValue: 0.1, lotStep: 0.0001, minLot: 0.0001, maxLot: 922327, minNotional: 5, currencyBase: 'TAO', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  NEARUSDT: { point: 0.001, digits: 3, contractSize: 1, tickValue: 0.001, lotStep: 0.1, minLot: 0.1, maxLot: 900000, minNotional: 5, currencyBase: 'NEAR', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  STRKUSDT: { point: 0.00001, digits: 5, contractSize: 1, tickValue: 0.00001, lotStep: 0.01, minLot: 0.01, maxLot: 92141578, minNotional: 5, currencyBase: 'STRK', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  UNIUSDT: { point: 0.001, digits: 3, contractSize: 1, tickValue: 0.001, lotStep: 0.01, minLot: 0.01, maxLot: 90000, minNotional: 5, currencyBase: 'UNI', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  ENAUSDT: { point: 0.0001, digits: 4, contractSize: 1, tickValue: 0.0001, lotStep: 0.01, minLot: 0.01, maxLot: 92141578, minNotional: 5, currencyBase: 'ENA', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  UUSDT: { point: 0.00001, digits: 5, contractSize: 1, tickValue: 0.00001, lotStep: 1, minLot: 1, maxLot: 10000000, minNotional: 5, currencyBase: 'U', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  DOGEUSDT: { point: 0.00001, digits: 5, contractSize: 1, tickValue: 0.00001, lotStep: 1, minLot: 1, maxLot: 9000000, minNotional: 1, currencyBase: 'DOGE', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  PUMPUSDT: { point: 0.000001, digits: 6, contractSize: 1, tickValue: 0.000001, lotStep: 1, minLot: 1, maxLot: 913205152, minNotional: 5, currencyBase: 'PUMP', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  SAHARAUSDT: { point: 0.00001, digits: 5, contractSize: 1, tickValue: 0.00001, lotStep: 1, minLot: 1, maxLot: 913205152, minNotional: 5, currencyBase: 'SAHARA', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  LTCUSDT: { point: 0.01, digits: 2, contractSize: 1, tickValue: 0.01, lotStep: 0.001, minLot: 0.001, maxLot: 90000, minNotional: 5, currencyBase: 'LTC', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  BIGTIMEUSDT: { point: 0.00001, digits: 5, contractSize: 1, tickValue: 0.00001, lotStep: 1, minLot: 1, maxLot: 8384883677, minNotional: 5, currencyBase: 'BIGTIME', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 2 },
  HYPEUSDT: { point: 0.01, digits: 2, contractSize: 1, tickValue: 0.01, lotStep: 0.001, minLot: 0.001, maxLot: 9222449, minNotional: 5, currencyBase: 'HYPE', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  PEPEUSDT: { point: 0.00000001, digits: 8, contractSize: 1, tickValue: 0.00000001, lotStep: 1, minLot: 1, maxLot: 92233720368, minNotional: 1, currencyBase: 'PEPE', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
  ADAUSDT: { point: 0.0001, digits: 4, contractSize: 1, tickValue: 0.0001, lotStep: 0.1, minLot: 0.1, maxLot: 900000, minNotional: 5, currencyBase: 'ADA', currencyProfit: 'USDT', currencyMargin: 'USDT', defaultSpread: 1 },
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
  it('lists exactly the thirty-one starting symbols', () => {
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
      lotStep: 0.01, minLot: 0.01, maxLot: 100_000, minNotional: 0,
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

describe('catalog rows carry no session schedule', () => {
  it('never ships sessions on a catalog row', () => {
    for (const symbol of listCatalogSymbols()) {
      expect('sessions' in getCatalogSymbol(symbol)!).toBe(false);
    }
  });

  it('resolves with NO_SESSIONS when no venue overlay declares any', () => {
    expect(resolveSymbol('XAUUSD').sessions).toEqual(NO_SESSIONS);
    expect(resolveSymbol('BTCUSD').sessions).toEqual(NO_SESSIONS);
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
    });

    const r = resolveSymbol('XNOUSD');
    expect(r.known).toBe(true);
    expect(r.mechanics.contractSize).toBe(100);
    expect(r.mechanics.maxLot).toBe(50);
    expect(r.identity.assetClass).toBe('crypto');
    expect(r.identity.isCfd).toBe(true);
    expect(r.identity.currencyBase).toBe('XNO');
    expect(r.identity.currencyQuote).toBe('USD');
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
    expect(r.sessions).toEqual(NO_SESSIONS); // catalog ships no session schedule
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
      lotStep: 1, minLot: 1, maxLot: 10, minNotional: 0,
      currencyBase: 'AAA', currencyProfit: 'BBB', currencyMargin: 'BBB',
      defaultSpread: 3,
    });
    expect(resolveSymbol('CUSTOM').identity.currencyQuote).toBe('BBB');
    expect(resolveSymbol('CUSTOM').identity.assetClass).toBe('unknown');
    expect(getRegisteredSymbols()).toContain('CUSTOM');
    expect(getRegisteredSymbols()).toContain('XAUUSD');
  });

  it('lets registerSymbol set minNotional explicitly', () => {
    registerSymbol('CUSTOM', {
      point: 0.5, digits: 1, contractSize: 7, tickValue: 2,
      lotStep: 1, minLot: 1, maxLot: 10, minNotional: 25,
      currencyBase: 'AAA', currencyProfit: 'BBB', currencyMargin: 'BBB',
      defaultSpread: 3,
    });
    expect(getSymbolDefaults('CUSTOM').minNotional).toBe(25);
  });

  it('lets a user definition override minNotional', () => {
    registerUserSymbol('BTCUSDT', { mechanics: { minNotional: 10 } });
    expect(resolveSymbol('BTCUSDT').mechanics.minNotional).toBe(10);
  });

  it('lets a venue overlay override minNotional over the catalog', () => {
    expect(resolveSymbol('BTCUSDT', { venue: { minNotional: 20 } }).mechanics.minNotional).toBe(20);
    expect(resolveSymbol('BTCUSDT').mechanics.minNotional).toBe(5);
  });
});

describe('catalog identity — Binance spot rows', () => {
  it('carries Binance provenance on the USDT pairs', () => {
    const row = getCatalogSymbol('BTCUSDT')!;
    expect(row.provenance.venue).toBe('binance.com');
    expect(row.provenance.asOf).toBe('2026-12-27');
    expect(row.assetClass).toBe('crypto');
    expect(row.isCfd).toBe(false);
    expect(row.contractSize).toBe(1);
  });

  it('resolves the slash-separated BTC/USDT spelling to BTCUSDT', () => {
    expect(normalizeSymbolKey('btc/usdt')).toBe('BTCUSDT');
    expect(resolveSymbol('BTC/USDT').symbol).toBe('BTCUSDT');
    expect(getSymbolDefaults('BTC/USDT')).toEqual(PINNED_DEFAULTS.BTCUSDT);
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

  it('takes sessions from the venue overlay alone (no catalog fallback)', () => {
    const venueTradable = schedule({
      mon: [{ start: '08:00', end: '17:00' }],
    });
    const r = resolveSymbol('XAUUSD', { venue: { sessions: { tradable: venueTradable } } });
    expect(r.sessions.tradable).toBe(venueTradable);
    expect(r.sessions.quotes).toBeNull();
  });

  it('lets a user definition beat the venue', () => {
    registerUserSymbol('XAUUSD', { mechanics: { contractSize: 77 } });
    const r = resolveSymbol('XAUUSD', { venue: { contractSize: 10 } });
    expect(r.mechanics.contractSize).toBe(77);
  });
});

describe('resolveBaseSymbol — fork parent lookup', () => {
  it('ignores a script-layer definition (neither sibling nor stale run)', () => {
    registerUserSymbol('XNOUSD', { mechanics: { contractSize: 100 } });
    expect(resolveSymbol('XNOUSD').known).toBe(true);
    expect(resolveBaseSymbol('XNOUSD').known).toBe(false);
  });

  it('sees host-layer definitions', () => {
    registerHostSymbol('HOSTONLY', { mechanics: { contractSize: 7 } });
    const base = resolveBaseSymbol('HOSTONLY');
    expect(base.known).toBe(true);
    expect(base.mechanics.contractSize).toBe(7);
  });

  it('resolves catalog symbols and their aliases', () => {
    const base = resolveBaseSymbol('xau/usd');
    expect(base.known).toBe(true);
    expect(base.symbol).toBe('XAUUSD');
    expect(base.mechanics.contractSize).toBe(100);
    expect(base.identity.assetClass).toBe('commodity');
  });

  it('reports known:false for an unknown parent', () => {
    expect(resolveBaseSymbol('NOPE').known).toBe(false);
  });

  it('does not read or poison the script-aware resolve cache', () => {
    registerUserSymbol('XAUUSD', { mechanics: { contractSize: 50 } });
    expect(resolveSymbol('XAUUSD').mechanics.contractSize).toBe(50); // cache populated
    expect(resolveBaseSymbol('XAUUSD').mechanics.contractSize).toBe(100); // ignores cache
    registerUserSymbol('XNOUSD', { mechanics: { contractSize: 100 } });
    resolveBaseSymbol('XNOUSD');
    expect(resolveSymbol('XNOUSD').known).toBe(true); // base lookup did not cache known:false
  });
});
