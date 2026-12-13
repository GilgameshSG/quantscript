// ── QuantScript — Input Namespace ─────────────────────────────────────────────
// input.int(), input.float(), input.bool(), input.string()
// Pine Script-inspired positional signatures:
//   input.int(defval, title, minval, maxval, step, tooltip, inline, group)
//   input.float(defval, title, minval, maxval, step, tooltip, inline, group)
//   input.bool(defval, title, tooltip, inline, group)
//   input.string(defval, title, options, tooltip, inline, group)
// No lexer/parser changes needed — input.*() is parsed as normal MemberAccess + FunctionCall.

import type { QSValue, QSCallable } from '../environment.ts';
import { qsNumber, qsBool, qsString, qsNull, toNumber, isNull, toString as qsToString } from '../environment.ts';
import type { BuiltinDef } from './types.ts';

// ── Input Definition ──────────────────────────────────────────────────────────

export interface InputDefinition {
  id: string;
  type: 'int' | 'float' | 'bool' | 'string';
  defval: QSValue;
  title?: string;
  tooltip?: string;
  min_value?: number;
  max_value?: number;
  step?: number;
  options?: string[];
  inline?: string;
  group?: string;
}

// ── Input Registry ────────────────────────────────────────────────────────────

export class InputRegistry {
  private definitions: InputDefinition[] = [];
  private overrides = new Map<string, QSValue>();
  private stringOverrides = new Map<string, string>();
  private consumedStringOverrides = new Set<string>();
  private resolved = new Map<string, QSValue>();
  private callCounters: Record<string, number> = {};

  setOverride(id: string, value: QSValue): void {
    this.overrides.set(id, value);
  }

  setOverrides(overrides: Record<string, QSValue>): void {
    for (const [k, v] of Object.entries(overrides)) {
      this.overrides.set(k, v);
    }
  }

  /**
   * Raw CLI overrides (`--input name=value`). Values stay strings until an
   * input with a matching title or id registers, so they can be coerced with
   * the declared type and options.
   */
  setStringOverrides(overrides: Record<string, string>): void {
    for (const [k, v] of Object.entries(overrides)) {
      this.stringOverrides.set(k, v);
    }
  }

  /** Raw override keys that never matched any registered input. */
  getUnconsumedStringOverrides(): string[] {
    return [...this.stringOverrides.keys()].filter(k => !this.consumedStringOverrides.has(k));
  }

  register(def: InputDefinition): QSValue {
    this.definitions.push(def);
    const explicit = this.overrides.get(def.id);
    const raw = explicit ? undefined : this.takeStringOverride(def);
    const resolved = explicit ?? (raw !== undefined ? coerceOverride(def, raw) : def.defval);
    this.resolved.set(def.id, resolved);
    return resolved;
  }

  private takeStringOverride(def: InputDefinition): string | undefined {
    const keys = def.title != null ? [def.title, def.id] : [def.id];
    for (const key of keys) {
      const raw = this.stringOverrides.get(key);
      if (raw !== undefined) {
        this.consumedStringOverrides.add(key);
        return raw;
      }
    }
    return undefined;
  }

  /** Record the value an input actually resolved to (after clamping/rounding). */
  setResolved(id: string, value: QSValue): void {
    this.resolved.set(id, value);
  }

  /** Reset definitions and call counters for a fresh execution, preserving overrides. */
  resetForExecution(): void {
    this.definitions = [];
    this.resolved.clear();
    this.callCounters = {};
  }

  getDefinitions(): InputDefinition[] {
    return [...this.definitions];
  }

  /** Return resolved input values as a simple {label: value} object. */
  getResolvedInputs(): Record<string, number | boolean | string | null> {
    const out: Record<string, number | boolean | string | null> = {};
    for (const def of this.definitions) {
      const label = def.title ?? def.id;
      const resolved = this.resolved.get(def.id) ?? def.defval;
      if (resolved.kind === 'number' || resolved.kind === 'boolean' || resolved.kind === 'string') {
        out[label] = resolved.value;
      } else {
        out[label] = null;
      }
    }
    return out;
  }

  nextId(type: string): string {
    const count = (this.callCounters[type] ?? 0) + 1;
    this.callCounters[type] = count;
    return `input_${type}_${count}`;
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Coerce a `--input name=value` string using the input's declared type. */
function coerceOverride(def: InputDefinition, raw: string): QSValue {
  const label = def.title ?? def.id;
  const invalid = (expected: string): never => {
    throw new Error(`Invalid --input value "${raw}" for "${label}": expected ${expected}`);
  };

  switch (def.type) {
    case 'int': {
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n) || !Number.isInteger(n)) invalid('an integer');
      return qsNumber(n);
    }
    case 'float': {
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n)) invalid('a number');
      return qsNumber(n);
    }
    case 'bool': {
      const v = raw.trim().toLowerCase();
      if (v === 'true' || v === '1') return qsBool(true);
      if (v === 'false' || v === '0') return qsBool(false);
      return invalid('true or false');
    }
    case 'string': {
      if (def.options && def.options.length > 0 && !def.options.includes(raw)) {
        throw new Error(
          `Invalid --input value "${raw}" for "${label}": expected one of ${def.options.map(o => `"${o}"`).join(', ')}`,
        );
      }
      return qsString(raw);
    }
  }
}

function argString(v: QSValue | undefined): string | undefined {
  if (!v || isNull(v)) return undefined;
  if (v.kind === 'string') return v.value;
  return qsToString(v);
}

function argNumber(v: QSValue | undefined): number | undefined {
  if (!v || isNull(v)) return undefined;
  const n = toNumber(v);
  return isNaN(n) ? undefined : n;
}

function argStringArray(v: QSValue | undefined): string[] | undefined {
  if (!v || isNull(v)) return undefined;
  if (v.kind === 'array') {
    return v.values.map(x => x.kind === 'string' ? x.value : qsToString(x));
  }
  return undefined;
}

// ── Input Builtins Factory ────────────────────────────────────────────────────

export function createInputBuiltins(registry: InputRegistry): BuiltinDef[] {
  function makeInputHandler(type: 'int' | 'float' | 'bool' | 'string'): QSCallable {
    return (args: QSValue[]): QSValue => {
      const defval = args[0] ?? defaultForType(type);
      const title = argString(args[1]);
      const id = registry.nextId(type);

      // Positional tail differs per type (mirrors Pine Script v5 signatures).
      const numeric = type === 'int' || type === 'float';
      const def: InputDefinition = {
        id,
        type,
        defval,
        title,
        min_value: numeric ? argNumber(args[2]) : undefined,
        max_value: numeric ? argNumber(args[3]) : undefined,
        step:      numeric ? argNumber(args[4]) : undefined,
        options:   type === 'string' ? argStringArray(args[2]) : undefined,
        tooltip:   argString(numeric ? args[5] : type === 'string' ? args[3] : args[2]),
        inline:    argString(numeric ? args[6] : type === 'string' ? args[4] : args[3]),
        group:     argString(numeric ? args[7] : type === 'string' ? args[5] : args[4]),
      };

      const result = registry.register(def);

      // Clamp numeric values to min_value/max_value
      if (numeric) {
        let n = toNumber(result);
        if (def.min_value !== undefined) n = Math.max(def.min_value, n);
        if (def.max_value !== undefined) n = Math.min(def.max_value, n);
        const final = type === 'int' ? qsNumber(Math.round(n)) : qsNumber(n);
        registry.setResolved(def.id, final);
        return final;
      }

      return result;
    };
  }

  const numericParams = ['default_value', 'title', 'min_value', 'max_value', 'step', 'tooltip', 'inline', 'group'];
  return [
    { name: 'int',    namespace: 'input', params: numericParams, handler: makeInputHandler('int') },
    { name: 'float',  namespace: 'input', params: numericParams, handler: makeInputHandler('float') },
    { name: 'bool',   namespace: 'input', params: ['default_value', 'title', 'tooltip', 'inline', 'group'], handler: makeInputHandler('bool') },
    { name: 'string', namespace: 'input', params: ['default_value', 'title', 'options', 'tooltip', 'inline', 'group'], handler: makeInputHandler('string') },
  ];
}

function defaultForType(type: 'int' | 'float' | 'bool' | 'string'): QSValue {
  switch (type) {
    case 'int':    return qsNumber(0);
    case 'float':  return qsNumber(0);
    case 'bool':   return qsBool(false);
    case 'string': return qsString('');
  }
}
