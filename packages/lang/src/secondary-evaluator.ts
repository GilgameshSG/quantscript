// ── QuantScript — SecondaryEvaluator ────────────────────────────────────────────
// Evaluates expressions on secondary timeframe bars, then aligns the result
// to the primary timeline (closed-bar visibility by default, no lookahead).
// This is the core engine for data.loadCandles() callbacks.
//
// The key insight: ta.sma(source, len) extracts source.series via getSeries(),
// then calls series.get(offset) for historical values. If we provide a QSValue
// whose .series points to the RAW secondary Series (not aligned), ta.*
// functions naturally compute on native secondary bars.
//
// Usage:
//   1. Host/interpreter creates SecondaryEvaluator(getEnv, candleSeries, log?)
//   2. evaluate(callback) runs the callback over all secondary bars
//   3. alignToPrimary() maps results to the primary timeline (scalar or
//      multi-column object results, with fill/fillLimit control)

import type { CandleSeries, Candle } from './types.ts';
import type { QSValue, QSCallable, ExecutionContext } from './environment.ts';
import { qsNumber, qsNull, resolveValue } from './environment.ts';
import { Series } from './series.ts';
import type { Environment } from './environment.ts';
import {
  type FeedAlignOptions,
  DEFAULT_FEED_ALIGN_OPTIONS,
  matchSecondaryIndices,
  buildFillMask,
  feedTimeframeSeconds,
} from './feed-accessor.ts';

/** Standard OHLCV column names for secondary bar data. */
const OHLCV_COLUMNS = ['open', 'high', 'low', 'close', 'volume'] as const;

/** Aligned callback result: a single scalar series or named column series. */
export type AlignedSecurityResult =
  | { mode: 'scalar'; series: Series<QSValue> }
  | { mode: 'object'; columns: Map<string, Series<QSValue>> };

/**
 * Drop a callback result's stale .series before storing it on the aligned
 * primary timeline (issue #96). The callback value carries .series pointing at
 * the RAW secondary Series; keeping it would make a historical read of the
 * aligned value (h1[1]) look back through the secondary timeline again, so
 * h1[1][1] returns h1[1] instead of h1[2]. Stripping it lets the evaluator
 * attach a shifted view of the ALIGNED series for further lookback.
 */
function stripSeries(v: QSValue): QSValue {
  if ((v.kind === 'number' || v.kind === 'boolean') && v.series) {
    return { ...v, series: undefined };
  }
  return v;
}

/**
 * SecondaryEvaluator runs a mini frame-iteration loop over secondary bars,
 * evaluating a user callback at each frame. The callback receives a QSValue
 * with OHLCV fields carrying .series references to raw secondary Series,
 * enabling ta.* functions to compute on native secondary bars.
 */
export class SecondaryEvaluator {
  /** Raw column Series indexed to the secondary timeline. */
  private rawColumns: Map<string, Series<QSValue>> = new Map();

  /** Secondary bar timestamps for alignment mapping. */
  private secondaryTimes: number[];

  /** The secondary candle data. */
  private candles: Candle[];

  /** The secondary timeframe in seconds. */
  private timeframeSeconds: number;

  constructor(
    private getEnv: () => Environment,
    private candleSeries: CandleSeries,
    private log?: (message: string) => void,
  ) {
    this.candles = candleSeries.candles;
    this.secondaryTimes = this.candles.map(c => c.time);
    this.timeframeSeconds = feedTimeframeSeconds(candleSeries.timeframe);
    this.buildRawColumns();
  }

  /** Get the raw column Series for a specific column. */
  getRawColumnSeries(column: string): Series<QSValue> | undefined {
    return this.rawColumns.get(column);
  }

  /** Get the secondary bar timestamps. */
  getSecondaryTimes(): number[] {
    return this.secondaryTimes;
  }

  /**
   * Evaluate a callback expression over all secondary bars.
   * Returns a Series indexed to the secondary timeline.
   *
   * At each secondary bar i:
   *   1. Advance all raw column Series to frame i
   *   2. Build callback parameter with .series = raw secondary Series
   *   3. Call the callback, collect result
   *   4. Store result at frame i in resultSeries
   */
  async evaluate(callback: QSCallable): Promise<Series<QSValue>> {
    const resultSeries = new Series<QSValue>();
    const env = this.getEnv().child();

    for (let i = 0; i < this.candles.length; i++) {
      // 1. Advance all raw column Series to frame i
      for (const [, col] of this.rawColumns) {
        col.advanceFrame(i);
      }

      // 2. Build callback parameter: QSValue with OHLCV fields,
      //    each carrying .series = raw secondary Series
      const candleArg = this.buildCandleArg(i);

      // 3. Call the callback with the candle arg
      const candleTime = this.candles[i]?.time ?? 0;
      const ctx: ExecutionContext = {
        frameIndex: i,
        isHistorical: true,
        isRealtime: false,
        lastFrameIndex: Math.max(0, i - 1),
        time: candleTime,
        timenow: candleTime,
        symbol: this.candleSeries.instrument.symbol,
        timeframe: this.candleSeries.timeframe,
        log: () => {},
      };
      const result = await callback([candleArg], ctx);

      // 4. Resolve the result (handle Promise, extract value)
      const resolved = result instanceof Promise ? await result : result;
      const finalVal = resolveValue(resolved);

      // 5. Store result at frame i
      resultSeries.setAtFrame(i, finalVal);
      resultSeries.advanceFrame(i);
    }

    return resultSeries;
  }

  /**
   * Align a result Series from the secondary timeline to the primary timeline.
   *
   * Visibility: secondary bar j is visible at primary bar i iff the secondary
   * bar is fully closed as of the primary bar's close (lookahead off) — see
   * matchSecondaryIndices(). Fill semantics per options (ffill / none /
   * fillLimit).
   *
   * Scalar/boolean results produce a single aligned Series. If any frame's
   * result is an object, the result is treated as multi-column: the union of
   * field keys across frames becomes named column Series (missing keys → null).
   *
   * @param resultSeries - Expression results indexed to secondary timeline
   * @param primaryTimes - Primary bar timestamps
   * @param options - Alignment/fill options
   * @param primaryTfSeconds - Primary timeframe in seconds
   */
  alignToPrimary(
    resultSeries: Series<QSValue>,
    primaryTimes: number[],
    options: FeedAlignOptions = DEFAULT_FEED_ALIGN_OPTIONS,
    primaryTfSeconds: number = 3600,
  ): AlignedSecurityResult {
    const matched = matchSecondaryIndices(
      this.secondaryTimes,
      this.timeframeSeconds,
      primaryTimes,
      primaryTfSeconds,
      options.lookahead,
    );
    const visible = buildFillMask(matched, options);

    // Detect multi-column (object) results across secondary frames
    let hasObject = false;
    for (let i = 0; i < this.candles.length; i++) {
      if (resultSeries.getAtFrame(i)?.kind === 'object') {
        hasObject = true;
        break;
      }
    }

    if (!hasObject) {
      const aligned = new Series<QSValue>();
      for (let i = 0; i < primaryTimes.length; i++) {
        if (visible[i]) {
          aligned.setAtFrame(i, stripSeries(resultSeries.getAtFrame(matched[i]) ?? qsNull()));
        } else {
          aligned.setAtFrame(i, qsNull());
        }
      }
      return { mode: 'scalar', series: aligned };
    }

    // Multi-column: union of field keys across all object frames
    const keys: string[] = [];
    const keySet = new Set<string>();
    let mixedFrames = 0;
    for (let i = 0; i < this.candles.length; i++) {
      const val = resultSeries.getAtFrame(i);
      if (!val || val.kind === 'null') continue;
      if (val.kind === 'object' && val.fields) {
        for (const k of val.fields.keys()) {
          if (!keySet.has(k)) {
            keySet.add(k);
            keys.push(k);
          }
        }
      } else {
        mixedFrames++;
      }
    }
    if (mixedFrames > 0) {
      this.log?.(
        `[data.loadCandles] Callback returned mixed scalar/object results (${mixedFrames} scalar frame(s) treated as null in column mode)`,
      );
    }

    const columns = new Map<string, Series<QSValue>>();
    for (const key of keys) {
      const col = new Series<QSValue>();
      for (let i = 0; i < primaryTimes.length; i++) {
        let val: QSValue = qsNull();
        if (visible[i]) {
          const src = resultSeries.getAtFrame(matched[i]);
          if (src && src.kind === 'object' && src.fields) {
            val = src.fields.get(key) ?? qsNull();
          }
        }
        col.setAtFrame(i, stripSeries(val));
      }
      columns.set(key, col);
    }
    return { mode: 'object', columns };
  }

  /**
   * Get the current value at the latest secondary frame.
   * Used when no callback is provided (default to close).
   */
  getDefaultResult(): QSValue {
    const closeSeries = this.rawColumns.get('close');
    if (!closeSeries || this.candles.length === 0) return qsNull();
    closeSeries.advanceFrame(this.candles.length - 1);
    return closeSeries.get(0) ?? qsNull();
  }

  // ── Private ──────────────────────────────────────────────────────────────────

  /**
   * Build raw column Series from secondary candle data.
   * Each Series is indexed to the secondary timeline (frame 0 = first bar).
   */
  private buildRawColumns(): void {
    for (const col of OHLCV_COLUMNS) {
      const s = new Series<QSValue>();
      for (let i = 0; i < this.candles.length; i++) {
        const candle = this.candles[i];
        const val = candle[col as keyof Candle];
        if (val != null && typeof val === 'number') {
          s.setAtFrame(i, qsNumber(val));
        } else {
          s.setAtFrame(i, qsNull());
        }
      }
      this.rawColumns.set(col, s);
    }
  }

  /**
   * Build a QSValue for the callback parameter at a specific secondary frame.
   * Each OHLCV field carries .series pointing to the RAW secondary Series.
   */
  private buildCandleArg(frameIndex: number): QSValue {
    const fields = new Map<string, QSValue>();

    for (const [colName, colSeries] of this.rawColumns) {
      const val = colSeries.getAtFrame(frameIndex);
      if (val && val.kind === 'number') {
        // KEY: .series points to the RAW secondary Series
        fields.set(colName, { kind: 'number', value: val.value, series: colSeries });
      } else {
        fields.set(colName, qsNull());
      }
    }

    return { kind: 'object', fields };
  }
}
