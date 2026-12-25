"use client";

import { feeRateValid, type BrokerFormState, type FeeModelChoice } from './broker-config';

interface SimBrokerPanelProps {
  form: BrokerFormState;
  onChange: (form: BrokerFormState) => void;
  /** Re-seed the form from the script's broker() declaration. */
  onResetToScript: () => void;
  /** False when the script declares no broker() — nothing to reset to. */
  canResetToScript: boolean;
}

const FEE_LABELS: Record<FeeModelChoice, string> = {
  preset: 'Preset',
  none: 'None',
  percent: 'Percent',
  'per-lot': 'Per lot',
};

/**
 * Sim Broker settings form. Values apply on the next execution of any kind
 * (Run1, inputs change, history pan). Labs always executes on the simulated
 * broker — never a live account.
 */
export function SimBrokerPanel({ form, onChange, onResetToScript, canResetToScript }: SimBrokerPanelProps) {
  const set = (patch: Partial<BrokerFormState>) => onChange({ ...form, ...patch });
  const num = (raw: string): number => {
    const v = parseFloat(raw);
    return Number.isFinite(v) ? v : 0;
  };
  const rateInvalid = !feeRateValid(form);
  const showRate = form.feeModel === 'percent' || form.feeModel === 'per-lot';

  return (
    <div className="qs-sim-broker-form">
      <div className="qs-sim-broker-note">
        Labs always runs on the simulated broker — never live. Changes apply on the next run.
        Settings the form does not cover (swaps, execution strategy, fill / margin model) come from
        the script&rsquo;s broker() declaration.
      </div>

      <div className="qs-input-row">
        <label className="qs-input-label">Initial capital</label>
        <input
          className="qs-input-field qs-input-number"
          type="number"
          min={0}
          step="any"
          value={form.initialCapital}
          onChange={e => set({ initialCapital: num(e.target.value) })}
        />
      </div>

      <div className="qs-input-row">
        <label className="qs-input-label">Spread (price units)</label>
        <input
          className="qs-input-field qs-input-number"
          type="number"
          min={0}
          step="any"
          value={form.spread}
          onChange={e => set({ spread: num(e.target.value) })}
        />
      </div>

      <div className="qs-input-row">
        <label className="qs-input-label">Slippage (price units)</label>
        <input
          className="qs-input-field qs-input-number"
          type="number"
          min={0}
          step="any"
          value={form.slippage}
          onChange={e => set({ slippage: num(e.target.value) })}
        />
      </div>

      <div className="qs-input-row">
        <label className="qs-input-label">Candle price</label>
        <select
          className="qs-input-field qs-input-select"
          value={form.candlePrice}
          onChange={e => set({ candlePrice: e.target.value === 'bid' ? 'bid' : 'mid' })}
          title="What the candle series represents: mid = bid/ask straddle the candle; bid = candles are bid prices (MT5 convention)"
        >
          <option value="mid">Mid</option>
          <option value="bid">Bid</option>
        </select>
      </div>

      <div className="qs-input-row">
        <label className="qs-input-label">Leverage</label>
        <input
          className="qs-input-field qs-input-number"
          type="number"
          min={1}
          step={1}
          value={form.leverage}
          onChange={e => set({ leverage: num(e.target.value) })}
        />
      </div>

      <div className="qs-input-row">
        <label className="qs-input-label">Fees</label>
        <select
          className="qs-input-field qs-input-select"
          value={form.feeModel}
          onChange={e => set({ feeModel: e.target.value as FeeModelChoice })}
          title="Fee model: Preset keeps the execution strategy's own fees; Percent charges a share of notional; Per lot charges a fixed fee per lot"
        >
          {(Object.keys(FEE_LABELS) as FeeModelChoice[]).map(k => (
            <option key={k} value={k}>{FEE_LABELS[k]}</option>
          ))}
        </select>
      </div>

      {showRate && (
        <div className="qs-input-row">
          <label className="qs-input-label">{form.feeModel === 'percent' ? 'Fee percent' : 'Per-lot fee'}</label>
          <input
            className="qs-input-field qs-input-number"
            type="number"
            min={0}
            step="any"
            value={form.feeRate}
            onChange={e => set({ feeRate: num(e.target.value) })}
          />
        </div>
      )}
      {showRate && rateInvalid && (
        <div className="qs-sim-broker-error">Enter a rate of 0 or more — until then the strategy preset fee applies.</div>
      )}

      <div className="qs-sim-broker-actions">
        <button
          type="button"
          className="qs-sim-broker-reset"
          onClick={onResetToScript}
          disabled={!canResetToScript}
          title={canResetToScript
            ? "Replace the form values with the script's broker() declaration"
            : 'The script declares no broker() settings'}
        >
          Reset to script
        </button>
      </div>
    </div>
  );
}