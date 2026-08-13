// ── QuantScript — JSON Namespace ──────────────────────────────────────────────

import { qsNumber, qsBool, qsString, qsNull, resolveValue, isNull } from '../environment.ts';
import type { QSValue } from '../environment.ts';
import { type BuiltinDef, createBuiltinFactory } from './types.ts';

// ── QSValue ↔ JS native conversion ──────────────────────────────────────────

/** Recursively convert a QSValue to a JS-native value for JSON.stringify(). */
function qsToJs(v: QSValue): unknown {
  const resolved = resolveValue(v);
  if (isNull(resolved)) return null;
  switch (resolved.kind) {
    case 'number':  return resolved.value;
    case 'string':  return resolved.value;
    case 'boolean': return resolved.value;
    case 'array':   return resolved.values.map(qsToJs);
    case 'object': {
      const obj: Record<string, unknown> = {};
      for (const [k, val] of resolved.fields) {
        obj[k] = qsToJs(val);
      }
      return obj;
    }
    default: return null;   // functions, series, etc. → null
  }
}

/** Recursively convert a JS-native value (from JSON.parse) to a QSValue. */
function jsToQs(v: unknown): QSValue {
  if (v === null || v === undefined) return qsNull();
  switch (typeof v) {
    case 'number':  return qsNumber(v);
    case 'string':  return qsString(v);
    case 'boolean': return qsBool(v);
    case 'object': {
      if (Array.isArray(v)) {
        return { kind: 'array', values: v.map(jsToQs) };
      }
      const fields = new Map<string, QSValue>();
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        fields.set(k, jsToQs(val));
      }
      return { kind: 'object', fields };
    }
    default: return qsNull();
  }
}

// ── Builtin Definitions ──────────────────────────────────────────────────────

const fn = createBuiltinFactory('JSON');

export function getJsonBuiltins(): BuiltinDef[] {
  return [
    // JSON.parse(text) → QSValue (object, array, or primitive)
    // Returns qsNull() for invalid JSON (instead of throwing).
    fn('parse', (args) => {
      const raw = resolveValue(args[0]);
      if (isNull(raw) || raw.kind !== 'string') return qsNull();
      try {
        const parsed = JSON.parse(raw.value);
        return jsToQs(parsed);
      } catch {
        return qsNull();   // invalid JSON → null
      }
    }, ['text']),

    // JSON.stringify(value) → string
    // Converts QSValue to JS-native, then serializes.
    fn('stringify', (args) => {
      const raw = resolveValue(args[0]);
      if (isNull(raw)) return qsString('null');
      const jsValue = qsToJs(raw);
      return qsString(JSON.stringify(jsValue));
    }, ['value']),
  ];
}
