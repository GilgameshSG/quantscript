// ── QuantScript — Symbol Definition Preparation and Run-Boundary Check ────────
// Two jobs at the boundary between a parsed script and an engine:
//
//   prepareSymbolDefinitions(ast) — read candles({ instruments: {...} }),
//     validate each definition, and register it in the catalog's script layer.
//     Resets that layer first so a previous run's definitions cannot leak in.
//
//   assertRunSymbolsKnown(...)    — refuse a tradable symbol that neither the
//     catalog nor this script defines (no silent generic contract mechanics).
//
// `resolveSymbol()` in @quantscript/data never throws; this module is the
// boundary that decides.

import type * as AST from './ast.ts';
import { QuantScriptRuntimeError, QuantScriptUnknownSymbolError } from './errors.ts';
import {
  closestKey,
  extractInstrumentDeclarations,
  symbolDefKeyError,
} from './strategy-config.ts';
import {
  CANONICAL_ASSET_CLASSES,
  listKnownSymbols,
  normalizeAssetClass,
  normalizeSymbolKey,
  registerUserSymbol,
  resetUserSymbols,
  resolveBaseSymbol,
  resolveSymbol,
  type CanonicalAssetClass,
  type ResolvedSymbol,
  type SymbolDefinitionInput,
} from '@quantscript/data';

/** Keys every symbol definition must supply — no defaults for money mechanics. */
const REQUIRED_SYMBOL_KEYS = [
  'point', 'digits', 'contract_size', 'lot_step', 'min_lot', 'max_lot', 'currency_profit',
] as const;

function fail(symbol: string, message: string): never {
  throw new QuantScriptRuntimeError(`Symbol definition "${symbol}" is invalid: ${message}`);
}

function readPositiveNumber(
  symbol: string,
  def: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = def[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    fail(symbol, `"${key}" must be a positive number (got ${JSON.stringify(value)})`);
  }
  return value;
}

function readNonNegativeNumber(
  symbol: string,
  def: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = def[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail(symbol, `"${key}" must be a number >= 0 (got ${JSON.stringify(value)})`);
  }
  return value;
}

function readCurrency(
  symbol: string,
  def: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = def[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    fail(symbol, `"${key}" must be a non-empty currency code string (got ${JSON.stringify(value)})`);
  }
  return value.trim().toUpperCase();
}

/** Parent mechanics + identity flattened into the raw snake_case definition shape. */
function parentDefinitionFields(parent: ResolvedSymbol): Record<string, unknown> {
  return {
    asset_class: parent.identity.assetClass,
    is_cfd: parent.identity.isCfd,
    ...(parent.identity.description !== undefined ? { description: parent.identity.description } : {}),
    point: parent.mechanics.point,
    digits: parent.mechanics.digits,
    contract_size: parent.mechanics.contractSize,
    tick_value: parent.mechanics.tickValue,
    lot_step: parent.mechanics.lotStep,
    min_lot: parent.mechanics.minLot,
    max_lot: parent.mechanics.maxLot,
    min_notional: parent.mechanics.minNotional,
    default_spread: parent.mechanics.defaultSpread,
    currency_base: parent.identity.currencyBase,
    currency_quote: parent.identity.currencyQuote,
    currency_profit: parent.identity.currencyProfit,
    currency_margin: parent.identity.currencyMargin,
  };
}

/** Overlay the script's explicit keys on inherited parent fields (`based_on` excluded). */
function mergeParentFields(
  parent: ResolvedSymbol,
  def: Record<string, unknown>,
): Record<string, unknown> {
  const merged = parentDefinitionFields(parent);
  for (const [key, value] of Object.entries(def)) {
    if (key === 'based_on' || value === undefined) continue;
    merged[key] = value;
  }
  return merged;
}

/**
 * Validate one raw candles({ instruments: { SYM: {...} } }) definition and
 * convert it to the catalog's SymbolDefinitionInput shape. Throws
 * QuantScriptRuntimeError on the first problem.
 *
 * `based_on` forks inherit mechanics + identity from a known (catalog or
 * host-registered) symbol and override only the fields the script states.
 */
export function validateSymbolDefinition(
  symbol: string,
  rawDef: Record<string, unknown>,
): SymbolDefinitionInput {
  for (const key of Object.keys(rawDef)) {
    const message = symbolDefKeyError(key);
    if (message) fail(symbol, message);
  }

  let def = rawDef;
  let basedOn: string | undefined;
  if (rawDef.based_on !== undefined) {
    const rawBase = rawDef.based_on;
    if (typeof rawBase !== 'string' || rawBase.trim() === '') {
      fail(symbol, `"based_on" must be a non-empty symbol name string (got ${JSON.stringify(rawBase)})`);
    }
    const parent = resolveBaseSymbol(rawBase as string);
    if (!parent.known) {
      fail(
        symbol,
        `"based_on" references "${String(rawBase).trim()}", which is not a known symbol — a fork may only inherit from a catalog or host-registered symbol`,
      );
    }
    basedOn = parent.symbol;
    def = mergeParentFields(parent, rawDef);
  }

  const missing = REQUIRED_SYMBOL_KEYS.filter((key) => def[key] === undefined);
  if (missing.length > 0) {
    fail(
      symbol,
      `missing required ${missing.length > 1 ? 'keys' : 'key'}: ${missing.join(', ')} (required: ${REQUIRED_SYMBOL_KEYS.join(', ')})`,
    );
  }

  const point = readPositiveNumber(symbol, def, 'point')!;
  const contractSize = readPositiveNumber(symbol, def, 'contract_size')!;
  const lotStep = readPositiveNumber(symbol, def, 'lot_step')!;
  const minLot = readPositiveNumber(symbol, def, 'min_lot')!;
  const maxLot = readPositiveNumber(symbol, def, 'max_lot')!;
  const tickValue = readPositiveNumber(symbol, def, 'tick_value');
  const defaultSpread = readNonNegativeNumber(symbol, def, 'default_spread');
  const minNotional = readNonNegativeNumber(symbol, def, 'min_notional');

  const digits = def.digits;
  if (typeof digits !== 'number' || !Number.isInteger(digits) || digits < 0 || digits > 8) {
    fail(symbol, `"digits" must be an integer between 0 and 8 (got ${JSON.stringify(digits)})`);
  }
  if (minLot > maxLot) {
    fail(symbol, `"min_lot" (${minLot}) must not exceed "max_lot" (${maxLot})`);
  }
  const lotRatio = minLot / lotStep;
  if (Math.abs(lotRatio - Math.round(lotRatio)) > 1e-6) {
    fail(symbol, `"min_lot" (${minLot}) must be a multiple of "lot_step" (${lotStep})`);
  }

  let assetClass: CanonicalAssetClass | undefined;
  if (def.asset_class !== undefined) {
    if (typeof def.asset_class !== 'string') {
      fail(symbol, `"asset_class" must be a string (got ${JSON.stringify(def.asset_class)})`);
    }
    const normalized = normalizeAssetClass(def.asset_class);
    const declared = def.asset_class.trim().toLowerCase();
    if (normalized === 'unknown' && declared !== 'unknown') {
      fail(
        symbol,
        `unknown asset_class "${def.asset_class}" \u2014 expected one of: ${CANONICAL_ASSET_CLASSES.join(', ')}`,
      );
    }
    assetClass = normalized;
  }

  let isCfd: boolean | undefined;
  if (def.is_cfd !== undefined) {
    if (typeof def.is_cfd !== 'boolean') {
      fail(symbol, `"is_cfd" must be true or false (got ${JSON.stringify(def.is_cfd)})`);
    }
    isCfd = def.is_cfd;
  }

  let description: string | undefined;
  if (def.description !== undefined) {
    if (typeof def.description !== 'string' || def.description.trim() === '') {
      fail(symbol, `"description" must be a non-empty string`);
    }
    description = def.description;
  }

  const currencyProfit = readCurrency(symbol, def, 'currency_profit')!;
  const currencyBase = readCurrency(symbol, def, 'currency_base');
  const currencyQuote = readCurrency(symbol, def, 'currency_quote');
  const currencyMargin = readCurrency(symbol, def, 'currency_margin');

  let aliases: string[] | undefined;
  if (def.aliases !== undefined) {
    if (
      !Array.isArray(def.aliases) ||
      def.aliases.some((a) => typeof a !== 'string' || a.trim() === '')
    ) {
      fail(symbol, `"aliases" must be an array of non-empty strings`);
    }
    aliases = (def.aliases as string[]).map((a) => a.trim());
  }

  const mechanics: SymbolDefinitionInput['mechanics'] = {
    point,
    digits: digits as number,
    contractSize,
    lotStep,
    minLot,
    maxLot,
    ...(tickValue !== undefined ? { tickValue } : {}),
    ...(defaultSpread !== undefined ? { defaultSpread } : {}),
    ...(minNotional !== undefined ? { minNotional } : {}),
  };

  const identity: SymbolDefinitionInput['identity'] = {
    currencyProfit,
    ...(assetClass !== undefined ? { assetClass } : {}),
    ...(isCfd !== undefined ? { isCfd } : {}),
    ...(currencyBase !== undefined ? { currencyBase } : {}),
    ...(currencyQuote !== undefined ? { currencyQuote } : {}),
    ...(currencyMargin !== undefined ? { currencyMargin } : {}),
    ...(description !== undefined ? { description } : {}),
  };

  return {
    mechanics,
    identity,
    ...(aliases !== undefined ? { aliases } : {}),
    provenance: { source: 'user', ...(basedOn !== undefined ? { basedOn } : {}) },
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Read every candles({ instruments: {...} }) definition, validate it and
 * install it in the catalog's script layer. The layer is reset first, so
 * definitions from an earlier run (or an earlier script on this interpreter)
 * never carry over. Returns the canonical keys registered by this script.
 */
export function prepareSymbolDefinitions(ast: AST.ScriptRoot): string[] {
  return installSymbolDefinitions(extractInstrumentDeclarations(ast.candlesDecls ?? []));
}

/**
 * Install symbols from an already-extracted `candles({ instruments })` map —
 * the .mjs port pipeline has the declaration fields, not an AST. Same
 * validation and per-run reset as prepareSymbolDefinitions.
 */
export function prepareSymbolInstruments(instruments: unknown): string[] {
  const entries: ReturnType<typeof extractInstrumentDeclarations> = [];
  if (instruments && typeof instruments === 'object' && !Array.isArray(instruments)) {
    for (const [symbol, definition] of Object.entries(instruments as Record<string, unknown>)) {
      if (definition && typeof definition === 'object' && !Array.isArray(definition)) {
        entries.push({ symbol, definition: definition as Record<string, unknown> });
      }
    }
  }
  return installSymbolDefinitions(entries);
}

function installSymbolDefinitions(
  entries: ReturnType<typeof extractInstrumentDeclarations>,
): string[] {
  const seen = new Map<string, string>();
  const prepared: Array<{ key: string; input: SymbolDefinitionInput }> = [];
  for (const entry of entries) {
    const key = normalizeSymbolKey(entry.symbol);
    if (!key) {
      throw new QuantScriptRuntimeError(
        'Symbol definition in candles({ instruments }) has an empty symbol name',
      );
    }
    const signature = stableJson(entry.definition);
    const previous = seen.get(key);
    if (previous !== undefined) {
      if (previous !== signature) {
        throw new QuantScriptRuntimeError(
          `Symbol "${entry.symbol}" is defined more than once in candles({ instruments }) with different properties`,
        );
      }
      continue;
    }
    seen.set(key, signature);
    prepared.push({ key, input: validateSymbolDefinition(entry.symbol, entry.definition) });
  }

  resetUserSymbols();
  for (const { key, input } of prepared) registerUserSymbol(key, input);
  return prepared.map((p) => p.key);
}

/** Message shown when a tradable symbol is neither catalogued nor declared. */
export function unknownSymbolMessage(raw: string): string {
  const known = [...listKnownSymbols()].sort();
  const key = normalizeSymbolKey(raw);
  const suggestion = closestKey(key, known);
  const hint = suggestion ? `Did you mean "${suggestion}"? ` : '';
  const example = key || 'MYUSD';
  return (
    `Unknown symbol "${raw}" \u2014 it is not in the QuantScript symbol catalog and this script does not define it. ` +
    hint +
    `Known symbols: ${known.join(', ')}. ` +
    `To trade a symbol the catalog does not carry, declare it in candles(): ` +
    `candles({ symbol: "${raw}", instruments: { ${example}: { asset_class: "unknown", is_cfd: true, ` +
    `point: 0.01, digits: 2, contract_size: 100, tick_value: 1, lot_step: 0.01, min_lot: 0.01, max_lot: 50, ` +
    `currency_profit: "USD" } } });`
  );
}

/** What the run boundary knows about the symbols this run will trade. */
export interface RunSymbolCheck {
  /** Resolved run mode: backtest | forwardtest | live | indicator. */
  mode: string;
  /** Symbol of the data series the run trades (candles.symbol / --symbol / chart). */
  primarySymbol?: string;
  /** Venue alias values from candles({ symbols }) — asserted in live mode. */
  venueSymbols?: string[];
}

/**
 * Refuse an unknown tradable symbol. Indicator scripts trade nothing and are
 * skipped; data feeds (data.loadCandles, ticks) are not tradable instruments
 * and are never asserted here.
 */
export function assertRunSymbolsKnown(check: RunSymbolCheck): void {
  if (check.mode === 'indicator') return;

  const candidates: string[] = [];
  if (check.primarySymbol) candidates.push(check.primarySymbol);
  if (check.mode === 'live') {
    for (const venueSymbol of check.venueSymbols ?? []) {
      if (venueSymbol) candidates.push(venueSymbol);
    }
  }

  for (const symbol of candidates) {
    const resolved = resolveSymbol(symbol);
    if (!resolved.known) throw new QuantScriptUnknownSymbolError(unknownSymbolMessage(symbol));
  }
}

/** prepareSymbolDefinitions + assertRunSymbolsKnown, the common boundary call. */
export function prepareAndAssertRunSymbols(ast: AST.ScriptRoot, check: RunSymbolCheck): string[] {
  const registered = prepareSymbolDefinitions(ast);
  assertRunSymbolsKnown(check);
  return registered;
}
