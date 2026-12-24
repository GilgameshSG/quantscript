import { describe, it, expect } from 'vitest';
import {
  DEFAULT_BROKER_FORM,
  formToOverride,
  overrideToForm,
  extractBrokerSeed,
  sanitizeBrokerForm,
  feeRateValid,
  type BrokerFormState,
} from './broker-config';

describe('formToOverride', () => {
  it('maps the default form to simulator defaults with preset fees', () => {
    const cfg = formToOverride(DEFAULT_BROKER_FORM);
    expect(cfg.initialCapital).toBe(100_000);
    expect(cfg.spread).toBe(0);
    expect(cfg.candlePrice).toBe('mid');
    expect(cfg.leverage).toBe(100);
    expect(cfg.executionOverrides?.fee_model).toBeUndefined();
  });

  it('maps percent fees with a rate', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, feeModel: 'percent', feeRate: 0.05 });
    expect(cfg.executionOverrides).toMatchObject({ fee_model: 'percent', fee_percent: 0.05 });
  });

  it('maps per-lot fees with a rate', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, feeModel: 'per-lot', feeRate: 7 });
    expect(cfg.executionOverrides).toMatchObject({ fee_model: 'per-lot', per_lot_fee: 7 });
  });

  it('maps none fees', () => {
    const cfg = formToOverride({ ...DEFAULT_BROKER_FORM, feeModel: 'none' });
    expect(cfg.executionOverrides?.fee_model).toBe('none');
  });

  it('falls back to preset when the rate is invalid', () => {
    for (const rate of [NaN, -1, Infinity]) {
      const form: BrokerFormState = { ...DEFAULT_BROKER_FORM, feeModel: 'percent', feeRate: rate };
      expect(feeRateValid(form)).toBe(false);
      const cfg = formToOverride(form);
      expect(cfg.executionOverrides?.fee_model).toBeUndefined();
      expect(cfg.executionOverrides?.fee_percent).toBeUndefined();
    }
  });

  it('preset emits explicit-undefined fee keys (clears a seeded per_lot_fee)', () => {
    const cfg = formToOverride(DEFAULT_BROKER_FORM);
    expect(cfg.executionOverrides).toHaveProperty('per_lot_fee');
    expect(cfg.executionOverrides?.per_lot_fee).toBeUndefined();
    expect(cfg.executionOverrides).toHaveProperty('fee_model');
  });
});

describe('overrideToForm', () => {
  it('seeds form fields from a sim config', () => {
    const form = overrideToForm({
      initialCapital: 20_000,
      spread: 0.35,
      executionOverrides: { fee_model: 'per-lot', per_lot_fee: 7 },
    });
    expect(form).toMatchObject({ initialCapital: 20_000, spread: 0.35, feeModel: 'per-lot', feeRate: 7 });
    expect(form.slippage).toBe(DEFAULT_BROKER_FORM.slippage);
  });

  it('per_lot_fee alone implies the per-lot model', () => {
    const form = overrideToForm({ executionOverrides: { per_lot_fee: 5 } });
    expect(form.feeModel).toBe('per-lot');
    expect(form.feeRate).toBe(5);
  });

  it('unknown fee models fall back to preset', () => {
    const form = overrideToForm({ executionOverrides: { fee_model: 'maker-taker' } });
    expect(form.feeModel).toBe('preset');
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

  it('keeps valid fields and defaults the rest', () => {
    const form = sanitizeBrokerForm({ initialCapital: 5000, candlePrice: 'bid', feeModel: 'none', leverage: 'bad' });
    expect(form.initialCapital).toBe(5000);
    expect(form.candlePrice).toBe('bid');
    expect(form.feeModel).toBe('none');
    expect(form.leverage).toBe(DEFAULT_BROKER_FORM.leverage);
  });
});