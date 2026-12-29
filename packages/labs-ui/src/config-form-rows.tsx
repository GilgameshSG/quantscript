"use client";

import { useEffect, useState } from 'react';
import type { BrokerFieldDescriptor } from '@quantscript/sim-broker';

export type FieldProvenance = 'default' | 'script' | 'user';
export type BrokerFieldValue = number | string | number[];

interface BrokerFormFieldRowProps {
  field: BrokerFieldDescriptor;
  value: BrokerFieldValue | undefined;
  disabled?: boolean;
  error?: string;
  provenance: FieldProvenance;
  onReset: () => void;
  onChange: (value: BrokerFieldValue) => void;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatNumber(v: number): string {
  return Number.isFinite(v) ? String(v) : '';
}

/** Numeric input with a draft string: empty/partial text never snaps to 0. */
function NumberControl({
  id, value, field, disabled, invalid, describedBy, onChange,
}: {
  id: string;
  value: number;
  field: BrokerFieldDescriptor;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(() => formatNumber(value));

  useEffect(() => {
    setDraft(prev => {
      const parsed = parseFloat(prev);
      return Number.isFinite(parsed) && parsed === value ? prev : formatNumber(value);
    });
  }, [value]);

  return (
    <input
      id={id}
      className="qs-input-field qs-input-number"
      type="number"
      step={field.step ?? (field.kind === 'int' ? 1 : 'any')}
      min={field.min}
      max={field.max}
      value={draft}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={e => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = parseFloat(raw);
        if (raw.trim() !== '' && Number.isFinite(parsed)) onChange(parsed);
      }}
      onBlur={() => {
        const parsed = parseFloat(draft);
        if (draft.trim() === '' || !Number.isFinite(parsed)) setDraft(formatNumber(value));
        else setDraft(formatNumber(parsed));
      }}
    />
  );
}

function EnumControl({
  id, value, field, disabled, invalid, describedBy, onChange,
}: {
  id: string;
  value: number | string | undefined;
  field: BrokerFieldDescriptor;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (value: number | string) => void;
}) {
  return (
    <select
      id={id}
      className="qs-input-field qs-input-select"
      value={value === undefined ? '' : String(value)}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={e => {
        const opt = field.options?.find(o => String(o.value) === e.target.value);
        if (opt) onChange(opt.value);
      }}
    >
      {field.options?.map(o => (
        <option key={String(o.value)} value={String(o.value)}>{o.label}</option>
      ))}
    </select>
  );
}

function WeekdayArrayControl({
  id, value, labelId, disabled, invalid, describedBy, onChange,
}: {
  id: string;
  value: number[];
  labelId: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onChange: (value: number[]) => void;
}) {
  const vals = value.length === 7 ? value : [1, 1, 1, 3, 1, 1, 1];
  return (
    <div
      id={id}
      className="qs-broker-weekday-array"
      role="group"
      aria-labelledby={labelId}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
    >
      {WEEKDAY_SHORT.map((day, i) => (
        <label key={day} className="qs-broker-weekday-cell">
          <span className="qs-broker-weekday-label">{day}</span>
          <input
            className="qs-input-field qs-input-number qs-broker-weekday-input"
            type="number"
            min={0}
            step="any"
            value={vals[i]}
            disabled={disabled}
            aria-label={`${day} multiplier`}
            onChange={e => {
              const parsed = parseFloat(e.target.value);
              if (!Number.isFinite(parsed)) return;
              const next = [...vals];
              next[i] = parsed;
              onChange(next);
            }}
          />
        </label>
      ))}
    </div>
  );
}

export function BrokerFormFieldRow({
  field, value, disabled, error, provenance, onReset, onChange,
}: BrokerFormFieldRowProps) {
  const baseId = `qs-broker-${field.key}`;
  const labelId = `${baseId}-label`;
  const errorId = `${baseId}-error`;
  const noteId = `${baseId}-note`;
  const describedBy = [error ? errorId : null, field.requiresFineSeries ? noteId : null].filter(Boolean).join(' ') || undefined;
  const invalid = Boolean(error);

  let control: React.ReactNode;
  if (field.kind === 'enum') {
    control = (
      <EnumControl
        id={baseId}
        value={value as number | string | undefined}
        field={field}
        disabled={disabled}
        invalid={invalid}
        describedBy={describedBy}
        onChange={v => onChange(v)}
      />
    );
  } else if (field.kind === 'weekday-array') {
    control = (
      <WeekdayArrayControl
        id={baseId}
        value={Array.isArray(value) ? value : []}
        labelId={labelId}
        disabled={disabled}
        invalid={invalid}
        describedBy={describedBy}
        onChange={v => onChange(v)}
      />
    );
  } else if (field.kind === 'string') {
    control = (
      <input
        id={baseId}
        className="qs-input-field qs-input-text"
        type="text"
        value={typeof value === 'string' ? value : ''}
        placeholder={field.requiresFineSeries ? '—' : undefined}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={e => onChange(e.target.value)}
      />
    );
  } else {
    control = (
      <NumberControl
        id={baseId}
        value={typeof value === 'number' ? value : 0}
        field={field}
        disabled={disabled}
        invalid={invalid}
        describedBy={describedBy}
        onChange={v => onChange(v)}
      />
    );
  }

  const showBadge = provenance !== 'user';

  return (
    <div className={`qs-broker-row${invalid ? ' qs-broker-row-invalid' : ''}`}>
      <div className="qs-broker-label-wrap">
        {field.kind === 'weekday-array' ? (
          <span className="qs-input-label" id={labelId} title={field.help}>{field.label}</span>
        ) : (
          <label className="qs-input-label" htmlFor={baseId} title={field.help}>{field.label}</label>
        )}
        {showBadge && (
          <span className={`qs-broker-provenance qs-broker-provenance-${provenance}`}>
            {provenance === 'script' ? 'Script' : 'Default'}
          </span>
        )}
        {provenance === 'user' && (
          <button
            type="button"
            className="qs-broker-field-reset"
            onClick={onReset}
            title={`Reset ${field.label}`}
            aria-label={`Reset ${field.label}`}
          >
            ↺
          </button>
        )}
      </div>
      <div className="qs-broker-control">
        {control}
        {field.unit && <span className="qs-broker-unit">{field.unit}</span>}
      </div>
      {field.kind === 'weekday-array' && (
        <div className="qs-broker-note-line">Per-weekday swap multipliers, Sunday through Saturday.</div>
      )}
      {error && <div className="qs-broker-field-error" id={errorId} role="alert">{error}</div>}
      {field.requiresFineSeries && (
        <div className="qs-broker-field-note" id={noteId}>
          Labs has no fine-timeframe feed; script-supplied values still apply.
        </div>
      )}
    </div>
  );
}
