// ── Symbol Registry — Contract Metadata ──────────────────────────────────────────
// Static contract metadata for well-known symbols.
// Extensible: users can register custom symbols or override defaults.

export interface SymbolDefaults {
  point: number;            // minimum price movement
  digits: number;           // decimal digits for display
  contractSize: number;     // units per lot (1 for crypto/stocks, 100000 for forex)
  tickValue: number;        // value per tick in profit currency
  lotStep: number;          // minimum lot increment
  minLot: number;           // minimum allowed lot size
  maxLot: number;           // maximum allowed lot size
  currencyBase: string;     // base currency (e.g. "BTC" for BTCUSD)
  currencyProfit: string;   // profit currency (e.g. "USD" for BTCUSD)
  currencyMargin: string;   // margin currency (e.g. "USD" for BTCUSD)
  defaultSpread: number;    // default spread in points
}

// ── Generic Fallback ──────────────────────────────────────────────────────────────

const GENERIC_DEFAULTS: SymbolDefaults = {
  point: 0.01,
  digits: 2,
  contractSize: 1,
  tickValue: 1,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 100_000,
  currencyBase: 'USD',
  currencyProfit: 'USD',
  currencyMargin: 'USD',
  defaultSpread: 10,
};

// ── Registry ──────────────────────────────────────────────────────────────────────
//
// The crypto entries below are read from the broker, not estimated — pulled from
// DemoTrader's ORMS instrument list
// (`GET {OMS_BASE_URL}/api/accounts/166/instruments`, the same endpoint and account
// the Bruno gateway uses in apps/brunogw-demotrader/src/orms-client.ts) on 2026-09-06,
// and mapped with the gateway's own field mapping in mappers.ts
// (`contractSize→contractSize`, `minSize→minLot`, `minIncrement→lotStep`,
// `maxOrderSize→maxLot`, `point`/`digits` verbatim). Re-run
// `node temp/broker-instrument-fetch.mjs` to refresh, and
// `node temp/broker-instrument-diff.mjs` to check these entries against the broker —
// it prints `ok` or `STALE: contractSize registry=X broker=Y` per symbol.
//
// Two of these pulls changed behaviour, worth stating plainly:
//   - ETHUSD's contractSize is 10, not 1. The previous value of 1 made every
//     lots↔units conversion on ETH off by an order of magnitude
//     (sim-broker.ts size resolution, fee-strategies.ts per-lot fees, swap accrual).
//   - SOLUSD was absent entirely, so it fell through to GENERIC_DEFAULTS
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
const SYMBOL_REGISTRY = new Map<string, SymbolDefaults>([
  ['BTCUSD', {
    point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 10_000,
    currencyBase: 'BTC', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 2500,        // $25.00 at bid 79835
  }],
  ['ETHUSD', {
    point: 0.01, digits: 2, contractSize: 10, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 50_000,
    currencyBase: 'ETH', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 285,         // $2.85 at bid 2506.60
  }],
  ['SOLUSD', {
    point: 0.001, digits: 3, contractSize: 100, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 200_000,
    currencyBase: 'SOL', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 350,         // $0.350 at bid 105.448 = 33 bps
  }],
  ['XRPUSD', {
    point: 0.0001, digits: 4, contractSize: 10_000, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 200_000,
    currencyBase: 'XRP', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 55,          // $0.0055 at bid 1.4171 = 39 bps
  }],
  ['BNBUSD', {
    point: 0.01, digits: 2, contractSize: 100, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 50_000,
    currencyBase: 'BNB', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 150,         // $1.50 at bid 760.15 = 20 bps
  }],
  ['DOGEUSD', {
    point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 200_000,
    currencyBase: 'DOGE', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 140,         // $0.00140 at bid 0.09065 = 154 bps
  }],
  ['EURUSD', {
    point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 10,
    lotStep: 0.01, minLot: 0.01, maxLot: 100,
    currencyBase: 'EUR', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 10,
  }],
  ['GBPUSD', {
    point: 0.00001, digits: 5, contractSize: 100_000, tickValue: 10,
    lotStep: 0.01, minLot: 0.01, maxLot: 100,
    currencyBase: 'GBP', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 15,
  }],
  ['XAUUSD', {
    point: 0.01, digits: 2, contractSize: 100, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 100,
    currencyBase: 'XAU', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 30,
  }],
  ['AAPL', {
    point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
    lotStep: 1, minLot: 1, maxLot: 100_000,
    currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 1,
  }],
  ['SPY', {
    point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
    lotStep: 1, minLot: 1, maxLot: 100_000,
    currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 1,
  }],
]);

// ── Lookup ────────────────────────────────────────────────────────────────────────

/**
 * Look up symbol defaults from the static registry.
 * Case-insensitive. Returns a generic fallback for unknown symbols.
 */
export function getSymbolDefaults(symbol: string): SymbolDefaults {
  const key = symbol.toUpperCase();
  return SYMBOL_REGISTRY.get(key) ?? GENERIC_DEFAULTS;
}

/**
 * Register a custom symbol or override an existing one.
 * Allows users to extend the symbol registry with their own instruments.
 */
export function registerSymbol(symbol: string, defaults: SymbolDefaults): void {
  SYMBOL_REGISTRY.set(symbol.toUpperCase(), defaults);
}

/**
 * Register multiple custom symbols at once.
 */
export function registerSymbols(symbols: Record<string, SymbolDefaults>): void {
  for (const [symbol, defaults] of Object.entries(symbols)) {
    SYMBOL_REGISTRY.set(symbol.toUpperCase(), defaults);
  }
}

/**
 * Get all registered symbols.
 */
export function getRegisteredSymbols(): string[] {
  return Array.from(SYMBOL_REGISTRY.keys());
}
