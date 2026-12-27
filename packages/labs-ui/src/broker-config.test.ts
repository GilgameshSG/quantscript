import { describe, it, expect } from 'vitest';
import { DEFAULT_STRATEGY_CONFIG } from '@quantscript/sim-broker';
import {
  DEFAULT_BROKER_FORM,
  createDefaultBrokerForm,
  formToOverride,
  overrideToForm,
  extractBrokerSeed,
  sanitizeBrokerForm,
  validateBrokerForm,
  resolveEffectiveAxes,
  changeBrokerField,
  type BrokerConfigFormState,
} from './broker-config';

describe('formToOverride', () => {
  it('maps the default form to simulator defaults with preset axes', () => {
    const cfg = formToOverride(DEFAULT_BROKER_FORM);
    expect(cfg.initialCapital).toBe(DEFAULT_STRATEGY_CONFIG.initialCapital);
    expect(cfg.spread).toBe(DEFAULT_STRATEGY_CONFIG.spread);
    expect(cfg.slippage).toBe(DEFAULT_STRATEGY_CONFIG.slippage);
    expect(cfg.candlePrice).toBe(DEFAULT_STRATEGY_CONFIG.candlePrice);
    expect(cfg.leverage).toBe(DEFAULT_STRATEGY_CONFIG.leverage);
    expect(cfg.currency).toBe(DEFAULT_STRATEGY_CONFIG.currency);
    expect(cfg.executionStrategy).toBe(DEFAULT_STRATEGY_CONFIG.executionStrategy);
    expect(cfg.swapMode).toBe(DEFAULT_STRATEGY_CONFIG.swapMode);
    expect(cfg.swap3Day).toBe(DEFAULT_STRATEGY_CONFIG.swap3Day);
    expect(cfg.swapYearDays).toBe(DEFAULT_STRATEGY_CONFIG.swapYearDays);
    expect(cfg.executionOverrides?.fee_model).toBeUndefined();
    expect(cfg.executionOverrides?.fill_model).toBeUndefined();
    expect(cfg.executionOverrides?.position_model).toBeUndefined();
    expect(cfg.executionOverrides?.margin_model).toBeUndefined();
    expect(cfg.fillTimeframe).toBeUndefined();
  });

  it('maps percent fees with a rate', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, fee_model: 'percent', fee_percent: 0.05 });
    expect(cfg.executionOverrides).toMatchObject({ fee_model: 'percent', fee_percent: 0.05 });
  });

  it('maps per-lot fees with a rate', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, fee_model: 'per-lot', per_lot_fee: 7 });
    expect(cfg.executionOverrides).toMatchObject({ fee_model: 'per-lot', per_lot_fee: 7 });
  });

  it('maps none fees', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, fee_model: 'none' });
    expect(cfg.executionOverrides?.fee_model).toBe('none');
    expect(cfg.executionOverrides?.fee_percent).toBeUndefined();
    expect(cfg.executionOverrides?.per_lot_fee).toBeUndefined();
  });

  it('maps maker-taker and per-share fees without collapsing them', () => {
    const mt = formToOverride({
      ...DEFAULT_BROKER_FORM,
      fee_model: 'maker-taker',
      maker_fee: 0.0002,
      taker_fee: 0.0005,
    });
    expect(mt.executionOverrides).toMatchObject({
      fee_model: 'maker-taker', maker_fee: 0.0002, taker_fee: 0.0005,
    });
    const ps = formToOverride({ ...DEFAULT_BROKER_FORM, fee_model: 'per-share' });
    expect(ps.executionOverrides?.fee_model).toBe('per-share');
    expect(ps.executionOverrides?.fee_percent).toBeUndefined();
  });

  it('preset emits explicit-undefined fee keys (clears a seeded fee model)', () => {
    const seeded = overrideToForm({ executionOverrides: { fee_model: 'per-lot', per_lot_fee: 7 } });
    expect(seeded.fee_model).toBe('per-lot');
    const cfg = formToOverride({ ...seeded, fee_model: 'preset' });
    expect(cfg.executionOverrides).toHaveProperty('fee_model');
    expect(cfg.executionOverrides?.fee_model).toBeUndefined();
    expect(cfg.executionOverrides?.per_lot_fee).toBeUndefined();
  });

  it('maps axis overrides and clears them on the preset sentinel', () => {
    const form: BrokerConfigFormState = {
      ...DEFAULT_BROKER_FORM,
      position_model: 'netting',
      fill_model: 'bar-wake',
      margin_model: 'none',
    };
    const cfg = formToOverride(form);
    expect(cfg.executionOverrides).toMatchObject({
      position_model: 'netting', fill_model: 'bar-wake', margin_model: 'none',
    });
    const cleared = formToOverride({ ...form, position_model: 'preset', fill_model: 'preset', margin_model: 'preset' });
    expect(cleared.executionOverrides?.position_model).toBeUndefined();
    expect(cleared.executionOverrides?.fill_model).toBeUndefined();
    expect(cleared.executionOverrides?.margin_model).toBeUndefined();
  });

  it('never posts fill_timeframe', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, fill_timeframe: '1m' });
    expect(cfg.fillTimeframe).toBeUndefined();
  });

  it('maps swap settings and weekday multipliers', () => {
    const form: BrokerConfigFormState = {
      ...DEFAULT_BROKER_FORM,
      swap_mode: 'money',
      swap_long: -30,
      swap_short: -12,
      swap_3day: 5,
      swap_year_days: 360,
      swap_rates: [1, 1, 1, 1, 1, 3, 1],
    };
    const cfg = formToOverride(form);
    expect(cfg.swapMode).toBe('money');
    expect(cfg.swapLong).toBe(-30);
    expect(cfg.swapShort).toBe(-12);
    expect(cfg.swap3Day).toBe(5);
    expect(cfg.swapYearDays).toBe(360);
    expect(cfg.swapWeekdayMultipliers).toEqual([1, 1, 1, 1, 1, 3, 1]);
  });
});

describe('overrideToForm', () => {
  it('seeds sheet fields from a sim config', () => {
    const form = overrideToForm({
      initialCapital: 20_000,
      spread: 0.35,
      executionOverrides: { fee_model: 'per-lot', per_lot_fee: 7 },
    });
    expect(form).toMatchObject({
      initial_capital: 20_000, spread: 0.35, fee_model: 'per-lot', per_lot_fee: 7,
    });
    expect(form.slippage).toBe(DEFAULT_BROKER_FORM.slippage);
  });

  it('maker-taker and per-share fees round-trip losslessly', () => {
    const mt = overrideToForm({ executionOverrides: { fee_model: 'maker-taker', maker_fee: 0.0002, taker_fee: 0.0005 } });
    expect(mt.fee_model).toBe('maker-taker');
    expect(mt.maker_fee).toBe(0.0002);
    expect(mt.taker_fee).toBe(0.0005);
    const back = formToOverride(mt);
    expect(back.executionOverrides).toMatchObject({
      fee_model: 'maker-taker', maker_fee: 0.0002, taker_fee: 0.0005,
    });

    const ps = overrideToForm({ executionOverrides: { fee_model: 'per-share' } });
    expect(ps.fee_model).toBe('per-share');
    expect(formToOverride(ps).executionOverrides?.fee_model).toBe('per-share');
  });

  it('per_lot_fee alone implies the per-lot model', () => {
    const form = overrideToForm({ executionOverrides: { per_lot_fee: 5 } });
    expect(form.fee_model).toBe('per-lot');
    expect(form.per_lot_fee).toBe(5);
  });

  it('seeds axis overrides and the preset sentinel otherwise', () => {
    const form = overrideToForm({
      executionStrategy: 'bar-wake-hedging',
      executionOverrides: { position_model: 'netting', fill_model: 'bar-close', margin_model: 'reg-t' },
    });
    expect(form.execution_strategy).toBe('bar-wake-hedging');
    expect(form.position_model).toBe('netting');
    expect(form.fill_model).toBe('bar-close');
    expect(form.margin_model).toBe('reg-t');
    const plain = overrideToForm({});
    expect(plain.position_model).toBe('preset');
    expect(plain.fill_model).toBe('preset');
    expect(plain.margin_model).toBe('preset');
    expect(plain.fee_model).toBe('preset');
  });

  it('default weekday multipliers follow swap_3day unless explicitly seeded', () => {
    const derived = overrideToForm({ swap3Day: 1 });
    expect(derived.swap_rates).toEqual([1, 3, 1, 1, 1, 1, 1]);
    const explicit = overrideToForm({ swapWeekdayMultipliers: [2, 2, 2, 2, 2, 2, 2] });
    expect(explicit.swap_rates).toEqual([2, 2, 2, 2, 2, 2, 2]);
  });

  it('seeds position_mode through executionOverrides', () => {
    const form = overrideToForm({ executionOverrides: { position_model: 'netting' } });
    expect(form.position_model).toBe('netting');
  });
});

describe('validation', () => {
  it('accepts the default form', () => {
    expect(validateBrokerForm(DEFAULT_BROKER_FORM)).toEqual({});
  });

  it('rejects negative spread and non-finite capital', () => {
    expect(validateBrokerForm({ ...DEFAULT_BROKER_FORM, spread: -1 }).spread).toMatch(/at least 0/);
    expect(validateBrokerForm({ ...DEFAULT_BROKER_FORM, initial_capital: NaN }).initial_capital).toBeDefined();
  });

  it('rejects an unknown enum and out-of-range numbers', () => {
    const errors = validateBrokerForm({
      ...DEFAULT_BROKER_FORM,
      execution_strategy: 'bogus',
      swap_3day: 7,
      swap_year_days: 361,
      leverage: 0,
    });
    expect(errors.execution_strategy).toBeDefined();
    expect(errors.swap_3day).toBeDefined();
    expect(errors.swap_year_days).toBeDefined();
    expect(errors.leverage).toMatch(/at least 1/);
  });

  it('rejects a percent fee without a valid rate', () => {
    const errors = validateBrokerForm({
      ...DEFAULT_BROKER_FORM,
      fee_model: 'percent',
      fee_percent: -1,
    });
    expect(errors.fee_percent).toMatch(/at least 0/);
    // a missing rate serializes as 0 (never throws in the engine)
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, fee_model: 'percent', fee_percent: undefined });
    expect(cfg.executionOverrides?.fee_percent).toBe(0);
  });

  it('rejects malformed weekday multipliers', () => {
    expect(validateBrokerForm({ ...DEFAULT_BROKER_FORM, swap_rates: [1, 2, 3] }).swap_rates).toBeDefined();
    expect(validateBrokerForm({ ...DEFAULT_BROKER_FORM, swap_rates: [1, 2, 3, 4, 5, 6, -1] }).swap_rates).toBeDefined();
  });
});

describe('resolveEffectiveAxes', () => {
  it('uses the selected preset for untouched axes', () => {
    const axes = resolveEffectiveAxes(createDefaultBrokerForm());
    expect(axes).toMatchObject({
      strategyName: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'none', margin: 'simple',
    });
  });

  it('echoes the crypto-spot preset maker-taker fee axis', () => {
    const axes = resolveEffectiveAxes({
      ...DEFAULT_BROKER_FORM,
      execution_strategy: 'crypto-spot',
    });
    expect(axes).toMatchObject({
      strategyName: 'crypto-spot', position: 'netting', fill: 'bar-touch', fee: 'maker-taker', margin: 'none',
    });
  });

  it('applies axis overrides over the preset', () => {
    const axes = resolveEffectiveAxes({
      ...DEFAULT_BROKER_FORM,
      execution_strategy: 'bar-match-hedging',
      position_model: 'netting',
      fill_model: 'bar-wake',
      fee_model: 'maker-taker',
      margin_model: 'none',
    });
    expect(axes).toMatchObject({
      position: 'netting', fill: 'bar-wake', fee: 'maker-taker', margin: 'none',
    });
  });

  it('reflects a preset switch when the axes are not overridden', () => {
    const axes = resolveEffectiveAxes({ ...DEFAULT_BROKER_FORM, execution_strategy: 'bar-wake-hedging' });
    expect(axes.fill).toBe('bar-wake');
    expect(axes.position).toBe('hedging');
  });
});

describe('changeBrokerField', () => {
  it('moves the default weekday multipliers with swap_3day', () => {
    const next = changeBrokerField(DEFAULT_BROKER_FORM, 'swap_3day', 1);
    expect(next.swap_rates).toEqual([1, 3, 1, 1, 1, 1, 1]);
  });

  it('keeps custom weekday multipliers when swap_3day changes', () => {
    const custom: BrokerConfigFormState = { ...DEFAULT_BROKER_FORM, swap_rates: [2, 2, 2, 2, 2, 2, 2] };
    const next = changeBrokerField(custom, 'swap_3day', 1);
    expect(next.swap_rates).toEqual([2, 2, 2, 2, 2, 2, 2]);
  });
});

describe('extractBrokerSeed', () => {
  it('extracts the first broker() sim config', () => {
    const { cfg, error } = extractBrokerSeed(`
      broker({ adapter: 'sim', config: { initial_capital: 20000, spread: 0.3 } });
      broker({ adapter: 'sim', config: { initial_capital: 99999 } });
    `);
    expect(error).toBeUndefined();
    expect(cfg?.initialCapital).toBe(20_000);
    expect(cfg?.spread).toBe(0.3);
  });

  it('seeds maker-taker fees through extraction', () => {
    const { cfg, error } = extractBrokerSeed(`
      broker({ adapter: 'sim', config: { fee_model: 'maker-taker', maker_fee: 0.0002, taker_fee: 0.0005 } });
    `);
    expect(error).toBeUndefined();
    expect(overrideToForm(cfg!).fee_model).toBe('maker-taker');
  });

  it('returns null without a broker() declaration', () => {
    expect(extractBrokerSeed('event.onCandle((f) => {});').cfg).toBeNull();
  });

  it('returns null on parse errors', () => {
    expect(extractBrokerSeed('this is not valid (((').cfg).toBeNull();
  });

  it('skips seeding when unknown config keys make the script unparseable', () => {
    // The parser rejects unknown broker config keys; Run1 surfaces the parse
    // error, so seeding stays silent rather than warning on every keystroke.
    const { cfg, error } = extractBrokerSeed(`broker({ adapter: 'sim', config: { bogus_key: 1 } });`);
    expect(cfg).toBeNull();
    expect(error).toBeUndefined();
  });

  it('reports removed commission keys as an error', () => {
    const { cfg, error } = extractBrokerSeed(`broker({ adapter: 'sim', config: { commission: 5 } });`);
    expect(cfg).toBeNull();
    expect(error).toContain('commission');
  });
});

describe('sanitizeBrokerForm', () => {
  it('falls back to defaults for garbage', () => {
    expect(sanitizeBrokerForm(null)).toEqual(DEFAULT_BROKER_FORM);
    expect(sanitizeBrokerForm('nope')).toEqual(DEFAULT_BROKER_FORM);
  });

  it('keeps valid schema fields and defaults the rest', () => {
    const form = sanitizeBrokerForm({
      initial_capital: 5000,
      candle_price: 'bid',
      fee_model: 'none',
      leverage: 'bad',
    });
    expect(form.initial_capital).toBe(5000);
    expect(form.candle_price).toBe('bid');
    expect(form.fee_model).toBe('none');
    expect(form.leverage).toBe(DEFAULT_BROKER_FORM.leverage);
  });

  it('migrates the legacy camelCase BrokerFormState', () => {
    const form = sanitizeBrokerForm({
      initialCapital: 5000, spread: 0.3, slippage: 1, candlePrice: 'bid',
      leverage: 50, feeModel: 'per-lot', feeRate: 7,
    });
    expect(form.initial_capital).toBe(5000);
    expect(form.spread).toBe(0.3);
    expect(form.slippage).toBe(1);
    expect(form.candle_price).toBe('bid');
    expect(form.leverage).toBe(50);
    expect(form.fee_model).toBe('per-lot');
    expect(form.per_lot_fee).toBe(7);
  });

  it('migrates legacy percent and preset fee models', () => {
    const pct = sanitizeBrokerForm({ initialCapital: 1000, feeModel: 'percent', feeRate: 0.05 });
    expect(pct.fee_model).toBe('percent');
    expect(pct.fee_percent).toBe(0.05);
    const preset = sanitizeBrokerForm({ initialCapital: 1000, feeModel: 'preset', feeRate: 99 });
    expect(preset.fee_model).toBe('preset');
  });

  it('drops invalid schema values to defaults', () => {
    const form = sanitizeBrokerForm({ initial_capital: -5, fee_model: 'nope', swap_rates: [1, 2] });
    expect(form.initial_capital).toBe(DEFAULT_BROKER_FORM.initial_capital);
    expect(form.fee_model).toBe(DEFAULT_BROKER_FORM.fee_model);
    expect(form.swap_rates).toEqual(DEFAULT_BROKER_FORM.swap_rates);
  });
});
