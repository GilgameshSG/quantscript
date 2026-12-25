import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SimBrokerPanel } from './sim-broker-panel';
import {
  DEFAULT_BROKER_FORM,
  createDefaultBrokerForm,
  overrideToForm,
  validateBrokerForm,
  type BrokerConfigFormState,
} from './broker-config';
import type { StrategyConfig } from '@quantscript/sim-broker';

function renderPanel(
  form: BrokerConfigFormState = DEFAULT_BROKER_FORM,
  opts: Partial<{
    errors: Record<string, string>;
    seedCfg: Partial<StrategyConfig> | null;
    canResetToScript: boolean;
    pending: boolean;
  }> = {},
): string {
  return renderToStaticMarkup(
    <SimBrokerPanel
      form={form}
      onChange={() => {}}
      errors={opts.errors ?? validateBrokerForm(form)}
      seedCfg={opts.seedCfg ?? null}
      onResetToScript={() => {}}
      canResetToScript={opts.canResetToScript ?? false}
      onResetToDefaults={() => {}}
      pending={opts.pending ?? false}
    />,
  );
}

describe('SimBrokerPanel', () => {
  it('renders all four groups', () => {
    const html = renderPanel();
    expect(html).toContain('Capital &amp; Costs');
    expect(html).toContain('Execution Strategy');
    expect(html).toContain('Fees &amp; Margin');
    expect(html).toContain('Swaps');
  });

  it('shows the effective axis summary', () => {
    const html = renderPanel();
    expect(html).toContain('Position: Hedging');
    expect(html).toContain('Fill: Bar touch (OHLC)');
    expect(html).toContain('Fee: None');
    expect(html).toContain('Margin: Simple');

    const edited = renderPanel({
      ...DEFAULT_BROKER_FORM,
      position_model: 'netting',
      fill_model: 'bar-wake',
      fee_model: 'maker-taker',
      margin_model: 'none',
    });
    expect(edited).toContain('Position: Netting');
    expect(edited).toContain('Fill: Bar wake (bar close)');
    expect(edited).toContain('Fee: Maker-taker');
    expect(edited).toContain('Margin: None (cash)');
  });

  it('follows fee_model for conditional rate rows', () => {
    const preset = renderPanel();
    expect(preset).not.toContain('>Fee percent<');
    expect(preset).not.toContain('>Per-lot fee<');
    expect(preset).not.toContain('>Maker fee<');

    const percent = renderPanel({ ...DEFAULT_BROKER_FORM, fee_model: 'percent', fee_percent: 0.05 });
    expect(percent).toContain('>Fee percent<');
    expect(percent).not.toContain('>Per-lot fee<');

    const perLot = renderPanel({ ...DEFAULT_BROKER_FORM, fee_model: 'per-lot', per_lot_fee: 3 });
    expect(perLot).toContain('>Per-lot fee<');
    expect(perLot).not.toContain('>Fee percent<');

    const mt = renderPanel({ ...DEFAULT_BROKER_FORM, fee_model: 'maker-taker' });
    expect(mt).toContain('>Maker fee<');
    expect(mt).toContain('>Taker fee<');
  });

  it('renders fill_timeframe disabled with a note', () => {
    const html = renderPanel();
    expect(html).toMatch(/<input id="qs-broker-fill_timeframe"[^>]*disabled/);
    expect(html).toContain('Labs has no fine-timeframe feed');
  });

  it('disables candle price when spread is zero', () => {
    const html = renderPanel();
    expect(html).toMatch(/<select id="qs-broker-candle_price"[^>]*disabled/);
    const spread = renderPanel({ ...DEFAULT_BROKER_FORM, spread: 0.35 });
    expect(spread).not.toMatch(/<select id="qs-broker-candle_price"[^>]*disabled/);
  });

  it('always enables Reset to defaults and gates Reset to script on broker()', () => {
    const noScript = renderPanel();
    const scriptBtn = noScript.match(/<button[^>]*>Reset to script<\/button>/)?.[0] ?? '';
    const defaultsBtn = noScript.match(/<button[^>]*>Reset to defaults<\/button>/)?.[0] ?? '';
    expect(scriptBtn).toContain('disabled');
    expect(defaultsBtn).not.toContain('disabled');

    const withScript = renderPanel(DEFAULT_BROKER_FORM, { canResetToScript: true });
    const enabledScript = withScript.match(/<button[^>]*>Reset to script<\/button>/)?.[0] ?? '';
    expect(enabledScript).not.toContain('disabled');
  });

  it('associates labels with controls by id', () => {
    const html = renderPanel();
    expect(html).toContain('for="qs-broker-initial_capital"');
    expect(html).toContain('id="qs-broker-initial_capital"');
    expect(html).toContain('for="qs-broker-execution_strategy"');
  });

  it('renders inline errors with aria-invalid and role=alert', () => {
    const form: BrokerConfigFormState = { ...DEFAULT_BROKER_FORM, spread: -1 };
    const html = renderPanel(form, { errors: validateBrokerForm(form) });
    expect(html).toMatch(/<input id="qs-broker-spread"[^>]*aria-invalid="true"/);
    expect(html).toContain('Must be at least 0');
    expect(html).toContain('role="alert"');
  });

  it('renders the pending banner when a change awaits the next run', () => {
    expect(renderPanel(createDefaultBrokerForm(), { pending: true })).toContain('Edited — run again to apply.');
    expect(renderPanel()).not.toContain('Edited — run again to apply.');
  });

  it('shows Script provenance and a per-field reset once edited', () => {
    const seeded = overrideToForm({ initialCapital: 20_000 });
    const seededHtml = renderPanel(seeded, { seedCfg: { initialCapital: 20_000 } });
    expect(seededHtml).toContain('qs-broker-provenance-script');

    const edited = { ...seeded, initial_capital: 30_000 };
    const editedHtml = renderPanel(edited, { seedCfg: { initialCapital: 20_000 } });
    expect(editedHtml).toContain('aria-label="Reset Initial capital"');
  });
});
