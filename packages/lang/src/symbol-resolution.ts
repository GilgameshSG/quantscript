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
  symbolSessionKeyError,
  symbolSessionDayKeyError,
  symbolSessionIntervalKeyError,
} from './strategy-config.ts';
import {
  CANONICAL_ASSET_CLASSES,
  CANONICAL_SESSION_DAYS,
  listKnownSymbols,
  normalizeAssetClass,
  normalizeSymbolKey,
  registerUserSymbol,
  resetUserSymbols,
  resolveSymbol,
  type CanonicalAssetClass,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessionPair,
  type CanonicalSymbolSessions,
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

/** Minutes from midnight for "HH:MM" (or "H:MM"), allowing "24:00" as a close; null if malformed. */
function parseHhMm(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59) return null;
  const total = hours * 60 + minutes;
  return total > 24 * 60 ? null : total;
}

function parseSchedule(
  symbol: string,
  raw: unknown,
  timeZoneOffset: string,
  label: 'quotes' | 'tradable',
): CanonicalSymbolSessions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(symbol, `"sessions.${label}" must be an object keyed by day (${CANONICAL_SESSION_DAYS.join(', ')})`);
  }
  const byDay = raw as Record<string, unknown>;
  for (const dayKey of Object.keys(byDay)) {
    const message = symbolSessionDayKeyError(dayKey);
    if (message) fail(symbol, message);
  }

  const schedule = { timeZoneOffset } as CanonicalSymbolSessions;
  for (const day of CANONICAL_SESSION_DAYS) {
    const rawIntervals = byDay[day];
    if (rawIntervals === undefined) {
      schedule[day] = [];
      continue;
    }
    if (!Array.isArray(rawIntervals)) {
      fail(symbol, `"sessions.${label}.${day}" must be an array of { start, end } intervals`);
    }
    const intervals: CanonicalSessionInterval[] = [];
    for (const item of rawIntervals) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        fail(symbol, `"sessions.${label}.${day}" entries must be { start, end } objects`);
      }
      const rec = item as Record<string, unknown>;
      for (const key of Object.keys(rec)) {
        const message = symbolSessionIntervalKeyError(key);
        if (message) fail(symbol, message);
      }
      const start = parseHhMm(rec.start);
      const end = parseHhMm(rec.end);
      if (start === null || end === null) {
        fail(
          symbol,
          `"sessions.${label}.${day}" needs start and end as "HH:MM" (got start=${JSON.stringify(rec.start)}, end=${JSON.stringify(rec.end)})`,
        );
      }
      if (end <= start) {
        fail(
          symbol,
          `"sessions.${label}.${day}" interval ${String(rec.start)}-${String(rec.end)} must end after it starts; an overnight span is two day rows, not one`,
        );
      }
      intervals.push({ start: rec.start as string, end: rec.end as string });
    }
    schedule[day] = intervals;
  }
  return schedule;
}

function parseSessions(symbol: string, raw: unknown): CanonicalSymbolSessionPair {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(symbol, `"sessions" must be an object with timezone_offset and quotes / tradable schedules`);
  }
  const sessions = raw as Record<string, unknown>;
  for (const key of Object.keys(sessions)) {
    const message = symbolSessionKeyError(key);
    if (message) fail(symbol, message);
  }

  const tz = sessions.timezone_offset;
  const tzMatch = typeof tz === 'string' ? tz.match(/^([+-])(\d{2}):(\d{2})$/) : null;
  if (!tzMatch || Number(tzMatch[2]) > 14 || Number(tzMatch[3]) > 59) {
    fail(symbol, `"sessions.timezone_offset" must be a UTC offset like "+03:00" (got ${JSON.stringify(tz)})`);
  }
  if (sessions.quotes === undefined && sessions.tradable === undefined) {
    fail(symbol, `"sessions" needs at least one of "quotes" or "tradable"`);
  }

  const offset = tz as string;
  const quotes = sessions.quotes !== undefined ? parseSchedule(symbol, sessions.quotes, offset, 'quotes') : null;
  const tradable =
    sessions.tradable !== undefined ? parseSchedule(symbol, sessions.tradable, offset, 'tradable') : null;
  // Omitting tradable means "tradable whenever quotes are published".
  return { quotes, tradable: tradable ?? quotes };
}

/**
 * Validate one raw candles({ instruments: { SYM: {...} } }) definition and
 * convert it to the catalog's SymbolDefinitionInput shape. Throws
 * QuantScriptRuntimeError on the first problem.
 */
export function validateSymbolDefinition(
  symbol: string,
  def: Record<string, unknown>,
): SymbolDefinitionInput {
  for (const key of Object.keys(def)) {
    const message = symbolDefKeyError(key);
    if (message) fail(symbol, message);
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

  const sessions = def.sessions !== undefined ? parseSessions(symbol, def.sessions) : undefined;

  const mechanics: SymbolDefinitionInput['mechanics'] = {
    point,
    digits: digits as number,
    contractSize,
    lotStep,
    minLot,
    maxLot,
    ...(tickValue !== undefined ? { tickValue } : {}),
    ...(defaultSpread !== undefined ? { defaultSpread } : {}),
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
    ...(sessions !== undefined ? { sessions } : {}),
    ...(aliases !== undefined ? { aliases } : {}),
    provenance: { source: 'user' },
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
