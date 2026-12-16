// ── QuantScript — TA Namespace ────────────────────────────────────────────────

import type { QSValue, ExecutionContext } from '../environment.ts';
import { qsNumber, qsBool, qsNull, toNumber, isNull } from '../environment.ts';
import type { Series } from '../series.ts';
import { type BuiltinDef, createBuiltinFactory } from './types.ts';
import type { RuntimeContext } from '../runtime-context.ts';
import {
  type IndicatorState,
  createState, pushHistory, pushHistoryMulti, readHistory, historyToQS,
  seriesId, DEFAULT_HISTORY_DEPTH, WindowBuffer,
} from './indicator-state.ts';
import {
  SMA, EMA, RMA, WMA, SWMA, HMA, ALMA, DEMA, TEMA, LinReg,
  RSI, MACD, Stoch, ROC, MOM, CMO, WillR, Fisher,
  ATR, STDEV, Variance, DEV, BBands, KC,
  ADX, DMI, TR, SAR, Supertrend, CCI,
  VWMA, VWAP, OBV, MFI,
} from '@quantscript/ta';

const fn = createBuiltinFactory('ta');

// ── Module-level RuntimeContext reference ─────────────────────────────────────
// Set by the interpreter before each execution via setTaRuntimeContext().
// Gives ta.* handlers access to the indicator state registry.
let _runtimeCtx: RuntimeContext | null = null;

/** Called by the interpreter to wire (or clear) the RuntimeContext reference. */
export function setTaRuntimeContext(ctx: RuntimeContext | null): void {
  _runtimeCtx = ctx;
}

/** Extract Series from a QSValue (attached by resolveIdentifier). */
function getSeries(v: QSValue | undefined): Series<QSValue> | null {
  if (!v) return null;
  const s = (v as any).series;
  if (s && typeof s.get === 'function') return s;
  if (v.kind === 'series') {
    const ref = v.ref as any;
    if (ref && ref.series && typeof ref.series.get === 'function') return ref.series;
    if (ref && typeof ref.get === 'function') return ref;
  }
  return null;
}

/** Get current numeric value from a QSValue, or NaN. */
function num(v: QSValue | undefined): number {
  if (!v || isNull(v)) return NaN;
  return toNumber(v);
}

/** Truthy check for QSValue. */
function truthy(v: QSValue | undefined): boolean {
  if (!v || isNull(v)) return false;
  if (v.kind === 'boolean') return v.value;
  if (v.kind === 'number') return v.value !== 0;
  return false;
}

/**
 * Wraps a computed value with a lazy virtual series that recomputes
 * the indicator at any historical offset.
 */
export function withLazySeries(
  result: QSValue,
  computeFn: (offset: number) => QSValue
): QSValue {
  if (isNull(result)) return result;
  const virtualSeries = {
    get(offset: number = 0): QSValue | undefined {
      return computeFn(offset);
    },
    length: Infinity,
    currentFrame: -1,
  } as unknown as Series<QSValue>;

  if (result.kind === 'number' || result.kind === 'boolean') {
    return { ...result, series: virtualSeries };
  }
  return result;
}

let _indicatorSeriesIdCounter = 0;
const _indicatorSeriesIds = new WeakMap<IndicatorState, number>();

function indicatorSeriesId(state: IndicatorState, channel: number): string {
  let id = _indicatorSeriesIds.get(state);
  if (id === undefined) {
    id = ++_indicatorSeriesIdCounter;
    _indicatorSeriesIds.set(state, id);
  }
  return `indicator:${id}:${channel}`;
}

/**
 * Stateful variant of withLazySeries.  Reads historical values from the
 * indicator's circular history buffer instead of recomputing.  Falls back to
 * the stateless computeFn when the requested offset exceeds the buffer depth.
 */
function withLazySeriesFromState(
  result: QSValue,
  state: IndicatorState,
  fallbackFn?: (offset: number) => QSValue,
  channel = 0,
): QSValue {
  if (isNull(result)) return result;
  const virtualSeries = {
    get(offset: number = 0): QSValue | undefined {
      if (offset < state.historyCount) {
        const val = readHistory(state, offset, channel);
        return val !== null ? qsNumber(val) : qsNumber(NaN);
      }
      // Beyond history buffer — fall back to stateless recompute if available.
      if (fallbackFn) return fallbackFn(offset);
      return qsNumber(NaN);
    },
    length: Infinity,
    currentFrame: -1,
    // Stable identity per (state, channel) so downstream chained indicators
    // reuse their cached state instead of re-seeding every bar.
    _columnId: indicatorSeriesId(state, channel),
  } as unknown as Series<QSValue>;

  if (result.kind === 'number' || result.kind === 'boolean') {
    return { ...result, series: virtualSeries };
  }
  return result;
}

// ── Stateful indicator orchestration helper ──────────────────────────────────
// Encapsulates the common seed-or-step pattern shared by all incremental
// indicator handlers.

interface StatefulIndicatorOps {
  /** Compute the indicator value from scratch at the current bar.
   *  May also initialise extra state fields on the provided state object. */
  seed: (state: IndicatorState) => number | null;
  /** Advance the state by one bar. Return the new indicator value (or null). */
  step: (state: IndicatorState) => number | null;
  /** Extra key fragments to disambiguate multi-source indicators. */
  extraKey?: string;
}

function statefulIndicator(
  ctx: ExecutionContext,
  fnName: string,
  series: Series<QSValue>,
  ops: StatefulIndicatorOps,
  fallbackFn: (offset: number) => QSValue,
): QSValue {
  if (!_runtimeCtx) {
    return withLazySeries(fallbackFn(0), fallbackFn);
  }

  const barIdx = ctx.frameIndex;
  // Guard: secondary feed callbacks and other non-standard evaluation contexts
  // may have frameIndex < 0.  Fall back to stateless in those cases.
  if (barIdx < 0) {
    return withLazySeries(fallbackFn(0), fallbackFn);
  }

  const key = `${fnName}:${ops.extraKey ?? ''}:${seriesId(series)}`;
  let state = _runtimeCtx.getIndicatorState(key);

  if (!state) {
    // ── Seed ──
    state = createState(barIdx, DEFAULT_HISTORY_DEPTH, fnName);
    const seedVal = ops.seed(state);
    pushHistory(state, seedVal);
    _runtimeCtx.setIndicatorState(key, state);
    const result = seedVal !== null ? qsNumber(seedVal) : qsNumber(NaN);
    return withLazySeriesFromState(result, state, fallbackFn);
  }

  if (state.lastBarIndex === barIdx) {
    // Already computed for this bar.
    const val = readHistory(state, 0);
    const result = historyToQS(val);
    return withLazySeriesFromState(result, state, fallbackFn);
  }

  // ── Step ── one step per bar from lastBarIndex+1 to barIdx.
  const steps = barIdx - (state.lastBarIndex as number);
  for (let s = 0; s < steps; s++) {
    (state as any).lastBarIndex = (state.lastBarIndex as number) + 1;
    const val = ops.step(state);
    pushHistory(state, val);
  }

  const val = readHistory(state, 0);
  const result = historyToQS(val);
  return withLazySeriesFromState(result, state, fallbackFn);
}

// ── Class-based indicator orchestration helper ───────────────────────────────
// Wraps packages/ta stateful classes (SMA, EMA, RSI, etc.) into the interpreter's
// state management. The class instance is stored in the state object and reused
// across bars for O(1) incremental computation.

interface ClassIndicatorOps<T> {
  /** Create a new instance of the packages/ta class. */
  create: () => T;
  /** Prime the instance with historical data from bar 0 to barIdx. */
  seed: (inst: T, series: Series<QSValue>, barIdx: number) => number | null;
  /** Feed one bar to the instance. offsetFromCurrent = barIdx - targetBarIdx. */
  step: (inst: T, series: Series<QSValue>, offsetFromCurrent: number) => number | null;
  /** Extra key fragments to disambiguate multi-source indicators. */
  extraKey?: string;
}

function classBasedIndicator<T>(
  ctx: ExecutionContext,
  fnName: string,
  series: Series<QSValue>,
  ops: ClassIndicatorOps<T>,
  fallbackFn: (offset: number) => QSValue,
): QSValue {
  if (!_runtimeCtx) {
    return withLazySeries(fallbackFn(0), fallbackFn);
  }

  const barIdx = ctx.frameIndex;
  if (barIdx < 0) {
    return withLazySeries(fallbackFn(0), fallbackFn);
  }

  const key = `${fnName}:${ops.extraKey ?? ''}:${seriesId(series)}`;
  let state = _runtimeCtx.getIndicatorState(key);

  if (!state) {
    // ── Seed ── Create instance and replay all loaded history (bar 0 -> barIdx)
    // through it, so state matches a run that streamed every bar from the start
    // (see replaySeed* helpers). Critical for hosts that begin executing
    // mid-series, e.g. CF-DO live deployments.
    state = createState(barIdx, DEFAULT_HISTORY_DEPTH, fnName);
    const instance = ops.create();
    (state as any).instance = instance;
    const seedVal = ops.seed(instance, series, barIdx);
    pushHistory(state, seedVal);
    _runtimeCtx.setIndicatorState(key, state);
    const result = seedVal !== null ? qsNumber(seedVal) : qsNumber(NaN);
    return withLazySeriesFromState(result, state, fallbackFn);
  }

  if (state.lastBarIndex === barIdx) {
    // Already computed for this bar.
    const val = readHistory(state, 0);
    const result = historyToQS(val);
    return withLazySeriesFromState(result, state, fallbackFn);
  }

  // ── Step ── Feed intermediate bars from lastBarIndex+1 to barIdx.
  const steps = barIdx - (state.lastBarIndex as number);
  const instance = (state as any).instance as T;
  for (let s = 0; s < steps; s++) {
    (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
    const intermediateBarIdx = (state as any).lastBarIndex;
    const offsetFromCurrent = barIdx - intermediateBarIdx;
    const val = ops.step(instance, series, offsetFromCurrent);
    pushHistory(state, val);
  }

  const val = readHistory(state, 0);
  const result = historyToQS(val);
  return withLazySeriesFromState(result, state, fallbackFn);
}

// ── Replay seeding ───────────────────────────────────────────────────────────
// On the first call of an indicator (state seed), feed EVERY loaded bar from
// oldest (offset barIdx) to current (offset 0) through the streaming instance
// in chronological order. This is bit-identical to having streamed the bars
// one by one since the start of the loaded history — required for hosts that
// begin executing mid-series (e.g. CF-DO live deployments), where a single-bar
// seed would leave recursive indicators (EMA/RMA/RSI/ATR/...) NaN or far off
// their converged values. Feeding all bars (no early return) keeps the state
// identical to a full bar-0 replay.

function replaySeed(
  inst: { update(v: number): number },
  s: Series<QSValue>,
  barIdx: number,
): number {
  let result = NaN;
  for (let i = barIdx; i >= 0; i--) {
    const v = s.get(i);
    if (!v || isNull(v)) continue;
    const n = toNumber(v);
    if (Number.isNaN(n)) continue;
    result = inst.update(n);
  }
  return result;
}

function replaySeedHL(
  inst: { update(h: number, l: number): number },
  hS: Series<QSValue>,
  lS: Series<QSValue>,
  barIdx: number,
): number {
  let result = NaN;
  for (let i = barIdx; i >= 0; i--) {
    const h = hS.get(i), l = lS.get(i);
    if (!h || !l || isNull(h) || isNull(l)) continue;
    const hn = toNumber(h), ln = toNumber(l);
    if (Number.isNaN(hn) || Number.isNaN(ln)) continue;
    result = inst.update(hn, ln);
  }
  return result;
}

function replaySeedHLC(
  inst: { update(h: number, l: number, c: number): number },
  hS: Series<QSValue>,
  lS: Series<QSValue>,
  cS: Series<QSValue>,
  barIdx: number,
): number {
  let result = NaN;
  for (let i = barIdx; i >= 0; i--) {
    const h = hS.get(i), l = lS.get(i), c = cS.get(i);
    if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) continue;
    const hn = toNumber(h), ln = toNumber(l), cn = toNumber(c);
    if (Number.isNaN(hn) || Number.isNaN(ln) || Number.isNaN(cn)) continue;
    result = inst.update(hn, ln, cn);
  }
  return result;
}

function replaySeedHLCV(
  inst: { update(h: number, l: number, c: number, v: number): number },
  hS: Series<QSValue>,
  lS: Series<QSValue>,
  cS: Series<QSValue>,
  vS: Series<QSValue>,
  barIdx: number,
): number {
  let result = NaN;
  for (let i = barIdx; i >= 0; i--) {
    const h = hS.get(i), l = lS.get(i), c = cS.get(i), v = vS.get(i);
    if (!h || !l || !c || !v || isNull(h) || isNull(l) || isNull(c) || isNull(v)) continue;
    const hn = toNumber(h), ln = toNumber(l), cn = toNumber(c), vn = toNumber(v);
    if (Number.isNaN(hn) || Number.isNaN(ln) || Number.isNaN(cn) || Number.isNaN(vn)) continue;
    result = inst.update(hn, ln, cn, vn);
  }
  return result;
}

/** Compute SMA over a source series at a given historical offset. */
export function computeSMA(series: Series<QSValue>, len: number, offset: number): QSValue {
  let sum = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const n = toNumber(v);
      if (!Number.isNaN(n)) { sum += n; count++; }
    }
  }
  return count >= len ? qsNumber(sum / count) : qsNumber(NaN);
}

/** Compute EMA over a source series at a given historical offset. */
function computeEMAFromSeries(series: Series<QSValue>, len: number, offset: number): QSValue {
  const ema = computeEMAAtOffset(series, len, offset);
  return qsNumber(ema);
}

/** Compute RMA over a source series at a given historical offset.
 *  Seeded with the SMA of the first `len` values (Wilder convention) and
 *  smoothed over an extended lookback so the recursion converges. */
export function computeRMAFromSeries(series: Series<QSValue>, len: number, offset: number): QSValue {
  const alpha = 1 / len;
  let rma = 0;
  let count = 0;
  const lookback = Math.min(
    (series.length || 500) - 1 - offset,
    Math.max(len * 8, 80)
  );
  for (let i = lookback; i >= 0; i--) {
    const v = series.get(offset + i);
    const val = v && !isNull(v) ? toNumber(v) : NaN;
    if (isNaN(val)) continue;
    count++;
    if (count <= len) {
      // Seed phase: simple average of the first `len` values.
      rma += val / len;
    } else {
      rma = alpha * val + (1 - alpha) * rma;
    }
  }
  return count < len ? qsNumber(NaN) : qsNumber(rma);
}

/** Compute WMA over a source series at a given historical offset. */
export function computeWMAFromSeries(series: Series<QSValue>, len: number, offset: number): QSValue {
  let weightedSum = 0, weightSum = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const weight = len - (i - offset);
      weightedSum += toNumber(v) * weight;
      weightSum += weight;
      count++;
    }
  }
  return count < len ? qsNumber(NaN) : qsNumber(weightedSum / weightSum);
}

/** Compute SWMA over a source series at a given historical offset. */
export function computeSWMAAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  if (len < 1 || isNaN(len)) return qsNumber(NaN);
  let wSum = 0, wDiv = 0, count = 0;
  for (let i = 0; i < len; i++) {
    const v = series.get(offset + i);
    if (v && !isNull(v)) {
      const numVal = toNumber(v);
      if (isNaN(numVal)) continue;
      const w = Math.sin((i + 1) * Math.PI / (len + 1));
      wSum += numVal * w;
      wDiv += w;
      count++;
    }
  }
  return count < len || wDiv === 0 ? qsNumber(NaN) : qsNumber(wSum / wDiv);
}

/** Compute HMA over a source series at a given historical offset.
 *  HMA = WMA(2·WMA(len/2) − WMA(len), √len) — the final WMA smoothing over
 *  √len raw values is part of the textbook definition. */
export function computeHMAAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const halfLen = Math.max(1, Math.floor(len / 2));
  const sqrtLen = Math.max(1, Math.round(Math.sqrt(len)));
  let ws = 0, wt = 0;
  for (let k = 0; k < sqrtLen; k++) {
    const wmaHalf = computeWMAFromSeries(series, halfLen, offset + k);
    const wmaFull = computeWMAFromSeries(series, len, offset + k);
    const halfNaN = (wmaHalf.kind === 'number' && isNaN(wmaHalf.value));
    const fullNaN = (wmaFull.kind === 'number' && isNaN(wmaFull.value));
    if (halfNaN || fullNaN) return qsNumber(NaN);
    const raw = 2 * toNumber(wmaHalf) - toNumber(wmaFull);
    const w = sqrtLen - k; // newest raw value gets the highest weight
    ws += raw * w;
    wt += w;
  }
  return qsNumber(ws / wt);
}

/** Compute ALMA over a source series at a given historical offset. */
export function computeALMAAtOffset(series: Series<QSValue>, len: number, almaOffset: number, sigma: number, offset: number): QSValue {
  const m = almaOffset * (len - 1);
  const s = len / sigma;
  let wSum = 0, wDiv = 0, count = 0;
  for (let i = 0; i < len; i++) {
    const v = series.get(offset + i);
    if (v && !isNull(v)) {
      // series index i counts back in time; chronological position is len-1-i
      // so the Gaussian peak (m ≈ 0.85·(len-1)) weights the NEWEST bars.
      const w = Math.exp(-(((len - 1 - i) - m) ** 2) / (2 * s * s));
      wSum += toNumber(v) * w;
      wDiv += w;
      count++;
    }
  }
  return count < len ? qsNumber(NaN) : qsNumber(wSum / wDiv);
}

/** Compute LinReg over a source series at a given historical offset. */
export function computeLinRegAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, n = 0;
  for (let i = 0; i < len; i++) {
    const v = series.get(offset + i);
    if (v && !isNull(v)) {
      const x = len - 1 - i;
      const y = toNumber(v);
      sumX += x; sumY += y; sumXY += x * y; sumX2 += x * x; n++;
    }
  }
  if (n < 2) return qsNumber(NaN);
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  return qsNumber(slope * (n - 1) + intercept);
}

/** Compute Stochastic at a given historical offset. */
export function computeStochAtOffset(srcSeries: Series<QSValue>, hSeries: Series<QSValue>, lSeries: Series<QSValue>, len: number, offset: number): QSValue {
  const srcVal = srcSeries.get(offset);
  if (!srcVal || isNull(srcVal)) return qsNumber(NaN);
  let highest = -Infinity, lowest = Infinity;
  let count = 0;
  for (let i = offset; i < offset + len; i++) {
    const h = hSeries.get(i);
    const l = lSeries.get(i);
    if (h && !isNull(h)) { highest = Math.max(highest, toNumber(h)); count++; }
    if (l && !isNull(l)) { lowest = Math.min(lowest, toNumber(l)); }
  }
  if (count < len) return qsNumber(NaN);
  if (highest === lowest || !isFinite(highest) || !isFinite(lowest)) return qsNumber(NaN);
  return qsNumber(100 * (toNumber(srcVal) - lowest) / (highest - lowest));
}

/** Compute ROC at a given historical offset. */
function computeROCAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const curr = series.get(offset);
  const prev = series.get(offset + len);
  if (!curr || !prev || isNull(curr) || isNull(prev)) return qsNumber(NaN);
  const prevVal = toNumber(prev);
  if (prevVal === 0) return qsNumber(NaN);
  return qsNumber(100 * (toNumber(curr) - prevVal) / prevVal);
}

/** Compute Momentum at a given historical offset. */
function computeMomAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const curr = series.get(offset);
  const prev = series.get(offset + len);
  if (!curr || !prev || isNull(curr) || isNull(prev)) return qsNumber(NaN);
  return qsNumber(toNumber(curr) - toNumber(prev));
}

/** Compute standard deviation at a given historical offset. */
export function computeStdevAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let sum = 0, sumSq = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const val = toNumber(v);
      sum += val; sumSq += val * val; count++;
    }
  }
  if (count < 2) return qsNumber(NaN);
  const mean = sum / count;
  return qsNumber(Math.sqrt(Math.max(0, sumSq / count - mean * mean)));
}

/** Compute variance at a given historical offset. */
function computeVarianceAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let sum = 0, sumSq = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const val = toNumber(v);
      sum += val; sumSq += val * val; count++;
    }
  }
  if (count < 2) return qsNumber(NaN);
  const mean = sum / count;
  return qsNumber(Math.max(0, sumSq / count - mean * mean));
}

/** Compute mean deviation at a given historical offset. */
function computeDevAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let sum = 0, count = 0;
  const values: number[] = [];
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const val = toNumber(v);
      values.push(val);
      sum += val; count++;
    }
  }
  if (count < len) return qsNumber(NaN);
  const mean = sum / count;
  let devSum = 0;
  for (const val of values) devSum += Math.abs(val - mean);
  return qsNumber(devSum / count);
}

/** Compute change at a given historical offset. */
function computeChangeAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const curr = series.get(offset);
  const prev = series.get(offset + len);
  if (!curr || !prev || isNull(curr) || isNull(prev)) return qsNumber(NaN);
  return qsNumber(toNumber(curr) - toNumber(prev));
}

/** Compute highest at a given historical offset. */
function computeHighestAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let max = -Infinity;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) max = Math.max(max, toNumber(v));
  }
  return isFinite(max) ? qsNumber(max) : qsNumber(NaN);
}

/** Compute lowest at a given historical offset. */
function computeLowestAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let min = Infinity;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) min = Math.min(min, toNumber(v));
  }
  return isFinite(min) ? qsNumber(min) : qsNumber(NaN);
}

/** Compute median at a given historical offset. */
function computeMedianAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const values: number[] = [];
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) values.push(toNumber(v));
  }
  if (values.length < len) return qsNumber(NaN);
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return qsNumber(values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2);
}

/** Compute MACD at a given historical offset (returns [macdLine, signalLine, histogram]). */
export function computeMACDAtOffset(series: Series<QSValue>, fastLen: number, slowLen: number, signalLen: number, barOffset: number): [number, number, number] {
  const fastEma = computeEMAAtOffset(series, fastLen, barOffset);
  const slowEma = computeEMAAtOffset(series, slowLen, barOffset);
  if (isNaN(fastEma) || isNaN(slowEma)) return [NaN, NaN, NaN];
  const macdLine = fastEma - slowEma;

  const lookback = Math.min(series.length - barOffset, Math.max(signalLen * 4, slowLen * 4));
  const macdValues: number[] = [];
  for (let o = lookback - 1; o >= 0; o--) {
    const fe = computeEMAAtOffset(series, fastLen, barOffset + o);
    const se = computeEMAAtOffset(series, slowLen, barOffset + o);
    if (!isNaN(fe) && !isNaN(se)) macdValues.push(fe - se);
  }
  let signalLine = NaN;
  if (macdValues.length >= signalLen) {
    const mult = 2 / (signalLen + 1);
    let acc = 0;
    for (let i = 0; i < macdValues.length; i++) {
      if (i < signalLen) {
        // Seed phase: simple average of the first `signalLen` MACD values.
        acc += macdValues[i] / signalLen;
        if (i === signalLen - 1) signalLine = acc;
      } else {
        signalLine = (macdValues[i] - signalLine) * mult + signalLine;
      }
    }
  }
  const histogram = isNaN(signalLine) ? 0 : macdLine - signalLine;
  return [macdLine, signalLine, histogram];
}

/** Compute Bollinger Bands at a given historical offset (returns [lower, middle, upper]). */
export function computeBBandsAtOffset(series: Series<QSValue>, len: number, mult: number, offset: number): [number, number, number] {
  let sum = 0, sumSq = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const val = toNumber(v);
      sum += val; sumSq += val * val; count++;
    }
  }
  if (count < 2) return [NaN, NaN, NaN];
  const mean = sum / count;
  const stdev = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  return [mean - mult * stdev, mean, mean + mult * stdev];
}

// ── DEMA / TEMA / Williams %R / CMO / OBV helpers ────────────────────────────

/** Compute DEMA (Double EMA) at a given historical offset.
 *  DEMA = 2·EMA(src) − EMA(EMA(src)). The outer EMA is iterated
 *  chronologically (oldest → newest) and SMA-seeded so it converges. */
export function computeDEMAAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const lookback = Math.min((series.length || 500) - 1 - offset, Math.max(len * 5, 60));
  if (lookback < 1) return qsNumber(NaN);
  // Collect EMA values oldest → newest for the outer EMA
  const emaValues: number[] = [];
  for (let i = lookback; i >= 0; i--) {
    const e = computeEMAFromSeries(series, len, offset + i);
    if (!isNull(e)) emaValues.push(toNumber(e));
  }
  if (emaValues.length < len) return qsNumber(NaN);
  // EMA over the collected EMA values, SMA-seeded, walked forward in time
  const mult = 2 / (len + 1);
  let ema2 = 0;
  for (let i = 0; i < emaValues.length; i++) {
    if (i < len) ema2 += emaValues[i] / len;
    else ema2 = (emaValues[i] - ema2) * mult + ema2;
  }
  const ema1 = emaValues[emaValues.length - 1];
  if (isNaN(ema1) || isNaN(ema2)) return qsNumber(NaN);
  return qsNumber(2 * ema1 - ema2);
}

/** Compute TEMA (Triple EMA) at a given historical offset.
 *  TEMA = 3·EMA1 − 3·EMA2 + EMA3 where EMA2 = EMA(EMA1), EMA3 = EMA(EMA2).
 *  All levels iterated chronologically and SMA-seeded. */
export function computeTEMAAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  const lookback = Math.min((series.length || 500) - 1 - offset, Math.max(len * 8, 80));
  if (lookback < 1) return qsNumber(NaN);
  const mult = 2 / (len + 1);
  // EMA1 values oldest → newest
  const ema1Values: number[] = [];
  for (let i = lookback; i >= 0; i--) {
    const e = computeEMAFromSeries(series, len, offset + i);
    if (!isNull(e)) ema1Values.push(toNumber(e));
  }
  if (ema1Values.length < len) return qsNumber(NaN);
  // EMA2 = EMA over EMA1 values (collect the running series for EMA3)
  const ema2Values: number[] = [];
  let ema2 = 0;
  for (let i = 0; i < ema1Values.length; i++) {
    if (i < len) {
      ema2 += ema1Values[i] / len;
      if (i === len - 1) ema2Values.push(ema2);
    } else {
      ema2 = (ema1Values[i] - ema2) * mult + ema2;
      ema2Values.push(ema2);
    }
  }
  if (ema2Values.length < len) return qsNumber(NaN);
  // EMA3 = EMA over EMA2 values
  let ema3 = 0;
  for (let i = 0; i < ema2Values.length; i++) {
    if (i < len) ema3 += ema2Values[i] / len;
    else ema3 = (ema2Values[i] - ema3) * mult + ema3;
  }
  const ema1 = ema1Values[ema1Values.length - 1];
  if (isNaN(ema1) || isNaN(ema2) || isNaN(ema3)) return qsNumber(NaN);
  return qsNumber(3 * ema1 - 3 * ema2 + ema3);
}

/** Compute Williams %R at a given historical offset. */
export function computeWillRAtOffset(series: Series<QSValue>, highSeries: Series<QSValue>, lowSeries: Series<QSValue>, len: number, offset: number): QSValue {
  let hh = -Infinity, ll = Infinity;
  let count = 0;
  for (let i = offset; i < offset + len; i++) {
    const h = highSeries.get(i);
    const l = lowSeries.get(i);
    if (h && !isNull(h)) { const v = toNumber(h); if (v > hh) hh = v; count++; }
    if (l && !isNull(l)) { const v = toNumber(l); if (v < ll) ll = v; }
  }
  if (count < len) return qsNumber(NaN);
  if (!isFinite(hh) || !isFinite(ll) || hh === ll) return qsNumber(NaN);
  const c = series.get(offset);
  if (!c || isNull(c)) return qsNumber(NaN);
  return qsNumber(((hh - toNumber(c)) / (hh - ll)) * -100);
}

/** Compute CMO (Chande Momentum Oscillator) at a given historical offset. */
export function computeCMOAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  let sumGain = 0, sumLoss = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const curr = series.get(i);
    const prev = series.get(i + 1);
    if (!curr || !prev || isNull(curr) || isNull(prev)) continue;
    const change = toNumber(curr) - toNumber(prev);
    if (change > 0) sumGain += change;
    else sumLoss += -change;
    count++;
  }
  if (count < len) return qsNumber(NaN);
  const total = sumGain + sumLoss;
  if (total === 0) return qsNumber(0);
  return qsNumber(100 * (sumGain - sumLoss) / total);
}

/** Compute OBV (On Balance Volume) — cumulative from earliest bar. */
export function computeOBVAtOffset(closeSeries: Series<QSValue>, volumeSeries: Series<QSValue>, offset: number): QSValue {
  let obv = 0;
  const maxBar = (closeSeries.length || 500) - 1;
  // Include the current bar (i === offset) so its volume is counted.
  for (let i = maxBar; i >= offset; i--) {
    const curr = closeSeries.get(i);
    const prev = closeSeries.get(i + 1);
    const vol = volumeSeries.get(i);
    if (!curr || !prev || isNull(curr) || isNull(prev) || !vol || isNull(vol)) continue;
    const c = toNumber(curr), p = toNumber(prev);
    if (c > p) obv += toNumber(vol);
    else if (c < p) obv -= toNumber(vol);
  }
  return qsNumber(obv);
}

// ── True Range / ATR / VWMA / VWAP / SAR / Supertrend helpers ───────────────

/** Compute True Range at a given historical offset. */
export function computeTRAtOffset(
  highSeries: Series<QSValue>,
  lowSeries: Series<QSValue>,
  closeSeries: Series<QSValue>,
  offset: number
): QSValue {
  const h = highSeries.get(offset);
  const l = lowSeries.get(offset);
  if (!h || !l || isNull(h) || isNull(l)) return qsNumber(NaN);
  const highVal = toNumber(h);
  const lowVal = toNumber(l);
  const hl = highVal - lowVal;
  const prevClose = closeSeries.get(offset + 1);
  if (!prevClose || isNull(prevClose)) return qsNumber(hl);
  const pc = toNumber(prevClose);
  return qsNumber(Math.max(hl, Math.abs(highVal - pc), Math.abs(lowVal - pc)));
}

/** Compute ATR (RMA of True Range) at a given historical offset.
 *  Seeded with the SMA of the first `len` TR values (Wilder convention). */
export function computeATRAtOffset(
  highSeries: Series<QSValue>,
  lowSeries: Series<QSValue>,
  closeSeries: Series<QSValue>,
  len: number,
  offset: number
): QSValue {
  const alpha = 1 / len;
  const lookback = Math.min(
    (highSeries.length || 500) - offset,
    Math.max(len * 8, 80)
  );
  let rma = 0;
  let trCount = 0;
  for (let i = lookback - 1; i >= 0; i--) {
    const tr = computeTRAtOffset(highSeries, lowSeries, closeSeries, offset + i);
    if (isNull(tr)) continue;
    const trVal = toNumber(tr);
    trCount++;
    if (trCount <= len) {
      // Seed phase: simple average of the first `len` TR values.
      rma += trVal / len;
    } else {
      rma = alpha * trVal + (1 - alpha) * rma;
    }
  }
  return trCount < len ? qsNumber(NaN) : qsNumber(rma);
}

/** Compute VWMA (Volume-Weighted Moving Average) at a given historical offset. */
export function computeVWMAAtOffset(
  sourceSeries: Series<QSValue>,
  volumeSeries: Series<QSValue>,
  len: number,
  offset: number
): QSValue {
  let sumPV = 0, sumV = 0, count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = sourceSeries.get(i);
    const vol = volumeSeries.get(i);
    if (!v || !vol || isNull(v) || isNull(vol)) continue;
    const price = toNumber(v);
    const volume = toNumber(vol);
    if (isNaN(price) || isNaN(volume)) continue;
    sumPV += price * volume;
    sumV += volume;
    count++;
  }
  return count < len || sumV === 0 ? qsNumber(NaN) : qsNumber(sumPV / sumV);
}

/** Compute VWAP (cumulative from bar 0) at a given historical offset. */
function computeVWAPAtOffset(
  sourceSeries: Series<QSValue>,
  volumeSeries: Series<QSValue>,
  offset: number
): QSValue {
  let sumPV = 0, sumV = 0;
  const maxBar = (sourceSeries.length || 500) - 1;
  for (let i = maxBar; i >= offset; i--) {
    const v = sourceSeries.get(i);
    const vol = volumeSeries.get(i);
    if (!v || !vol || isNull(v) || isNull(vol)) continue;
    sumPV += toNumber(v) * toNumber(vol);
    sumV += toNumber(vol);
  }
  return sumV > 0 ? qsNumber(sumPV / sumV) : qsNumber(NaN);
}

/** Compute Parabolic SAR at a given historical offset. */
function computeSARAtOffset(
  highSeries: Series<QSValue>,
  lowSeries: Series<QSValue>,
  start: number,
  increment: number,
  maxAF: number,
  offset: number
): QSValue {
  const lookback = Math.min((highSeries.length || 500) - offset, 500);
  if (lookback < 2) return qsNumber(NaN);

  // Collect bars from furthest to nearest
  const bars: { high: number; low: number }[] = [];
  for (let i = lookback - 1; i >= 0; i--) {
    const h = highSeries.get(offset + i);
    const l = lowSeries.get(offset + i);
    if (!h || !l || isNull(h) || isNull(l)) continue;
    bars.push({ high: toNumber(h), low: toNumber(l) });
  }
  if (bars.length < 2) return qsNumber(NaN);

  // Initialize: long if second bar's high >= first bar's high
  let isLong = bars[1].high >= bars[0].high;
  let sar = isLong ? bars[0].low : bars[0].high;
  let ep = isLong ? bars[0].high : bars[0].low;
  let af = start;

  // Walk forward through bars
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    const newSar = sar + af * (ep - sar);

    if (isLong) {
      if (bar.low < newSar) {
        // Flip to short
        isLong = false;
        sar = ep;
        ep = bar.low;
        af = start;
      } else {
        sar = newSar;
        if (bar.high > ep) {
          ep = bar.high;
          af = Math.min(af + increment, maxAF);
        }
      }
    } else {
      if (bar.high > newSar) {
        // Flip to long
        isLong = true;
        sar = ep;
        ep = bar.high;
        af = start;
      } else {
        sar = newSar;
        if (bar.low < ep) {
          ep = bar.low;
          af = Math.min(af + increment, maxAF);
        }
      }
    }
  }

  return qsNumber(sar);
}

/** Compute Supertrend at a given historical offset. Returns [value, direction]. */
export function computeSupertrendAtOffset(
  highSeries: Series<QSValue>,
  lowSeries: Series<QSValue>,
  closeSeries: Series<QSValue>,
  factor: number,
  length: number,
  offset: number
): [number, number] {
  const maxBars = Math.min((highSeries.length || 500) - offset, length * 4 + 1);
  if (maxBars < 2) return [NaN, 1];

  // Step 1: Compute TR values from furthest to nearest
  const trArr: number[] = [];
  for (let i = maxBars - 1; i >= 0; i--) {
    const h = highSeries.get(offset + i);
    const l = lowSeries.get(offset + i);
    const pc = closeSeries.get(offset + i + 1);
    if (!h || !l || isNull(h) || isNull(l)) { trArr.push(NaN); continue; }
    const hv = toNumber(h);
    const lv = toNumber(l);
    if (!pc || isNull(pc)) {
      trArr.push(hv - lv);
    } else {
      const pcv = toNumber(pc);
      trArr.push(Math.max(hv - lv, Math.abs(hv - pcv), Math.abs(lv - pcv)));
    }
  }

  // Step 2: RMA over TR values for ATR at each offset (progressive-average seed)
  const alpha = 1 / length;
  const atrValues: number[] = [];
  let rma = NaN;
  let trSeen = 0;
  let trSum = 0;
  for (let i = 0; i < trArr.length; i++) {
    if (isNaN(trArr[i])) continue;
    trSeen++;
    if (trSeen <= length) {
      trSum += trArr[i];
      rma = trSum / trSeen;
    } else {
      rma = alpha * trArr[i] + (1 - alpha) * rma;
    }
    atrValues.push(rma);
  }
  if (atrValues.length < 2) return [NaN, 1];

  // Step 3: Walk bars from historical to current, ratcheting bands
  let prevUpperBand = Infinity;
  let prevLowerBand = 0;
  let prevInUptrend = true;
  let prevSupertrend = 0;

  for (let i = atrValues.length - 1; i >= 0; i--) {
    const barIdx = i;
    const hVal = highSeries.get(offset + barIdx);
    const lVal = lowSeries.get(offset + barIdx);
    const cVal = closeSeries.get(offset + barIdx);
    if (!hVal || !lVal || !cVal || isNull(hVal) || isNull(lVal) || isNull(cVal)) continue;
    const h = toNumber(hVal);
    const l = toNumber(lVal);
    const c = toNumber(cVal);
    const atr = atrValues[atrValues.length - 1 - i] ?? NaN;
    if (isNaN(h) || isNaN(l) || isNaN(c) || isNaN(atr)) continue;

    const hl2 = (h + l) / 2;
    let upperBand = hl2 + factor * atr;
    let lowerBand = hl2 - factor * atr;

    // Ratchet: upper can only decrease, lower can only increase
    if (upperBand < prevUpperBand || c > prevUpperBand) {
      // keep it
    } else {
      upperBand = prevUpperBand;
    }
    if (lowerBand > prevLowerBand || c < prevLowerBand) {
      // keep it
    } else {
      lowerBand = prevLowerBand;
    }

    let supertrend: number;
    let inUptrend: boolean;

    if (prevInUptrend) {
      if (c < prevLowerBand) {
        inUptrend = false;
        supertrend = upperBand;
      } else {
        inUptrend = true;
        supertrend = lowerBand;
      }
    } else {
      if (c > prevUpperBand) {
        inUptrend = true;
        supertrend = lowerBand;
      } else {
        inUptrend = false;
        supertrend = upperBand;
      }
    }

    prevUpperBand = upperBand;
    prevLowerBand = lowerBand;
    prevInUptrend = inUptrend;
    prevSupertrend = supertrend;
  }

  const direction = prevInUptrend ? -1 : 1;
  return [prevSupertrend, direction];
}

export function getTaBuiltins(): BuiltinDef[] {
  return [
    // ── Moving Averages ─────────────────────────────────────────────────────

    fn('sma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeSMA(series, len, offset);
      return classBasedIndicator(ctx, 'sma', series, {
        extraKey: `${len}`,
        create: () => new SMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('ema', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => {
        const e = computeEMAAtOffset(series, len, offset);
        return qsNumber(e);
      };
      return classBasedIndicator(ctx, 'ema', series, {
        extraKey: `${len}`,
        create: () => new EMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('rma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeRMAFromSeries(series, len, offset);
      return classBasedIndicator(ctx, 'rma', series, {
        extraKey: `${len}`,
        create: () => new RMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('wma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeWMAFromSeries(series, len, offset);
      return classBasedIndicator(ctx, 'wma', series, {
        extraKey: `${len}`,
        create: () => new WMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('swma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeSWMAAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'swma', series, {
        extraKey: `${len}`,
        create: () => new SWMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('hma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeHMAAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'hma', series, {
        extraKey: `${len}`,
        create: () => new HMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('alma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const almaOffset = args[2] ? toNumber(args[2]) : 0.85;
      const sigma = args[3] ? toNumber(args[3]) : 6;
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeALMAAtOffset(series, len, almaOffset, sigma, offset);
      return classBasedIndicator(ctx, 'alma', series, {
        extraKey: `${len}:${almaOffset}:${sigma}`,
        create: () => new ALMA(len, almaOffset, sigma),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length', 'offset', 'sigma']),

    fn('linreg', (args, ctx) => {
      const src = args[0];
      const len = Math.max(2, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeLinRegAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'linreg', series, {
        extraKey: `${len}`,
        create: () => new LinReg(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length', 'offset']),

    // ── Oscillators ─────────────────────────────────────────────────────────

    fn('rsi', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return qsNumber(NaN);
      if (len < 1) return qsNumber(NaN);
      const fallback = (offset: number) => computeRSIAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'rsi', series, {
        extraKey: `${len}`,
        create: () => new RSI(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('macd', (args, ctx) => {
      const src = args[0];
      const fastLen = Math.max(1, Math.round(num(args[1])));
      const slowLen = Math.max(1, Math.round(num(args[2])));
      const signalLen = Math.max(1, Math.round(num(args[3])));
      const series = getSeries(src);
      if (!series) return { kind: 'array' as const, values: [qsNumber(NaN), qsNumber(NaN), qsNumber(NaN)] };
      const fallback = (o: number) => computeMACDAtOffset(series, fastLen, slowLen, signalLen, o);

      // Multi-output: use class-based approach with manual array construction.
      if (!_runtimeCtx) {
        const [m, s, h] = fallback(0);
        return {
          kind: 'array' as const,
          values: [
            withLazySeries(qsNumber(m), (offset) => {
              const [mv] = fallback(offset);
              return qsNumber(mv);
            }),
            withLazySeries(qsNumber(s), (offset) => {
              const [, sv] = fallback(offset);
              return qsNumber(sv);
            }),
            withLazySeries(qsNumber(h), (offset) => {
              const [, , hv] = fallback(offset);
              return qsNumber(hv);
            }),
          ],
        };
      }

      const barIdx = ctx.frameIndex;
      if (barIdx < 0) {
        const [m, s, h] = fallback(0);
        return {
          kind: 'array' as const,
          values: [
            qsNumber(m),
            qsNumber(s),
            qsNumber(h),
          ],
        };
      }

      const key = `macd:${fastLen}:${slowLen}:${signalLen}:${seriesId(series)}`;
      let state = _runtimeCtx.getIndicatorState(key);

      if (!state) {
        state = createState(barIdx, DEFAULT_HISTORY_DEPTH, 'macd');
        const instance = new MACD(fastLen, slowLen, signalLen);
        (state as any).instance = instance;
        let lastResult: { macd: number; signal: number; histogram: number } | null = null;
        // Replay seed: feed all loaded bars oldest -> current (see replaySeed).
        for (let i = barIdx; i >= 0; i--) {
          const v = series.get(i);
          if (!v || isNull(v)) continue;
          const result = instance.update(toNumber(v));
          if (!isNaN(result.macd)) lastResult = result;
        }
        const macdVal = lastResult && !isNaN(lastResult.macd) ? lastResult.macd : null;
        const sigVal = lastResult && !isNaN(lastResult.signal) ? lastResult.signal : null;
        const histVal = lastResult && !isNaN(lastResult.histogram) ? lastResult.histogram : null;
        pushHistoryMulti(state, [macdVal, sigVal, histVal]);
        (state as any).lastSignal = sigVal;
        (state as any).lastHistogram = histVal;
        _runtimeCtx.setIndicatorState(key, state);
        const macdQS = macdVal !== null ? qsNumber(macdVal) : qsNumber(NaN);
        const signalQS = (state as any).lastSignal !== null ? qsNumber((state as any).lastSignal) : qsNumber(NaN);
        const histQS = (state as any).lastHistogram !== null ? qsNumber((state as any).lastHistogram) : qsNumber(NaN);
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(macdQS, state, (o) => { const [m] = fallback(o); return qsNumber(m); }),
            withLazySeriesFromState(signalQS, state, (o) => { const [, s] = fallback(o); return qsNumber(s); }, 1),
            withLazySeriesFromState(histQS, state, (o) => { const [, , h] = fallback(o); return qsNumber(h); }, 2),
          ],
        };
      }

      if (state.lastBarIndex === barIdx) {
        const macdVal = readHistory(state, 0);
        const signalVal = (state as any).lastSignal as number | null;
        const histVal = (state as any).lastHistogram as number | null;
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(historyToQS(macdVal), state, (o) => { const [m] = fallback(o); return qsNumber(m); }),
            withLazySeriesFromState(signalVal !== null ? qsNumber(signalVal) : qsNumber(NaN), state, (o) => { const [, s] = fallback(o); return qsNumber(s); }, 1),
            withLazySeriesFromState(histVal !== null ? qsNumber(histVal) : qsNumber(NaN), state, (o) => { const [, , h] = fallback(o); return qsNumber(h); }, 2),
          ],
        };
      }

      const steps = barIdx - (state.lastBarIndex as number);
      const instance = (state as any).instance as MACD;
      for (let s = 0; s < steps; s++) {
        (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
        const intermediateBarIdx = (state as any).lastBarIndex;
        const offsetFromCurrent = barIdx - intermediateBarIdx;
        const v = series.get(offsetFromCurrent);
        if (!v || isNull(v)) { pushHistoryMulti(state, [null, null, null]); continue; }
        const result = instance.update(toNumber(v));
        const macdVal = !isNaN(result.macd) ? result.macd : null;
        const sigVal = !isNaN(result.signal) ? result.signal : null;
        const histVal = !isNaN(result.histogram) ? result.histogram : null;
        pushHistoryMulti(state, [macdVal, sigVal, histVal]);
        (state as any).lastSignal = sigVal;
        (state as any).lastHistogram = histVal;
      }

      const macdVal = readHistory(state, 0);
      const signalVal = (state as any).lastSignal as number | null;
      const histVal = (state as any).lastHistogram as number | null;
      return {
        kind: 'array' as const,
        values: [
          withLazySeriesFromState(historyToQS(macdVal), state, (o) => { const [m] = fallback(o); return qsNumber(m); }),
          withLazySeriesFromState(signalVal !== null ? qsNumber(signalVal) : qsNumber(NaN), state, (o) => { const [, s] = fallback(o); return qsNumber(s); }, 1),
          withLazySeriesFromState(histVal !== null ? qsNumber(histVal) : qsNumber(NaN), state, (o) => { const [, , h] = fallback(o); return qsNumber(h); }, 2),
        ],
      };
    }, ['source', 'fastLength', 'slowLength', 'signalLength']),

    fn('stoch', (args, ctx) => {
      const src = args[0];
      const high = args[1];
      const low = args[2];
      const len = Math.max(1, Math.round(num(args[3])));
      const srcSeries = getSeries(src);
      const highSeries = getSeries(high);
      const lowSeries = getSeries(low);
      if (!srcSeries) return qsNumber(NaN);
      const hS = highSeries ?? srcSeries;
      const lS = lowSeries ?? srcSeries;
      const fallback = (offset: number) => computeStochAtOffset(srcSeries, hS, lS, len, offset);
      return classBasedIndicator(ctx, 'stoch', srcSeries, {
        extraKey: `${len}:${seriesId(hS)}:${seriesId(lS)}`,
        create: () => new Stoch(len),
        seed: (inst, _s, barIdx) => replaySeedHLC(inst, hS, lS, srcSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const h = hS.get(offsetFromCurrent), l = lS.get(offsetFromCurrent), c = srcSeries.get(offsetFromCurrent);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) return NaN;
          const result = inst.update(toNumber(h), toNumber(l), toNumber(c));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'high', 'low', 'length']),

    fn('roc', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeROCAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'roc', series, {
        extraKey: `${len}`,
        create: () => new ROC(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('mom', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeMomAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'mom', series, {
        extraKey: `${len}`,
        create: () => new MOM(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    // ── Volatility ──────────────────────────────────────────────────────────

    fn('stdev', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeStdevAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'stdev', series, {
        extraKey: `${len}`,
        create: () => new STDEV(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('variance', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeVarianceAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'variance', series, {
        extraKey: `${len}`,
        create: () => new Variance(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('dev', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeDevAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'dev', series, {
        extraKey: `${len}`,
        create: () => new DEV(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('bbands', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const mult = args[2] ? toNumber(args[2]) : 2;
      const series = getSeries(src);
      if (!series) return { kind: 'array' as const, values: [qsNumber(NaN), qsNumber(NaN), qsNumber(NaN)] };
      const fallback = (o: number) => computeBBandsAtOffset(series, len, mult, o);

      if (!_runtimeCtx) {
        const [l, m, u] = fallback(0);
        return {
          kind: 'array' as const,
          values: [
            isNaN(l) ? qsNull() : withLazySeries(qsNumber(l), (offset) => { const [lv] = fallback(offset); return isNaN(lv) ? qsNull() : qsNumber(lv); }),
            isNaN(m) ? qsNull() : withLazySeries(qsNumber(m), (offset) => { const [, mv] = fallback(offset); return isNaN(mv) ? qsNull() : qsNumber(mv); }),
            isNaN(u) ? qsNull() : withLazySeries(qsNumber(u), (offset) => { const [,, uv] = fallback(offset); return isNaN(uv) ? qsNull() : qsNumber(uv); }),
          ],
        };
      }

      const barIdx = ctx.frameIndex;
      if (barIdx < 0) {
        const [l, m, u] = fallback(0);
        return { kind: 'array' as const, values: [isNaN(l) ? qsNull() : qsNumber(l), isNaN(m) ? qsNull() : qsNumber(m), isNaN(u) ? qsNull() : qsNumber(u)] };
      }

      const key = `bbands:${len}:${mult}:${seriesId(series)}`;
      let state = _runtimeCtx.getIndicatorState(key);

      if (!state) {
        state = createState(barIdx, DEFAULT_HISTORY_DEPTH, 'bbands');
        const instance = new BBands(len, mult);
        (state as any).instance = instance;
        let lastResult: [number, number, number] | null = null;
        // Replay seed: feed all loaded bars oldest -> current (see replaySeed).
        for (let i = barIdx; i >= 0; i--) {
          const v = series.get(i);
          if (!v || isNull(v)) continue;
          const result = instance.update(toNumber(v));
          if (!isNaN(result[0])) lastResult = result;
        }
        const lowerVal = lastResult && !isNaN(lastResult[0]) ? lastResult[0] : null;
        const middleVal = lastResult && !isNaN(lastResult[1]) ? lastResult[1] : null;
        const upperVal = lastResult && !isNaN(lastResult[2]) ? lastResult[2] : null;
        pushHistoryMulti(state, [middleVal, lowerVal, upperVal]);
        (state as any).lastLower = lowerVal;
        (state as any).lastUpper = upperVal;
        _runtimeCtx.setIndicatorState(key, state);
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(lowerVal !== null ? qsNumber(lowerVal) : qsNumber(NaN), state, (o) => { const [l] = fallback(o); return qsNumber(l); }, 1),
            withLazySeriesFromState(middleVal !== null ? qsNumber(middleVal) : qsNumber(NaN), state, (o) => { const [, m] = fallback(o); return qsNumber(m); }),
            withLazySeriesFromState(upperVal !== null ? qsNumber(upperVal) : qsNumber(NaN), state, (o) => { const [,, u] = fallback(o); return qsNumber(u); }, 2),
          ],
        };
      }

      if (state.lastBarIndex === barIdx) {
        const middleVal = readHistory(state, 0);
        const lowerVal = (state as any).lastLower as number | null;
        const upperVal = (state as any).lastUpper as number | null;
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(lowerVal !== null ? qsNumber(lowerVal) : qsNumber(NaN), state, (o) => { const [l] = fallback(o); return qsNumber(l); }, 1),
            withLazySeriesFromState(historyToQS(middleVal), state, (o) => { const [, m] = fallback(o); return qsNumber(m); }),
            withLazySeriesFromState(upperVal !== null ? qsNumber(upperVal) : qsNumber(NaN), state, (o) => { const [,, u] = fallback(o); return qsNumber(u); }, 2),
          ],
        };
      }

      const steps = barIdx - (state.lastBarIndex as number);
      const instance = (state as any).instance as BBands;
      for (let s = 0; s < steps; s++) {
        (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
        const intermediateBarIdx = (state as any).lastBarIndex;
        const offsetFromCurrent = barIdx - intermediateBarIdx;
        const v = series.get(offsetFromCurrent);
        if (!v || isNull(v)) { pushHistoryMulti(state, [null, null, null]); continue; }
        const result = instance.update(toNumber(v));
        const middleVal = !isNaN(result[1]) ? result[1] : null;
        const lowerVal = !isNaN(result[0]) ? result[0] : null;
        const upperVal = !isNaN(result[2]) ? result[2] : null;
        pushHistoryMulti(state, [middleVal, lowerVal, upperVal]);
        (state as any).lastLower = lowerVal;
        (state as any).lastUpper = upperVal;
      }

      const middleVal = readHistory(state, 0);
      const lowerVal = (state as any).lastLower as number | null;
      const upperVal = (state as any).lastUpper as number | null;
      return {
        kind: 'array' as const,
        values: [
          withLazySeriesFromState(lowerVal !== null ? qsNumber(lowerVal) : qsNull(), state, (o) => { const [l] = fallback(o); return isNaN(l) ? qsNull() : qsNumber(l); }, 1),
          withLazySeriesFromState(historyToQS(middleVal), state, (o) => { const [, m] = fallback(o); return isNaN(m) ? qsNull() : qsNumber(m); }),
          withLazySeriesFromState(upperVal !== null ? qsNumber(upperVal) : qsNull(), state, (o) => { const [,, u] = fallback(o); return isNaN(u) ? qsNull() : qsNumber(u); }, 2),
        ],
      };
    }, ['source', 'length', 'mult']),

    fn('kc', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      const len = Math.max(1, Math.round(num(args[3])));
      const mult = args[4] ? toNumber(args[4]) : 2;
      if (!highSeries || !lowSeries || !closeSeries) {
        return { kind: 'array' as const, values: [qsNull(), qsNull(), qsNull()] };
      }
      const compute = (o: number): [number, number, number] => {
        const m = toNumber(computeEMAFromSeries(closeSeries, len, o));
        const a = toNumber(computeATRAtOffset(highSeries, lowSeries, closeSeries, len, o));
        if (isNaN(m) || isNaN(a)) return [NaN, NaN, NaN];
        return [m - mult * a, m, m + mult * a];
      };
      const fallback = (o: number) => { const [l] = compute(o); return isNaN(l) ? qsNull() : qsNumber(l); };

      if (!_runtimeCtx) {
        const [l, m, u] = compute(0);
        return {
          kind: 'array' as const,
          values: [
            isNaN(l) ? qsNull() : withLazySeries(qsNumber(l), (offset) => { const [lv] = compute(offset); return isNaN(lv) ? qsNull() : qsNumber(lv); }),
            isNaN(m) ? qsNull() : withLazySeries(qsNumber(m), (offset) => { const [, mv] = compute(offset); return isNaN(mv) ? qsNull() : qsNumber(mv); }),
            isNaN(u) ? qsNull() : withLazySeries(qsNumber(u), (offset) => { const [,, uv] = compute(offset); return isNaN(uv) ? qsNull() : qsNumber(uv); }),
          ],
        };
      }

      const barIdx = ctx.frameIndex;
      if (barIdx < 0) {
        const [l, m, u] = compute(0);
        return { kind: 'array' as const, values: [isNaN(l) ? qsNull() : qsNumber(l), isNaN(m) ? qsNull() : qsNumber(m), isNaN(u) ? qsNull() : qsNumber(u)] };
      }

      const key = `kc:${len}:${mult}:${seriesId(highSeries)}:${seriesId(lowSeries)}:${seriesId(closeSeries)}`;
      let state = _runtimeCtx.getIndicatorState(key);

      if (!state) {
        state = createState(barIdx, DEFAULT_HISTORY_DEPTH, 'kc');
        const instance = new KC(len, mult);
        (state as any).instance = instance;
        let lastResult: [number, number, number] | null = null;
        // Replay seed: feed all loaded bars oldest -> current (see replaySeed).
        for (let i = barIdx; i >= 0; i--) {
          const h = highSeries.get(i), l = lowSeries.get(i), c = closeSeries.get(i);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) continue;
          const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
          if (!isNaN(result[0])) lastResult = result;
        }
        const lowerVal = lastResult && !isNaN(lastResult[0]) ? lastResult[0] : null;
        const middleVal = lastResult && !isNaN(lastResult[1]) ? lastResult[1] : null;
        const upperVal = lastResult && !isNaN(lastResult[2]) ? lastResult[2] : null;
        pushHistoryMulti(state, [middleVal, lowerVal, upperVal]);
        (state as any).lastLower = lowerVal;
        (state as any).lastUpper = upperVal;
        _runtimeCtx.setIndicatorState(key, state);
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(lowerVal !== null ? qsNumber(lowerVal) : qsNumber(NaN), state, (o) => { const [l] = compute(o); return qsNumber(l); }, 1),
            withLazySeriesFromState(middleVal !== null ? qsNumber(middleVal) : qsNumber(NaN), state, (o) => { const [, m] = compute(o); return qsNumber(m); }),
            withLazySeriesFromState(upperVal !== null ? qsNumber(upperVal) : qsNumber(NaN), state, (o) => { const [,, u] = compute(o); return qsNumber(u); }, 2),
          ],
        };
      }

      if (state.lastBarIndex === barIdx) {
        const middleVal = readHistory(state, 0);
        const lowerVal = (state as any).lastLower as number | null;
        const upperVal = (state as any).lastUpper as number | null;
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(lowerVal !== null ? qsNumber(lowerVal) : qsNumber(NaN), state, (o) => { const [l] = compute(o); return qsNumber(l); }, 1),
            withLazySeriesFromState(historyToQS(middleVal), state, (o) => { const [, m] = compute(o); return qsNumber(m); }),
            withLazySeriesFromState(upperVal !== null ? qsNumber(upperVal) : qsNumber(NaN), state, (o) => { const [,, u] = compute(o); return qsNumber(u); }, 2),
          ],
        };
      }

      const steps = barIdx - (state.lastBarIndex as number);
      const instance = (state as any).instance as KC;
      for (let s = 0; s < steps; s++) {
        (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
        const intermediateBarIdx = (state as any).lastBarIndex;
        const offsetFromCurrent = barIdx - intermediateBarIdx;
        const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent);
        if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) { pushHistoryMulti(state, [null, null, null]); continue; }
        const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
        const lowerVal = !isNaN(result[0]) ? result[0] : null;
        const upperVal = !isNaN(result[2]) ? result[2] : null;
        pushHistoryMulti(state, [!isNaN(result[1]) ? result[1] : null, lowerVal, upperVal]);
        (state as any).lastLower = lowerVal;
        (state as any).lastUpper = upperVal;
      }

      const middleVal = readHistory(state, 0);
      const lowerVal = (state as any).lastLower as number | null;
      const upperVal = (state as any).lastUpper as number | null;
      return {
        kind: 'array' as const,
        values: [
          withLazySeriesFromState(lowerVal !== null ? qsNumber(lowerVal) : qsNull(), state, (o) => { const [l] = compute(o); return isNaN(l) ? qsNull() : qsNumber(l); }, 1),
          withLazySeriesFromState(historyToQS(middleVal), state, (o) => { const [, m] = compute(o); return isNaN(m) ? qsNull() : qsNumber(m); }),
          withLazySeriesFromState(upperVal !== null ? qsNumber(upperVal) : qsNull(), state, (o) => { const [,, u] = compute(o); return isNaN(u) ? qsNull() : qsNumber(u); }, 2),
        ],
      };
    }, ['high', 'low', 'close', 'length', 'mult']),

    // ── True Range & ATR ──────────────────────────────────────────────────────

    fn('tr', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      if (!highSeries || !lowSeries || !closeSeries) return qsNumber(NaN);
      const fallback = (offset: number) => computeTRAtOffset(highSeries, lowSeries, closeSeries, offset);
      return statefulIndicator(ctx, 'tr', highSeries, {
        extraKey: `${seriesId(lowSeries)}:${seriesId(closeSeries)}`,
        seed: () => { const v = computeTRAtOffset(highSeries, lowSeries, closeSeries, 0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = computeTRAtOffset(highSeries, lowSeries, closeSeries, 0); return isNull(v) ? null : toNumber(v); },
      }, fallback);
    }, ['high', 'low', 'close']),

    fn('atr', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      const len = Math.max(1, Math.round(num(args[3])));
      if (!highSeries || !lowSeries || !closeSeries) return qsNumber(NaN);
      const fallback = (offset: number) =>
        computeATRAtOffset(highSeries, lowSeries, closeSeries, len, offset);
      const primarySeries = highSeries;
      return classBasedIndicator(ctx, 'atr', primarySeries, {
        extraKey: `${len}:${seriesId(lowSeries)}:${seriesId(closeSeries)}`,
        create: () => new ATR(len),
        seed: (inst, _s, barIdx) => replaySeedHLC(inst, highSeries, lowSeries, closeSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) return NaN;
          const result = inst.update(toNumber(h), toNumber(l), toNumber(c));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['high', 'low', 'close', 'length']),

    // ── Volume-Weighted ───────────────────────────────────────────────────────

    fn('vwma', (args, ctx) => {
      const sourceSeries = getSeries(args[0]);
      const rawLen = num(args[1]);
      if (isNaN(rawLen)) return qsNumber(NaN);
      const len = Math.max(1, Math.round(rawLen));
      const volumeSeries = getSeries(args[2]);
      if (!sourceSeries || !volumeSeries) return qsNumber(NaN);
      const fallback = (offset: number) => computeVWMAAtOffset(sourceSeries, volumeSeries, len, offset);
      return classBasedIndicator(ctx, 'vwma', sourceSeries, {
        extraKey: `${len}:${seriesId(volumeSeries)}`,
        create: () => new VWMA(len),
        seed: (inst, _s, barIdx) => replaySeedHL(inst, sourceSeries, volumeSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const p = sourceSeries.get(offsetFromCurrent), v = volumeSeries.get(offsetFromCurrent);
          if (!p || !v || isNull(p) || isNull(v)) return NaN;
          const result = inst.update(toNumber(p), toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length', 'volume']),

    fn('vwap', (args, ctx) => {
      const sourceSeries = getSeries(args[0]);
      const volumeSeries = getSeries(args[1]);
      if (!sourceSeries || !volumeSeries) return qsNumber(NaN);
      const fallback = (offset: number) => computeVWAPAtOffset(sourceSeries, volumeSeries, offset);
      return statefulIndicator(ctx, 'vwap', sourceSeries, {
        extraKey: seriesId(volumeSeries),
        seed: (state) => {
          const v = fallback(0);
          if (isNull(v)) return null;
          // Store cumulative sums for incremental stepping.
          let sumPV = 0, sumV = 0;
          const maxBar = (sourceSeries.length || 500) - 1;
          for (let i = maxBar; i >= 0; i--) {
            const sv = sourceSeries.get(i);
            const vol = volumeSeries.get(i);
            if (!sv || !vol || isNull(sv) || isNull(vol)) continue;
            sumPV += toNumber(sv) * toNumber(vol);
            sumV += toNumber(vol);
          }
          (state as any)._sumPV = sumPV;
          (state as any)._sumV = sumV;
          return toNumber(v);
        },
        step: (state) => {
          const sv = sourceSeries.get(0);
          const vol = volumeSeries.get(0);
          if (!sv || !vol || isNull(sv) || isNull(vol)) {
            const sumV = state._sumV as number;
            return sumV > 0 ? (state._sumPV as number) / sumV : null;
          }
          (state as any)._sumPV = ((state._sumPV as number) || 0) + toNumber(sv) * toNumber(vol);
          (state as any)._sumV = ((state._sumV as number) || 0) + toNumber(vol);
          return (state._sumV as number) > 0 ? (state._sumPV as number) / (state._sumV as number) : null;
        },
      }, fallback);
    }, ['source', 'volume']),

    // ── Parabolic SAR ─────────────────────────────────────────────────────────

    fn('sar', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const start = args[2] ? toNumber(args[2]) : 0.02;
      const increment = args[3] ? toNumber(args[3]) : 0.02;
      const maxAF = args[4] ? toNumber(args[4]) : 0.2;
      if (!highSeries || !lowSeries) return qsNumber(NaN);
      const fallback = (offset: number) => computeSARAtOffset(highSeries, lowSeries, start, increment, maxAF, offset);
      return classBasedIndicator(ctx, 'sar', highSeries, {
        extraKey: `${start}:${increment}:${maxAF}:${seriesId(lowSeries)}`,
        create: () => new SAR(start, increment, maxAF),
        seed: (inst, _s, barIdx) => replaySeedHL(inst, highSeries, lowSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent);
          if (!h || !l || isNull(h) || isNull(l)) return NaN;
          const result = inst.update(toNumber(h), toNumber(l));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['high', 'low', 'start', 'increment', 'max']),

    // ── Supertrend ────────────────────────────────────────────────────────────

    fn('supertrend', (args, ctx) => {
      const factor = args[0] ? toNumber(args[0]) : 3;
      const length = Math.max(1, Math.round(args[1] ? toNumber(args[1]) : 10));
      const highSeries = getSeries(args[2]);
      const lowSeries = getSeries(args[3]);
      const closeSeries = getSeries(args[4]);
      if (!highSeries || !lowSeries || !closeSeries) {
        return { kind: 'array' as const, values: [qsNull(), qsNull()] };
      }
      const compute = (o: number) => computeSupertrendAtOffset(highSeries, lowSeries, closeSeries, factor, length, o);
      const fallbackVal = (o: number) => { const [v] = compute(o); return isNaN(v) ? qsNull() : qsNumber(v); };
      const fallbackDir = (o: number) => { const [, d] = compute(o); return qsNumber(d); };

      if (!_runtimeCtx) {
        const [v, d] = compute(0);
        return {
          kind: 'array' as const,
          values: [
            isNaN(v) ? qsNull() : withLazySeries(qsNumber(v), fallbackVal),
            withLazySeries(qsNumber(d), fallbackDir),
          ],
        };
      }

      const barIdx = ctx.frameIndex;
      if (barIdx < 0) {
        const [v, d] = compute(0);
        return { kind: 'array' as const, values: [isNaN(v) ? qsNull() : qsNumber(v), qsNumber(d)] };
      }

      const key = `supertrend:${factor}:${length}:${seriesId(highSeries)}:${seriesId(lowSeries)}:${seriesId(closeSeries)}`;
      let state = _runtimeCtx.getIndicatorState(key);

      if (!state) {
        state = createState(barIdx, DEFAULT_HISTORY_DEPTH, 'supertrend');
        const instance = new Supertrend(factor, length);
        (state as any).instance = instance;
        let lastResult: [number, number] | null = null;
        // Replay seed: feed all loaded bars oldest -> current (see replaySeed).
        for (let i = barIdx; i >= 0; i--) {
          const h = highSeries.get(i), l = lowSeries.get(i), c = closeSeries.get(i);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) continue;
          const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
          if (!isNaN(result[0])) lastResult = result;
        }
        const valResult = lastResult && !isNaN(lastResult[0]) ? lastResult[0] : null;
        const dirResult = lastResult ? lastResult[1] : 1;
        pushHistoryMulti(state, [valResult, dirResult]);
        (state as any).lastDir = dirResult;
        _runtimeCtx.setIndicatorState(key, state);
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(valResult !== null ? qsNumber(valResult) : qsNull(), state, fallbackVal),
            withLazySeriesFromState(qsNumber(dirResult), state, fallbackDir, 1),
          ],
        };
      }

      if (state.lastBarIndex === barIdx) {
        const valResult = readHistory(state, 0);
        const dirResult = (state as any).lastDir as number;
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(historyToQS(valResult), state, fallbackVal),
            withLazySeriesFromState(qsNumber(dirResult), state, fallbackDir, 1),
          ],
        };
      }

      const steps = barIdx - (state.lastBarIndex as number);
      const instance = (state as any).instance as Supertrend;
      for (let s = 0; s < steps; s++) {
        (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
        const intermediateBarIdx = (state as any).lastBarIndex;
        const offsetFromCurrent = barIdx - intermediateBarIdx;
        const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent);
        if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) { pushHistoryMulti(state, [null, null]); continue; }
        const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
        const valResult = !isNaN(result[0]) ? result[0] : null;
        pushHistoryMulti(state, [valResult, result[1]]);
        (state as any).lastDir = result[1];
      }

      const valResult = readHistory(state, 0);
      const dirResult = (state as any).lastDir as number;
      return {
        kind: 'array' as const,
        values: [
          withLazySeriesFromState(historyToQS(valResult), state, fallbackVal),
          withLazySeriesFromState(qsNumber(dirResult), state, fallbackDir, 1),
        ],
      };
    }, ['factor', 'length', 'high', 'low', 'close']),

    // ── Utility ─────────────────────────────────────────────────────────────

    fn('crossover', (args) => {
      const s1 = args[0], s2 = args[1];
      const series1 = getSeries(s1), series2 = getSeries(s2);

      if (series1 && series2) {
        const curr1 = series1.get(0), curr2 = series2.get(0);
        const prev1 = series1.get(1), prev2 = series2.get(1);
        if (!curr1 || !curr2 || !prev1 || !prev2) return qsBool(false);
        if (isNull(curr1) || isNull(curr2) || isNull(prev1) || isNull(prev2)) return qsBool(false);
        const c1 = toNumber(curr1), c2 = toNumber(curr2);
        const p1 = toNumber(prev1), p2 = toNumber(prev2);
        return qsBool(p1 <= p2 && c1 > c2);
      }

      if (series1 && !series2 && s2 && !isNull(s2)) {
        const level = toNumber(s2);
        if (isNaN(level)) return qsBool(false);
        const curr = series1.get(0), prev = series1.get(1);
        if (!curr || !prev || isNull(curr) || isNull(prev)) return qsBool(false);
        const c = toNumber(curr), p = toNumber(prev);
        return qsBool(p <= level && c > level);
      }
      if (!series1 && series2 && s1 && !isNull(s1)) {
        const level = toNumber(s1);
        if (isNaN(level)) return qsBool(false);
        const curr = series2.get(0), prev = series2.get(1);
        if (!curr || !prev || isNull(curr) || isNull(prev)) return qsBool(false);
        const c = toNumber(curr), p = toNumber(prev);
        return qsBool(level <= p && level > c);
      }

      return qsBool(false);
    }, ['source1', 'source2']),

    fn('crossunder', (args) => {
      const s1 = args[0], s2 = args[1];
      const series1 = getSeries(s1), series2 = getSeries(s2);

      if (series1 && series2) {
        const curr1 = series1.get(0), curr2 = series2.get(0);
        const prev1 = series1.get(1), prev2 = series2.get(1);
        if (!curr1 || !curr2 || !prev1 || !prev2) return qsBool(false);
        if (isNull(curr1) || isNull(curr2) || isNull(prev1) || isNull(prev2)) return qsBool(false);
        const c1 = toNumber(curr1), c2 = toNumber(curr2);
        const p1 = toNumber(prev1), p2 = toNumber(prev2);
        return qsBool(p1 >= p2 && c1 < c2);
      }

      if (series1 && !series2 && s2 && !isNull(s2)) {
        const level = toNumber(s2);
        if (isNaN(level)) return qsBool(false);
        const curr = series1.get(0), prev = series1.get(1);
        if (!curr || !prev || isNull(curr) || isNull(prev)) return qsBool(false);
        const c = toNumber(curr), p = toNumber(prev);
        return qsBool(p >= level && c < level);
      }
      if (!series1 && series2 && s1 && !isNull(s1)) {
        const level = toNumber(s1);
        if (isNaN(level)) return qsBool(false);
        const curr = series2.get(0), prev = series2.get(1);
        if (!curr || !prev || isNull(curr) || isNull(prev)) return qsBool(false);
        const c = toNumber(curr), p = toNumber(prev);
        return qsBool(level >= p && level < c);
      }

      return qsBool(false);
    }, ['source1', 'source2']),

    fn('highest', (args, ctx) => {
      const src = args[0];
      const len = args.length >= 2 ? Math.max(1, Math.round(num(args[1]))) : 1;
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeHighestAtOffset(series, len, offset);
      return statefulIndicator(ctx, 'highest', series, {
        extraKey: `${len}`,
        seed: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
      }, fallback);
    }, ['source', 'length']),

    fn('lowest', (args, ctx) => {
      const src = args[0];
      const len = args.length >= 2 ? Math.max(1, Math.round(num(args[1]))) : 1;
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeLowestAtOffset(series, len, offset);
      return statefulIndicator(ctx, 'lowest', series, {
        extraKey: `${len}`,
        seed: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
      }, fallback);
    }, ['source', 'length']),

    fn('highestbars', (args) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return qsNumber(NaN);
      let max = -Infinity, maxBar = -1;
      for (let i = 0; i < len; i++) {
        const v = series.get(i);
        if (v && !isNull(v) && toNumber(v) > max) { max = toNumber(v); maxBar = i; }
      }
      return maxBar >= 0 ? qsNumber(-maxBar) : qsNumber(NaN);
    }, ['source', 'length']),

    fn('lowestbars', (args) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return qsNumber(NaN);
      let min = Infinity, minBar = -1;
      for (let i = 0; i < len; i++) {
        const v = series.get(i);
        if (v && !isNull(v) && toNumber(v) < min) { min = toNumber(v); minBar = i; }
      }
      return minBar >= 0 ? qsNumber(-minBar) : qsNumber(NaN);
    }, ['source', 'length']),

    fn('change', (args, ctx) => {
      const src = args[0];
      const len = args.length >= 2 ? Math.max(1, Math.round(num(args[1]))) : 1;
      const series = getSeries(src);
      if (!series) return qsNumber(NaN);
      const fallback = (offset: number) => computeChangeAtOffset(series, len, offset);
      return statefulIndicator(ctx, 'change', series, {
        extraKey: `${len}`,
        seed: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
      }, fallback);
    }, ['source', 'length']),

    fn('falling', (args, ctx) => {
      const src = args[0];
      const len = args.length >= 2 ? Math.max(1, Math.round(num(args[1]))) : 1;
      const series = getSeries(src);
      if (!series) return qsBool(false);
      const curr = series.get(0), prev = series.get(len);
      if (!curr || !prev || isNull(curr) || isNull(prev)) return qsBool(false);
      const result = qsBool(toNumber(curr) < toNumber(prev));
      return withLazySeries(result, (offset) => {
        const c = series.get(offset), p = series.get(offset + len);
        if (!c || !p || isNull(c) || isNull(p)) return qsBool(false);
        return qsBool(toNumber(c) < toNumber(p));
      });
    }, ['source', 'length']),

    fn('rising', (args, ctx) => {
      const src = args[0];
      const len = args.length >= 2 ? Math.max(1, Math.round(num(args[1]))) : 1;
      const series = getSeries(src);
      if (!series) return qsBool(false);
      const curr = series.get(0), prev = series.get(len);
      if (!curr || !prev || isNull(curr) || isNull(prev)) return qsBool(false);
      const result = qsBool(toNumber(curr) > toNumber(prev));
      return withLazySeries(result, (offset) => {
        const c = series.get(offset), p = series.get(offset + len);
        if (!c || !p || isNull(c) || isNull(p)) return qsBool(false);
        return qsBool(toNumber(c) > toNumber(p));
      });
    }, ['source', 'length']),

    fn('barssince', (args, ctx) => {
      const cond = args[0];
      const series = getSeries(cond);
      if (series) {
        // Lazy series (e.g. `close > open`) report length Infinity and keep
        // emitting values past the start of data, so cap the scan at the bars
        // that actually exist (current bar included) — otherwise it never ends.
        const bound = Math.min(series.length, ctx.frameIndex + 1);
        for (let i = 0; i < bound; i++) {
          const v = series.get(i);
          if (v && truthy(v)) return qsNumber(i);
        }
        return qsNumber(NaN);
      }
      if (cond && truthy(cond)) return qsNumber(0);
      return qsNumber(NaN);
    }, ['condition']),

    fn('valuewhen', (args, ctx) => {
      const cond = args[0];
      const src = args[1];
      const occurrence = args[2] ? Math.max(1, Math.round(toNumber(args[2]))) : 1;
      const condSeries = getSeries(cond);
      const srcSeries = getSeries(src);
      if (!condSeries || !srcSeries) return qsNumber(NaN);
      // Same lazy-series hazard as barssince: bound the scan to real bars.
      const bound = Math.min(condSeries.length, srcSeries.length, ctx.frameIndex + 1);
      let count = 0;
      for (let i = 0; i < bound; i++) {
        const cv = condSeries.get(i);
        if (cv && truthy(cv)) {
          count++;
          if (count === occurrence) {
            const sv = srcSeries.get(i);
            return sv ?? qsNull();
          }
        }
      }
      return qsNumber(NaN);
    }, ['condition', 'source', 'occurrence']),

    fn('cum', (args, ctx) => {
      const src = args[0];
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      // Same lazy-series hazard as barssince: length is Infinity for expression
      // series, so start from the real bars instead (Infinity-- never terminates).
      const bound = Math.min(series.length, ctx.frameIndex + 1);
      let sum = 0;
      for (let i = bound - 1; i >= 0; i--) {
        const v = series.get(i);
        if (v && !isNull(v)) sum += toNumber(v);
      }
      return qsNumber(sum);
    }, ['source']),

    fn('nz', (args) => {
      const source = args[0];
      const replacement = args[1] ?? qsNumber(0);
      if (!source || isNull(source) || (source.kind === 'number' && isNaN(source.value))) return replacement;
      return source;
    }, ['source', 'replacement']),

    // ── Misc ────────────────────────────────────────────────────────────────

    fn('correlation', (args, ctx) => {
      const s1 = getSeries(args[0]), s2 = getSeries(args[1]);
      const len = Math.max(1, Math.round(num(args[2])));
      if (!s1 || !s2) return qsNumber(NaN);
      const compute = (offset: number): QSValue => {
        let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0, n = 0;
        for (let i = offset; i < offset + len; i++) {
          const v1 = s1.get(i), v2 = s2.get(i);
          if (v1 && v2 && !isNull(v1) && !isNull(v2)) {
            const x = toNumber(v1), y = toNumber(v2);
            sumX += x; sumY += y; sumXY += x * y; sumX2 += x * x; sumY2 += y * y; n++;
          }
        }
        if (n < 2) return qsNumber(NaN);
        const denom = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
        if (denom === 0) return qsNumber(NaN);
        return qsNumber((n * sumXY - sumX * sumY) / denom);
      };
      return statefulIndicator(ctx, 'correlation', s1, {
        extraKey: `${len}:${seriesId(s2)}`,
        seed: () => { const v = compute(0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = compute(0); return isNull(v) ? null : toNumber(v); },
      }, compute);
    }, ['source1', 'source2', 'length']),

    fn('median', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeMedianAtOffset(series, len, offset);
      return statefulIndicator(ctx, 'median', series, {
        extraKey: `${len}`,
        seed: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = fallback(0); return isNull(v) ? null : toNumber(v); },
      }, fallback);
    }, ['source', 'length']),

    fn('percentrank', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return qsNull();
      const compute = (offset: number): QSValue => {
        const curr = num(series.get(offset));
        if (isNaN(curr)) return qsNull();
        let below = 0, total = 0;
        for (let i = 1; i <= len; i++) {
          const v = series.get(offset + i);
          if (v && !isNull(v)) { total++; if (toNumber(v) < curr) below++; }
        }
        return total > 0 ? qsNumber(100 * below / total) : qsNull();
      };
      return statefulIndicator(ctx, 'percentrank', series, {
        extraKey: `${len}`,
        seed: () => { const v = compute(0); return isNull(v) ? null : toNumber(v); },
        step: () => { const v = compute(0); return isNull(v) ? null : toNumber(v); },
      }, compute);
    }, ['source', 'length']),

    fn('pivothigh', (args) => {
      const src = args[0];
      const leftBars = Math.max(1, Math.round(num(args[1])));
      const rightBars = Math.max(1, Math.round(num(args[2])));
      const series = getSeries(src);
      if (!series) return qsNull();
      const pivotVal = series.get(rightBars);
      if (!pivotVal || isNull(pivotVal)) return qsNull();
      const pv = toNumber(pivotVal);
      for (let i = 0; i < leftBars + rightBars + 1; i++) {
        if (i === rightBars) continue;
        const v = series.get(i);
        // Require the full window: a missing bar (warmup) is not "lower/higher",
        // it means the pivot can't be confirmed yet.
        if (!v || isNull(v)) return qsNull();
        if (toNumber(v) >= pv) return qsNull();
      }
      return qsNumber(pv);
    }, ['source', 'leftBars', 'rightBars']),

    fn('pivotlow', (args) => {
      const src = args[0];
      const leftBars = Math.max(1, Math.round(num(args[1])));
      const rightBars = Math.max(1, Math.round(num(args[2])));
      const series = getSeries(src);
      if (!series) return qsNull();
      const pivotVal = series.get(rightBars);
      if (!pivotVal || isNull(pivotVal)) return qsNull();
      const pv = toNumber(pivotVal);
      for (let i = 0; i < leftBars + rightBars + 1; i++) {
        if (i === rightBars) continue;
        const v = series.get(i);
        if (!v || isNull(v)) return qsNull();
        if (toNumber(v) <= pv) return qsNull();
      }
      return qsNumber(pv);
    }, ['source', 'leftBars', 'rightBars']),

    // ── DEMA / TEMA ──────────────────────────────────────────────────────────

    fn('dema', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeDEMAAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'dema', series, {
        extraKey: `${len}`,
        create: () => new DEMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('tema', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeTEMAAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'tema', series, {
        extraKey: `${len}`,
        create: () => new TEMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    // ── Williams %R / CMO ────────────────────────────────────────────────────

    fn('willr', (args, ctx) => {
      const src = args[0];
      const high = args[1];
      const low = args[2];
      const len = Math.max(1, Math.round(num(args[3])));
      const srcSeries = getSeries(src);
      const highSeries = getSeries(high);
      const lowSeries = getSeries(low);
      if (!srcSeries) return qsNull();
      const hS = highSeries ?? srcSeries;
      const lS = lowSeries ?? srcSeries;
      const fallback = (offset: number) => computeWillRAtOffset(srcSeries, hS, lS, len, offset);
      return classBasedIndicator(ctx, 'willr', srcSeries, {
        extraKey: `${len}:${seriesId(hS)}:${seriesId(lS)}`,
        create: () => new WillR(len),
        seed: (inst, _s, barIdx) => replaySeedHLC(inst, hS, lS, srcSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const h = hS.get(offsetFromCurrent), l = lS.get(offsetFromCurrent), c = srcSeries.get(offsetFromCurrent);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) return NaN;
          const result = inst.update(toNumber(h), toNumber(l), toNumber(c));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'high', 'low', 'length']),

    fn('cmo', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeCMOAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'cmo', series, {
        extraKey: `${len}`,
        create: () => new CMO(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    // ── On Balance Volume ────────────────────────────────────────────────────

    fn('obv', (args, ctx) => {
      const closeSeries = getSeries(args[0]);
      const volumeSeries = getSeries(args[1]);
      if (!closeSeries || !volumeSeries) return qsNull();
      const fallback = (offset: number) => computeOBVAtOffset(closeSeries, volumeSeries, offset);
      return statefulIndicator(ctx, 'obv', closeSeries, {
        extraKey: seriesId(volumeSeries),
        seed: (state) => {
          const v = fallback(0);
          if (isNull(v)) return null;
          (state as any)._obv = toNumber(v);
          return toNumber(v);
        },
        step: (state) => {
          const prevObv = state._obv as number | undefined;
          if (prevObv === undefined) {
            const v = fallback(0);
            if (isNull(v)) return null;
            (state as any)._obv = toNumber(v);
            return toNumber(v);
          }
          const curr = closeSeries.get(0);
          const prev = closeSeries.get(1);
          const vol = volumeSeries.get(0);
          if (!curr || !prev || isNull(curr) || isNull(prev) || !vol || isNull(vol)) return prevObv;
          const c = toNumber(curr), p = toNumber(prev);
          const v = toNumber(vol);
          const obv = c > p ? prevObv + v : c < p ? prevObv - v : prevObv;
          (state as any)._obv = obv;
          return obv;
        },
      }, fallback);
    }, ['close', 'volume']),

    // ── CCI / MFI / ADX / DMI / Fisher / EWMA ──────────────────────────────────

    fn('cci', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      const len = Math.max(1, Math.round(num(args[3])));
      if (!highSeries || !lowSeries || !closeSeries) return qsNull();
      const fallback = (offset: number) => computeCCIAtOffset(highSeries, lowSeries, closeSeries, len, offset);
      return classBasedIndicator(ctx, 'cci', highSeries, {
        extraKey: `${len}:${seriesId(lowSeries)}:${seriesId(closeSeries)}`,
        create: () => new CCI(len),
        seed: (inst, _s, barIdx) => replaySeedHLC(inst, highSeries, lowSeries, closeSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) return NaN;
          const result = inst.update(toNumber(h), toNumber(l), toNumber(c));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['high', 'low', 'close', 'length']),

    fn('mfi', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      const volumeSeries = getSeries(args[3]);
      const len = Math.max(1, Math.round(num(args[4])));
      if (!highSeries || !lowSeries || !closeSeries || !volumeSeries) return qsNull();
      const fallback = (offset: number) => computeMFIAtOffset(highSeries, lowSeries, closeSeries, volumeSeries, len, offset);
      return classBasedIndicator(ctx, 'mfi', highSeries, {
        extraKey: `${len}:${seriesId(lowSeries)}:${seriesId(closeSeries)}:${seriesId(volumeSeries)}`,
        create: () => new MFI(len),
        seed: (inst, _s, barIdx) => replaySeedHLCV(inst, highSeries, lowSeries, closeSeries, volumeSeries, barIdx),
        step: (inst, _s, offsetFromCurrent) => {
          const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent), v = volumeSeries.get(offsetFromCurrent);
          if (!h || !l || !c || !v || isNull(h) || isNull(l) || isNull(c) || isNull(v)) return NaN;
          const result = inst.update(toNumber(h), toNumber(l), toNumber(c), toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['high', 'low', 'close', 'volume', 'length']),

    fn('adx', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      const len = Math.max(1, Math.round(num(args[3])));
      if (!highSeries || !lowSeries || !closeSeries) return { kind: 'array' as const, values: [qsNull(), qsNull(), qsNull()] };
      const compute = (o: number) => computeADXAtOffset(highSeries, lowSeries, closeSeries, len, o);
      // Fallback: computeADXAtOffset returns a single QSValue (adx only). We need +DI/-DI too.
      // Use DMI fallback for the DI values.
      const computeDMI = (o: number) => computeDMIAtOffset(highSeries, lowSeries, closeSeries, len, o);
      const fallbackAdx = (o: number) => compute(o);
      const fallbackPlus = (o: number) => { const [p] = computeDMI(o); return isNaN(p) ? qsNull() : qsNumber(p); };
      const fallbackMinus = (o: number) => { const [, m] = computeDMI(o); return isNaN(m) ? qsNull() : qsNumber(m); };

      if (!_runtimeCtx) {
        const adxVal = compute(0);
        const [p, m] = computeDMI(0);
        return {
          kind: 'array' as const,
          values: [
            withLazySeries(adxVal, fallbackAdx),
            isNaN(p) ? qsNull() : withLazySeries(qsNumber(p), fallbackPlus),
            isNaN(m) ? qsNull() : withLazySeries(qsNumber(m), fallbackMinus),
          ],
        };
      }

      const barIdx = ctx.frameIndex;
      if (barIdx < 0) {
        const adxVal = compute(0);
        const [p, m] = computeDMI(0);
        return { kind: 'array' as const, values: [adxVal, isNaN(p) ? qsNull() : qsNumber(p), isNaN(m) ? qsNull() : qsNumber(m)] };
      }

      const key = `adx:${len}:${seriesId(highSeries)}:${seriesId(lowSeries)}:${seriesId(closeSeries)}`;
      let state = _runtimeCtx.getIndicatorState(key);

      if (!state) {
        state = createState(barIdx, DEFAULT_HISTORY_DEPTH, 'adx');
        const instance = new ADX(len);
        (state as any).instance = instance;
        let lastResult: [number, number, number] | null = null;
        // Replay seed: feed all loaded bars oldest -> current (see replaySeed).
        for (let i = barIdx; i >= 0; i--) {
          const h = highSeries.get(i), l = lowSeries.get(i), c = closeSeries.get(i);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) continue;
          const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
          if (!isNaN(result[0])) lastResult = result;
        }
        const adxVal = lastResult && !isNaN(lastResult[0]) ? lastResult[0] : null;
        const plusVal = lastResult && !isNaN(lastResult[1]) ? lastResult[1] : null;
        const minusVal = lastResult && !isNaN(lastResult[2]) ? lastResult[2] : null;
        pushHistoryMulti(state, [adxVal, plusVal, minusVal]);
        (state as any).lastPlus = plusVal;
        (state as any).lastMinus = minusVal;
        _runtimeCtx.setIndicatorState(key, state);
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(adxVal !== null ? qsNumber(adxVal) : qsNull(), state, fallbackAdx),
            withLazySeriesFromState(plusVal !== null ? qsNumber(plusVal) : qsNull(), state, fallbackPlus, 1),
            withLazySeriesFromState(minusVal !== null ? qsNumber(minusVal) : qsNull(), state, fallbackMinus, 2),
          ],
        };
      }

      if (state.lastBarIndex === barIdx) {
        const adxVal = readHistory(state, 0);
        const plusVal = (state as any).lastPlus as number | null;
        const minusVal = (state as any).lastMinus as number | null;
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(historyToQS(adxVal), state, fallbackAdx),
            withLazySeriesFromState(plusVal !== null ? qsNumber(plusVal) : qsNull(), state, fallbackPlus, 1),
            withLazySeriesFromState(minusVal !== null ? qsNumber(minusVal) : qsNull(), state, fallbackMinus, 2),
          ],
        };
      }

      const steps = barIdx - (state.lastBarIndex as number);
      const instance = (state as any).instance as ADX;
      for (let s = 0; s < steps; s++) {
        (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
        const intermediateBarIdx = (state as any).lastBarIndex;
        const offsetFromCurrent = barIdx - intermediateBarIdx;
        const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent);
        if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) { pushHistoryMulti(state, [null, null, null]); continue; }
        const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
        const adxVal = !isNaN(result[0]) ? result[0] : null;
        const plusVal = !isNaN(result[1]) ? result[1] : null;
        const minusVal = !isNaN(result[2]) ? result[2] : null;
        pushHistoryMulti(state, [adxVal, plusVal, minusVal]);
        (state as any).lastPlus = plusVal;
        (state as any).lastMinus = minusVal;
      }

      const adxVal = readHistory(state, 0);
      const plusVal = (state as any).lastPlus as number | null;
      const minusVal = (state as any).lastMinus as number | null;
      return {
        kind: 'array' as const,
        values: [
          withLazySeriesFromState(historyToQS(adxVal), state, fallbackAdx),
          withLazySeriesFromState(plusVal !== null ? qsNumber(plusVal) : qsNull(), state, fallbackPlus, 1),
          withLazySeriesFromState(minusVal !== null ? qsNumber(minusVal) : qsNull(), state, fallbackMinus, 2),
        ],
      };
    }, ['high', 'low', 'close', 'length']),

    fn('dmi', (args, ctx) => {
      const highSeries = getSeries(args[0]);
      const lowSeries = getSeries(args[1]);
      const closeSeries = getSeries(args[2]);
      const len = Math.max(1, Math.round(num(args[3])));
      if (!highSeries || !lowSeries || !closeSeries) return { kind: 'array' as const, values: [qsNull(), qsNull()] };
      const compute = (o: number) => computeDMIAtOffset(highSeries, lowSeries, closeSeries, len, o);
      const fallbackPlus = (o: number) => { const [p] = compute(o); return isNaN(p) ? qsNull() : qsNumber(p); };
      const fallbackMinus = (o: number) => { const [, m] = compute(o); return isNaN(m) ? qsNull() : qsNumber(m); };

      if (!_runtimeCtx) {
        const [p, m] = compute(0);
        return {
          kind: 'array' as const,
          values: [
            isNaN(p) ? qsNull() : withLazySeries(qsNumber(p), fallbackPlus),
            isNaN(m) ? qsNull() : withLazySeries(qsNumber(m), fallbackMinus),
          ],
        };
      }

      const barIdx = ctx.frameIndex;
      if (barIdx < 0) {
        const [p, m] = compute(0);
        return { kind: 'array' as const, values: [isNaN(p) ? qsNull() : qsNumber(p), isNaN(m) ? qsNull() : qsNumber(m)] };
      }

      const key = `dmi:${len}:${seriesId(lowSeries)}:${seriesId(closeSeries)}:${seriesId(highSeries)}`;
      let state = _runtimeCtx.getIndicatorState(key);

      if (!state) {
        state = createState(barIdx, DEFAULT_HISTORY_DEPTH, 'dmi');
        const instance = new DMI(len);
        (state as any).instance = instance;
        let lastResult: [number, number] | null = null;
        // Replay seed: feed all loaded bars oldest -> current (see replaySeed).
        for (let i = barIdx; i >= 0; i--) {
          const h = highSeries.get(i), l = lowSeries.get(i), c = closeSeries.get(i);
          if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) continue;
          const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
          if (!isNaN(result[0])) lastResult = result;
        }
        const plusVal = lastResult && !isNaN(lastResult[0]) ? lastResult[0] : null;
        const minusVal = lastResult && !isNaN(lastResult[1]) ? lastResult[1] : null;
        pushHistoryMulti(state, [plusVal, minusVal]);
        (state as any).lastMinus = minusVal;
        _runtimeCtx.setIndicatorState(key, state);
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(plusVal !== null ? qsNumber(plusVal) : qsNull(), state, fallbackPlus),
            withLazySeriesFromState(minusVal !== null ? qsNumber(minusVal) : qsNull(), state, fallbackMinus, 1),
          ],
        };
      }

      if (state.lastBarIndex === barIdx) {
        const plusVal = readHistory(state, 0);
        const minusVal = (state as any).lastMinus as number | null;
        return {
          kind: 'array' as const,
          values: [
            withLazySeriesFromState(historyToQS(plusVal), state, fallbackPlus),
            withLazySeriesFromState(minusVal !== null ? qsNumber(minusVal) : qsNumber(NaN), state, fallbackMinus, 1),
          ],
        };
      }

      const steps = barIdx - (state.lastBarIndex as number);
      const instance = (state as any).instance as DMI;
      for (let s = 0; s < steps; s++) {
        (state as any).lastBarIndex = (state as any).lastBarIndex + 1;
        const intermediateBarIdx = (state as any).lastBarIndex;
        const offsetFromCurrent = barIdx - intermediateBarIdx;
        const h = highSeries.get(offsetFromCurrent), l = lowSeries.get(offsetFromCurrent), c = closeSeries.get(offsetFromCurrent);
        if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) { pushHistoryMulti(state, [null, null]); continue; }
        const result = instance.update(toNumber(h), toNumber(l), toNumber(c));
        const plusVal = !isNaN(result[0]) ? result[0] : null;
        const minusVal = !isNaN(result[1]) ? result[1] : null;
        pushHistoryMulti(state, [plusVal, minusVal]);
        (state as any).lastMinus = minusVal;
      }

      const plusVal = readHistory(state, 0);
      const minusVal = (state as any).lastMinus as number | null;
      return {
        kind: 'array' as const,
        values: [
          withLazySeriesFromState(historyToQS(plusVal), state, fallbackPlus),
          withLazySeriesFromState(minusVal !== null ? qsNumber(minusVal) : qsNumber(NaN), state, fallbackMinus, 1),
        ],
      };
    }, ['high', 'low', 'close', 'length']),

    fn('fisher', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => computeFisherAtOffset(series, len, offset);
      return classBasedIndicator(ctx, 'fisher', series, {
        extraKey: `${len}`,
        create: () => new Fisher(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),

    fn('ewma', (args, ctx) => {
      const src = args[0];
      const len = Math.max(1, Math.round(num(args[1])));
      const series = getSeries(src);
      if (!series) return src ?? qsNull();
      const fallback = (offset: number) => {
        const e = computeEMAAtOffset(series, len, offset);
        return isNaN(e) ? qsNull() : qsNumber(e);
      };
      return classBasedIndicator(ctx, 'ewma', series, {
        extraKey: `${len}`,
        create: () => new EMA(len),
        seed: (inst, s, barIdx) => replaySeed(inst, s, barIdx),
        step: (inst, s, offsetFromCurrent) => {
          const v = s.get(offsetFromCurrent);
          if (!v || isNull(v)) return NaN;
          const result = inst.update(toNumber(v));
          return isNaN(result) ? null : result;
        },
      }, fallback);
    }, ['source', 'length']),
  ];
}

// ── Helper functions ──────────────────────────────────────────────────────────

/** Compute EMA as if we were at a historical bar offset from current.
 *  Seeded with the SMA of the first `len` values (classic convention) and
 *  smoothed over an extended lookback so the recursion converges. */
export function computeEMAAtOffset(series: Series<QSValue>, len: number, barOffset: number): number {
  const multiplier = 2 / (len + 1);
  let ema = 0;
  let count = 0;
  const maxLookback = Math.min(
    (series.length || 500) - 1 - barOffset,
    Math.max(len * 5, 60)
  );
  for (let i = maxLookback; i >= 0; i--) {
    const v = series.get(barOffset + i);
    const val = v && !isNull(v) ? toNumber(v) : NaN;
    if (isNaN(val)) continue;
    count++;
    if (count <= len) {
      // Seed phase: simple average of the first `len` values.
      ema += val / len;
    } else {
      ema = (val - ema) * multiplier + ema;
    }
  }
  return count < len ? NaN : ema;
}

/** Compute RSI at a given historical bar offset.
 *  Wilder RSI is recursive: it must be seeded with the SMA of the first `len`
 *  changes and smoothed over an extended lookback so the recursion converges.
 *  (Seeding with a single change over only `len` bars leaves ~38% of the
 *  output weight on one arbitrary bar and produces wild oscillation.) */
export function computeRSIAtOffset(series: Series<QSValue>, len: number, barOffset: number): QSValue {
  const maxChanges = Math.min(
    (series.length || 500) - 1 - barOffset,
    Math.max(len * 10, 100)
  );
  if (maxChanges < len) return qsNull();
  let avgGain = 0, avgLoss = 0;
  let count = 0;
  for (let i = maxChanges; i >= 1; i--) {
    const curr = series.get(barOffset + i - 1);
    const prev = series.get(barOffset + i);
    if (!curr || !prev || isNull(curr) || isNull(prev)) continue;
    const change = toNumber(curr) - toNumber(prev);
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    count++;
    if (count <= len) {
      // Seed phase: simple average of the first `len` changes.
      avgGain += gain / len;
      avgLoss += loss / len;
    } else {
      avgGain = (avgGain * (len - 1) + gain) / len;
      avgLoss = (avgLoss * (len - 1) + loss) / len;
    }
  }
  if (count < len) return qsNull();
  if (avgLoss === 0) return qsNumber(100);
  const rs = avgGain / avgLoss;
  return qsNumber(100 - 100 / (1 + rs));
}

// ── CCI / MFI / ADX / DMI / Fisher helpers ─────────────────────────────────────

/** Get typical price at a specific offset from H/L/C series. */
function tp(highSeries: Series<QSValue>, lowSeries: Series<QSValue>, closeSeries: Series<QSValue>, offset: number): number {
  const h = highSeries.get(offset), l = lowSeries.get(offset), c = closeSeries.get(offset);
  if (!h || !l || !c || isNull(h) || isNull(l) || isNull(c)) return NaN;
  return (toNumber(h) + toNumber(l) + toNumber(c)) / 3;
}

/** Compute CCI (Commodity Channel Index) at a given historical offset. */
export function computeCCIAtOffset(
  highSeries: Series<QSValue>, lowSeries: Series<QSValue>, closeSeries: Series<QSValue>,
  len: number, offset: number
): QSValue {
  // Compute TP values for the window
  const tpValues: number[] = [];
  for (let i = offset; i < offset + len; i++) {
    const v = tp(highSeries, lowSeries, closeSeries, i);
    if (!isNaN(v)) tpValues.push(v);
  }
  if (tpValues.length < len) return qsNull();
  // SMA of TP
  const sma = tpValues.reduce((a, b) => a + b, 0) / len;
  // Mean absolute deviation
  const meanDev = tpValues.reduce((a, b) => a + Math.abs(b - sma), 0) / len;
  if (meanDev === 0) return qsNumber(0);
  const currentTP = tp(highSeries, lowSeries, closeSeries, offset);
  if (isNaN(currentTP)) return qsNull();
  return qsNumber((currentTP - sma) / (0.015 * meanDev));
}

/** Compute MFI (Money Flow Index) at a given historical offset. */
export function computeMFIAtOffset(
  highSeries: Series<QSValue>, lowSeries: Series<QSValue>,
  closeSeries: Series<QSValue>, volumeSeries: Series<QSValue>,
  len: number, offset: number
): QSValue {
  let positiveMF = 0, negativeMF = 0;
  let count = 0;
  for (let i = offset; i < offset + len; i++) {
    const currTP = tp(highSeries, lowSeries, closeSeries, i);
    const prevTP = tp(highSeries, lowSeries, closeSeries, i + 1);
    const vol = volumeSeries.get(i);
    if (isNaN(currTP) || isNaN(prevTP) || !vol || isNull(vol)) continue;
    const rawMF = currTP * toNumber(vol);
    if (currTP > prevTP) positiveMF += rawMF;
    else if (currTP < prevTP) negativeMF += rawMF;
    count++;
  }
  if (count < len) return qsNull();
  if (negativeMF === 0) return qsNumber(100);
  const mfr = positiveMF / negativeMF;
  return qsNumber(100 - 100 / (1 + mfr));
}

/** Compute +DI and -DI (DMI components) at a given historical offset.
 *  Returns [+DI, -DI] using Wilder smoothing over TR, +DM, -DM, seeded with
 *  the average of the first `len` values (Wilder convention). */
export function computeDMIAtOffset(
  highSeries: Series<QSValue>, lowSeries: Series<QSValue>, closeSeries: Series<QSValue>,
  len: number, offset: number
): [number, number] {
  // We need enough lookback for Wilder smoothing (RMA).
  // Walk from furthest bar to current, accumulating smoothed values.
  const lookback = Math.min(
    (highSeries.length || 500) - offset - 1,
    Math.max(len * 10, 100)
  );
  if (lookback < len) return [NaN, NaN];

  const alpha = 1 / len;
  let smoothTR = 0, smoothPlusDM = 0, smoothMinusDM = 0;
  let count = 0;

  for (let i = lookback; i >= 0; i--) {
    const barIdx = offset + i;
    // Higher offset = older bar, so the previous bar lives at barIdx + 1.
    const h = highSeries.get(barIdx), l = lowSeries.get(barIdx), pc = closeSeries.get(barIdx + 1);
    const ph = highSeries.get(barIdx + 1), pl = lowSeries.get(barIdx + 1);
    if (!h || !l || !pc || !ph || !pl || isNull(h) || isNull(l) || isNull(pc) || isNull(ph) || isNull(pl)) continue;

    const hv = toNumber(h), lv = toNumber(l), pcv = toNumber(pc);
    const phv = toNumber(ph), plv = toNumber(pl);

    const tr = Math.max(hv - lv, Math.abs(hv - pcv), Math.abs(lv - pcv));
    const upMove = hv - phv;
    const downMove = plv - lv;
    const plusDM = (upMove > downMove && upMove > 0) ? upMove : 0;
    const minusDM = (downMove > upMove && downMove > 0) ? downMove : 0;

    count++;
    if (count <= len) {
      // Seed phase: simple average of the first `len` TR/DM values.
      smoothTR += tr / len;
      smoothPlusDM += plusDM / len;
      smoothMinusDM += minusDM / len;
    } else {
      smoothTR = alpha * tr + (1 - alpha) * smoothTR;
      smoothPlusDM = alpha * plusDM + (1 - alpha) * smoothPlusDM;
      smoothMinusDM = alpha * minusDM + (1 - alpha) * smoothMinusDM;
    }
  }

  if (count < len || smoothTR === 0 || isNaN(smoothTR)) return [NaN, NaN];
  const plusDI = 100 * smoothPlusDM / smoothTR;
  const minusDI = 100 * smoothMinusDM / smoothTR;
  return [plusDI, minusDI];
}

/** Compute ADX at a given historical offset.
 *  ADX = RMA(DX, len) where DX = 100 * |+DI - -DI| / (+DI + -DI).
 *  Both smoothing levels are seeded with the average of their first `len`
 *  inputs (Wilder convention) over an extended lookback for convergence. */
export function computeADXAtOffset(
  highSeries: Series<QSValue>, lowSeries: Series<QSValue>, closeSeries: Series<QSValue>,
  len: number, offset: number
): QSValue {
  // Need enough bars for two levels of Wilder smoothing.
  const lookback = Math.min(
    (highSeries.length || 500) - offset - 1,
    Math.max(len * 12, 150)
  );
  if (lookback < len * 2) return qsNull();

  // Step 1: Compute smoothed +DI and -DI at each bar, then DX
  const alpha = 1 / len;
  let smoothTR = 0, smoothPlusDM = 0, smoothMinusDM = 0;
  const dxValues: number[] = [];
  let count = 0;

  for (let i = lookback; i >= 0; i--) {
    const barIdx = offset + i;
    // Higher offset = older bar, so the previous bar lives at barIdx + 1.
    const h = highSeries.get(barIdx), l = lowSeries.get(barIdx), pc = closeSeries.get(barIdx + 1);
    const ph = highSeries.get(barIdx + 1), pl = lowSeries.get(barIdx + 1);
    if (!h || !l || !pc || !ph || !pl || isNull(h) || isNull(l) || isNull(pc) || isNull(ph) || isNull(pl)) continue;

    const hv = toNumber(h), lv = toNumber(l), pcv = toNumber(pc);
    const phv = toNumber(ph), plv = toNumber(pl);

    const tr = Math.max(hv - lv, Math.abs(hv - pcv), Math.abs(lv - pcv));
    const upMove = hv - phv;
    const downMove = plv - lv;
    const plusDM = (upMove > downMove && upMove > 0) ? upMove : 0;
    const minusDM = (downMove > upMove && downMove > 0) ? downMove : 0;

    count++;
    if (count <= len) {
      // Seed phase: simple average of the first `len` TR/DM values.
      smoothTR += tr / len;
      smoothPlusDM += plusDM / len;
      smoothMinusDM += minusDM / len;
    } else {
      smoothTR = alpha * tr + (1 - alpha) * smoothTR;
      smoothPlusDM = alpha * plusDM + (1 - alpha) * smoothPlusDM;
      smoothMinusDM = alpha * minusDM + (1 - alpha) * smoothMinusDM;
    }

    if (smoothTR > 0 && count >= len) {
      const plusDI = 100 * smoothPlusDM / smoothTR;
      const minusDI = 100 * smoothMinusDM / smoothTR;
      const diSum = plusDI + minusDI;
      const dx = diSum > 0 ? 100 * Math.abs(plusDI - minusDI) / diSum : 0;
      dxValues.push(dx);
    }
  }

  if (dxValues.length < len) return qsNull();

  // Step 2: RMA over DX values for ADX, seeded with the first `len` average
  let adx = 0;
  for (let i = 0; i < dxValues.length; i++) {
    if (i < len) adx += dxValues[i] / len;
    else adx = alpha * dxValues[i] + (1 - alpha) * adx;
  }
  return qsNumber(adx);
}

/** Compute Fisher Transform at a given historical offset. */
function computeFisherAtOffset(series: Series<QSValue>, len: number, offset: number): QSValue {
  // Get value at current offset
  const curr = series.get(offset);
  if (!curr || isNull(curr)) return qsNull();
  const currVal = toNumber(curr);

  // Find highest and lowest over the window
  let highest = -Infinity, lowest = Infinity;
  let count = 0;
  for (let i = offset; i < offset + len; i++) {
    const v = series.get(i);
    if (v && !isNull(v)) {
      const val = toNumber(v);
      highest = Math.max(highest, val);
      lowest = Math.min(lowest, val);
      count++;
    }
  }
  if (count < len || highest === lowest) return qsNull();

  // Normalize to [-1, 1] with clamping
  let normalized = 2 * ((currVal - lowest) / (highest - lowest)) - 1;
  normalized = Math.max(-0.999, Math.min(0.999, normalized));

  // Fisher transform: 0.5 * ln((1+x)/(1-x))
  const fisher = 0.5 * Math.log((1 + normalized) / (1 - normalized));
  return qsNumber(fisher);
}
