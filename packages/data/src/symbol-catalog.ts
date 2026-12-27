// ── Symbol Catalog — Canonical Instruments ────────────────────────────────────
// One table for symbol identity and contract mechanics, shared by the sim broker
// (backtests) and the live broker gateways.
//
// PROVENANCE IS PART OF THE DATA. The numbers below are one venue's contract
// shape, not universal truth: a live venue overlays its own mechanics when a
// symbol is resolved. Never "correct" a row without a venue pull, and record
// the pull in the row's provenance.
//
// Growing the starting set is a data-only change: add a row with a venue
// attestation. Nothing branches on assetClass or isCfd — the mechanics fields
// are the ones that move money (sizing, per-lot fees, swap, slippage in points,
// price digits).
//
// SESSIONS ARE VENUE-ONLY. The catalog ships no schedules and scripts cannot
// declare them: a resolved symbol's `sessions` comes solely from a live venue
// overlay (live gateways publish venue schedules, and live deployments read
// them to time rest/wake alarms). In backtests sessions are not reported at
// all — the bar loop only fires for candles that exist, so "no bar, no trade"
// already holds without a calendar.
//
// Resolution precedence is field-by-field: user-defined > venue > catalog. A
// symbol that none of the three knows resolves with `known: false`; the run
// boundary decides whether that is an error.

import { normalizeAssetClass, type CanonicalAssetClass } from './asset-class.ts';
import {
  NO_SESSIONS,
  type CanonicalSymbolSessionPair,
  type CanonicalSymbolSessions,
} from './sessions.ts';

// ── Record types ──────────────────────────────────────────────────────────────

/** Contract mechanics — the fields that move money. */
export interface SymbolMechanics {
  point: number;
  digits: number;
  contractSize: number;
  tickValue: number;
  lotStep: number;
  minLot: number;
  maxLot: number;
  /** Minimum order notional in quote currency (exchange NOTIONAL filter). 0 = no minimum. */
  minNotional: number;
  defaultSpread: number;
}

/** Descriptive identity of an instrument. */
export interface SymbolIdentity {
  assetClass: CanonicalAssetClass;
  /** True when the venue trades this as a contract for difference rather than the underlying. */
  isCfd: boolean;
  currencyBase: string;
  currencyQuote: string;
  currencyProfit: string;
  currencyMargin: string;
  description?: string;
}

/** Where a row's values came from. */
export interface SymbolProvenance {
  source: 'catalog' | 'user' | 'venue';
  venue?: string;
  asOf?: string;
  note?: string;
  /** Parent symbol when a user declaration was forked via `based_on`. */
  basedOn?: string;
}

/** A complete catalog row. */
export interface CanonicalSymbol extends SymbolIdentity, SymbolMechanics {
  /** Canonical key: uppercase, no separator. */
  symbol: string;
  aliases: string[];
  provenance: SymbolProvenance;
}

/** A partial definition supplied by a script (user layer). Unset fields fall through. */
export interface SymbolDefinitionInput {
  mechanics?: Partial<SymbolMechanics>;
  identity?: Partial<SymbolIdentity>;
  aliases?: string[];
  provenance?: SymbolProvenance;
}

/** A venue-supplied overlay at resolution time (broker instrument record shaped). */
export interface VenueSymbolRecord {
  symbol?: string;
  assetClass?: string;
  isCfd?: boolean;
  description?: string;
  point?: number;
  digits?: number;
  contractSize?: number;
  tickValue?: number;
  lotStep?: number;
  minLot?: number;
  maxLot?: number;
  minNotional?: number;
  defaultSpread?: number;
  currencyBase?: string;
  currencyQuote?: string;
  currencyProfit?: string;
  currencyMargin?: string;
  /** Venue-published schedules (live only). The sole source of sessions. */
  sessions?: Partial<CanonicalSymbolSessionPair> | CanonicalSymbolSessions | null;
}

/** Effective symbol after applying precedence. Always returned, even when unknown. */
export interface ResolvedSymbol {
  /** Normalised lookup key of the input (uppercase, separators stripped). */
  key: string;
  /** Canonical symbol spelling of the resolved entry (alias inputs map to it). */
  symbol: string;
  /** True when a user definition, a catalog row or a venue record supplied the symbol. */
  known: boolean;
  mechanics: SymbolMechanics;
  identity: SymbolIdentity;
  /** Venue-supplied schedules; `NO_SESSIONS` when no venue overlay declares any. */
  sessions: CanonicalSymbolSessionPair;
  provenance: SymbolProvenance | null;
}

// ── Generic fallback ──────────────────────────────────────────────────────────
// Engine-internal floor for unknown symbols. The run boundary refuses unknown
// symbols outright; this only keeps low-level engine calls well-defined.

export const GENERIC_SYMBOL_MECHANICS: SymbolMechanics = {
  point: 0.01,
  digits: 2,
  contractSize: 1,
  tickValue: 1,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 100_000,
  minNotional: 0,
  defaultSpread: 10,
};

// ── Provenance ────────────────────────────────────────────────────────────────
//
// The crypto rows below are read from the broker, not estimated — pulled from
// DemoTrader's ORMS instrument list
// (`GET {OMS_BASE_URL}/api/accounts/166/instruments`, the same endpoint and account
// the Bruno gateway uses in apps/brunogw-demotrader/src/orms-client.ts) on 2026-09-06,
// and mapped with the gateway's own field mapping in mappers.ts
// (`contractSize→contractSize`, `minSize→minLot`, `minIncrement→lotStep`,
// `maxOrderSize→maxLot`, `point`/`digits` verbatim). Re-run
// `node backtests/tools/symbol-catalog-fetch.mjs` to refresh, and
// `node backtests/tools/symbol-catalog-diff.mjs` to check these entries against the broker —
// it prints `ok` or `STALE: contractSize catalog=X broker=Y` per symbol.
//
// Two of these pulls changed behaviour, worth stating plainly:
//   - ETHUSD's contractSize is 10, not 1. A value of 1 made every
//     lots↔units conversion on ETH off by an order of magnitude
//     (sim-broker.ts size resolution, fee-strategies.ts per-lot fees, swap accrual).
//   - SOLUSD was absent entirely, so it fell through to generic defaults
//     (contractSize 1, point 0.01) while the broker's real SOL contract was 10 units
//     at 3 digits.
//
// The broker then reconfigured three crypto contracts later on the same day
// (2026-09-06): SOLUSD 10 → 100, XRPUSD 1000 → 10000, DOGEUSD 1000 → 100000. Only
// contractSize moved — point, digits, minSize, minIncrement and maxOrderSize are
// unchanged for all three. The practical effect is that a minimum 0.01-lot order is
// now roughly $100 of notional on each of them, so these values are a deliberate
// broker choice; re-check with the diff script before "correcting" them again.
//
// `defaultSpread` is in points (price units ÷ point), matching the XAUUSD/EURUSD
// convention, measured from `GET /api/symbols/quotes` the same day. Nothing in the
// repo reads the field today; it is informational. Note the sample was taken on a
// weekend with a thin book — DOGEUSD at 154 bps and XRPUSD at 39 bps are wide, and
// per-trade cost in bps *rises* with the beta of these names, so treat them as
// indicative rather than settled.
//
// The non-crypto rows (EURUSD, GBPUSD, XAUUSD, AAPL, SPY) are the pre-catalog
// registry rows: no venue pull is recorded for their mechanics.

const DEMO_TRADER_CRYPTO: SymbolProvenance = {
  source: 'catalog',
  venue: 'demotrader.net',
  asOf: '2026-09-06',
  note: 'DemoTrader ORMS instrument pull; re-check with the broker instrument diff before correcting',
};

const INITIAL_REGISTRY_ROW: SymbolProvenance = {
  source: 'catalog',
  note: 'initial registry row — no venue pull recorded',
};

const BTCUSD_PROVENANCE: SymbolProvenance = {
  source: 'catalog',
  venue: 'demotrader.net',
  asOf: '2026-09-06',
  note: 'mechanics: DemoTrader ORMS pull',
};

const XAUUSD_PROVENANCE: SymbolProvenance = {
  source: 'catalog',
  note: 'mechanics: initial registry row — no venue pull recorded',
};

// Binance spot USDT pairs: pulled from the public exchange API
// (`GET https://api.binance.com/api/v3/ticker/24hr` for the top-N USDT pairs by
// 24h quote volume, then `exchangeInfo` filters and `bookTicker`). Refresh with
// `node backtests/tools/binance-exchange-info.mjs --top 20` — it prints paste-ready
// rows. `lotStep`/`minLot`/`maxLot` are the LOT_SIZE filter (contractSize 1, so
// lot-space equals base units), `point`/`digits` come from PRICE_FILTER.tickSize,
// `minNotional` from the NOTIONAL filter. Slash spellings (BTC/USDT) resolve via
// normalizeSymbolKey; no alias row is needed.
const BINANCE_SPOT_PROVENANCE: SymbolProvenance = {
  source: 'catalog',
  venue: 'binance.com',
  asOf: '2026-12-27',
  note: 'top-20 USDT spot by 24h quoteVolume; exchangeInfo PRICE_FILTER/LOT_SIZE/NOTIONAL + bookTicker spread; re-pull with binance-exchange-info.mjs',
};

// ── The starting set (31 symbols) ─────────────────────────────────────────────
// Mechanics copied verbatim from the pre-catalog symbol registry plus the Binance
// spot USDT pull below. Identity is derived from the instrument itself; no row
// ships a session schedule — those are a live venue overlay only.

const CATALOG_ROWS: CanonicalSymbol[] = [
  {
    symbol: 'BTCUSD',
    aliases: [],
    assetClass: 'crypto',
    isCfd: true,
    currencyBase: 'BTC',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 10_000,
    minNotional: 0,
    defaultSpread: 2500,
    provenance: BTCUSD_PROVENANCE,
  },
  {
    symbol: 'ETHUSD',
    aliases: [],
    assetClass: 'crypto',
    isCfd: true,
    currencyBase: 'ETH',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.01,
    digits: 2,
    contractSize: 10,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 50_000,
    minNotional: 0,
    defaultSpread: 285,
    provenance: DEMO_TRADER_CRYPTO,
  },
  {
    symbol: 'SOLUSD',
    aliases: [],
    assetClass: 'crypto',
    isCfd: true,
    currencyBase: 'SOL',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.001,
    digits: 3,
    contractSize: 100,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 200_000,
    minNotional: 0,
    defaultSpread: 350,
    provenance: DEMO_TRADER_CRYPTO,
  },
  {
    symbol: 'XRPUSD',
    aliases: [],
    assetClass: 'crypto',
    isCfd: true,
    currencyBase: 'XRP',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.0001,
    digits: 4,
    contractSize: 10_000,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 200_000,
    minNotional: 0,
    defaultSpread: 55,
    provenance: DEMO_TRADER_CRYPTO,
  },
  {
    symbol: 'BNBUSD',
    aliases: [],
    assetClass: 'crypto',
    isCfd: true,
    currencyBase: 'BNB',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.01,
    digits: 2,
    contractSize: 100,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 50_000,
    minNotional: 0,
    defaultSpread: 150,
    provenance: DEMO_TRADER_CRYPTO,
  },
  {
    symbol: 'DOGEUSD',
    aliases: [],
    assetClass: 'crypto',
    isCfd: true,
    currencyBase: 'DOGE',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.00001,
    digits: 5,
    contractSize: 100_000,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 200_000,
    minNotional: 0,
    defaultSpread: 140,
    provenance: DEMO_TRADER_CRYPTO,
  },
  {
    symbol: 'EURUSD',
    aliases: [],
    assetClass: 'forex',
    isCfd: true,
    currencyBase: 'EUR',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.00001,
    digits: 5,
    contractSize: 100_000,
    tickValue: 10,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 100,
    minNotional: 0,
    defaultSpread: 10,
    provenance: INITIAL_REGISTRY_ROW,
  },
  {
    symbol: 'GBPUSD',
    aliases: [],
    assetClass: 'forex',
    isCfd: true,
    currencyBase: 'GBP',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.00001,
    digits: 5,
    contractSize: 100_000,
    tickValue: 10,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 100,
    minNotional: 0,
    defaultSpread: 15,
    provenance: INITIAL_REGISTRY_ROW,
  },
  {
    symbol: 'XAUUSD',
    aliases: [],
    assetClass: 'commodity',
    isCfd: true,
    currencyBase: 'XAU',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.01,
    digits: 2,
    contractSize: 100,
    tickValue: 1,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 100,
    minNotional: 0,
    defaultSpread: 30,
    provenance: XAUUSD_PROVENANCE,
  },
  {
    symbol: 'AAPL',
    aliases: [],
    assetClass: 'equity',
    isCfd: false,
    currencyBase: 'USD',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 1,
    lotStep: 1,
    minLot: 1,
    maxLot: 100_000,
    minNotional: 0,
    defaultSpread: 1,
    provenance: INITIAL_REGISTRY_ROW,
  },
  {
    symbol: 'SPY',
    aliases: [],
    assetClass: 'equity',
    isCfd: false,
    currencyBase: 'USD',
    currencyQuote: 'USD',
    currencyProfit: 'USD',
    currencyMargin: 'USD',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 1,
    lotStep: 1,
    minLot: 1,
    maxLot: 100_000,
    minNotional: 0,
    defaultSpread: 1,
    provenance: INITIAL_REGISTRY_ROW,
  },
  // ── Binance spot USDT pairs (top-20 by 24h quoteVolume, pulled 2026-12-27) ──
  {
    symbol: 'BTCUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'BTC',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 0.01,
    lotStep: 0.00001,
    minLot: 0.00001,
    maxLot: 9000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'ETHUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'ETH',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 0.01,
    lotStep: 0.0001,
    minLot: 0.0001,
    maxLot: 9000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'SOLUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'SOL',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 0.01,
    lotStep: 0.001,
    minLot: 0.001,
    maxLot: 90000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'ZECUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'ZEC',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.1,
    digits: 1,
    contractSize: 1,
    tickValue: 0.1,
    lotStep: 0.001,
    minLot: 0.001,
    maxLot: 90000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'XRPUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'XRP',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.0001,
    digits: 4,
    contractSize: 1,
    tickValue: 0.0001,
    lotStep: 0.1,
    minLot: 0.1,
    maxLot: 9222449,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'BNBUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'BNB',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.1,
    digits: 1,
    contractSize: 1,
    tickValue: 0.1,
    lotStep: 0.001,
    minLot: 0.001,
    maxLot: 900000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'TAOUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'TAO',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.1,
    digits: 1,
    contractSize: 1,
    tickValue: 0.1,
    lotStep: 0.0001,
    minLot: 0.0001,
    maxLot: 922327,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'NEARUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'NEAR',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.001,
    digits: 3,
    contractSize: 1,
    tickValue: 0.001,
    lotStep: 0.1,
    minLot: 0.1,
    maxLot: 900000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'STRKUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'STRK',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.00001,
    digits: 5,
    contractSize: 1,
    tickValue: 0.00001,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 92141578,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'UNIUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'UNI',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.001,
    digits: 3,
    contractSize: 1,
    tickValue: 0.001,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 90000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'ENAUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'ENA',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.0001,
    digits: 4,
    contractSize: 1,
    tickValue: 0.0001,
    lotStep: 0.01,
    minLot: 0.01,
    maxLot: 92141578,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'UUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'U',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.00001,
    digits: 5,
    contractSize: 1,
    tickValue: 0.00001,
    lotStep: 1,
    minLot: 1,
    maxLot: 10000000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'DOGEUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'DOGE',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.00001,
    digits: 5,
    contractSize: 1,
    tickValue: 0.00001,
    lotStep: 1,
    minLot: 1,
    maxLot: 9000000,
    minNotional: 1,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'PUMPUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'PUMP',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.000001,
    digits: 6,
    contractSize: 1,
    tickValue: 0.000001,
    lotStep: 1,
    minLot: 1,
    maxLot: 913205152,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'SAHARAUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'SAHARA',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.00001,
    digits: 5,
    contractSize: 1,
    tickValue: 0.00001,
    lotStep: 1,
    minLot: 1,
    maxLot: 913205152,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'LTCUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'LTC',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 0.01,
    lotStep: 0.001,
    minLot: 0.001,
    maxLot: 90000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'BIGTIMEUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'BIGTIME',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.00001,
    digits: 5,
    contractSize: 1,
    tickValue: 0.00001,
    lotStep: 1,
    minLot: 1,
    maxLot: 8384883677,
    minNotional: 5,
    defaultSpread: 2,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'HYPEUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'HYPE',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.01,
    digits: 2,
    contractSize: 1,
    tickValue: 0.01,
    lotStep: 0.001,
    minLot: 0.001,
    maxLot: 9222449,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'PEPEUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'PEPE',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.00000001,
    digits: 8,
    contractSize: 1,
    tickValue: 0.00000001,
    lotStep: 1,
    minLot: 1,
    maxLot: 92233720368,
    minNotional: 1,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
  {
    symbol: 'ADAUSDT',
    aliases: [],
    assetClass: 'crypto',
    isCfd: false,
    currencyBase: 'ADA',
    currencyQuote: 'USDT',
    currencyProfit: 'USDT',
    currencyMargin: 'USDT',
    point: 0.0001,
    digits: 4,
    contractSize: 1,
    tickValue: 0.0001,
    lotStep: 0.1,
    minLot: 0.1,
    maxLot: 900000,
    minNotional: 5,
    defaultSpread: 1,
    provenance: BINANCE_SPOT_PROVENANCE,
  },
];

// ── Symbol key normalisation ──────────────────────────────────────────────────

/**
 * Normalise a symbol into its lookup key: trimmed, uppercased, separators
 * stripped. Used for lookup only — the author's spelling is preserved wherever
 * the symbol is displayed or stored.
 */
export function normalizeSymbolKey(raw: string): string {
  return String(raw ?? '').trim().toUpperCase().replace(/\//g, '');
}

// ── Indexes ───────────────────────────────────────────────────────────────────

const CATALOG_BY_KEY = new Map<string, CanonicalSymbol>();
const CATALOG_ALIAS_INDEX = new Map<string, string>();

for (const row of CATALOG_ROWS) {
  const key = normalizeSymbolKey(row.symbol);
  CATALOG_BY_KEY.set(key, row);
  for (const alias of row.aliases) {
    const aliasKey = normalizeSymbolKey(alias);
    if (aliasKey && aliasKey !== key) CATALOG_ALIAS_INDEX.set(aliasKey, key);
  }
}

interface UserSymbolEntry {
  definition: SymbolDefinitionInput;
  aliasKeys: string[];
}

interface SymbolLayer {
  entries: Map<string, UserSymbolEntry>;
  aliases: Map<string, string>;
}

/**
 * Two user layers, differing only in lifetime:
 *   - script layer — declarations from the current script (candles({ instruments })).
 *     Cleared by resetUserSymbols() at the start of every run preparation.
 *   - host layer — programmatic registrations (registerHostSymbol / the legacy
 *     registerSymbol). Persistent, so a host that defines its own symbols does
 *     not lose them when a script is prepared.
 */
const SCRIPT_LAYER: SymbolLayer = { entries: new Map(), aliases: new Map() };
const HOST_LAYER: SymbolLayer = { entries: new Map(), aliases: new Map() };
const resolveCache = new Map<string, ResolvedSymbol>();

function layerKeyFor(layer: SymbolLayer, key: string): string | null {
  if (layer.entries.has(key)) return key;
  return layer.aliases.get(key) ?? null;
}

function catalogKeyFor(key: string): string {
  return CATALOG_BY_KEY.has(key) ? key : (CATALOG_ALIAS_INDEX.get(key) ?? key);
}

// ── Catalog access ────────────────────────────────────────────────────────────

/** Built-in catalog row for a symbol, or null. Normalises the lookup key. */
export function getCatalogSymbol(raw: string): CanonicalSymbol | null {
  const key = normalizeSymbolKey(raw);
  if (!key) return null;
  return CATALOG_BY_KEY.get(catalogKeyFor(key)) ?? null;
}

/** Canonical keys of the built-in catalog, in catalog order. */
export function listCatalogSymbols(): string[] {
  return Array.from(CATALOG_BY_KEY.keys());
}

/** Canonical keys of the built-in catalog plus any user-defined symbols. */
export function listKnownSymbols(): string[] {
  const keys = new Set<string>(CATALOG_BY_KEY.keys());
  for (const key of SCRIPT_LAYER.entries.keys()) keys.add(key);
  for (const key of HOST_LAYER.entries.keys()) keys.add(key);
  return Array.from(keys);
}

// ── User layers ───────────────────────────────────────────────────────────────

function registerInLayer(layer: SymbolLayer, symbol: string, definition: SymbolDefinitionInput): void {
  const key = normalizeSymbolKey(symbol);
  if (!key) throw new Error('registerUserSymbol: symbol must be a non-empty string');

  const previous = layer.entries.get(key);
  if (previous) {
    for (const aliasKey of previous.aliasKeys) {
      if (layer.aliases.get(aliasKey) === key) layer.aliases.delete(aliasKey);
    }
  }

  const aliasKeys: string[] = [];
  for (const alias of definition.aliases ?? []) {
    const aliasKey = normalizeSymbolKey(alias);
    if (!aliasKey || aliasKey === key) continue;
    layer.aliases.set(aliasKey, key);
    aliasKeys.push(aliasKey);
  }

  layer.entries.set(key, { definition, aliasKeys });
  resolveCache.clear();
}

/**
 * Register a script-defined symbol for the current run. The definition is
 * partial: any field left out falls through to the host layer, an optional
 * venue overlay and the catalog. Cleared by `resetUserSymbols()` when the next
 * run is prepared, so definitions never leak between runs.
 */
export function registerUserSymbol(symbol: string, definition: SymbolDefinitionInput): void {
  registerInLayer(SCRIPT_LAYER, symbol, definition);
}

/**
 * Register a host-level symbol definition. Persistent — it survives
 * `resetUserSymbols()`, so a host can extend the catalog for every run it hosts.
 */
export function registerHostSymbol(symbol: string, definition: SymbolDefinitionInput): void {
  registerInLayer(HOST_LAYER, symbol, definition);
}

/** Drop every script-defined symbol. Host-registered symbols and the catalog stay. */
export function resetUserSymbols(): void {
  SCRIPT_LAYER.entries.clear();
  SCRIPT_LAYER.aliases.clear();
  resolveCache.clear();
}

// ── Resolution ────────────────────────────────────────────────────────────────

function isSessionSchedule(value: unknown): value is CanonicalSymbolSessions {
  return !!value && typeof value === 'object' && 'timeZoneOffset' in (value as object);
}

function normalizeVenueSessions(
  input: VenueSymbolRecord['sessions'],
): { quotes: CanonicalSymbolSessions | null; tradable: CanonicalSymbolSessions | null } | null {
  if (!input) return null;
  if (isSessionSchedule(input)) return { quotes: input, tradable: null };
  const pair = input as Partial<CanonicalSymbolSessionPair>;
  const quotes = pair.quotes ?? null;
  const tradable = pair.tradable ?? null;
  if (!quotes && !tradable) return null;
  return { quotes, tradable };
}

function buildResolved(
  key: string,
  venue: VenueSymbolRecord | null,
  scriptLayer: SymbolLayer | null = SCRIPT_LAYER,
): ResolvedSymbol {
  const scriptKey = scriptLayer ? layerKeyFor(scriptLayer, key) : null;
  const hostKey = layerKeyFor(HOST_LAYER, key);
  const scriptDef =
    scriptKey && scriptLayer ? (scriptLayer.entries.get(scriptKey)?.definition ?? null) : null;
  const hostDef = hostKey ? (HOST_LAYER.entries.get(hostKey)?.definition ?? null) : null;
  const catalog = CATALOG_BY_KEY.get(catalogKeyFor(key)) ?? null;

  const mechanic = (
    field: keyof SymbolMechanics,
    venueValue: number | undefined,
    catalogValue: number | undefined,
  ): number =>
    scriptDef?.mechanics?.[field] ??
    hostDef?.mechanics?.[field] ??
    venueValue ??
    catalogValue ??
    GENERIC_SYMBOL_MECHANICS[field];

  const mechanics: SymbolMechanics = {
    point: mechanic('point', venue?.point, catalog?.point),
    digits: mechanic('digits', venue?.digits, catalog?.digits),
    contractSize: mechanic('contractSize', venue?.contractSize, catalog?.contractSize),
    tickValue: mechanic('tickValue', venue?.tickValue, catalog?.tickValue),
    lotStep: mechanic('lotStep', venue?.lotStep, catalog?.lotStep),
    minLot: mechanic('minLot', venue?.minLot, catalog?.minLot),
    maxLot: mechanic('maxLot', venue?.maxLot, catalog?.maxLot),
    minNotional: mechanic('minNotional', venue?.minNotional, catalog?.minNotional),
    defaultSpread: mechanic('defaultSpread', venue?.defaultSpread, catalog?.defaultSpread),
  };

  const assetClass = normalizeAssetClass(
    scriptDef?.identity?.assetClass ??
      hostDef?.identity?.assetClass ??
      venue?.assetClass ??
      catalog?.assetClass,
  );
  const isCfd =
    scriptDef?.identity?.isCfd ?? hostDef?.identity?.isCfd ?? venue?.isCfd ?? catalog?.isCfd ?? false;
  const currencyProfit =
    scriptDef?.identity?.currencyProfit ??
    hostDef?.identity?.currencyProfit ??
    venue?.currencyProfit ??
    catalog?.currencyProfit ??
    'USD';
  const currencyBase =
    scriptDef?.identity?.currencyBase ??
    hostDef?.identity?.currencyBase ??
    venue?.currencyBase ??
    catalog?.currencyBase ??
    currencyProfit;
  const currencyQuote =
    scriptDef?.identity?.currencyQuote ??
    hostDef?.identity?.currencyQuote ??
    venue?.currencyQuote ??
    catalog?.currencyQuote ??
    currencyProfit;
  const currencyMargin =
    scriptDef?.identity?.currencyMargin ??
    hostDef?.identity?.currencyMargin ??
    venue?.currencyMargin ??
    catalog?.currencyMargin ??
    currencyProfit;
  const description =
    scriptDef?.identity?.description ??
    hostDef?.identity?.description ??
    venue?.description ??
    catalog?.description;

  // Sessions are venue-only: catalog rows and script definitions carry none.
  const sessions = normalizeVenueSessions(venue?.sessions) ?? NO_SESSIONS;

  const userDef = scriptDef ?? hostDef ?? null;
  const provenance: SymbolProvenance | null = userDef
    ? (userDef.provenance ?? { source: 'user' })
    : venue
      ? { source: 'venue' }
      : catalog
        ? catalog.provenance
        : null;

  const symbol = userDef
    ? (scriptKey ?? hostKey ?? key)
    : catalog
      ? catalog.symbol
      : venue?.symbol
        ? normalizeSymbolKey(venue.symbol)
        : key;

  return {
    key,
    symbol,
    known: Boolean(userDef || catalog || venue),
    mechanics,
    identity: {
      assetClass,
      isCfd,
      currencyBase,
      currencyQuote,
      currencyProfit,
      currencyMargin,
      ...(description !== undefined ? { description } : {}),
    },
    sessions,
    provenance,
  };
}

/**
 * Resolve a symbol against user definitions, an optional venue overlay and the
 * built-in catalog — in that order of precedence. Never throws: an unknown
 * symbol resolves with `known: false` and generic mechanics, and the caller
 * decides whether to refuse it.
 */
export function resolveSymbol(
  raw: string,
  ctx?: { venue?: VenueSymbolRecord | null },
): ResolvedSymbol {
  const key = normalizeSymbolKey(raw);
  const venue = ctx?.venue ?? null;
  if (!venue) {
    const cached = resolveCache.get(key);
    if (cached) return cached;
  }
  const resolved = buildResolved(key, venue);
  if (!venue) resolveCache.set(key, resolved);
  return resolved;
}

/**
 * Resolve against HOST + VENUE + CATALOG only — never the script layer. Used
 * for `based_on` fork parents, so neither a previous run's stale script
 * definitions nor same-script siblings can be inherited. Not cached, because
 * the resolve cache is script-layer-aware.
 */
export function resolveBaseSymbol(
  raw: string,
  ctx?: { venue?: VenueSymbolRecord | null },
): ResolvedSymbol {
  return buildResolved(normalizeSymbolKey(raw), ctx?.venue ?? null, null);
}
