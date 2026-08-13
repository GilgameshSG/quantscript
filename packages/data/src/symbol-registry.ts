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

const SYMBOL_REGISTRY = new Map<string, SymbolDefaults>([
  ['BTCUSD', {
    point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 1_000,
    currencyBase: 'BTC', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 30,
  }],
  ['ETHUSD', {
    point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 1_000,
    currencyBase: 'ETH', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 50,
  }],
  ['XRPUSD', {
    point: 0.0001, digits: 4, contractSize: 1000, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 10_000,
    currencyBase: 'XRP', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 3,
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
