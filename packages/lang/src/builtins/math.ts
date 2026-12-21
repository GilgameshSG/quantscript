// ── QuantScript — Math Namespace ──────────────────────────────────────────────

import { qsNumber, qsNull, toNumber, isNull, resolveValue } from '../environment.ts';
import type { QSCallable, QSValue } from '../environment.ts';
import { type Series, shiftedSeries } from '../series.ts';
import { type BuiltinDef, createBuiltinFactory, createNativePassthrough } from './types.ts';

// ── Passthrough: simple 1:1 delegates to native Math.* ───────────────────────
//
// These functions need no QuantScript-specific logic — they just unwrap QSValue
// args, call the native Math method, and wrap the result back.  NaN / ±Infinity
// results are automatically converted to qsNull() by the passthrough helper.

const MATH_PASSTHROUGH_SINGLE = [
  'abs', 'ceil', 'floor', 'sign',
  'sin', 'cos', 'tan',
  'asin', 'acos', 'atan',
  'exp', 'trunc', 'cbrt',
] as const;

const MATH_PASSTHROUGH_MULTI: { name: string; params: string[] }[] = [
  { name: 'pow',   params: ['base', 'exp'] },
  { name: 'atan2', params: ['y', 'x'] },
  { name: 'min',   params: ['a', 'b'] },
  { name: 'max',   params: ['a', 'b'] },
  { name: 'hypot', params: ['a', 'b'] },
  { name: 'random', params: [] },
];

const passthroughBuiltins = createNativePassthrough(
  'Math',
  Math,
  [...MATH_PASSTHROUGH_SINGLE, ...MATH_PASSTHROUGH_MULTI],
);

// ── Custom wrappers: functions with QuantScript-specific logic ───────────────

const fn = createBuiltinFactory('Math');

const customBuiltins: BuiltinDef[] = [
  // sqrt: returns null for negative inputs (domain restriction)
  fn('sqrt', (args) => {
    const x0 = resolveValue(args[0]);
    if (isNull(x0)) return qsNull();
    const x = toNumber(x0);
    return x >= 0 ? qsNumber(Math.sqrt(x)) : qsNull();
  }, ['x']),

  // log: returns null for x ≤ 0; optional second arg for custom base
  fn('log', (args) => {
    const x0 = resolveValue(args[0]);
    if (isNull(x0)) return qsNull();
    const x = toNumber(x0);
    if (x <= 0) return qsNull();
    if (args[1] !== undefined) {
      const b = resolveValue(args[1]);
      if (!isNull(b)) {
        return qsNumber(Math.log(x) / Math.log(toNumber(b)));
      }
    }
    return qsNumber(Math.log(x));
  }, ['x', 'base']),

  // log10 / log2: return null for x ≤ 0
  fn('log10', (args) => {
    const x0 = resolveValue(args[0]);
    if (isNull(x0)) return qsNull();
    const x = toNumber(x0);
    return x > 0 ? qsNumber(Math.log10(x)) : qsNull();
  }, ['x']),

  fn('log2', (args) => {
    const x0 = resolveValue(args[0]);
    if (isNull(x0)) return qsNull();
    const x = toNumber(x0);
    return x > 0 ? qsNumber(Math.log2(x)) : qsNull();
  }, ['x']),

  // round: optional precision parameter
  fn('round', (args) => {
    const x0 = resolveValue(args[0]);
    if (isNull(x0)) return qsNull();
    const x = toNumber(x0);
    const precision = args[1] !== undefined ? toNumber(resolveValue(args[1])) : 0;
    const factor = Math.pow(10, precision);
    return qsNumber(Math.round(x * factor) / factor);
  }, ['x', 'precision']),

  // avg: variadic average, skips nulls
  fn('avg', (args) => {
    let sum = 0;
    let count = 0;
    for (const raw of args) {
      const a = resolveValue(raw);
      if (!isNull(a)) {
        sum += toNumber(a);
        count++;
      }
    }
    return count > 0 ? qsNumber(sum / count) : qsNull();
  }, ['values']),

  // sum: series-aware summation over a lookback window
  fn('sum', (args) => {
    const src = resolveValue(args[0]);
    const len = args[1] ? toNumber(resolveValue(args[1])) : 0;
    if (len <= 0) return src ?? qsNull();

    const series = (src as any)?.series;
    if (!series) return src ?? qsNull();

    let sum = 0;
    for (let i = 0; i < len; i++) {
      const v = series.get(i);
      if (v && !isNull(v)) sum += toNumber(v);
    }
    return qsNumber(sum);
  }, ['source', 'length']),

  // Angle conversion helpers
  fn('todegrees', (args) => {
    const v = resolveValue(args[0]);
    return isNull(v) ? qsNull() : qsNumber(toNumber(v) * (180 / Math.PI));
  }, ['x']),

  fn('toradians', (args) => {
    const v = resolveValue(args[0]);
    return isNull(v) ? qsNull() : qsNumber(toNumber(v) * (Math.PI / 180));
  }, ['x']),
];

// ── Historical-access support for Math builtins ──────────────────────────────
//
// A Math builtin called on a series input returns a plain scalar (qsNumber)
// with no `.series` attached. Historical access (`x[1]`) only works when the
// operand is itself a series or carries a lazy `.series`, so every
// `Math.abs(close)[1]` / `Math.sum(close, n)[1]` returned null (plotted as NaN)
// while `close + 1` and `ta.sma(...)[1]` worked (issues #86 / #115 family).
//
// Wrap every Math builtin so that, when any argument carries a series, the
// scalar result also carries a lazy virtual series that recomputes the builtin
// at any historical offset using the same shifted inputs as the operators do.

/** Pull the Series off a QSValue, whether it is a series value or a scalar with a lazy `.series`. */
function mathArgSeries(v: QSValue | undefined): Series<QSValue> | null {
  if (!v) return null;
  const s = (v as any).series;
  if (s && typeof s.get === 'function') return s as Series<QSValue>;
  if (v.kind === 'series') {
    const ref = v.ref as any;
    if (ref?.series && typeof ref.series.get === 'function') return ref.series;
    if (ref && typeof ref.get === 'function') return ref;
  }
  return null;
}

/** Build per-offset arguments with every series-bearing input shifted by `offset`. */
function shiftedMathArgs(args: QSValue[], offset: number): QSValue[] {
  if (offset === 0) return args;
  return args.map((raw) => {
    const v = resolveValue(raw);
    const s = mathArgSeries(v);
    if (!s) return raw;
    const valueAtOffset = s.get(offset);
    // Missing shifted input must stay missing — falling back to the current
    // value would leak a present value into an out-of-range lookback.
    if (!valueAtOffset) return qsNull();
    // Keep the shifted series attached so chained lookups (x[1][1]) keep working.
    const shifted = shiftedSeries(s, offset);
    if (valueAtOffset.kind === 'number' || valueAtOffset.kind === 'boolean') {
      return { ...valueAtOffset, series: shifted };
    }
    return valueAtOffset;
  });
}

function withSeriesAwareResult(def: BuiltinDef): BuiltinDef {
  const original = def.handler;
  const handler: QSCallable = (args, ctx) => {
    const result = original(args, ctx);
    // Math builtins are synchronous; guard the QSCallable union just in case.
    if (result instanceof Promise) return result;
    const out = resolveValue(result);
    if (out.kind !== 'number' && out.kind !== 'boolean') return result;
    if (!args.some((a) => mathArgSeries(resolveValue(a)))) return result;

    const virtualSeries = {
      get(offset: number = 0): QSValue | undefined {
        if (offset < 0) return undefined; // negative lookback stays null (#115)
        const shiftedArgs = shiftedMathArgs(args, offset);
        const r = original(shiftedArgs, ctx);
        if (r instanceof Promise) return qsNull();
        return resolveValue(r);
      },
      length: Infinity,
      currentFrame: -1,
    } as unknown as Series<QSValue>;

    return { ...out, series: virtualSeries };
  };
  return { ...def, handler };
}

// ── Public API ────────────────────────────────────────────────────────────────

export function getMathBuiltins(): BuiltinDef[] {
  return [...passthroughBuiltins, ...customBuiltins].map(withSeriesAwareResult);
}
