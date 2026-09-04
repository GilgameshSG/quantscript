// ── QuantScript — FeedAccessor ─────────────────────────────────────────────────
// Provides closed-bar-aligned access to secondary OHLCV datasets.
//
// When a script declares `var vix = data.loadCandles({ adapter: "demotrader.net", symbol: "VIX", resolution_type: "1h" })`,
// the FeedAccessor maps each primary bar to the last secondary bar that is
// fully CLOSED as of the primary bar's close (no lookahead). With
// `lookahead: true` it falls back to legacy open-stamp matching
// (last secondary bar whose timestamp <= the primary timestamp).
//
// The aligned column Series are compatible with ta.* functions — each QSValue
// carries a `.series` reference for historical lookback.

import type { CandleSeries } from './types.ts';
import type { QSValue } from './environment.ts';
import { qsNumber, qsNull } from './environment.ts';
import { Series } from './series.ts';
import { parseTimeframeToSeconds } from '@quantscript/data';

// ── Alignment Options ─────────────────────────────────────────────────────────

/**
 * Alignment/fill options for secondary feeds (data.loadCandles()).
 *
 * - fill: "ffill" (default) carries the matched value forward across primary
 *   bars; "none" exposes values only on "arrival" bars (the first primary bar
 *   where a given secondary bar becomes visible).
 * - fillLimit: with ffill, max number of primary bars a value may be carried
 *   past its arrival bar before it becomes null (staleness cap).
 * - lookahead: true restores legacy open-stamp matching (secondary bar values
 *   become visible at their bar OPEN, i.e. before the bar is complete).
 */
export interface FeedAlignOptions {
  fill: 'ffill' | 'none';
  fillLimit?: number;
  lookahead: boolean;
}

/** Default alignment: closed-bar visibility, unbounded forward fill. */
export const DEFAULT_FEED_ALIGN_OPTIONS: FeedAlignOptions = { fill: 'ffill', lookahead: false };

/**
 * Normalize raw declaration fields (from a DataLoadCall AST node or a runtime
 * object argument) into FeedAlignOptions. Handles the deprecated `gaps` field:
 * `gaps: "on"` maps to `fill: "none"`.
 */
export function normalizeFeedOptions(raw?: {
  fill?: string;
  fillLimit?: number;
  fill_limit?: number;
  lookahead?: boolean;
  gaps?: string;
}): FeedAlignOptions {
  const opts: FeedAlignOptions = { fill: 'ffill', lookahead: false };
  if (!raw) return opts;
  if (raw.fill === 'ffill' || raw.fill === 'none') {
    opts.fill = raw.fill;
  } else if (raw.gaps === 'on') {
    // Deprecated alias — legacy gaps:"on" window behavior is replaced by fill:"none"
    opts.fill = 'none';
  }
  const limit = raw.fillLimit ?? raw.fill_limit;
  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
    opts.fillLimit = Math.floor(limit);
  }
  if (raw.lookahead === true) opts.lookahead = true;
  return opts;
}

/**
 * Derive a primary timeframe (seconds) from bar timestamps when the declared
 * timeframe is unavailable. Uses the median consecutive delta; falls back to
 * 3600 when fewer than two bars exist.
 */
export function derivePrimaryTfSeconds(primaryTimes: number[]): number {
  if (primaryTimes.length < 2) return 3600;
  const deltas: number[] = [];
  for (let i = 1; i < primaryTimes.length; i++) {
    const d = primaryTimes[i] - primaryTimes[i - 1];
    if (d > 0) deltas.push(d);
  }
  if (deltas.length === 0) return 3600;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)];
}

/**
 * Parse a feed timeframe to seconds. Throws on unparseable input — this
 * duration drives cross-timeframe bar visibility, so a silent fallback
 * would misalign feeds without any error.
 */
export function feedTimeframeSeconds(tf: string): number {
  return parseTimeframeToSeconds(tf);
}

/**
 * Compute the matched secondary bar index for each primary timestamp.
 *
 * Visibility rule (lookahead off): secondary bar j is visible at primary time
 * T iff sec.time[j] + secTfSecs <= T + primaryTfSecs — i.e. the secondary bar
 * is fully closed as of the primary bar's close. Matches Pine's
 * `barmerge.lookahead_off` behavior and keeps same-timeframe cross-symbol
 * feeds contemporaneous.
 *
 * lookahead on (legacy): last secondary bar with sec.time[j] <= T.
 *
 * @returns Int32Array of matched indices, -1 where no bar is visible.
 */
export function matchSecondaryIndices(
  secTimes: number[],
  secTfSecs: number,
  primaryTimes: number[],
  primaryTfSecs: number,
  lookahead: boolean,
): Int32Array {
  const matched = new Int32Array(primaryTimes.length);
  for (let i = 0; i < primaryTimes.length; i++) {
    const target = lookahead
      ? primaryTimes[i]
      : primaryTimes[i] + primaryTfSecs - secTfSecs;
    matched[i] = findLastBeforeOrEqual(secTimes, target);
  }
  return matched;
}

/**
 * Compute the "arrival" primary index for each matched bar — the first
 * primary bar where the currently matched secondary bar became visible.
 * Returns -1 where no secondary bar is matched.
 */
export function buildArrivalMap(matched: Int32Array): Int32Array {
  const arrival = new Int32Array(matched.length).fill(-1);
  let lastMatched = -2;
  let currentArrival = -1;
  for (let i = 0; i < matched.length; i++) {
    const j = matched[i];
    if (j < 0) continue;
    if (j !== lastMatched) {
      currentArrival = i;
      lastMatched = j;
    }
    arrival[i] = currentArrival;
  }
  return arrival;
}

/**
 * Apply fill semantics over matched indices, producing a per-primary-bar
 * visibility mask.
 *
 * - ffill: visible wherever a match exists, up to fillLimit primary bars past
 *   the arrival bar (the first primary bar where this secondary bar became
 *   visible). No fillLimit = unbounded.
 * - none: visible only on arrival bars.
 */
export function buildFillMask(matched: Int32Array, options: FeedAlignOptions): Uint8Array {
  const visible = new Uint8Array(matched.length);
  const arrival = buildArrivalMap(matched);
  for (let i = 0; i < matched.length; i++) {
    const a = arrival[i];
    if (a < 0) continue;
    if (options.fill === 'none') {
      if (i === a) visible[i] = 1;
    } else if (options.fillLimit === undefined || i - a <= options.fillLimit) {
      visible[i] = 1;
    }
  }
  return visible;
}

/**
 * Binary search: find the index of the last element in `sortedTimes`
 * that is <= `target`. Returns -1 if no such element exists.
 */
export function findLastBeforeOrEqual(sortedTimes: number[], target: number): number {
  let lo = 0;
  let hi = sortedTimes.length - 1;
  let result = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedTimes[mid] <= target) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return result;
}

/** Standard OHLCV column names. */
const OHLCV_COLUMNS = ['open', 'high', 'low', 'close', 'volume', 'time'] as const;
export type OHLCVColumn = typeof OHLCV_COLUMNS[number];

/**
 * FeedAccessor wraps a secondary CandleSeries and provides closed-bar-aligned
 * access to its OHLCV columns, indexed to the primary chart's bar timestamps.
 *
 * Usage in the interpreter:
 *   1. Host creates FeedAccessor(name, secondarySeries, primaryTimestamps, options, primaryTfSeconds)
 *   2. During frame iteration, advanceFrame(i) syncs to the current primary bar
 *   3. toQSValue() returns an object whose .close, .open, etc. are QSValue numbers
 *      with .series references for ta.* compatibility
 */
export class FeedAccessor {
  readonly name: string;
  readonly candleSeries: CandleSeries;
  /** Alignment/fill options this accessor was built with. */
  readonly options: FeedAlignOptions;
  /** Primary timeframe in seconds used for the visibility rule. */
  readonly primaryTfSeconds: number;

  /** Aligned Series for each OHLCV column (fill semantics per options). */
  private columns: Map<string, Series<QSValue>> = new Map();

  /** Current frame index in the primary timeline. */
  private _currentFrame = -1;

  constructor(
    name: string,
    series: CandleSeries,
    primaryTimes: number[],
    options: FeedAlignOptions = DEFAULT_FEED_ALIGN_OPTIONS,
    primaryTfSeconds?: number,
  ) {
    this.name = name;
    this.candleSeries = series;
    this.options = options;
    this.primaryTfSeconds = primaryTfSeconds && primaryTfSeconds > 0
      ? primaryTfSeconds
      : derivePrimaryTfSeconds(primaryTimes);
    this.buildAlignedColumns(series, primaryTimes);
  }

  get columnNames(): string[] {
    return Array.from(this.columns.keys());
  }

  /** Get the aligned Series for a specific column. */
  getColumnSeries(column: string): Series<QSValue> | undefined {
    return this.columns.get(column);
  }

  /** Get the forward-filled value for a column at a specific primary frame index. */
  getValue(column: string, frameIndex: number): QSValue {
    const col = this.columns.get(column);
    if (!col) return qsNull();
    return col.getAtFrame(frameIndex) ?? qsNull();
  }

  /** Advance to a primary frame index. */
  advanceFrame(frameIndex: number): void {
    this._currentFrame = frameIndex;
    for (const [, col] of this.columns) {
      col.advanceFrame(frameIndex);
    }
  }

  /**
   * Build a QSValue object for environment binding.
   * Each field (close, open, etc.) is a QSValue number with .series pointing
   * to the forward-fill-aligned Series, making it compatible with ta.* functions.
   */
  toQSValue(): QSValue {
    const fields = new Map<string, QSValue>();

    for (const [colName, colSeries] of this.columns) {
      if (colName === 'time') continue; // skip time — not a data column

      const currentVal = colSeries.get(0); // get(0) = value at currentFrame
      if (currentVal && currentVal.kind === 'number') {
        // Attach the series reference for ta.* historical lookback
        const qsVal: QSValue = { kind: 'number', value: currentVal.value, series: colSeries };
        fields.set(colName, qsVal);
      } else {
        fields.set(colName, qsNull());
      }
    }

    return {
      kind: 'object',
      fields,
      _feedAccessor: this,
    } as QSValue;
  }

  /**
   * Build a QSValue object for a specific frame index (non-current).
   * Used for historical access patterns.
   */
  toQSValueAtFrame(frameIndex: number): QSValue {
    const fields = new Map<string, QSValue>();

    for (const [colName, colSeries] of this.columns) {
      if (colName === 'time') continue;

      const val = colSeries.getAtFrame(frameIndex);
      if (val && val.kind === 'number') {
        fields.set(colName, { kind: 'number', value: val.value, series: colSeries });
      } else {
        fields.set(colName, qsNull());
      }
    }

    return { kind: 'object', fields, _feedAccessor: this } as QSValue;
  }

  // ── Private ──────────────────────────────────────────────────────────────────

  /**
   * Build aligned columns from secondary candle data.
   *
   * For each primary bar i, find the last secondary bar that is visible per
   * the alignment options (closed as of the primary bar's close by default),
   * then apply fill/fillLimit semantics. Unmatched or non-visible slots are
   * null.
   *
   * Algorithm: O(n log m) where n = primary bars, m = secondary bars.
   * Uses binary search for each primary timestamp.
   */
  private buildAlignedColumns(series: CandleSeries, primaryTimes: number[]): void {
    const candles = series.candles;
    if (candles.length === 0 || primaryTimes.length === 0) {
      // Initialize empty columns
      for (const col of OHLCV_COLUMNS) {
        this.columns.set(col, new Series<QSValue>());
      }
      this.columns.set('age', new Series<QSValue>());
      return;
    }

    // Extract secondary timestamps and compute per-primary-bar matching
    const secTimes = candles.map(c => c.time);
    const matched = matchSecondaryIndices(
      secTimes,
      feedTimeframeSeconds(series.timeframe),
      primaryTimes,
      this.primaryTfSeconds,
      this.options.lookahead,
    );
    const visible = buildFillMask(matched, this.options);
    const arrival = buildArrivalMap(matched);

    // Initialize column arrays
    const alignedValues = new Map<string, (QSValue | undefined)[]>();
    for (const col of OHLCV_COLUMNS) {
      alignedValues.set(col, new Array(primaryTimes.length).fill(undefined));
    }

    for (let i = 0; i < primaryTimes.length; i++) {
      if (!visible[i]) continue; // all columns remain undefined (→ qsNull at access time)
      const bar = candles[matched[i]];
      const cols = alignedValues;
      cols.get('time')![i] = qsNumber(bar.time);
      cols.get('open')![i] = qsNumber(bar.open);
      cols.get('high')![i] = qsNumber(bar.high);
      cols.get('low')![i] = qsNumber(bar.low);
      cols.get('close')![i] = qsNumber(bar.close);
      cols.get('volume')![i] = bar.volume !== null ? qsNumber(bar.volume) : qsNull();
    }

    // Build Series from aligned arrays
    for (const [colName, values] of alignedValues) {
      const s = new Series<QSValue>();
      for (let i = 0; i < values.length; i++) {
        s.setAtFrame(i, values[i] ?? qsNull());
      }
      this.columns.set(colName, s);
    }

    // Staleness column: primary bars elapsed since the visible secondary bar
    // first arrived; null where no value is visible (pre-arrival or expired).
    const ageSeries = new Series<QSValue>();
    for (let i = 0; i < primaryTimes.length; i++) {
      ageSeries.setAtFrame(i, visible[i] ? qsNumber(i - arrival[i]) : qsNull());
    }
    this.columns.set('age', ageSeries);
  }
}
