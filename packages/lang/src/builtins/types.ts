// ── QuantScript — Shared Builtin Types & Helpers ─────────────────────────────

import type { QSValue, QSCallable } from '../environment.ts';
import {
  toNumber, toString as qsToString,
  qsNumber, qsBool, qsString, qsNull,
  isNull, resolveValue,
} from '../environment.ts';

/**
 * Argument style accepted by a builtin:
 * - 'positional' (default): positional args only.
 * - 'object': a single object-literal argument (e.g. trade.buy({ symbol, qty })) —
 *   non-object or multiple positional args throw a clear error.
 * - 'mixed': no enforcement (warn-and-skip stubs that must never throw).
 * Named-argument syntax is rejected at parse time for all function calls.
 */
export type BuiltinArgStyle = 'positional' | 'object' | 'mixed';

/** Standard definition for a builtin function within a namespace. */
export interface BuiltinDef {
  name: string;
  namespace: string;
  params?: string[];
  handler: QSCallable;
  /** If set, the function is deprecated. Value is the migration hint shown to the user. */
  deprecated?: string;
  /** Argument style enforced at call time by withArgGuard(). Defaults to 'positional'. */
  argStyle?: BuiltinArgStyle;
  /** Example object literal shown in the argStyle='object' error message. Defaults to '{ ... }'. */
  argExample?: string;
}

/** Create a BuiltinDef factory bound to a specific namespace. */
export function createBuiltinFactory(namespace: string) {
  return function fn(name: string, handler: QSCallable, params: string[] = [], deprecated?: string): BuiltinDef {
    return { name, namespace, params, handler, deprecated };
  };
}

// ── Argument Style Enforcement ───────────────────────────────────────────────

/**
 * Throw a clear error unless the call passes exactly one object argument.
 * Used by object-param builtins (trade orders, data.loadCandles).
 */
export function assertObjectParam(fullName: string, args: QSValue[], example = '{ ... }'): void {
  if (args.length !== 1 || resolveValue(args[0]).kind !== 'object') {
    throw new Error(`${fullName}() expects a single object argument, e.g. ${fullName}(${example})`);
  }
}

/**
 * Wrap a builtin's handler with argument-style enforcement per its argStyle.
 * Only 'object' needs a runtime guard — named args are rejected at parse time,
 * so 'positional' and 'mixed' handlers run unwrapped.
 */
export function withArgGuard(builtin: BuiltinDef): QSCallable {
  const style = builtin.argStyle ?? 'positional';
  if (style !== 'object') return builtin.handler;
  const fullName = `${builtin.namespace}.${builtin.name}`;
  const handler = builtin.handler;
  return (args, ctx) => {
    assertObjectParam(fullName, args, builtin.argExample);
    return handler(args, ctx);
  };
}

/**
 * Wrap a builtin's handler with argument guarding plus a once-per-run
 * deprecation warning (keyed by "namespace.name" in the shared `warned` set —
 * pass one set per execution). Non-deprecated builtins are returned guarded
 * but otherwise unwrapped.
 */
export function withDeprecationWarning(builtin: BuiltinDef, warned: Set<string>): QSCallable {
  const guarded = withArgGuard(builtin);
  if (!builtin.deprecated) return guarded;
  const fullName = `${builtin.namespace}.${builtin.name}`;
  const hint = builtin.deprecated;
  return (args, ctx) => {
    if (!warned.has(fullName)) {
      warned.add(fullName);
      ctx.log(`[DEPRECATION] ${fullName}() is deprecated. ${hint}`, 3 /* WARN */);
    }
    return guarded(args, ctx);
  };
}

// ── Shared Value Helpers ─────────────────────────────────────────────────────

/** Extract an object QSValue's fields into a plain record (empty for non-objects). */
export function extractObjectFields(v: QSValue | undefined): Record<string, QSValue> {
  const out: Record<string, QSValue> = {};
  if (!v) return out;
  const resolved = resolveValue(v);
  if (resolved.kind !== 'object') return out;
  for (const [k, fv] of resolved.fields) out[k] = fv;
  return out;
}

/** Safely extract a string from a QSValue, with fallback. */
export function strVal(cv: QSValue | undefined, fallback = ''): string {
  if (!cv || cv.kind === 'null') return fallback;
  return qsToString(cv);
}

/** Safely extract a number from a QSValue, with fallback for NaN/null. */
export function numVal(cv: QSValue | undefined, fallback?: number): number | undefined {
  if (!cv || cv.kind === 'null') return fallback;
  const n = toNumber(cv);
  return isNaN(n) ? fallback : n;
}

// ── Native JS Namespace Passthrough ──────────────────────────────────────────

/**
 * Unwrap a QSValue to its JS-native equivalent for passing into a native function.
 * Returns `null` for null-kind values; throws for non-primitive kinds.
 */
function unwrapToNative(v: QSValue): number | string | boolean | null {
  const resolved = resolveValue(v);
  if (isNull(resolved)) return null;
  switch (resolved.kind) {
    case 'number':  return resolved.value;
    case 'string':  return resolved.value;
    case 'boolean': return resolved.value;
    default:        return null;
  }
}

/**
 * Wrap a JS-native return value back into a QSValue.
 * NaN and Infinity become qsNull() (QuantScript has no NaN/Infinity concept).
 */
function wrapNativeResult(v: unknown): QSValue {
  if (v === null || v === undefined) return qsNull();
  switch (typeof v) {
    case 'number':
      if (!isFinite(v)) return qsNull();   // NaN / ±Infinity → null
      return qsNumber(v);
    case 'string':  return qsString(v);
    case 'boolean': return qsBool(v);
    default:        return qsNull();
  }
}

/**
 * Auto-generate BuiltinDef[] that delegate to native JS static methods.
 *
 * Each entry in `methods` is either a plain string (single-arg function, param
 * name defaults to `'x'`) or a `{ name, params }` object for multi-arg / no-arg
 * functions.
 *
 * The generated handler:
 *  1. Unwraps each QSValue arg to its JS-native equivalent.
 *  2. Returns qsNull() if any arg is null (QuantScript null-propagation).
 *  3. Calls the native method with the unwrapped args.
 *  4. Wraps the result back, converting NaN / Infinity → qsNull().
 *
 * @example
 * // 30+ Math methods in one declaration
 * createNativePassthrough('Math', Math, [
 *   'abs', 'ceil', 'floor', 'sin', 'cos', 'tan',
 *   { name: 'pow', params: ['base', 'exp'] },
 *   { name: 'random', params: [] },
 *   { name: 'min', params: ['a', 'b'] },
 * ]);
 */
export function createNativePassthrough(
  namespace: string,
  nativeObj: object,
  methods: (string | { name: string; params: string[] })[],
): BuiltinDef[] {
  const factory = createBuiltinFactory(namespace);

  return methods.map(entry => {
    const name   = typeof entry === 'string' ? entry : entry.name;
    const params = typeof entry === 'string' ? ['x']    : entry.params;
    const nativeFn = (nativeObj as Record<string, Function>)[name];

    return factory(name, (args: QSValue[]) => {
      const nativeArgs: (number | string | boolean | null)[] = [];
      for (const raw of args) {
        const unwrapped = unwrapToNative(raw);
        if (unwrapped === null) return qsNull();   // null-propagation
        nativeArgs.push(unwrapped);
      }
      const result = nativeFn(...nativeArgs);
      return wrapNativeResult(result);
    }, params);
  });
}
