import { parse, extractSimEngineConfigFromBrokerDecl } from '@quantscript/lang';
import {
  DEFAULT_STRATEGY_CONFIG,
  BROKER_CONFIG_FIELDS,
  FORM_FIELD_KEYS,
  getBrokerConfigField,
  validateBrokerConfigValue,
  getBuiltinStrategy,
  buildSwapWeekdayMultipliers,
  type StrategyConfig,
  type BuiltinStrategyName,
  type SwapMode,
} from '@quantscript/sim-broker';

/** Schema-keyed form values. Axis fields may hold the 'preset' sentinel. */
export type BrokerFormValue = number | string | number[] | undefined;
export type BrokerConfigFormState = Record<string, BrokerFormValue>;

export function createDefaultBrokerForm(): BrokerConfigFormState {
  const form: BrokerConfigFormState = {};
  for (const field of BROKER_CONFIG_FIELDS) {
    if (field.liveOnly) continue;
    form[field.key] = Array.isArray(field.default) ? [...field.default] : field.default;
  }
  return form;
}

export const DEFAULT_BROKER_FORM: BrokerConfigFormState = createDefaultBrokerForm();

// ── Value coercion helpers ──────────────────────────────────────────────────

function asNumber(v: BrokerFormValue, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asString(v: BrokerFormValue, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function asNumberArray(v: BrokerFormValue, fallback: number[]): number[] {
  if (Array.isArray(v) && v.length === 7 && v.every(n => typeof n === 'number' && Number.isFinite(n))) {
    return [...v];
  }
  return [...fallback];
}

function isOptionValue(key: string, value: unknown): boolean {
  return !!getBrokerConfigField(key)?.options?.some(o => o.value === value);
}

// ── Validation ──────────────────────────────────────────────────────────────

/**
 * Validate every schema-keyed field. Returns a map of field key → error message.
 * An absent field is validated against its default so partial forms stay valid.
 */
export function validateBrokerForm(form: BrokerConfigFormState): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const key of FORM_FIELD_KEYS) {
    const field = getBrokerConfigField(key);
    const value = form[key] === undefined ? field?.default : form[key];
    const err = validateBrokerConfigValue(key, value);
    if (err) errors[key] = err;
  }
  // Cross-field guard: the engine throws on percent fees without a rate.
  if (form.fee_model === 'percent' && !errors.fee_percent) {
    const rate = form.fee_percent;
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) {
      errors.fee_percent = 'Enter a rate of 0 or more';
    }
  }
  return errors;
}

export function isBrokerFormValid(form: BrokerConfigFormState): boolean {
  return Object.keys(validateBrokerForm(form)).length === 0;
}

// ── Config ↔ form mapping ───────────────────────────────────────────────────

/**
 * Seed the form from a simulator config (script broker() extraction or defaults).
 * Lossless: every schema field maps across, including maker-taker / per-share fees.
 */
export function overrideToForm(cfg: Partial<StrategyConfig>): BrokerConfigFormState {
  const form = createDefaultBrokerForm();
  const ov = (cfg.executionOverrides ?? {}) as Record<string, unknown>;

  if (typeof cfg.initialCapital === 'number' && Number.isFinite(cfg.initialCapital)) form.initial_capital = cfg.initialCapital;
  if (typeof cfg.slippage === 'number' && Number.isFinite(cfg.slippage)) form.slippage = cfg.slippage;
  if (typeof cfg.spread === 'number' && Number.isFinite(cfg.spread)) form.spread = cfg.spread;
  if (cfg.candlePrice === 'bid' || cfg.candlePrice === 'mid') form.candle_price = cfg.candlePrice;
  if (typeof cfg.leverage === 'number' && Number.isFinite(cfg.leverage)) form.leverage = cfg.leverage;
  if (typeof cfg.currency === 'string') form.currency = cfg.currency;
  if (typeof cfg.executionStrategy === 'string' && isOptionValue('execution_strategy', cfg.executionStrategy)) {
    form.execution_strategy = cfg.executionStrategy;
  } else if (cfg.executionStrategy && typeof cfg.executionStrategy === 'object') {
    const name = (cfg.executionStrategy as { name?: unknown }).name;
    if (typeof name === 'string' && isOptionValue('execution_strategy', name)) form.execution_strategy = name;
  }
  if (typeof cfg.fillTimeframe === 'string') form.fill_timeframe = cfg.fillTimeframe;
  if (typeof cfg.swapLong === 'number' && Number.isFinite(cfg.swapLong)) form.swap_long = cfg.swapLong;
  if (typeof cfg.swapShort === 'number' && Number.isFinite(cfg.swapShort)) form.swap_short = cfg.swapShort;
  if (typeof cfg.swap3Day === 'number' && isOptionValue('swap_3day', cfg.swap3Day)) form.swap_3day = cfg.swap3Day;
  if (typeof cfg.swapMode === 'string' && isOptionValue('swap_mode', cfg.swapMode)) form.swap_mode = cfg.swapMode;
  if (typeof cfg.swapYearDays === 'number' && isOptionValue('swap_year_days', cfg.swapYearDays)) form.swap_year_days = cfg.swapYearDays;

  const swap3Day = asNumber(form.swap_3day, DEFAULT_STRATEGY_CONFIG.swap3Day);
  if (Array.isArray(cfg.swapWeekdayMultipliers) && cfg.swapWeekdayMultipliers.length === 7) {
    form.swap_rates = [...cfg.swapWeekdayMultipliers];
  } else {
    form.swap_rates = buildSwapWeekdayMultipliers(swap3Day);
  }

  if (typeof ov.position_model === 'string' && isOptionValue('position_model', ov.position_model)) {
    form.position_model = ov.position_model;
  }
  if (typeof ov.fill_model === 'string' && isOptionValue('fill_model', ov.fill_model)) {
    form.fill_model = ov.fill_model;
  }
  if (typeof ov.margin_model === 'string' && isOptionValue('margin_model', ov.margin_model)) {
    form.margin_model = ov.margin_model;
  }

  // Fee model: per_lot_fee alone implies per-lot (SimEngine's own rule).
  const rawFeeModel = typeof ov.fee_model === 'string' ? ov.fee_model : undefined;
  if (rawFeeModel && isOptionValue('fee_model', rawFeeModel)) {
    form.fee_model = rawFeeModel;
  } else if (rawFeeModel === undefined && typeof ov.per_lot_fee === 'number') {
    form.fee_model = 'per-lot';
  }
  if (typeof ov.fee_percent === 'number' && Number.isFinite(ov.fee_percent)) form.fee_percent = ov.fee_percent;
  if (typeof ov.per_lot_fee === 'number' && Number.isFinite(ov.per_lot_fee)) form.per_lot_fee = ov.per_lot_fee;
  if (typeof ov.maker_fee === 'number' && Number.isFinite(ov.maker_fee)) form.maker_fee = ov.maker_fee;
  if (typeof ov.taker_fee === 'number' && Number.isFinite(ov.taker_fee)) form.taker_fee = ov.taker_fee;
  if (typeof ov.stop_out_level === 'number' && Number.isFinite(ov.stop_out_level)) form.stop_out_level = ov.stop_out_level;

  return form;
}

/**
 * Map the form onto a simulator config override. The form is user-owned once
 * edited, so every axis key is emitted explicitly (undefined clears a script
 * value / returns to the preset). fill_timeframe is never posted: Labs has no
 * fine-timeframe feed.
 */
export function formToOverride(form: BrokerConfigFormState): Partial<StrategyConfig> {
  const cfg: Partial<StrategyConfig> = {
    initialCapital: asNumber(form.initial_capital, DEFAULT_STRATEGY_CONFIG.initialCapital),
    slippage: asNumber(form.slippage, DEFAULT_STRATEGY_CONFIG.slippage),
    spread: asNumber(form.spread, DEFAULT_STRATEGY_CONFIG.spread),
    candlePrice: form.candle_price === 'bid' ? 'bid' : 'mid',
    leverage: asNumber(form.leverage, DEFAULT_STRATEGY_CONFIG.leverage),
    currency: asString(form.currency, DEFAULT_STRATEGY_CONFIG.currency),
    executionStrategy: asString(
      form.execution_strategy,
      DEFAULT_STRATEGY_CONFIG.executionStrategy as string,
    ) as BuiltinStrategyName,
    swapLong: asNumber(form.swap_long, DEFAULT_STRATEGY_CONFIG.swapLong),
    swapShort: asNumber(form.swap_short, DEFAULT_STRATEGY_CONFIG.swapShort),
    swap3Day: asNumber(form.swap_3day, DEFAULT_STRATEGY_CONFIG.swap3Day),
    swapMode: asString(form.swap_mode, DEFAULT_STRATEGY_CONFIG.swapMode) as SwapMode,
    swapYearDays: asNumber(form.swap_year_days, DEFAULT_STRATEGY_CONFIG.swapYearDays),
    swapWeekdayMultipliers: asNumberArray(
      form.swap_rates,
      buildSwapWeekdayMultipliers(asNumber(form.swap_3day, DEFAULT_STRATEGY_CONFIG.swap3Day)),
    ),
  };

  const axisValue = (key: string): string | undefined => {
    const v = form[key];
    return typeof v === 'string' && v !== 'preset' ? v : undefined;
  };

  const ov: Record<string, unknown> = {
    position_model: axisValue('position_model'),
    fill_model: axisValue('fill_model'),
    margin_model: axisValue('margin_model'),
  };

  const feeModel = typeof form.fee_model === 'string' && form.fee_model !== 'preset' ? form.fee_model : undefined;
  ov.fee_model = feeModel;
  // Clear every rate key, then set only the selected model's parameters.
  ov.fee_percent = undefined;
  ov.per_lot_fee = undefined;
  ov.maker_fee = undefined;
  ov.taker_fee = undefined;
  if (feeModel === 'percent') {
    ov.fee_percent = asNumber(form.fee_percent, 0);
  } else if (feeModel === 'per-lot') {
    ov.per_lot_fee = asNumber(form.per_lot_fee, 10);
  } else if (feeModel === 'maker-taker') {
    ov.maker_fee = asNumber(form.maker_fee, 0.001);
    ov.taker_fee = asNumber(form.taker_fee, 0.001);
  }

  ov.stop_out_level = asNumber(form.stop_out_level, 50);

  cfg.executionOverrides = ov;
  return cfg;
}

export interface EffectiveBrokerAxes {
  strategyName: string;
  position: string;
  fill: string;
  fee: string;
  margin: string;
  stopOutLevel: number;
}

/** Resolve the effective axis models for the live summary (preset + overrides). */
export function resolveEffectiveAxes(form: BrokerConfigFormState): EffectiveBrokerAxes {
  const strategyName = asString(
    form.execution_strategy,
    DEFAULT_STRATEGY_CONFIG.executionStrategy as string,
  );
  const preset = getBuiltinStrategy(strategyName) ?? getBuiltinStrategy('bar-match-hedging')!;
  const axis = (key: string, fallback: string): string => {
    const v = form[key];
    return typeof v === 'string' && v !== 'preset' ? v : fallback;
  };
  return {
    strategyName,
    position: axis('position_model', preset.position.model),
    fill: axis('fill_model', preset.fill.model),
    fee: axis('fee_model', preset.fee.model),
    margin: axis('margin_model', preset.margin.model),
    stopOutLevel: asNumber(form.stop_out_level, 50),
  };
}

/** Apply a field edit; changing swap_3day also moves the default weekday table. */
export function changeBrokerField(
  form: BrokerConfigFormState,
  key: string,
  value: BrokerFormValue,
): BrokerConfigFormState {
  const next: BrokerConfigFormState = { ...form, [key]: Array.isArray(value) ? [...value] : value };
  if (key === 'swap_3day' && typeof value === 'number') {
    const prevDay = asNumber(form.swap_3day, DEFAULT_STRATEGY_CONFIG.swap3Day);
    const prevDefault = buildSwapWeekdayMultipliers(prevDay);
    const current = asNumberArray(form.swap_rates, prevDefault);
    if (current.every((v, i) => v === prevDefault[i])) {
      next.swap_rates = buildSwapWeekdayMultipliers(value);
    }
  }
  return next;
}

// ── Seed extraction ─────────────────────────────────────────────────────────

/**
 * Read the script's first broker() declaration as a sim-config seed.
 * Throw-safe: removed config keys (commission) throw in extraction — report
 * the error instead of seeding. Unknown keys are parser-level errors, so
 * seeding skips silently; Run1 surfaces the parse error itself.
 */
export function extractBrokerSeed(code: string): { cfg: Partial<StrategyConfig> | null; error?: string } {
  try {
    const parsed = parse(code);
    if (parsed.errors.length > 0 || !parsed.ast) return { cfg: null };
    const decls = parsed.ast.brokerDecls ?? [];
    if (decls.length === 0) return { cfg: null };
    return { cfg: extractSimEngineConfigFromBrokerDecl(decls[0]) };
  } catch (err) {
    return { cfg: null, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Session sanitize / migrate ──────────────────────────────────────────────

/**
 * Validate a session-restored form. Accepts the current schema-keyed shape and
 * migrates the legacy camelCase BrokerFormState (initialCapital / feeModel /
 * feeRate ...). Invalid or missing fields fall back to defaults.
 */
export function sanitizeBrokerForm(raw: unknown): BrokerConfigFormState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return createDefaultBrokerForm();
  const r = raw as Record<string, unknown>;

  const legacy = 'initialCapital' in r || 'feeModel' in r || 'candlePrice' in r || 'feeRate' in r;
  if (legacy) {
    const form = createDefaultBrokerForm();
    const num = (v: unknown, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    if (typeof r.initialCapital === 'number' && Number.isFinite(r.initialCapital)) form.initial_capital = r.initialCapital;
    if (typeof r.spread === 'number' && Number.isFinite(r.spread)) form.spread = r.spread;
    if (typeof r.slippage === 'number' && Number.isFinite(r.slippage)) form.slippage = r.slippage;
    if (r.candlePrice === 'bid' || r.candlePrice === 'mid') form.candle_price = r.candlePrice;
    if (typeof r.leverage === 'number' && Number.isFinite(r.leverage)) form.leverage = r.leverage;
    const feeModel = r.feeModel;
    const feeRate = num(r.feeRate, 0);
    if (feeModel === 'none') {
      form.fee_model = 'none';
    } else if (feeModel === 'percent') {
      form.fee_model = 'percent';
      form.fee_percent = feeRate >= 0 ? feeRate : 0;
    } else if (feeModel === 'per-lot') {
      form.fee_model = 'per-lot';
      form.per_lot_fee = feeRate >= 0 ? feeRate : 0;
    } else {
      form.fee_model = 'preset';
    }
    return form;
  }

  const form = createDefaultBrokerForm();
  for (const key of FORM_FIELD_KEYS) {
    if (!(key in r)) continue;
    const value = r[key];
    if (validateBrokerConfigValue(key, value) === null) {
      form[key] = Array.isArray(value) ? [...(value as number[])] : (value as number | string);
    }
  }
  return form;
}
