// ── QuantScript — Value System & Environment ──────────────────────────────────

import { QuantScriptRuntimeError } from './errors.ts';
import type { Series } from './series.ts';
import type { CallableSeries } from './series.ts';
import type { DataFrame } from './dataframe.ts';
import type { FeedAccessor } from './feed-accessor.ts';

// ── QSValue ──────────────────────────────────────────────────────────────────

export type QSValue =
  | { kind: 'number'; value: number; series?: Series<QSValue> }
  | { kind: 'boolean'; value: boolean; series?: Series<QSValue> }
  | { kind: 'string'; value: string }
  | { kind: 'null' }
  | { kind: 'series'; ref: CallableSeries }
  | { kind: 'array'; values: QSValue[] }
  | { kind: 'object'; fields: Map<string, QSValue>; _dataframe?: DataFrame; _feedAccessor?: FeedAccessor }
  | { kind: 'function'; fn: QSCallable };

export type QSCallable = (
  args: QSValue[],
  ctx: ExecutionContext
) => QSValue | Promise<QSValue>;

export interface ExecutionContext {
  frameIndex: number;
  isHistorical: boolean;
  isRealtime: boolean;
  lastFrameIndex: number;
  time: number;
  timenow: number;
  symbol: string;
  timeframe: string;
  log: (message: string, level: import('./logger.ts').LogLevel, tag?: import('./logger.ts').LogTag) => void;
  stdout?: (message: string) => void;
  stderr?: (message: string) => void;
}

// ── Value Constructors ───────────────────────────────────────────────────────

export function qsNumber(v: number): QSValue { return { kind: 'number', value: v }; }
export function qsBool(v: boolean): QSValue { return { kind: 'boolean', value: v }; }
export function qsString(v: string): QSValue { return { kind: 'string', value: v }; }
export function qsNull(): QSValue { return { kind: 'null' }; }

// ── Type Coercion Helpers ────────────────────────────────────────────────────

export function toNumber(v: QSValue): number {
  if (v.kind === 'number') return v.value;
  if (v.kind === 'boolean') return v.value ? 1 : 0;
  if (v.kind === 'null') return 0;  // ES6: null coerces to 0
  return NaN;
}

/** STRICT: only accepts boolean kind. Returns false for null, throws for others. */
export function toBool(v: QSValue): boolean {
  if (v.kind === 'boolean') return v.value;
  if (v.kind === 'null') return false;
  // Per spec: conditions must be boolean. Non-boolean returns false here;
  // the interpreter throws at the call site when strict checking is needed.
  return false;
}

export function toString(v: QSValue): string {
  switch (v.kind) {
    case 'number': return String(v.value);
    case 'boolean': return String(v.value);
    case 'string': return v.value;
    case 'null': return 'null';
    case 'series': return `series(${v.ref.name})`;
    case 'array': return `[${v.values.map(toString).join(', ')}]`;
    case 'object': return `<object>`;
    case 'function': return '<function>';
    default: return `<${(v as any).kind}>`;
  }
}

export function isNull(v: QSValue): boolean {
  return v.kind === 'null';
}

/** Auto-resolve a callable series to its current value (offset 0). */
export function resolveValue(v: QSValue): QSValue {
  if (v.kind === 'series') return v.ref(0);
  return v;
}

// ── Environment ──────────────────────────────────────────────────────────────

export type VarKind = 'const' | 'let' | 'var';

interface EnvEntry {
  value: QSValue;
  varKind: VarKind;
}

export interface EnvSnapshot {
  entries: Map<string, { value: QSValue; varKind: VarKind }>;
}

export class Environment {
  private vars = new Map<string, EnvEntry>();
  private parent: Environment | null;

  constructor(parent: Environment | null = null) {
    this.parent = parent;
  }

  define(name: string, value: QSValue, kind: VarKind = 'let'): void {
    this.vars.set(name, { value, varKind: kind });
  }

  get(name: string): QSValue | undefined {
    const entry = this.vars.get(name);
    if (entry) return entry.value;
    if (this.parent) return this.parent.get(name);
    return undefined;
  }

  getEntry(name: string): EnvEntry | undefined {
    const entry = this.vars.get(name);
    if (entry) return entry;
    if (this.parent) return this.parent.getEntry(name);
    return undefined;
  }

  set(name: string, value: QSValue): void {
    const entry = this.findEntry(name);
    if (!entry) {
      throw new QuantScriptRuntimeError(`Variable '${name}' is not declared`);
    }
    if (entry.varKind === 'const') {
      throw new QuantScriptRuntimeError(`Cannot assign to const variable '${name}'`);
    }
    entry.value = value;
  }

  has(name: string): boolean {
    if (this.vars.has(name)) return true;
    if (this.parent) return this.parent.has(name);
    return false;
  }

  child(): Environment {
    return new Environment(this);
  }

  /** Define a variable on the parent scope (for `var` persistence across frames). */
  defineOnParent(name: string, value: QSValue, kind: VarKind = 'let'): void {
    if (this.parent) {
      this.parent.define(name, value, kind);
    } else {
      this.define(name, value, kind);
    }
  }

  // ── Snapshot / Restore ─────────────────────────────────────────────────────

  snapshot(): EnvSnapshot {
    const entries = new Map<string, { value: QSValue; varKind: VarKind }>();
    for (const [name, entry] of this.vars) {
      entries.set(name, { value: entry.value, varKind: entry.varKind });
    }
    return { entries };
  }

  restore(snap: EnvSnapshot): void {
    this.vars.clear();
    for (const [name, entry] of snap.entries) {
      this.vars.set(name, { value: entry.value, varKind: entry.varKind });
    }
  }

  // ── Internal ───────────────────────────────────────────────────────────────

  private findEntry(name: string): EnvEntry | undefined {
    const entry = this.vars.get(name);
    if (entry) return entry;
    if (this.parent) return this.parent.findEntry(name);
    return undefined;
  }
}
