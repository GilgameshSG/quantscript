// ── Universal Script Config ─────────────────────────────────────────────────────
// Script name extraction from mode() declaration.

import type { CandlesDeclaration, TicksDeclaration, BrokerDeclaration, RiskDeclaration, ModeDeclaration, Expr, ObjectLiteral, CallArg, DataLoadCall } from './ast.ts';
import type { StrategyConfig } from './trading/types.ts';
import {
  EXECUTION_STRATEGY_NAMES,
  POSITION_MODEL_NAMES,
  type BuiltinStrategyName,
  type SwapMode,
} from '@quantscript/sim-broker';

/**
 * Extract script name from mode() declaration.
 * mode({ type: "backtest", script_name: "My Strategy Name" });  — object syntax
 * mode({ name: "My Strategy Name" });                           — alias
 * Returns undefined if no name is provided.
 */
export function extractScriptName(decl: ModeDeclaration): string | undefined {
  const fields = normalizeDeclArgs(decl.args);
  const name = fields.script_name;
  return typeof name === 'string' ? name : undefined;
}

// ── Script Data Configuration ────────────────────────────────────────────────────
// Extracts data requirements from candles() declarations.

export type PositionType = 'hedging' | 'netting' | 'any';

export interface ScriptDataConfig {
  symbol?: string;
  /**
   * Per-broker traded symbol map: broker adapter name → symbol on that broker.
   * Its keys double as the script's supported-broker list for multi-broker
   * deployment. `symbol` stays the canonical/backtest symbol. Hosts resolve
   * the deployment symbol from this map and refuse brokers absent from it.
   */
  symbols?: Record<string, string>;
  timeframe?: string;
  bars?: number;
  from?: number;
  to?: number;
  provider?: string;
  /** CSV file path (adapter: "csv"). Relative paths resolve against the script directory. */
  file?: string;
  /** CSV file path for the intrabar fill series (adapter: "csv" + broker fill_timeframe). */
  fillFile?: string;
  stream?: string;
  /** Tick stream symbols (from ticks() declaration). */
  tickSymbols?: string[];
  /** Tick stream provider (from ticks() declaration). */
  tickProvider?: string;
  /** Polling interval in seconds for OHLCV live-edge fallback. Default: 60. */
  poll?: number;
  /**
   * Script-defined symbols from the first candles() declaration, keyed by the
   * symbol as written. Raw (unvalidated) shape — symbol-resolution.ts checks
   * and registers them before the run starts.
   */
  instruments?: Record<string, unknown>;
  mode?: string;
  positionType?: PositionType;
}

/**
 * Extract data configuration from candles() declaration.
 * 
 * Syntax:
 *   candles({ symbol: "BTCUSD", resolution: "1m", bars: 120, adapter: "demotrader.net" });
 * 
 * Uses the first candles() declaration if multiple exist.
 */
export function extractDataConfig(candlesDecls: CandlesDeclaration[]): ScriptDataConfig {
  if (candlesDecls.length === 0) return {};
  return dataConfigFromFields(normalizeDeclArgs(candlesDecls[0].args));
}

/**
 * Map a normalized candles() field record to a ScriptDataConfig.
 *
 * Split out of extractDataConfig so a host that already holds a plain object —
 * a .mjs port running the strategy's own candles() declaration — applies the
 * same field rules rather than re-deriving them.
 */
export function dataConfigFromFields(fields: Record<string, unknown>): ScriptDataConfig {
  const config: ScriptDataConfig = {};

  for (const [key, val] of Object.entries(fields)) {
    switch (key) {
      case 'symbol':
        if (typeof val === 'string') config.symbol = val;
        break;
      case 'symbols': {
        // Per-broker symbol map. Lenient here: keep only non-empty string
        // entries of a plain object. Strict validation (known broker keys,
        // alias collisions) lives in the deploying host, which refuses loudly.
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          const map: Record<string, string> = {};
          for (const [k, v] of Object.entries(val)) {
            if (typeof v === 'string' && v.length > 0) map[k] = v;
          }
          config.symbols = map;
        }
        break;
      }
      case 'resolution':
        if (typeof val === 'string') config.timeframe = val;
        break;
      case 'bars':
        if (typeof val === 'number') config.bars = val;
        break;
      case 'from_timestamp':
        if (typeof val === 'number') config.from = val;
        break;
      case 'from':
        if (typeof val === 'number') config.from ??= val;
        break;
      case 'to_timestamp':
        if (typeof val === 'number') config.to = val;
        break;
      case 'to':
        if (typeof val === 'number') config.to ??= val;
        break;
      case 'adapter':
        if (typeof val === 'string') config.provider = val;
        break;
      case 'file':
        if (typeof val === 'string') config.file = val;
        break;
      case 'fill_file':
        if (typeof val === 'string') config.fillFile = val;
        break;
      case 'stream':
        if (typeof val === 'string') config.stream = val;
        break;
      case 'poll':
        if (typeof val === 'number') config.poll = val;
        break;
      case 'instruments': {
        // User-defined symbol properties. Kept raw here: symbol-resolution.ts
        // validates and registers them before any engine is built.
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          config.instruments = val as Record<string, unknown>;
        }
        break;
      }
    }
  }

  return config;
}

/** One entry of a candles({ instruments: { SYM: {...} } }) declaration. */
export interface InstrumentDeclarationEntry {
  /** Symbol as written in the declaration. */
  symbol: string;
  /** Raw definition object (snake_case keys). */
  definition: Record<string, unknown>;
}

/**
 * Every entry of every candles({ instruments: {...} }) declaration, in source
 * order. Unlike candles()' own fields — which use the first declaration —
 * symbol definitions accumulate across declarations, so a later candles() can
 * add a symbol without repeating the first one's.
 */
export function extractInstrumentDeclarations(
  candlesDecls: CandlesDeclaration[],
): InstrumentDeclarationEntry[] {
  const entries: InstrumentDeclarationEntry[] = [];
  for (const decl of candlesDecls) {
    const fields = normalizeDeclArgs(decl.args);
    const instruments = fields.instruments;
    if (!instruments || typeof instruments !== 'object' || Array.isArray(instruments)) continue;
    for (const [symbol, definition] of Object.entries(instruments)) {
      if (definition && typeof definition === 'object' && !Array.isArray(definition)) {
        entries.push({ symbol, definition: definition as Record<string, unknown> });
      }
    }
  }
  return entries;
}

// ── Ticks Configuration ──────────────────────────────────────────────────────

/** Configuration extracted from a ticks() declaration. */
export interface TicksConfig {
  /** Symbols to subscribe to (always an array, even if single symbol). */
  symbols: string[];
  /** Quote stream adapter ID. */
  provider: string;
}

/**
 * Extract ticks configuration from ticks() declarations.
 * 
 * Syntax:
 *   ticks({ symbol: "EURUSD", adapter: "demotrader.net" });
 *   ticks({ symbols: ["EURUSD", "GBPUSD"], adapter: "demotrader.net" });
 * 
 * Uses the first ticks() declaration if multiple exist.
 */
export function extractTicksConfig(ticksDecls: TicksDeclaration[]): TicksConfig | undefined {
  if (ticksDecls.length === 0) return undefined;

  const decl = ticksDecls[0];
  const config: TicksConfig = { symbols: [], provider: '' };
  const fields = normalizeDeclArgs(decl.args);

  const adapter = fields.adapter;
  if (typeof adapter === 'string') config.provider = adapter;

  const symbols = fields.symbols ?? fields.symbol;
  if (typeof symbols === 'string') {
    config.symbols = [symbols];
  } else if (Array.isArray(symbols)) {
    config.symbols = symbols.filter((v): v is string => typeof v === 'string');
  }

  return config.symbols.length > 0 && config.provider ? config : undefined;
}

/**
 * Evaluate a literal-only AST expression into a plain JS value.
 * Supports Literal, ObjectLiteral, ArrayLiteral, and unary-minus.
 * Returns undefined for non-literal expressions.
 */
function evalLiteralExpr(expr: Expr): unknown {
  switch (expr.type) {
    case 'Literal':
      return expr.value;
    case 'UnaryExpr':
      if (expr.operator === '-' && expr.operand.type === 'Literal') {
        return -(expr.operand.value as number);
      }
      return undefined;
    case 'ObjectLiteral': {
      const obj: Record<string, unknown> = {};
      for (const p of expr.properties) {
        obj[p.key] = evalLiteralExpr(p.value);
      }
      return obj;
    }
    case 'ArrayLiteral':
      return expr.elements.map(evalLiteralExpr);
    default:
      return undefined;
  }
}

// ── Declaration Argument Normalization ──────────────────────────────────────────
// Converts declaration args (object-literal, named-arg, or positional) into a
// uniform flat key-value map so extraction functions don't need to branch on syntax.

/** Field aliases: legacy names → canonical names. */
const DECL_FIELD_ALIASES: Record<string, string> = {
  // mode() — canonical: type
  mode: 'type',
  mode_type: 'type',
  // candles() — canonical: resolution (resolution_type removed)
  timeframe: 'resolution',
  // broker() — canonical: position_mode
  position_type: 'position_mode',
  // risk() — canonical: required_position_mode
  required_position_type: 'required_position_mode',
  // mode() — canonical: script_name (no alias needed, passes through)
  name: 'script_name',
};

/**
 * Apply the declaration field aliases to a plain key-value object.
 *
 * A host that parses the declaration itself gets this through normalizeDeclArgs;
 * a host handed a plain JavaScript object — a .mjs port running the strategy's
 * own mode()/broker()/candles() statement — needs the same mapping, and this is
 * the only way to read the table without copying it.
 */
export function applyDeclAliases(decl: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(decl)) {
    fields[DECL_FIELD_ALIASES[key] ?? key] = value;
  }
  return fields;
}

/** Candles() top-level keys read by dataConfigFromFields, after aliasing. */
export const CANDLES_DECL_KEYS = [
  'symbol', 'symbols', 'resolution', 'bars', 'from', 'to', 'from_timestamp', 'to_timestamp',
  'adapter', 'file', 'fill_file', 'stream', 'poll', 'instruments',
] as const;

/** Keys accepted inside one candles({ instruments: { SYM: { ... } } }) definition. */
export const SYMBOL_DEF_KEYS = [
  'based_on', 'asset_class', 'is_cfd', 'description', 'point', 'digits', 'contract_size', 'tick_value',
  'lot_step', 'min_lot', 'max_lot', 'default_spread', 'min_notional',
  'currency_base', 'currency_quote', 'currency_profit', 'currency_margin',
  'aliases',
] as const;

/** Broker() top-level keys read by brokerConfigFromFields, after aliasing. */
export const BROKER_DECL_KEYS = [
  'saved', 'adapter', 'identifierKind', 'identifier', 'email', 'password', 'token', 'apiKey', 'login',
  'position_mode', 'config',
] as const;

/**
 * Keys broker() accepts inside its `config: { ... }` object. This is the
 * validation vocabulary: `allocated_capital` belongs here because the live broker
 * path reads it, even though simEngineConfigFromObject has no use for it.
 */
export const BROKER_CONFIG_KEYS = [
  'initial_capital', 'slippage', 'spread', 'leverage', 'currency', 'candle_price',
  'execution_strategy', 'position_model', 'fill_model', 'fill_timeframe', 'fee_model', 'per_lot_fee',
  'fee_percent', 'maker_fee', 'taker_fee', 'margin_model', 'stop_out_level',
  'allocated_capital', 'swap_long', 'swap_short', 'swap_3day', 'swap_mode',
  'swap_year_days', 'swap_rates',
] as const;

function editDistance(a: string, b: string): number {
  const row = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) row[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return row[b.length];
}

function closestBrokerConfigKey(key: string): string | undefined {
  return closestKey(key, BROKER_CONFIG_KEYS);
}

/**
 * Closest candidate within a spelling-suggestion threshold, or undefined.
 * Shared by broker-config and symbol-definition key validation.
 */
export function closestKey(key: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(key, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best && bestDistance <= Math.max(1, Math.floor(key.length / 3)) ? best : undefined;
}

function unknownKeyError(kind: string, key: string, candidates: readonly string[]): string | null {
  if ((candidates as readonly string[]).includes(key)) return null;
  const suggestion = closestKey(key, candidates);
  const hint = suggestion
    ? `did you mean "${suggestion}"?`
    : `known keys: ${candidates.join(', ')}`;
  return `Unknown ${kind} key "${key}" \u2014 ${hint}`;
}

/** Message for a symbol definition key that is not accepted, or null. */
export function symbolDefKeyError(key: string): string | null {
  return unknownKeyError('symbol definition', key, SYMBOL_DEF_KEYS);
}

/**
 * Message for a broker() config key the platform does not read, or null when
 * the key is accepted. Removed commission keys return null here because
 * simEngineConfigFromObject throws a dedicated migration error for them.
 */
export function brokerConfigKeyError(key: string): string | null {
  if ((BROKER_CONFIG_KEYS as readonly string[]).includes(key)) return null;
  if (key === 'commission' || key === 'commission_type') return null;
  const suggestion = closestBrokerConfigKey(key);
  const hint = suggestion
    ? `did you mean "${suggestion}"?`
    : `known keys: ${BROKER_CONFIG_KEYS.join(', ')}`;
  return `Unknown broker config key "${key}" \u2014 ${hint}`;
}

/**
 * Normalize declaration arguments into a flat key-value map.
 *
 * The grammar is:
 *   1. Object literal:  candles({ symbol: "BTCUSD", ... })   — every declaration
 *   2. Positional args: candles("BTCUSD", "1m", 300) — mapped via positionalMap,
 *      and mode() rejects them outright (use object syntax)
 *
 * The legacy named-arg spelling — candles(symbol: "BTCUSD") — is rejected by
 * parser.ts for all five declarations, so the branch below only ever sees an AST
 * the caller chose to extract despite its parse errors. It stays so that a
 * recovered AST resolves the same fields instead of silently losing them.
 *
 * Field aliases (e.g. `mode_type` → `type`) are applied so downstream code
 * can use the same canonical keys regardless of syntax.
 */
function normalizeDeclArgs(
  args: CallArg[],
  positionalMap?: Record<number, string>,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};

  if (args.length === 1 && args[0].type === 'PositionalArg' && args[0].value.type === 'ObjectLiteral') {
    // Object-literal syntax: candles({ symbol: "BTCUSD", ... })
    const obj = args[0].value;
    for (const prop of obj.properties) {
      const key = DECL_FIELD_ALIASES[prop.key] ?? prop.key;
      fields[key] = evalLiteralExpr(prop.value);
    }
  } else {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg.type === 'NamedArg') {
        const key = DECL_FIELD_ALIASES[arg.name] ?? arg.name;
        fields[key] = evalLiteralExpr(arg.value);
      } else if (positionalMap && positionalMap[i] !== undefined) {
        fields[positionalMap[i]] = evalLiteralExpr(arg.value);
      }
    }
  }

  return fields;
}


/**
 * Extract broker configuration from a broker() declaration.
 * broker({ saved: "MyBrokerAccount1" });
 * broker({ adapter: "demotrader.net", email: "...", password: "...", token: "...", login: "...", position_type: "hedging" });
 * broker({ adapter: "mintmarkets.mu", apiKey: "...", login: "..." });   — gateway-issued key
 * broker({ adapter: "demotrader.net", email: "...", password: "...", config: { allocated_capital: 10000 } });
 */
export function extractBrokerConfigFromDecl(decl: BrokerDeclaration): BrokerConfigExtract {
  return brokerConfigFromFields(normalizeDeclArgs(decl.args));
}

/**
 * Map a normalized broker() field record to a BrokerConfigExtract.
 *
 * Split out of extractBrokerConfigFromDecl so a host that already holds a plain
 * object — a .mjs port running the strategy's own broker() declaration — reads
 * the same fields the interpreter reads.
 */
export function brokerConfigFromFields(fields: Record<string, unknown>): BrokerConfigExtract {
  const result: BrokerConfigExtract = {
    positionType: 'any',
    hasCredentials: false,
    hasAuthSecret: false,
  };

  // Handle config: { ... } object (allocated_capital etc.)
  const configObj = fields.config;
  if (configObj && typeof configObj === 'object' && !Array.isArray(configObj)) {
    const alloc = (configObj as Record<string, unknown>).allocated_capital;
    if (typeof alloc === 'number') {
      result.allocatedCapital = alloc;
    }
  }

  for (const [key, val] of Object.entries(fields)) {
    switch (key) {
      case 'saved':
        if (typeof val === 'string') result.saved = val;
        break;
      case 'adapter':
        if (typeof val === 'string') result.adapter = val;
        break;
      case 'identifierKind':
        // Only the kinds a gateway can look up. An unknown kind is dropped, which
        // leaves `identifier` without a kind — the gateway then refuses it rather
        // than guessing which column to search.
        if (val === 'email' || val === 'mobile') result.identifierKind = val;
        break;
      case 'identifier':
        if (typeof val === 'string') result.identifier = val;
        break;
      case 'email':
        if (typeof val === 'string') result.email = val;
        break;
      case 'password':
        if (typeof val === 'string') result.password = val;
        break;
      case 'token':
        if (typeof val === 'string') result.token = val;
        break;
      case 'apiKey':
        if (typeof val === 'string') result.apiKey = val;
        break;
      case 'apiSecret':
        if (typeof val === 'string') result.apiSecret = val;
        break;
      case 'passphrase':
        if (typeof val === 'string') result.passphrase = val;
        break;
      case 'exchange':
        if (typeof val === 'string') result.exchange = val;
        break;
      case 'accountKind':
        // Only the kinds a gateway accepts. An unknown kind is dropped, so the
        // login is refused rather than landing in some other environment.
        if (val === 'paper' || val === 'real') result.accountKind = val;
        break;
      case 'hostname':
        if (typeof val === 'string') result.hostname = val;
        break;
      case 'login':
        if (typeof val === 'string') result.login = val;
        break;
      case 'position_mode': {
        if (typeof val === 'string') {
          const pm = val;
          if (pm === 'hedging' || pm === 'netting' || pm === 'any') {
            result.positionType = pm;
          }
        }
        break;
      }
    }
  }

  result.hasCredentials = !!(result.identifier || result.email || result.password || result.token || result.apiKey || result.apiSecret || result.login);
  result.hasAuthSecret = !!(result.password || result.token || result.apiKey || result.apiSecret);
  return result;
}

/**
 * Extract risk configuration from risk() declarations.
 * risk({ max_position_pct: 20, daily_loss_limit: 3 });
 */
export function extractRiskConfig(decls: RiskDeclaration[]): Record<string, unknown> | undefined {
  if (decls.length === 0) return undefined;

  const risk: Record<string, unknown> = {};
  const decl = decls[0];
  const fields = normalizeDeclArgs(decl.args);

  for (const [key, val] of Object.entries(fields)) {
    // Map snake_case script args to camelCase risk config keys
    switch (key) {
      case 'max_order_qty':
        if (typeof val === 'number') risk.maxOrderQty = val;
        break;
      case 'max_daily_orders':
        if (typeof val === 'number') risk.maxDailyOrders = val;
        break;
      case 'max_trades_per_day':
        if (typeof val === 'number') risk.maxTradesPerDay = val;
        break;
      case 'daily_loss_limit':
        if (typeof val === 'number') risk.dailyLossLimit = val;
        break;
      case 'daily_profit_target':
        if (typeof val === 'number') risk.dailyProfitTarget = val;
        break;
      case 'weekly_loss_limit':
        if (typeof val === 'number') risk.weeklyLossLimit = val;
        break;
      case 'max_consecutive_losses':
        if (typeof val === 'number') risk.maxConsecutiveLosses = val;
        break;
      case 'max_positions':
        if (typeof val === 'number') risk.maxPositions = val;
        break;
      case 'max_loss_per_trade':
        if (typeof val === 'number') risk.maxLossPerTrade = val;
        break;
      case 'min_balance':
        if (typeof val === 'number') risk.minBalance = val;
        break;
      case 'min_equity':
        if (typeof val === 'number') risk.minEquity = val;
        break;
      case 'max_margin_pct':
        if (typeof val === 'number') risk.maxMarginPct = val;
        break;
      case 'max_position_pct':
        if (typeof val === 'number') risk.maxPositionPct = val;
        break;
      case 'kill_switch':
        if (val === true || val === 'true') risk.killSwitch = true;
        break;
      case 'required_currency':
        if (typeof val === 'string') risk.requiredCurrency = val;
        break;
      case 'min_leverage':
        if (typeof val === 'number') risk.minLeverage = val;
        break;
      case 'required_position_mode':
        if (typeof val === 'string') risk.requiredPositionType = val;
        break;
    }
  }

  return Object.keys(risk).length > 0 ? risk : undefined;
}

/**
 * Extract mode configuration from a mode() declaration.
 * mode({ type: "backtest" });
 * mode({ mode: "backtest" });    — alias
 * mode({ mode_type: "backtest" }); — legacy alias
 * 
 * Positional arguments are not supported: mode("backtest") is a parse error, and
 * so is the old named-arg spelling: mode(type: "backtest").
 * 
 * mode() sets the execution mode and optional script name.
 * All simulation parameters are configured via broker({ adapter: "sim", ... }).
 */
export function extractModeConfig(decl: ModeDeclaration): ScriptDataConfig {
  const config: ScriptDataConfig = {};
  const fields = normalizeDeclArgs(decl.args);

  const modeVal = fields.type;
  if (typeof modeVal === 'string') {
    config.mode = modeVal;
  }

  return config;
}

/**
 * Extract SimEngine config from broker() declaration's `config` property.
 * 
 * Syntax:
 *   broker({ adapter: "sim", config: {
 *     initial_capital: 100000,
 *     fee_model: "per-lot",
 *     per_lot_fee: 3,
 *     slippage: 2,
 *     spread: 0.35,
 *     candle_price: "mid",
 *     leverage: 100,
 *     currency: "USD",
 *     execution_strategy: "bar-match-hedging",
 *     fill_model: "bar-close",
 *     fee_model: "percent",
 *     fee_percent: 0.05,
 *     margin_model: "simple",
 *     stop_out_level: 50,
 *     swap_long: -9.19,
 *     swap_short: 4.9,
 *     swap_3day: 3
 *   }});
 * 
 * Returns Partial<StrategyConfig> for SimEngine instantiation.
 */
export function extractSimEngineConfigFromBrokerDecl(decl: BrokerDeclaration): Partial<StrategyConfig> {
  return simEngineConfigFromFields(normalizeDeclArgs(decl.args));
}

/**
 * Map a normalized broker() field record to the SimEngine config it implies.
 *
 * Split out of extractSimEngineConfigFromBrokerDecl so a host that already holds
 * a plain object — a .mjs port running the strategy's own broker() declaration —
 * resolves exactly the keys the interpreter resolves, and no fewer.
 */
export function simEngineConfigFromFields(fields: Record<string, unknown>): Partial<StrategyConfig> {
  const config = simEngineConfigFromObject(fields.config);
  // Top-level position_mode (hedging|netting) drives the sim position axis;
  // an explicit config.position_model takes precedence. 'any' means no constraint.
  if (
    (fields.position_mode === 'hedging' || fields.position_mode === 'netting') &&
    !(config.executionOverrides as Record<string, unknown> | undefined)?.position_model
  ) {
    config.executionOverrides = { ...config.executionOverrides, position_model: fields.position_mode };
  }
  return config;
}

/**
 * Map a broker() `config: { ... }` object to the SimEngine axes it sets.
 * Unknown keys throw with a did-you-mean hint, as do the removed `commission`
 * keys (a silently ignored key changes costs without any signal).
 */
export function simEngineConfigFromObject(configObj: unknown): Partial<StrategyConfig> {
  const config: Partial<StrategyConfig> = {};

  if (!configObj || typeof configObj !== 'object' || Array.isArray(configObj)) return config;

  for (const [propKey, val] of Object.entries(configObj as Record<string, unknown>)) {
    switch (propKey) {
      case 'initial_capital':
        if (typeof val === 'number') config.initialCapital = val;
        break;
      case 'commission':
      case 'commission_type':
        throw new Error(`broker config "${propKey}" was removed \u2014 use fee_model: "percent" with fee_percent, or fee_model: "per-lot" with per_lot_fee`);
      case 'slippage':
        if (typeof val === 'number') config.slippage = val;
        break;
      case 'spread':
        if (typeof val === 'number' && val >= 0) config.spread = val;
        break;
      case 'swap_long':
        if (typeof val === 'number') config.swapLong = val;
        break;
      case 'swap_short':
        if (typeof val === 'number') config.swapShort = val;
        break;
      case 'swap_3day':
        if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 6) config.swap3Day = val;
        break;
      case 'swap_mode':
        if (typeof val === 'string' && ['disabled', 'points', 'money', 'interest'].includes(val)) {
          config.swapMode = val as SwapMode;
        } else if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 6) {
          // MT5 EnSwapMode numeric aliases: 0=disabled, 1=points, 2=money, 3-6=interest.
          config.swapMode = val === 0 ? 'disabled' : val === 1 ? 'points' : val === 2 ? 'money' : 'interest';
        }
        break;
      case 'swap_year_days':
        if (val === 360 || val === 365) config.swapYearDays = val;
        break;
      case 'swap_rates':
        if (Array.isArray(val) && val.length === 7 && val.every(v => typeof v === 'number')) {
          config.swapWeekdayMultipliers = val as number[];
        }
        break;
      case 'candle_price':
        if (val === 'bid' || val === 'mid') config.candlePrice = val;
        break;
      case 'leverage':
        if (typeof val === 'number') config.leverage = val;
        break;
      case 'currency':
        if (typeof val === 'string') config.currency = val;
        break;
      case 'execution_strategy':
        if (typeof val === 'string' && (EXECUTION_STRATEGY_NAMES as string[]).includes(val)) {
          config.executionStrategy = val as BuiltinStrategyName;
        }
        break;
      case 'position_model':
        if (typeof val === 'string' && (POSITION_MODEL_NAMES as readonly string[]).includes(val)) {
          config.executionOverrides = { ...config.executionOverrides, position_model: val };
        }
        break;
      case 'fill_model':
        if (typeof val === 'string') config.executionOverrides = { ...config.executionOverrides, fill_model: val };
        break;
      case 'fee_model':
        if (typeof val === 'string') config.executionOverrides = { ...config.executionOverrides, fee_model: val };
        break;
      case 'per_lot_fee':
        if (typeof val === 'number' && val >= 0) config.executionOverrides = { ...config.executionOverrides, per_lot_fee: val };
        break;
      case 'fee_percent':
        if (typeof val === 'number' && val >= 0) config.executionOverrides = { ...config.executionOverrides, fee_percent: val };
        break;
      case 'maker_fee':
        if (typeof val === 'number' && val >= 0) config.executionOverrides = { ...config.executionOverrides, maker_fee: val };
        break;
      case 'taker_fee':
        if (typeof val === 'number' && val >= 0) config.executionOverrides = { ...config.executionOverrides, taker_fee: val };
        break;
      case 'margin_model':
        if (typeof val === 'string') config.executionOverrides = { ...config.executionOverrides, margin_model: val };
        break;
      case 'stop_out_level':
        if (typeof val === 'number') config.executionOverrides = { ...config.executionOverrides, stop_out_level: val };
        break;
      case 'fill_timeframe':
        if (typeof val === 'string') config.fillTimeframe = val;
        break;
      case 'allocated_capital':
        // Read by brokerConfigFromFields on the live path; nothing for SimEngine.
        break;
      default:
        throw new Error(brokerConfigKeyError(propKey) ?? `Unknown broker config key "${propKey}"`);
    }
  }

  return config;
}

/**
 * Merge data configs with proper override precedence.
 * Higher-priority sources override lower-priority ones.
 * 
 * Precedence (highest to lowest):
 *   1. CLI flags / playground toolbar (passed as `external`)
 *   2. candles() declaration
 *   3. broker()/risk()/mode() declarations (passed as `declConfig`)
 *   4. Runtime defaults (applied by caller)
 */
export function mergeDataConfigs(
  external: Partial<ScriptDataConfig>,
  dataDecl: ScriptDataConfig,
  declConfig: Partial<ScriptDataConfig> | undefined,
): ScriptDataConfig {
  return {
    ...stripUndefined(declConfig),
    ...stripUndefined(dataDecl),
    ...stripUndefined(external),
  };
}

function stripUndefined<T extends object>(obj: T | undefined): Partial<T> {
  if (!obj) return {} as Partial<T>;
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) result[k] = v;
  }
  return result as Partial<T>;
}

// ── Broker Config Extraction ─────────────────────────────────────────────────────
// Extracts typed broker fields from broker() declarations.

export interface BrokerConfigExtract {
  adapter?: string;
  saved?: string;
  positionType?: PositionType;
  /** Which kind of human identifier `identifier` holds. Absent on brokers that
   *  need none (MT5) and on declarations using the legacy `email` field. */
  identifierKind?: 'email' | 'mobile';
  /** The human identifier the broker authenticates: an email address or an
   *  E.164 mobile number, as named by `identifierKind`. */
  identifier?: string;
  /** Legacy spelling of `identifierKind: "email"` + `identifier`. Kept so scripts
   *  written before the pair existed still connect. */
  email?: string;
  password?: string;
  token?: string;
  /** Gateway-issued API key for the trading account. The DO authenticates from
   *  its pushed credential bag, so this is only meaningful on a path that has no
   *  bag (playground live runs, CLI live runs). The browser tab holds this for
   *  the duration of the run; the operational token it obtains expires in 1h. */
  apiKey?: string;
  /** Exchange API secret accompanying `apiKey` on a multi-venue gateway that
   *  takes the venue credential at login. */
  apiSecret?: string;
  /** Exchange API passphrase (OKX requires one; other venues do not). */
  passphrase?: string;
  /** Venue id the inline exchange credential belongs to (e.g. "okx"). */
  exchange?: string;
  /** Declared account kind for venues that cannot report one: "paper" or
   *  "real". An unrecognised value is dropped so the gateway refuses the login
   *  rather than guessing an environment. */
  accountKind?: 'paper' | 'real';
  /** Venue API host override for regional entities (e.g. OKX Singapore's
   *  "my.okx.com"). Omit for the venue's default host. */
  hostname?: string;
  /** Trading account PK (integer). Common to all brokers — selects which
   *  trading account to use. The MT5 Manager Web API admin login is NOT
   *  this field; it lives in the gateway's own env config. */
  login?: string;
  /** Capital allocated to this strategy from the shared broker account (live mode only). */
  allocatedCapital?: number;
  /** True when the declaration names an account at all — `login` alone counts,
   *  because the deployed Durable Object authenticates from the credential bag
   *  pushed to it and its script text is deliberately `{adapter, login}`. */
  hasCredentials: boolean;
  /** True only when the declaration carries a secret the gateway will accept
   *  (`apiKey`, `apiSecret`, `password` or `token`) — so a host with no bag to
   *  fall back on can tell "already authenticated" from "names an account".
   *  `identifier`, `email` and `login` are selectors, not secrets: a declaration
   *  holding only those cannot connect and still needs its credentials resolved. */
  hasAuthSecret: boolean;
}

// ── Data Load Call Extraction ─────────────────────────────────────────────────────
// Extracts secondary dataset requests from data.loadCandles() declarations.

/**
 * Host-friendly config for a single data.loadCandles() call.
 * Mirrors the DataLoadCall AST node but is usable independently.
 *
 * Syntax:
 *   var vix = data.loadCandles({ adapter: "demotrader.net", symbol: "VIX", resolution_type: "1h" });
 */
export interface DataLoadConfig {
  varName: string;
  provider: string;
  symbol: string;
  timeframe: string;
  bars?: number;
  from?: number;
  to?: number;
  /** Fill mode: "ffill" (default) or "none". */
  fill?: string;
  /** Staleness cap (primary bars) for ffill. */
  fillLimit?: number;
  /** Lookahead opt-in (forming-bar values). */
  lookahead?: boolean;
  /** @deprecated Use `fill` instead. */
  gaps?: string;
}

/**
 * Extract data load configurations from parsed AST dataLoadCalls.
 * Returns an array of DataLoadConfig for host environments to resolve.
 */
export function extractDataLoadCalls(dataLoadCalls: DataLoadCall[]): DataLoadConfig[] {
  return dataLoadCalls.map(dlc => ({
    varName: dlc.varName,
    provider: dlc.provider,
    symbol: dlc.symbol,
    timeframe: dlc.timeframe,
    bars: dlc.bars,
    from: dlc.from,
    to: dlc.to,
    fill: dlc.fill,
    fillLimit: dlc.fillLimit,
    lookahead: dlc.lookahead,
    gaps: dlc.gaps,
  }));
}
