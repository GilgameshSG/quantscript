// ── Universal Script Config ─────────────────────────────────────────────────────
// Script name extraction from mode() declaration.

import type { CandlesDeclaration, TicksDeclaration, BrokerDeclaration, RiskDeclaration, ModeDeclaration, Expr, ObjectLiteral, CallArg, DataLoadCall } from './ast.ts';
import type { StrategyConfig } from './trading/types.ts';
import type { BuiltinStrategyName, SwapMode } from '@quantscript/sim-broker';

/**
 * Extract script name from mode() declaration's second positional argument.
 * mode("backtest", "My Strategy Name");
 * Returns undefined if no name is provided.
 */
export function extractScriptName(decl: ModeDeclaration): string | undefined {
  for (const arg of decl.args) {
    if (arg.type === 'NamedArg' && arg.name === 'script_name') {
      if (arg.value.type === 'Literal' && typeof arg.value.value === 'string') {
        return arg.value.value;
      }
    }
  }
  return undefined;
}

// ── Script Data Configuration ────────────────────────────────────────────────────
// Extracts data requirements from candles() declarations.

export type PositionType = 'hedging' | 'netting' | 'any';

export interface ScriptDataConfig {
  symbol?: string;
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
  mode?: string;
  positionType?: PositionType;
}

/**
 * Extract data configuration from candles() declaration.
 * 
 * Syntax:
 *   candles(symbol: "BTCUSD", resolution_type: "1m", bars: 120, adapter: "demotrader.net");
 *   candles(adapter: "csv", file: "./data/BTCUSD_1h.csv");
 * 
 * Uses the first candles() declaration if multiple exist.
 */
export function extractDataConfig(candlesDecls: CandlesDeclaration[]): ScriptDataConfig {
  if (candlesDecls.length === 0) return {};

  const decl = candlesDecls[0];
  const config: ScriptDataConfig = {};

  for (const arg of decl.args) {
    if (arg.type === 'NamedArg') {
      const val = arg.value;
      if (val.type !== 'Literal') continue;

      switch (arg.name) {
        case 'symbol':
          if (typeof val.value === 'string') config.symbol = val.value;
          break;
        case 'resolution_type':
          if (typeof val.value === 'string') config.timeframe = val.value;
          break;
        case 'bars':
          if (typeof val.value === 'number') config.bars = val.value;
          break;
        case 'from_timestamp':
          if (typeof val.value === 'number') config.from = val.value;
          break;
        case 'from':
          // backward-compat alias
          if (typeof val.value === 'number') config.from ??= val.value;
          break;
        case 'to_timestamp':
          if (typeof val.value === 'number') config.to = val.value;
          break;
        case 'to':
          // backward-compat alias
          if (typeof val.value === 'number') config.to ??= val.value;
          break;
        case 'adapter':
          if (typeof val.value === 'string') config.provider = val.value;
          break;
        case 'file':
          if (typeof val.value === 'string') config.file = val.value;
          break;
        case 'fill_file':
          if (typeof val.value === 'string') config.fillFile = val.value;
          break;
        case 'stream':
          if (typeof val.value === 'string') config.stream = val.value;
          break;
        case 'poll':
          if (typeof val.value === 'number') config.poll = val.value;
          break;
      }
    }
  }

  return config;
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
 *   ticks(symbol: "EURUSD", adapter: "demotrader.net");
 *   ticks(symbols: ["EURUSD", "GBPUSD"], adapter: "demotrader.net");
 * 
 * Uses the first ticks() declaration if multiple exist.
 */
export function extractTicksConfig(ticksDecls: TicksDeclaration[]): TicksConfig | undefined {
  if (ticksDecls.length === 0) return undefined;

  const decl = ticksDecls[0];
  const config: TicksConfig = { symbols: [], provider: '' };

  for (const arg of decl.args) {
    if (arg.type === 'NamedArg') {
      if (arg.name === 'adapter') {
        const val = evalLiteralExpr(arg.value);
        if (typeof val === 'string') config.provider = val;
      } else if (arg.name === 'symbol' || arg.name === 'symbols') {
        const val = evalLiteralExpr(arg.value);
        if (typeof val === 'string') {
          config.symbols = [val];
        } else if (Array.isArray(val)) {
          config.symbols = val.filter((v): v is string => typeof v === 'string');
        }
      }
    }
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


/**
 * Extract broker configuration from a broker() declaration.
 * broker(saved: "MyBrokerAccount1");
 * broker(adapter: "demotrader.net", email: "...", password: "...", token: "...", account_id: "...", position_type: "hedging");
 * broker(adapter: "demotrader.net", email: "...", password: "...", config: { allocated_capital: 10000 });
 */
export function extractBrokerConfigFromDecl(decl: BrokerDeclaration): BrokerConfigExtract {
  const result: BrokerConfigExtract = {
    positionType: 'any',
    hasCredentials: false,
  };

  for (const arg of decl.args) {
    // Enforce named arguments only — positional args are not allowed
    if (arg.type === 'PositionalArg') {
      throw new Error('broker() requires named arguments only (e.g., broker(saved: "..."), broker(adapter: "...", email: "..."))');
    }
    if (arg.type === 'NamedArg') {
      const val = arg.value;

      // Handle config: { ... } object literal (allocated_capital etc.)
      if (arg.name === 'config' && val.type === 'ObjectLiteral') {
        for (const prop of val.properties) {
          const propVal = evalLiteralExpr(prop.value);
          if (prop.key === 'allocated_capital' && typeof propVal === 'number') {
            result.allocatedCapital = propVal;
          }
        }
        continue;
      }

      if (val.type !== 'Literal') continue;

      switch (arg.name) {
        case 'saved':
          if (typeof val.value === 'string') result.saved = val.value;
          break;
        case 'adapter':
          if (typeof val.value === 'string') result.adapter = val.value;
          break;
        case 'email':
          if (typeof val.value === 'string') result.email = val.value;
          break;
        case 'password':
          if (typeof val.value === 'string') result.password = val.value;
          break;
        case 'token':
          if (typeof val.value === 'string') result.token = val.value;
          break;
        case 'account_id':
          if (typeof val.value === 'string') result.accountId = val.value;
          break;
        case 'login':
          if (typeof val.value === 'string') result.login = val.value;
          break;
        case 'trader_login':
          if (typeof val.value === 'string') result.traderLogin = val.value;
          break;
        case 'position_type': {
          if (typeof val.value === 'string') {
            const pm = val.value;
            if (pm === 'hedging' || pm === 'netting' || pm === 'any') {
              result.positionType = pm;
            }
          }
          break;
        }
      }
    }
  }

  result.hasCredentials = !!(result.email || result.password || result.token || result.login);
  return result;
}

/**
 * Extract risk configuration from risk() declarations.
 * risk(max_position_pct: 20, daily_loss_limit: 3);
 */
export function extractRiskConfig(decls: RiskDeclaration[]): Record<string, unknown> | undefined {
  if (decls.length === 0) return undefined;

  const risk: Record<string, unknown> = {};
  // Use the first risk declaration (multiple risk() decls are unusual but supported)
  const decl = decls[0];

  for (const arg of decl.args) {
    if (arg.type === 'NamedArg') {
      const val = arg.value;
      if (val.type !== 'Literal') continue;

      // Map snake_case script args to camelCase risk config keys
      switch (arg.name) {
        case 'max_order_qty':
          if (typeof val.value === 'number') risk.maxOrderQty = val.value;
          break;
        case 'max_daily_orders':
          if (typeof val.value === 'number') risk.maxDailyOrders = val.value;
          break;
        case 'max_trades_per_day':
          if (typeof val.value === 'number') risk.maxTradesPerDay = val.value;
          break;
        case 'daily_loss_limit':
          if (typeof val.value === 'number') risk.dailyLossLimit = val.value;
          break;
        case 'daily_profit_target':
          if (typeof val.value === 'number') risk.dailyProfitTarget = val.value;
          break;
        case 'weekly_loss_limit':
          if (typeof val.value === 'number') risk.weeklyLossLimit = val.value;
          break;
        case 'max_consecutive_losses':
          if (typeof val.value === 'number') risk.maxConsecutiveLosses = val.value;
          break;
        case 'max_positions':
          if (typeof val.value === 'number') risk.maxPositions = val.value;
          break;
        case 'max_loss_per_trade':
          if (typeof val.value === 'number') risk.maxLossPerTrade = val.value;
          break;
        case 'min_balance':
          if (typeof val.value === 'number') risk.minBalance = val.value;
          break;
        case 'min_equity':
          if (typeof val.value === 'number') risk.minEquity = val.value;
          break;
        case 'max_margin_pct':
          if (typeof val.value === 'number') risk.maxMarginPct = val.value;
          break;
        case 'max_position_pct':
          if (typeof val.value === 'number') risk.maxPositionPct = val.value;
          break;
        case 'kill_switch':
          if (val.value === true || val.value === 'true') risk.killSwitch = true;
          break;
        case 'required_currency':
          if (typeof val.value === 'string') risk.requiredCurrency = val.value;
          break;
        case 'min_leverage':
          if (typeof val.value === 'number') risk.minLeverage = val.value;
          break;
        case 'required_position_type':
          if (typeof val.value === 'string') risk.requiredPositionType = val.value;
          break;
      }
    }
  }

  return Object.keys(risk).length > 0 ? risk : undefined;
}

/**
 * Extract mode configuration from a mode() declaration.
 * mode("backtest", "My Script");
 * 
 * mode() sets the execution mode and optional script name.
 * All simulation parameters are configured via broker("sim", { ... }).
 */
export function extractModeConfig(decl: ModeDeclaration): ScriptDataConfig {
  const config: ScriptDataConfig = {};

  for (const arg of decl.args) {
    if (arg.type === 'NamedArg' && arg.name === 'mode_type') {
      const val = arg.value;
      if (val.type === 'Literal' && typeof val.value === 'string') {
        config.mode = val.value;
      }
    }
  }

  return config;
}

/**
 * Extract SimEngine config from broker() declaration's `config` named argument.
 * 
 * Syntax:
 *   broker(adapter: "sim", config: {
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
 *   });
 * 
 * Returns Partial<StrategyConfig> for SimEngine instantiation.
 */
export function extractSimEngineConfigFromBrokerDecl(decl: BrokerDeclaration): Partial<StrategyConfig> {
  const config: Partial<StrategyConfig> = {};

  // Find the named 'config' argument (object literal with SimEngine config)
  for (const arg of decl.args) {
    if (arg.type === 'NamedArg' && arg.name === 'config') {
      if (arg.value.type !== 'ObjectLiteral') break;
      const obj = arg.value;
      for (const prop of obj.properties) {
        const val = evalLiteralExpr(prop.value);

        switch (prop.key) {
          case 'initial_capital':
            if (typeof val === 'number') config.initialCapital = val;
            break;
          case 'commission':
          case 'commission_type':
            throw new Error(`broker config "${prop.key}" was removed \u2014 use fee_model: "percent" with fee_percent, or fee_model: "per-lot" with per_lot_fee`);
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
            if (typeof val === 'string') {
              const validStrategies: BuiltinStrategyName[] = [
                'bar-match-netting',
                'bar-match-hedging',
                'crypto-spot',
                'crypto-futures',
                'us-equities',
              ];
              if (validStrategies.includes(val as BuiltinStrategyName)) {
                config.executionStrategy = val as BuiltinStrategyName;
              }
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
        }
      }
      break;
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
  email?: string;
  password?: string;
  token?: string;
  accountId?: string;
  /** MT5 Manager Web API login (mintmarkets.mu adapter). */
  login?: string;
  /** MT5 trader account login (mintmarkets.mu adapter). */
  traderLogin?: string;
  /** Capital allocated to this strategy from the shared broker account (live mode only). */
  allocatedCapital?: number;
  hasCredentials: boolean;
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
