// ── Streaming TA Wrapper ─────────────────────────────────────────────────────
// Provides a `ta.*` namespace that mirrors the QuantScript interpreter's
// ta.* API, using stateful classes for streaming (one value at a time) usage.
//
// Usage:
//   import { createStreamingTA } from '@quantscript/ta';
//   const ta = createStreamingTA();
//   ta.ema(close, 14);  // Returns current EMA value
//
// Each ta.* call maintains internal state per unique (function, params) combo.
// Call update() per bar with source data to get the current indicator value.
//
// State is keyed per call site, not just per (function, params), so two calls
// with the same arguments on different series stay independent:
//   ta.sma(high, 3)  and  ta.sma(low, 3)   → two instances
// Generated .mjs ports pass an explicit trailing slot string (e.g.
// `ta.sma(close, 14, "__qs3")`); hand-written code falls back to deriving the
// slot from the caller's stack frame (file:line:column).

import {
  // Moving averages
  SMA, EMA, RMA, WMA, SWMA, HMA, ALMA, DEMA, TEMA, LinReg,
  // Momentum
  RSI, MACD, Stoch, ROC, MOM, CMO, WillR, Fisher,
  // Volatility
  ATR, STDEV, Variance, VarianceRatio, DEV, BBands, KC,
  // Trend
  ADX, DMI, TR, SAR, Supertrend, CCI,
  // Volume
  VWMA, VWAP, OBV, MFI,
  // Utility classes
  Crossover, Crossunder,
  Highest, Lowest, HighestBars, LowestBars,
  Change, Falling, Rising,
  Barssince, Valuewhen,
  Cum, Correlation, Median, PercentRank,
  PivotHigh, PivotLow,
} from './index.ts';
import type { MACDResult } from './macd.ts';

export interface StreamingTA {
  // Moving averages
  sma(source: number, length: number): number;
  ema(source: number, length: number): number;
  ewma(source: number, length: number): number;
  rma(source: number, length: number): number;
  wma(source: number, length: number): number;
  swma(source: number, length: number): number;
  hma(source: number, length: number): number;
  alma(source: number, length: number, offset?: number, sigma?: number): number;
  dema(source: number, length: number): number;
  tema(source: number, length: number): number;
  linreg(source: number, length: number): number;

  // Momentum
  rsi(source: number, length: number): number;
  macd(source: number, fastLen: number, slowLen: number, signalLen: number): [number, number, number];
  stoch(source: number, high: number, low: number, length: number): number;
  roc(source: number, length: number): number;
  mom(source: number, length: number): number;
  cmo(source: number, length: number): number;
  willr(source: number, high: number, low: number, length: number): number;
  fisher(source: number, length: number): number;

  // Volatility
  atr(high: number, low: number, close: number, length: number): number;
  stdev(source: number, length: number): number;
  variance(source: number, length: number): number;
  varianceRatio(source: number, length: number, q?: number): number;
  dev(source: number, length: number): number;
  bbands(source: number, length: number, mult: number): [number, number, number];
  kc(high: number, low: number, close: number, length: number, mult: number): [number, number, number];

  // Trend
  adx(high: number, low: number, close: number, length: number): [number, number, number];
  dmi(high: number, low: number, close: number, length: number): [number, number];
  tr(high: number, low: number, close: number): number;
  sar(high: number, low: number, start?: number, inc?: number, max?: number): number;
  supertrend(factor: number, length: number, high: number, low: number, close: number): [number, number];
  cci(high: number, low: number, close: number, length: number): number;

  // Volume
  vwma(source: number, length: number, volume: number): number;
  vwap(source: number, volume: number): number;
  obv(source: number, volume: number | null): number;
  mfi(high: number, low: number, close: number, volume: number | null, length: number): number;

  // Utility
  crossover(a: number, b: number): boolean;
  crossunder(a: number, b: number): boolean;
  highest(source: number, length: number): number;
  lowest(source: number, length: number): number;
  highestbars(source: number, length: number): number;
  lowestbars(source: number, length: number): number;
  change(source: number, length: number): number;
  falling(source: number, period?: number): boolean;
  rising(source: number, period?: number): boolean;
  barssince(condition: boolean): number;
  valuewhen(condition: boolean, value: number, occurrence?: number): number;
  cum(source: number | null): number;
  correlation(a: number, b: number, length: number): number;
  median(source: number, length: number): number;
  percentrank(source: number, length: number): number;
  pivothigh(source: number, leftBars: number, rightBars: number): number | null;
  pivotlow(source: number, leftBars: number, rightBars: number): number | null;
  nz(source: number | null | undefined, replacement?: number): number;

  /** Reset all internal state (call at start of new backtest) */
  reset(): void;
}

/**
 * Creates a streaming TA namespace that mirrors the QuantScript interpreter's
 * ta.* API. Each call maintains internal state per unique (function, params) combo.
 */
export function createStreamingTA(): StreamingTA {
  const state = new Map<string, any>();
  // Slot = stable call-site identity appended to every state key.
  let currentSlot = '';
  // Cache stack-derived slots per caller frame, and wrapper fns per method.
  const slotByFrame = new Map<string, string>();

  function getInstance<T>(key: string, create: () => T): T {
    const k = currentSlot ? `${key}@${currentSlot}` : key;
    if (!state.has(k)) {
      state.set(k, create());
    }
    return state.get(k)!;
  }

  function callsiteSlot(caller: (...args: any[]) => unknown): string {
    const holder: { stack?: string } = {};
    const capture = (Error as any).captureStackTrace;
    if (typeof capture === 'function') capture(holder, caller);
    else holder.stack = new Error().stack;
    // First frame is "Error"; the next is the caller of the wrapper.
    const frame = (holder.stack ?? '').split('\n')[1]?.trim() || 'unknown';
    let slot = slotByFrame.get(frame);
    if (slot === undefined) {
      slot = `cs${slotByFrame.size}`;
      slotByFrame.set(frame, slot);
    }
    return slot;
  }

  const api = {
    // ── Moving Averages ───────────────────────────────────────────────────
    sma(source, length) {
      return getInstance(`sma:${length}`, () => new SMA(length)).update(source);
    },
    ema(source, length) {
      return getInstance(`ema:${length}`, () => new EMA(length)).update(source);
    },
    ewma(source, length) {
      // Interpreter alias: ta.ewma is class-based EMA (packages/lang/src/builtins/ta.ts).
      return getInstance(`ewma:${length}`, () => new EMA(length)).update(source);
    },
    rma(source, length) {
      return getInstance(`rma:${length}`, () => new RMA(length)).update(source);
    },
    wma(source, length) {
      return getInstance(`wma:${length}`, () => new WMA(length)).update(source);
    },
    swma(source, length) {
      return getInstance(`swma:${length}`, () => new SWMA(length)).update(source);
    },
    hma(source, length) {
      return getInstance(`hma:${length}`, () => new HMA(length)).update(source);
    },
    alma(source, length, offset = 0.85, sigma = 6) {
      return getInstance(`alma:${length}:${offset}:${sigma}`, () => new ALMA(length, offset, sigma)).update(source);
    },
    dema(source, length) {
      return getInstance(`dema:${length}`, () => new DEMA(length)).update(source);
    },
    tema(source, length) {
      return getInstance(`tema:${length}`, () => new TEMA(length)).update(source);
    },
    linreg(source, length) {
      return getInstance(`linreg:${length}`, () => new LinReg(length)).update(source);
    },

    // ── Momentum ──────────────────────────────────────────────────────────
    rsi(source, length) {
      return getInstance(`rsi:${length}`, () => new RSI(length)).update(source);
    },
    macd(source, fastLen, slowLen, signalLen) {
      const result: MACDResult = getInstance(`macd:${fastLen}:${slowLen}:${signalLen}`, () => new MACD(fastLen, slowLen, signalLen)).update(source);
      return [result.macd, result.signal, result.histogram];
    },
    stoch(source, high, low, length) {
      return getInstance(`stoch:${length}`, () => new Stoch(length)).update(high, low, source);
    },
    roc(source, length) {
      return getInstance(`roc:${length}`, () => new ROC(length)).update(source);
    },
    mom(source, length) {
      return getInstance(`mom:${length}`, () => new MOM(length)).update(source);
    },
    cmo(source, length) {
      return getInstance(`cmo:${length}`, () => new CMO(length)).update(source);
    },
    willr(source, high, low, length) {
      return getInstance(`willr:${length}`, () => new WillR(length)).update(high, low, source);
    },
    fisher(source, length) {
      return getInstance(`fisher:${length}`, () => new Fisher(length)).update(source);
    },

    // ── Volatility ────────────────────────────────────────────────────────
    atr(high, low, close, length) {
      return getInstance(`atr:${length}`, () => new ATR(length)).update(high, low, close);
    },
    stdev(source, length) {
      return getInstance(`stdev:${length}`, () => new STDEV(length)).update(source);
    },
    variance(source, length) {
      return getInstance(`variance:${length}`, () => new Variance(length)).update(source);
    },
    varianceRatio(source, length, q = 10) {
      return getInstance(`varianceRatio:${length}:${q}`, () => new VarianceRatio(length, q)).update(source);
    },
    dev(source, length) {
      return getInstance(`dev:${length}`, () => new DEV(length)).update(source);
    },
    bbands(source, length, mult) {
      return getInstance(`bbands:${length}:${mult}`, () => new BBands(length, mult)).update(source);
    },
    kc(high, low, close, length, mult) {
      return getInstance(`kc:${length}:${mult}`, () => new KC(length, mult)).update(high, low, close);
    },

    // ── Trend ─────────────────────────────────────────────────────────────
    adx(high, low, close, length) {
      return getInstance(`adx:${length}`, () => new ADX(length)).update(high, low, close);
    },
    dmi(high, low, close, length) {
      // DMI returns [+DI, -DI]
      return getInstance(`dmi:${length}`, () => new DMI(length)).update(high, low, close);
    },
    tr(high, low, close) {
      return getInstance('tr', () => new TR()).update(high, low, close);
    },
    sar(high, low, start = 0.02, inc = 0.02, max = 0.2) {
      return getInstance(`sar:${start}:${inc}:${max}`, () => new SAR(start, inc, max)).update(high, low);
    },
    supertrend(factor, length, high, low, close) {
      return getInstance(`supertrend:${factor}:${length}`, () => new Supertrend(factor, length)).update(high, low, close);
    },
    cci(high, low, close, length) {
      return getInstance(`cci:${length}`, () => new CCI(length)).update(high, low, close);
    },

    // ── Volume ────────────────────────────────────────────────────────────
    vwma(source, length, volume) {
      return getInstance(`vwma:${length}`, () => new VWMA(length)).update(source, volume);
    },
    vwap(source, volume) {
      return getInstance('vwap', () => new VWAP()).update(source, volume);
    },
    obv(source, volume) {
      return getInstance('obv', () => new OBV()).update(source, volume);
    },
    mfi(high, low, close, volume, length) {
      return getInstance(`mfi:${length}`, () => new MFI(length)).update(high, low, close, volume);
    },

    // ── Utility ───────────────────────────────────────────────────────────
    crossover(a, b) {
      return getInstance('crossover', () => new Crossover()).update(a, b);
    },
    crossunder(a, b) {
      return getInstance('crossunder', () => new Crossunder()).update(a, b);
    },
    highest(source, length) {
      return getInstance(`highest:${length}`, () => new Highest(length)).update(source);
    },
    lowest(source, length) {
      return getInstance(`lowest:${length}`, () => new Lowest(length)).update(source);
    },
    highestbars(source, length) {
      return getInstance(`highestbars:${length}`, () => new HighestBars(length)).update(source);
    },
    lowestbars(source, length) {
      return getInstance(`lowestbars:${length}`, () => new LowestBars(length)).update(source);
    },
    change(source, length) {
      return getInstance(`change:${length}`, () => new Change(length)).update(source);
    },
    falling(source, period = 1) {
      return getInstance(`falling:${period}`, () => new Falling(period)).update(source);
    },
    rising(source, period = 1) {
      return getInstance(`rising:${period}`, () => new Rising(period)).update(source);
    },
    barssince(condition) {
      return getInstance('barssince', () => new Barssince()).update(condition);
    },
    valuewhen(condition, value, occurrence = 1) {
      return getInstance(`valuewhen:${occurrence}`, () => new Valuewhen(occurrence)).update(condition, value);
    },
    cum(source) {
      return getInstance('cum', () => new Cum()).update(source);
    },
    correlation(a, b, length) {
      return getInstance(`correlation:${length}`, () => new Correlation(length)).update(a, b);
    },
    median(source, length) {
      return getInstance(`median:${length}`, () => new Median(length)).update(source);
    },
    percentrank(source, length) {
      return getInstance(`percentrank:${length}`, () => new PercentRank(length)).update(source);
    },
    pivothigh(source, leftBars, rightBars) {
      return getInstance(`pivothigh:${leftBars}:${rightBars}`, () => new PivotHigh(leftBars, rightBars)).update(source);
    },
    pivotlow(source, leftBars, rightBars) {
      return getInstance(`pivotlow:${leftBars}:${rightBars}`, () => new PivotLow(leftBars, rightBars)).update(source);
    },
    nz(source, replacement = 0) {
      // Interpreter parity: null, undefined and NaN all fall back to the
      // replacement; 0 and other finite numbers pass through unchanged.
      if (source === null || source === undefined || (typeof source === 'number' && Number.isNaN(source))) {
        return replacement;
      }
      return source;
    },

    /** Reset all internal state */
    reset() {
      state.clear();
      slotByFrame.clear();
    },
  } as StreamingTA;

  const wrappers = new Map<PropertyKey, (...args: any[]) => unknown>();
  return new Proxy(api as StreamingTA, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || prop === 'reset') return value;

      let wrapper = wrappers.get(prop);
      if (!wrapper) {
        wrapper = function (this: unknown, ...args: any[]) {
          let slot: string | undefined;
          const last = args[args.length - 1];
          if (typeof last === 'string') slot = args.pop();
          if (slot === undefined) slot = callsiteSlot(wrapper!);

          const prev = currentSlot;
          currentSlot = slot;
          try {
            return (value as (...a: any[]) => unknown).apply(target, args);
          } finally {
            currentSlot = prev;
          }
        };
        wrappers.set(prop, wrapper);
      }
      return wrapper;
    },
  });
}
