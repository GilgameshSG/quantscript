// ── Symbol Registry — Contract Metadata (compatibility shim) ──────────────────
// The single source of truth is the canonical catalog in symbol-catalog.ts.
// This module keeps the pre-catalog API surface compatible:
//   - SymbolDefaults omits identity
//   - getSymbolDefaults() still falls back to generic defaults for unknown
//     symbols so engine-internal callers stay well-defined; the run boundary
//     decides whether an unknown symbol is an error
//   - registerSymbol/registerSymbols write into the catalog's user layer

import {
  GENERIC_SYMBOL_MECHANICS,
  listKnownSymbols,
  registerHostSymbol,
  resolveSymbol,
} from './symbol-catalog.ts';

export interface SymbolDefaults {
  point: number;            // minimum price movement
  digits: number;           // decimal digits for display
  contractSize: number;     // units per lot (1 for crypto/stocks, 100000 for forex)
  tickValue: number;        // value per tick in profit currency
  lotStep: number;          // minimum lot increment
  minLot: number;           // minimum allowed lot size
  maxLot: number;           // maximum allowed lot size
  minNotional?: number;     // minimum order notional in quote currency (0 = no minimum)
  currencyBase: string;     // base currency (e.g. "BTC" for BTCUSD)
  currencyProfit: string;   // profit currency (e.g. "USD" for BTCUSD)
  currencyMargin: string;   // margin currency (e.g. "USD" for BTCUSD)
  defaultSpread: number;    // default spread in points
}

const GENERIC_DEFAULTS: SymbolDefaults = {
  ...GENERIC_SYMBOL_MECHANICS,
  currencyBase: 'USD',
  currencyProfit: 'USD',
  currencyMargin: 'USD',
};

/**
 * Look up symbol defaults from the canonical catalog (user definitions first).
 * Case- and separator-insensitive (`XAU/USD` resolves the same as `XAUUSD`).
 * Returns a generic fallback for unknown symbols.
 */
export function getSymbolDefaults(symbol: string): SymbolDefaults {
  const resolved = resolveSymbol(symbol);
  return {
    point: resolved.mechanics.point,
    digits: resolved.mechanics.digits,
    contractSize: resolved.mechanics.contractSize,
    tickValue: resolved.mechanics.tickValue,
    lotStep: resolved.mechanics.lotStep,
    minLot: resolved.mechanics.minLot,
    maxLot: resolved.mechanics.maxLot,
    minNotional: resolved.mechanics.minNotional,
    currencyBase: resolved.identity.currencyBase,
    currencyProfit: resolved.identity.currencyProfit,
    currencyMargin: resolved.identity.currencyMargin,
    defaultSpread: resolved.mechanics.defaultSpread,
  };
}

/**
 * Register a custom symbol or override an existing one at host level.
 * Writes mechanics and currencies into the catalog's host layer (persistent
 * across runs; unaffected by resetUserSymbols). Identity is left as the lower
 * layers define it.
 */
export function registerSymbol(symbol: string, defaults: SymbolDefaults): void {
  registerHostSymbol(symbol, {
    mechanics: {
      point: defaults.point,
      digits: defaults.digits,
      contractSize: defaults.contractSize,
      tickValue: defaults.tickValue,
      lotStep: defaults.lotStep,
      minLot: defaults.minLot,
      maxLot: defaults.maxLot,
      minNotional: defaults.minNotional ?? 0,
      defaultSpread: defaults.defaultSpread,
    },
    identity: {
      currencyBase: defaults.currencyBase,
      currencyQuote: defaults.currencyProfit,
      currencyProfit: defaults.currencyProfit,
      currencyMargin: defaults.currencyMargin,
    },
  });
}

/**
 * Register multiple custom symbols at once.
 */
export function registerSymbols(symbols: Record<string, SymbolDefaults>): void {
  for (const [symbol, defaults] of Object.entries(symbols)) {
    registerSymbol(symbol, defaults);
  }
}

/**
 * Get all registered symbols (built-in catalog plus user-defined).
 */
export function getRegisteredSymbols(): string[] {
  return listKnownSymbols();
}
