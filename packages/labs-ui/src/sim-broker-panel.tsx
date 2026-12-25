"use client";

import { useMemo, useState } from 'react';
import {
  BROKER_CONFIG_FIELDS,
  BROKER_CONFIG_GROUPS,
  getBrokerConfigField,
  type BrokerConfigGroupId,
  type StrategyConfig,
} from '@quantscript/sim-broker';
import {
  changeBrokerField,
  createDefaultBrokerForm,
  overrideToForm,
  resolveEffectiveAxes,
  type BrokerConfigFormState,
  type BrokerFormValue,
} from './broker-config';
import { BrokerFormFieldRow, type BrokerFieldValue, type FieldProvenance } from './config-form-rows';

interface SimBrokerPanelProps {
  form: BrokerConfigFormState;
  onChange: (form: BrokerConfigFormState) => void;
  errors: Record<string, string>;
  /** Script's extracted sim config, used for reset + provenance. Null when no broker(). */
  seedCfg: Partial<StrategyConfig> | null;
  /** Re-seed the form from the script's broker() declaration. */
  onResetToScript: () => void;
  /** False when the script declares no broker() — nothing to reset to. */
  canResetToScript: boolean;
  /** Always-available reset to simulator defaults. */
  onResetToDefaults: () => void;
  /** True when a change is waiting for the next run to apply. */
  pending: boolean;
}

function sameValue(a: BrokerFormValue, b: BrokerFormValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}

function optLabel(fieldKey: string, value: string): string {
  const field = getBrokerConfigField(fieldKey);
  return field?.options?.find(o => o.value === value)?.label ?? value;
}

/**
 * Sim Broker settings form. Values apply on the next execution of any kind
 * (Run1, inputs change, history pan). Labs always executes on the simulated
 * broker — never a live account.
 */
export function SimBrokerPanel({
  form, onChange, errors, seedCfg, onResetToScript, canResetToScript, onResetToDefaults, pending,
}: SimBrokerPanelProps) {
  const seededForm = useMemo(
    () => (seedCfg ? overrideToForm(seedCfg) : createDefaultBrokerForm()),
    [seedCfg],
  );
  const axes = resolveEffectiveAxes(form);

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const open: Record<string, boolean> = {};
    for (const g of BROKER_CONFIG_GROUPS) open[g.id] = !g.advanced;
    return open;
  });
  const toggleGroup = (id: BrokerConfigGroupId) => setOpenGroups(o => ({ ...o, [id]: !o[id] }));

  const updateField = (key: string, value: BrokerFormValue) => {
    onChange(changeBrokerField(form, key, value));
  };

  return (
    <div className="qs-sim-broker-form">
      <div className="qs-sim-broker-note">
        Labs always runs on the simulated broker — never live. Broker &amp; execution settings apply on the next run.
        Script inputs live in the Strategy Parameters section above.
      </div>

      <div className="qs-broker-summary" aria-label="Effective execution strategy">
        <span>Position: {optLabel('position_model', axes.position)}</span>
        <span aria-hidden="true"> · </span>
        <span>Fill: {optLabel('fill_model', axes.fill)}</span>
        <span aria-hidden="true"> · </span>
        <span>Fee: {optLabel('fee_model', axes.fee)}</span>
        <span aria-hidden="true"> · </span>
        <span>Margin: {optLabel('margin_model', axes.margin)}</span>
      </div>

      {pending && (
        <div className="qs-broker-pending" role="status">Edited — run again to apply.</div>
      )}

      {BROKER_CONFIG_GROUPS.map(group => {
        const isOpen = openGroups[group.id] ?? !group.advanced;
        const fields = BROKER_CONFIG_FIELDS.filter(f => f.group === group.id && !f.liveOnly);
        const bodyId = `qs-broker-group-${group.id}`;
        const headingId = `${bodyId}-heading`;
        return (
          <div className="qs-broker-group" key={group.id} role="group" aria-labelledby={headingId}>
            <button
              type="button"
              className="qs-broker-group-toggle"
              id={headingId}
              aria-expanded={isOpen}
              aria-controls={bodyId}
              onClick={() => toggleGroup(group.id)}
            >
              <span className="qs-broker-group-caret" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
              <span className="qs-broker-group-label">{group.label}</span>
            </button>
            <div id={bodyId} className={`qs-broker-group-body${isOpen ? '' : ' qs-accordion-hidden'}`}>
              {fields.map(field => {
                const current = form[field.key];
                if (field.visibleWhen && !field.visibleWhen.in.some(v => v === form[field.visibleWhen!.key])) {
                  return null;
                }
                let disabled = false;
                if (field.requiresFineSeries) disabled = true;
                else if (field.disabledWhen) disabled = form[field.disabledWhen.key] === field.disabledWhen.equals;

                const seededValue = seededForm[field.key];
                let provenance: FieldProvenance = 'default';
                if (!sameValue(current, seededValue)) provenance = 'user';
                else if (!sameValue(seededValue, field.default as BrokerFormValue)) provenance = 'script';

                return (
                  <BrokerFormFieldRow
                    key={field.key}
                    field={field}
                    value={current}
                    disabled={disabled}
                    error={errors[field.key]}
                    provenance={provenance}
                    onReset={() => updateField(field.key, seededValue)}
                    onChange={value => updateField(field.key, value as BrokerFieldValue)}
                  />
                );
              })}
            </div>
          </div>
        );
      })}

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
        <button
          type="button"
          className="qs-sim-broker-reset"
          onClick={onResetToDefaults}
          title="Replace the form values with simulator defaults"
        >
          Reset to defaults
        </button>
      </div>
    </div>
  );
}
