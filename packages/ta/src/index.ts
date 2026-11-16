// ── QuantScript TA — Public API ──────────────────────────────────────────────
// @quantscript/ta
//
// Standalone technical analysis library for JavaScript/TypeScript.
// Each indicator is available in two forms:
//
//   1. Batch function: sma(data, period) → number[]
//      Processes a full array at once. Returns array of same length with NaN
//      for indices where the indicator isn't ready yet.
//
//   2. Stateful class: new SMA(period) → { update(value) → number }
//      Processes one value at a time. Returns NaN until the indicator has
//      seen enough values, then returns the current value.
//
// Both forms produce identical results. Use batch functions for backtesting
// with full data, stateful classes for streaming/live trading.

// ── Moving Averages ──────────────────────────────────────────────────────────
export { sma, SMA } from './sma.ts';
export { ema, EMA } from './ema.ts';
export { rma, RMA } from './rma.ts';
export { wma, WMA } from './wma.ts';
export { swma, SWMA } from './swma.ts';
export { hma, HMA } from './hma.ts';
export { alma, ALMA } from './alma.ts';
export { dema, DEMA } from './dema.ts';
export { tema, TEMA } from './tema.ts';
export { linreg, LinReg } from './linreg.ts';

// ── Momentum ─────────────────────────────────────────────────────────────────
export { rsi, RSI } from './rsi.ts';
export { macd, MACD } from './macd.ts';
export { stoch, Stoch } from './stoch.ts';
export { roc, ROC } from './roc.ts';
export { mom, MOM } from './mom.ts';
export { cmo, CMO } from './cmo.ts';
export { willr, WillR } from './willr.ts';
export { fisher, Fisher } from './fisher.ts';

// ── Volatility ───────────────────────────────────────────────────────────────
export { atr, ATR } from './atr.ts';
export { stdev, STDEV } from './stdev.ts';
export { variance, Variance } from './variance.ts';
export { varianceRatio, VarianceRatio, vrFromReturns } from './variance-ratio.ts';
export { dev, DEV } from './dev.ts';
export { bbands, BBands } from './bbands.ts';
export { kc, KC } from './kc.ts';

// ── Trend ────────────────────────────────────────────────────────────────────
export { adx, ADX } from './adx.ts';
export { dmi, DMI } from './dmi.ts';
export { tr, TR } from './tr.ts';
export { sar, SAR } from './sar.ts';
export { supertrend, Supertrend } from './supertrend.ts';
export { cci, CCI } from './cci.ts';

// ── Volume ───────────────────────────────────────────────────────────────────
export { vwma, VWMA } from './vwma.ts';
export { vwap, VWAP } from './vwap.ts';
export { obv, OBV } from './obv.ts';
export { mfi, MFI } from './mfi.ts';

// ── Utility Functions (batch) ────────────────────────────────────────────────
export {
  crossover, crossunder,
  highest, lowest, highestbars, lowestbars,
  change, falling, rising,
  barssince, valuewhen,
  cum, nz,
  correlation, median, percentrank,
  pivothigh, pivotlow,
} from './utils.ts';

// ── Streaming TA Wrapper ─────────────────────────────────────────────────────
// Provides a `ta.*` namespace that mirrors the QuantScript interpreter's API.
// Usage: const ta = createStreamingTA(); ta.ema(close, 14);
export { createStreamingTA, type StreamingTA } from './streaming-ta.ts';

// ── Utility Classes (stateful streaming) ─────────────────────────────────────
// Each class processes one value at a time, matching the .qs interpreter's
// ta.* behavior. Use in .mjs ports and live trading.
export {
  Crossover, Crossunder,
  Highest, Lowest, HighestBars, LowestBars,
  Change, Falling, Rising,
  Barssince, Valuewhen,
  Cum,
  Correlation, Median, PercentRank,
  PivotHigh, PivotLow,
} from './utils.ts';
