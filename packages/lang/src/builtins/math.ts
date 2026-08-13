// ── QuantScript — Math Namespace ──────────────────────────────────────────────

import { qsNumber, qsNull, toNumber, isNull, resolveValue } from '../environment.ts';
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

// ── Public API ────────────────────────────────────────────────────────────────

export function getMathBuiltins(): BuiltinDef[] {
  return [...passthroughBuiltins, ...customBuiltins];
}
