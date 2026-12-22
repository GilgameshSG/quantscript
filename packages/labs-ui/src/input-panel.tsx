"use client";

import { useState, useCallback, useEffect, useRef } from 'react';
import type { InputDefinition } from '@quantscript/lang';

// ── Types ────────────────────────────────────────────────────────────────────

export type InputOverrides = Record<string, number | boolean | string>;

interface InputPanelProps {
  definitions: InputDefinition[];
  onChange: (overrides: InputOverrides) => void;
  onClose: () => void;
  /** Values to seed over the definitions' defaults (e.g. restored session or
   *  the workbench's live overrides, so close/reopen doesn't lose edits). */
  initialValues?: InputOverrides;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Extract the primitive value from a QSValue defval. */
function defvalToPrimitive(defval: { kind: string; value?: unknown }): number | boolean | string {
  if (defval.kind === 'number')  return defval.value as number;
  if (defval.kind === 'boolean') return defval.value as boolean;
  if (defval.kind === 'string')  return defval.value as string;
  return '';
}

/** Seed values from the definitions' defaults, overlaid with initial values
 *  whose type matches the default (a stale session entry of the wrong type
 *  falls back to the default rather than breaking the row renderer). */
function seedValues(definitions: InputDefinition[], initialValues?: InputOverrides): Record<string, number | boolean | string> {
  const initial: Record<string, number | boolean | string> = {};
  for (const def of definitions) {
    const defval = defvalToPrimitive(def.defval as { kind: string; value?: unknown });
    const override = initialValues?.[def.id];
    initial[def.id] = override !== undefined && typeof override === typeof defval ? override : defval;
  }
  return initial;
}

// ── InputPanel Component ─────────────────────────────────────────────────────

const DEFAULT_WIDTH = 260;
const DEFAULT_HEIGHT = 300;
const MIN_WIDTH = 200;
const MIN_HEIGHT = 150;

export function InputPanel({ definitions, onChange, onClose, initialValues }: InputPanelProps) {
  // Track current values keyed by input id
  const [values, setValues] = useState<Record<string, number | boolean | string>>(() =>
    seedValues(definitions, initialValues)
  );

  // Popup position and size
  const [pos, setPos] = useState({ x: 16, y: 16 });
  const [size, setSize] = useState({ w: DEFAULT_WIDTH, h: DEFAULT_HEIGHT });

  // Drag state
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  // Resize state
  const resizeRef = useRef<{ startX: number; startY: number; origW: number; origH: number } | null>(null);

  // Update a single input value and notify parent. This reads the `values`
  // state directly instead of a ref mirror, so no ref is reachable from the
  // callback that render passes down to each row.
  const updateValue = useCallback((id: string, val: number | boolean | string) => {
    const next = { ...values, [id]: val };
    setValues(next);
    onChange(next);
  }, [values, onChange]);

  // Reset values only when the input *structure* changes (different IDs),
  // not on every re-execution which produces a new array reference.
  // This preserves user-edited values across re-runs triggered by input changes.
  const prevIdsRef = useRef<string>('');
  useEffect(() => {
    const ids = definitions.map(d => d.id).join(',');
    if (ids !== prevIdsRef.current) {
      prevIdsRef.current = ids;
      setValues(seedValues(definitions, initialValues));
    }
  }, [definitions, initialValues]);

  // Global mouse handlers for drag and resize
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (dragRef.current) {
        const dx = e.clientX - dragRef.current.startX;
        const dy = e.clientY - dragRef.current.startY;
        setPos({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy });
      }
      if (resizeRef.current) {
        const dx = e.clientX - resizeRef.current.startX;
        const dy = e.clientY - resizeRef.current.startY;
        setSize({
          w: Math.max(MIN_WIDTH, resizeRef.current.origW + dx),
          h: Math.max(MIN_HEIGHT, resizeRef.current.origH + dy),
        });
      }
    };
    const onUp = () => {
      dragRef.current = null;
      resizeRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const onHeaderMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
    document.body.style.cursor = 'move';
    document.body.style.userSelect = 'none';
  }, [pos.x, pos.y]);

  const onResizeMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    resizeRef.current = { startX: e.clientX, startY: e.clientY, origW: size.w, origH: size.h };
    document.body.style.cursor = 'nwse-resize';
    document.body.style.userSelect = 'none';
  }, [size.w, size.h]);

  if (definitions.length === 0) return null;

  // Group definitions by group
  const groups = new Map<string, InputDefinition[]>();
  for (const def of definitions) {
    const g = def.group ?? '';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(def);
  }

  return (
    <div
      className="qs-input-panel-popup"
      style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
    >
      <div className="qs-input-panel-drag-handle" onMouseDown={onHeaderMouseDown}>
        <span className="qs-input-panel-title">Inputs</span>
        <button className="qs-input-panel-close" onClick={onClose} title="Close inputs panel">&times;</button>
      </div>
      <div className="qs-input-panel-body">
        {Array.from(groups.entries()).map(([group, groupDefs]) => (
          <div key={group || '__default'}>
            {group && <div className="qs-input-group-label">{group}</div>}
            {groupDefs.map(def => renderRow(def, values[def.id] ?? defvalToPrimitive(def.defval as { kind: string; value?: unknown }), updateValue))}
          </div>
        ))}
      </div>
      <div className="qs-input-panel-resize-handle" onMouseDown={onResizeMouseDown} />
    </div>
  );
}

// ── Row Renderers ────────────────────────────────────────────────────────────

function renderRow(
  def: InputDefinition,
  currentVal: number | boolean | string,
  updateValue: (id: string, val: number | boolean | string) => void,
): React.ReactNode {
  const label = def.title ?? def.id;
  const tooltip = def.tooltip ?? undefined;

  switch (def.type) {
    case 'int':
    case 'float': {
      const numVal = typeof currentVal === 'number' ? currentVal : 0;
      return (
        <div className="qs-input-row" key={def.id} title={tooltip}>
          <label className="qs-input-label">{label}</label>
          <input
            className="qs-input-field qs-input-number"
            type="number"
            step={def.type === 'int' ? 1 : (def.step ?? 'any')}
            min={def.min_value}
            max={def.max_value}
            value={numVal}
            onChange={e => {
              let v = parseFloat(e.target.value);
              if (isNaN(v)) v = 0;
              if (def.type === 'int') v = Math.round(v);
              updateValue(def.id, v);
            }}
          />
        </div>
      );
    }

    case 'bool': {
      const checked = currentVal === true;
      return (
        <div className="qs-input-row" key={def.id} title={tooltip}>
          <label className="qs-input-label qs-input-label-check">
            <input
              className="qs-input-checkbox"
              type="checkbox"
              checked={checked}
              onChange={e => updateValue(def.id, e.target.checked)}
            />
            {label}
          </label>
        </div>
      );
    }

    case 'string': {
      if (def.options && def.options.length > 0) {
        const strVal = typeof currentVal === 'string' ? currentVal : '';
        return (
          <div className="qs-input-row" key={def.id} title={tooltip}>
            <label className="qs-input-label">{label}</label>
            <select
              className="qs-input-field qs-input-select"
              value={strVal}
              onChange={e => updateValue(def.id, e.target.value)}
            >
              {def.options.map(o => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
        );
      }
      const strVal = typeof currentVal === 'string' ? currentVal : '';
      return (
        <div className="qs-input-row" key={def.id} title={tooltip}>
          <label className="qs-input-label">{label}</label>
          <input
            className="qs-input-field qs-input-text"
            type="text"
            value={strVal}
            onChange={e => updateValue(def.id, e.target.value)}
          />
        </div>
      );
    }

    default:
      return null;
  }
}
