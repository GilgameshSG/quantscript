import { parse, extractSimEngineConfigFromBrokerDecl } from '@quantscript/lang';
import { DEFAULT_STRATEGY_CONFIG, type StrategyConfig } from '@quantscript/sim-broker';

/** Fee choices the Sim Broker form offers. 'preset' keeps the execution
 *  strategy's own fee model (BarMatchHedging's default). */
export type FeeModelChoice = 'preset' | 'none' | 'percent' | 'per-lot';

export interface BrokerFormState {
  initialCapital: number;
  spread: number;
  slippage: number;
  candlePrice: 'bid' | 'mid';
  leverage: number;
  feeModel: FeeModelChoice;
  /** Percent rate or per-lot fee, depending on feeModel. */
  feeRate: number;
}

export const DEFAULT_BROKER_FORM: BrokerFormState = {
  initialCapital: DEFAULT_STRATEGY_CONFIG.initialCapital,
  spread: DEFAULT_STRATEGY_CONFIG.spread,
  slippage: DEFAULT_STRATEGY_CONFIG.slippage,
  candlePrice: DEFAULT_STRATEGY_CONFIG.candlePrice,
  leverage: DEFAULT_STRATEGY_CONFIG.leverage,
  feeModel: 'preset',
  feeRate: 0,
};

/** Percent/per-lot need a finite, non-negative rate; the engine throws on
 *  fee_model:'percent' without fee_percent, so an invalid rate must never ship. */
export function feeRateValid(form: BrokerFormState): boolean {
  if (form.feeModel === 'percent' || form.feeModel === 'per-lot') {
    return Number.isFinite(form.feeRate) && form.feeRate >= 0;
  }
  return true;
}

/**
 * Map the form onto a simulator config override. Fee keys are always present
 * (explicit undefined) so choosing 'preset' clears any script-seeded fee —
 * per_lot_fee alone implies the per-lot model in SimEngine. An invalid rate
 * falls back to preset; the panel surfaces the inline error.
 */
export function formToOverride(form: BrokerFormState): Partial<StrategyConfig> {
  const fee: Record<string, unknown> = {
    fee_model: undefined,
    fee_percent: undefined,
    per_lot_fee: undefined,
  };
  if (form.feeModel === 'none') {
    fee.fee_model = 'none';
  } else if (form.feeModel === 'percent' && feeRateValid(form)) {
    fee.fee_model = 'percent';
    fee.fee_percent = form.feeRate;
  } else if (form.feeModel === 'per-lot' && feeRateValid(form)) {
    fee.fee_model = 'per-lot';
    fee.per_lot_fee = form.feeRate;
  }
  return {
    initialCapital: form.initialCapital,
    spread: form.spread,
    slippage: form.slippage,
    candlePrice: form.candlePrice,
    leverage: form.leverage,
    executionOverrides: fee,
  };
}

/** Seed the form from a simulator config (the script's broker() declaration). */
export function overrideToForm(cfg: Partial<StrategyConfig>): BrokerFormState {
  const ov = cfg.executionOverrides ?? {};
  let feeModel: FeeModelChoice = 'preset';
  let feeRate = 0;
  if (ov.fee_model === 'none') {
    feeModel = 'none';
  } else if (ov.fee_model === 'percent') {
    feeModel = 'percent';
    feeRate = typeof ov.fee_percent === 'number' ? ov.fee_percent : 0;
  } else if (ov.fee_model === 'per-lot' || typeof ov.per_lot_fee === 'number') {
    feeModel = 'per-lot';
    feeRate = typeof ov.per_lot_fee === 'number' ? ov.per_lot_fee : 10;
  }
  return {
    initialCapital: cfg.initialCapital ?? DEFAULT_BROKER_FORM.initialCapital,
    spread: cfg.spread ?? DEFAULT_BROKER_FORM.spread,
    slippage: cfg.slippage ?? DEFAULT_BROKER_FORM.slippage,
    candlePrice: cfg.candlePrice ?? DEFAULT_BROKER_FORM.candlePrice,
    leverage: cfg.leverage ?? DEFAULT_BROKER_FORM.leverage,
    feeModel,
    feeRate,
  };
}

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

/** Validate a session-restored form; unknown shape falls back to defaults. */
export function sanitizeBrokerForm(raw: unknown): BrokerFormState {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BROKER_FORM };
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const feeModel: FeeModelChoice =
    r.feeModel === 'none' || r.feeModel === 'percent' || r.feeModel === 'per-lot' ? r.feeModel : 'preset';
  return {
    initialCapital: num(r.initialCapital, DEFAULT_BROKER_FORM.initialCapital),
    spread: num(r.spread, DEFAULT_BROKER_FORM.spread),
    slippage: num(r.slippage, DEFAULT_BROKER_FORM.slippage),
    candlePrice: r.candlePrice === 'bid' ? 'bid' : 'mid',
    leverage: num(r.leverage, DEFAULT_BROKER_FORM.leverage),
    feeModel,
    feeRate: num(r.feeRate, DEFAULT_BROKER_FORM.feeRate),
  };
}