// ── QuantScript — DataFrame & FrameProxy ──────────────────────────────────────
// Replaces the old `bar.*` global namespace with a proper data abstraction.

import type { Candle } from './types.ts';
import { qsNumber, qsNull, type QSValue } from './environment.ts';

// ── Timeframe Parsing Utility ────────────────────────────────────────────────

/**
 * Parse a timeframe string (e.g. "1m", "5m", "1h", "1d", "1w", "1M")
 * into seconds. Supports: m(inutes), h(ours), d(ays), w(eeks), M(onths).
 */
export function timeframeToSeconds(tf: string): number {
  const suffix = tf.slice(-1);
  const value = parseInt(tf, 10);
  if (isNaN(value) || value <= 0) {
    throw new Error(`Invalid timeframe: '${tf}'`);
  }
  switch (suffix) {
    case 's': return value;
    case 'm': return value * 60;
    case 'h': return value * 3600;
    case 'd': return value * 86400;
    case 'w': return value * 604800;
    case 'M': return value * 2592000; // 30-day month
    default:  throw new Error(`Unknown timeframe suffix: '${suffix}'`);
  }
}

// ── DataFrame ────────────────────────────────────────────────────────────────

export class DataFrame {
  private columns: Map<string, number[]> = new Map();
  private _length: number;
  private _currentFrame: number = -1;

  constructor(bars: Candle[]) {
    this._length = bars.length;
    // Initialize standard OHLCV columns
    const time: number[] = [];
    const open: number[] = [];
    const high: number[] = [];
    const low: number[] = [];
    const close: number[] = [];
    const volume: number[] = [];
    const incomplete: number[] = [];

    for (const bar of bars) {
      time.push(bar.time);
      open.push(bar.open);
      high.push(bar.high);
      low.push(bar.low);
      close.push(bar.close);
      volume.push(bar.volume ?? NaN);
      incomplete.push(bar.incomplete ? 1 : 0);
    }

    this.columns.set('time', time);
    this.columns.set('open', open);
    this.columns.set('high', high);
    this.columns.set('low', low);
    this.columns.set('close', close);
    this.columns.set('volume', volume);
    this.columns.set('incomplete', incomplete);
  }

  get length(): number { return this._length; }
  get currentFrame(): number { return this._currentFrame; }
  get columnNames(): string[] { return Array.from(this.columns.keys()); }

  /**
   * Append bars to the DataFrame, extending all columns.
   * Used by the interpreter's append execution path.
   */
  extend(bars: Candle[]): void {
    const timeCol = this.columns.get('time')!;
    const openCol = this.columns.get('open')!;
    const highCol = this.columns.get('high')!;
    const lowCol = this.columns.get('low')!;
    const closeCol = this.columns.get('close')!;
    const volumeCol = this.columns.get('volume')!;
    const incompleteCol = this.columns.get('incomplete')!;

    for (const bar of bars) {
      timeCol.push(bar.time);
      openCol.push(bar.open);
      highCol.push(bar.high);
      lowCol.push(bar.low);
      closeCol.push(bar.close);
      volumeCol.push(bar.volume ?? NaN);
      incompleteCol.push(bar.incomplete ? 1 : 0);
    }
    this._length += bars.length;
  }

  /** Overwrite the standard OHLCV columns of an existing row (forming-bar completion). */
  updateRow(index: number, bar: Candle): void {
    this.columns.get('time')![index] = bar.time;
    this.columns.get('open')![index] = bar.open;
    this.columns.get('high')![index] = bar.high;
    this.columns.get('low')![index] = bar.low;
    this.columns.get('close')![index] = bar.close;
    this.columns.get('volume')![index] = bar.volume ?? NaN;
    this.columns.get('incomplete')![index] = bar.incomplete ? 1 : 0;
  }

  /** Add or replace a column. */
  setColumn(name: string, values: number[]): void {
    if (values.length !== this._length) {
      throw new Error(`Column '${name}' length ${values.length} does not match DataFrame length ${this._length}`);
    }
    this.columns.set(name, values);
  }

  /** Get a raw column array. */
  getColumn(name: string): number[] | undefined {
    return this.columns.get(name);
  }

  /** Get a single value from a column at a specific frame index. */
  getValue(column: string, frameIndex: number): number | undefined {
    const col = this.columns.get(column);
    if (!col || frameIndex < 0 || frameIndex >= this._length) return undefined;
    return col[frameIndex];
  }

  /** Get derived bar variables (hl2, hlc3, hlcc4, ohlc4) for a given frame index. */
  getDerivedColumns(frameIndex: number): Map<string, QSValue> {
    const h = this.getValue('high', frameIndex);
    const l = this.getValue('low', frameIndex);
    const c = this.getValue('close', frameIndex);
    const o = this.getValue('open', frameIndex);
    const derived = new Map<string, QSValue>();
    if (h !== undefined && l !== undefined) derived.set('hl2', qsNumber((h + l) / 2));
    if (h !== undefined && l !== undefined && c !== undefined) derived.set('hlc3', qsNumber((h + l + c) / 3));
    if (h !== undefined && l !== undefined && c !== undefined) derived.set('hlcc4', qsNumber((h + l + c + c) / 4));
    if (o !== undefined && h !== undefined && l !== undefined && c !== undefined) derived.set('ohlc4', qsNumber((o + h + l + c) / 4));
    return derived;
  }

  /** Get a historical value: column[frameIndex - offset]. */
  getHistorical(column: string, frameIndex: number, offset: number): number | undefined {
    return this.getValue(column, frameIndex - offset);
  }

  /** Advance the current frame pointer. */
  advanceFrame(frameIndex: number): void {
    this._currentFrame = frameIndex;
  }

  /** Create a FrameProxy for the current frame. */
  proxy(): FrameProxy {
    return new FrameProxy(this, this._currentFrame);
  }

  /** Iterator support for `for...of`. */
  *[Symbol.iterator](): Iterator<FrameProxy> {
    for (let i = 0; i < this._length; i++) {
      this._currentFrame = i;
      yield new FrameProxy(this, i);
    }
  }

  // ── Time Alignment & Forward Fill ─────────────────────────────────────────

  /**
   * Align the DataFrame to a regular time grid defined by `timeframe`.
   *
   * 1. Generates the expected timestamp grid starting from the first candle's
   *    time, stepping by the timeframe interval, up to the last candle's time.
   * 2. For each grid timestamp, finds the matching candle. If no exact match
   *    exists and `ffill` is true, forward-fills from the most recent prior
   *    candle (using its close for OHLC, preserving volume as 0).
   * 3. Rebuilds all columns (including any custom columns added by the script)
   *    to match the aligned length.
   *
   * Returns this DataFrame for chaining.
   */
  alignToTimeframe(timeframe: string, ffill: boolean = true): this {
    const barSeconds = timeframeToSeconds(timeframe);
    const timeCol = this.columns.get('time');
    if (!timeCol || timeCol.length === 0) return this;

    const startTime = timeCol[0];
    const endTime = timeCol[timeCol.length - 1];

    // Build a lookup: timestamp → row index
    const indexByTime = new Map<number, number>();
    for (let i = 0; i < timeCol.length; i++) {
      indexByTime.set(timeCol[i], i);
    }

    // Generate the expected grid
    const gridTimes: number[] = [];
    for (let t = startTime; t <= endTime; t += barSeconds) {
      gridTimes.push(t);
    }

    // If the grid is the same length as the data and all timestamps match,
    // no alignment needed — early return.
    if (gridTimes.length === this._length) {
      const allMatch = gridTimes.every((t, i) => t === timeCol[i]);
      if (allMatch) return this;
    }

    // Collect all column names (including custom ones)
    const colNames = Array.from(this.columns.keys());

    // Build aligned columns
    const alignedColumns = new Map<string, number[]>();
    for (const name of colNames) {
      alignedColumns.set(name, []);
    }

    let lastKnownIdx = -1;

    for (const gridTime of gridTimes) {
      const exactIdx = indexByTime.get(gridTime);

      if (exactIdx !== undefined) {
        // Exact match — copy all column values
        for (const name of colNames) {
          const col = this.columns.get(name)!;
          alignedColumns.get(name)!.push(col[exactIdx]);
        }
        lastKnownIdx = exactIdx;
      } else if (ffill && lastKnownIdx >= 0) {
        // Forward-fill: use last known close for OHLC, 0 for volume/time
        for (const name of colNames) {
          const col = this.columns.get(name)!;
          const aligned = alignedColumns.get(name)!;
          if (name === 'time') {
            aligned.push(gridTime);
          } else if (name === 'volume') {
            aligned.push(0);
          } else if (name === 'close') {
            // Use last known close
            aligned.push(col[lastKnownIdx]);
          } else if (name === 'open' || name === 'high' || name === 'low') {
            // For ffill, OHLC all become the last known close
            const closeCol = this.columns.get('close')!;
            aligned.push(closeCol[lastKnownIdx]);
          } else {
            // Custom columns: forward-fill from last known value
            aligned.push(col[lastKnownIdx]);
          }
        }
      } else if (!ffill) {
        // Skip this grid timestamp — no data and no fill
        continue;
      }
      // If ffill but lastKnownIdx < 0, we have no prior data to fill from — skip
    }

    // Replace internal state
    this.columns = alignedColumns;
    this._length = alignedColumns.get('time')!.length;
    this._currentFrame = -1;

    return this;
  }

  // ── Fill & Interpolation (pandas-style) ──────────────────────────────────

  /**
   * Forward-fill NaN values in all numeric columns.
   * Propagates the last valid observation forward to fill gaps.
   * For OHLCV columns, uses pandas-like semantics:
   * - close → last valid close
   * - open/high/low → last valid close (flat bar)
   * - volume → 0
   * - other columns → last valid value
   *
   * Returns this DataFrame for chaining.
   */
  ffill(): this {
    const colNames = Array.from(this.columns.keys());
    const closeCol = this.columns.get('close');

    for (const name of colNames) {
      const col = this.columns.get(name)!;
      let lastValid = NaN;

      for (let i = 0; i < col.length; i++) {
        if (isNaN(col[i])) {
          // Fill with last valid value (or OHLC-specific logic)
          if (name === 'volume') {
            col[i] = 0;
          } else if (name === 'close' && !isNaN(lastValid)) {
            col[i] = lastValid;
          } else if ((name === 'open' || name === 'high' || name === 'low') && closeCol && !isNaN(closeCol[i])) {
            // Use the (possibly just-filled) close value
            col[i] = closeCol[i];
          } else if (!isNaN(lastValid)) {
            col[i] = lastValid;
          }
          // If no lastValid, leave as NaN (no prior data to fill from)
        } else {
          lastValid = col[i];
        }
      }
    }

    return this;
  }

  /**
   * Backward-fill NaN values in all numeric columns.
   * Propagates the next valid observation backward to fill gaps.
   * For OHLCV columns, uses pandas-like semantics:
   * - open → next valid open
   * - high/low/close → next valid close
   * - volume → 0
   * - other columns → next valid value
   *
   * Returns this DataFrame for chaining.
   */
  bfill(): this {
    const colNames = Array.from(this.columns.keys());
    const openCol = this.columns.get('open');

    // Process in reverse
    for (const name of colNames) {
      const col = this.columns.get(name)!;
      let nextValid = NaN;

      for (let i = col.length - 1; i >= 0; i--) {
        if (isNaN(col[i])) {
          if (name === 'volume') {
            col[i] = 0;
          } else if ((name === 'high' || name === 'low' || name === 'close') && !isNaN(nextValid)) {
            col[i] = nextValid;
          } else if (name === 'open' && openCol) {
            // Use the next valid open
            const nextOpen = openCol[i + 1];
            col[i] = (i + 1 < openCol.length && !isNaN(openCol[i + 1])) ? openCol[i + 1] : (isNaN(nextValid) ? NaN : nextValid);
          } else if (!isNaN(nextValid)) {
            col[i] = nextValid;
          }
        } else {
          nextValid = col[i];
        }
      }
    }

    return this;
  }

  /**
   * Linear interpolation for NaN values in all numeric columns.
   * Fills gaps by linearly interpolating between the surrounding valid values.
   * Edge NaN values (no valid value on one side) are left as NaN.
   *
   * Returns this DataFrame for chaining.
   */
  interpolate(): this {
    for (const [, col] of this.columns) {
      for (let i = 0; i < col.length; i++) {
        if (!isNaN(col[i])) continue;

        // Find previous valid value
        let prevIdx = -1;
        for (let j = i - 1; j >= 0; j--) {
          if (!isNaN(col[j])) { prevIdx = j; break; }
        }

        // Find next valid value
        let nextIdx = -1;
        for (let j = i + 1; j < col.length; j++) {
          if (!isNaN(col[j])) { nextIdx = j; break; }
        }

        // Interpolate if we have both bounds
        if (prevIdx >= 0 && nextIdx >= 0) {
          const ratio = (i - prevIdx) / (nextIdx - prevIdx);
          col[i] = col[prevIdx] + ratio * (col[nextIdx] - col[prevIdx]);
        }
        // Edge NaN — leave as-is (no interpolation possible)
      }
    }

    return this;
  }

  // ── Resampling ───────────────────────────────────────────────────────────

  /**
   * Resample the DataFrame to a different timeframe by aggregating OHLCV data.
   * For example, resample from 1m to 5m bars.
   *
   * Aggregation rules (standard OHLCV):
   * - open: first open in the group
   * - high: max high in the group
   * - low: min low in the group
   * - close: last close in the group
   * - volume: sum of volumes in the group
   * - time: timestamp of the first bar in the group
   *
   * Custom columns (if any) are aggregated using the last value in the group.
   *
   * Returns a new DataFrame with the resampled data.
   */
  resample(targetTimeframe: string): DataFrame {
    const targetSeconds = timeframeToSeconds(targetTimeframe);
    const timeCol = this.columns.get('time');
    if (!timeCol || timeCol.length === 0) return new DataFrame([]);

    // Group bars by target timeframe bucket
    const groups: number[][] = []; // each group is an array of source indices
    let currentBucket = Math.floor(timeCol[0] / targetSeconds);
    let currentGroup: number[] = [0];

    for (let i = 1; i < this._length; i++) {
      const bucket = Math.floor(timeCol[i] / targetSeconds);
      if (bucket === currentBucket) {
        currentGroup.push(i);
      } else {
        groups.push(currentGroup);
        currentGroup = [i];
        currentBucket = bucket;
      }
    }
    if (currentGroup.length > 0) groups.push(currentGroup);

    // Build resampled columns
    const colNames = Array.from(this.columns.keys());
    const resampledColumns = new Map<string, number[]>();
    for (const name of colNames) {
      resampledColumns.set(name, []);
    }

    for (const group of groups) {
      for (const name of colNames) {
        const col = this.columns.get(name)!;
        const resampled = resampledColumns.get(name)!;

        if (name === 'time') {
          resampled.push(col[group[0]]); // first timestamp
        } else if (name === 'open') {
          resampled.push(col[group[0]]); // first open
        } else if (name === 'high') {
          let max = -Infinity;
          for (const idx of group) { if (col[idx] > max) max = col[idx]; }
          resampled.push(max);
        } else if (name === 'low') {
          let min = Infinity;
          for (const idx of group) { if (col[idx] < min) min = col[idx]; }
          resampled.push(min);
        } else if (name === 'close') {
          resampled.push(col[group[group.length - 1]]); // last close
        } else if (name === 'volume') {
          let sum = 0;
          let hasVolume = false;
          for (const idx of group) {
            if (!isNaN(col[idx])) { sum += col[idx]; hasVolume = true; }
          }
          resampled.push(hasVolume ? sum : NaN);
        } else {
          // Custom columns: last value in group
          resampled.push(col[group[group.length - 1]]);
        }
      }
    }

    // Build a new DataFrame from the resampled columns
    const candles: Candle[] = [];
    const times = resampledColumns.get('time')!;
    const opens = resampledColumns.get('open')!;
    const highs = resampledColumns.get('high')!;
    const lows = resampledColumns.get('low')!;
    const closes = resampledColumns.get('close')!;
    const volumes = resampledColumns.get('volume')!;
    const incompletes = resampledColumns.get('incomplete');

    for (let i = 0; i < times.length; i++) {
      candles.push({
        time: times[i],
        open: opens[i],
        high: highs[i],
        low: lows[i],
        close: closes[i],
        volume: isNaN(volumes[i]) ? null : volumes[i],
        ...(incompletes && incompletes[i] ? { incomplete: true } : {}),
      });
    }

    const df = new DataFrame(candles);

    // Copy custom columns (non-OHLCV) from resampled data
    for (const name of colNames) {
      if (!['time', 'open', 'high', 'low', 'close', 'volume'].includes(name)) {
        df.setColumn(name, resampledColumns.get(name)!);
      }
    }

    return df;
  }
}

// ── FrameProxy ───────────────────────────────────────────────────────────────
// Wraps a DataFrame + frame index. Provides per-frame access to column values.

export class FrameProxy {
  private df: DataFrame;
  private index: number;

  constructor(df: DataFrame, index: number) {
    this.df = df;
    this.index = index;
  }

  get frameIndex(): number { return this.index; }

  /** Get the value of a column at this frame. Returns QSValue. */
  get(column: string): QSValue {
    const val = this.df.getValue(column, this.index);
    if (val === undefined || isNaN(val)) return qsNull();
    return qsNumber(val);
  }

  /** Get a historical value: column[currentFrame - offset]. Returns QSValue. */
  getHistorical(column: string, offset: number): QSValue {
    const val = this.df.getHistorical(column, this.index, offset);
    if (val === undefined || isNaN(val)) return qsNull();
    return qsNumber(val);
  }

  /** Convert to QSValue object with all columns and derived bar variables as fields. */
  toQSObject(): QSValue {
    const fields = new Map<string, QSValue>();
    for (const name of this.df.columnNames) {
      const val = this.df.getValue(name, this.index);
      fields.set(name, val !== undefined && !isNaN(val) ? qsNumber(val) : qsNull());
    }
    // Include derived bar variables (hl2, hlc3, hlcc4, ohlc4)
    for (const [name, val] of this.df.getDerivedColumns(this.index)) {
      fields.set(name, val);
    }
    return { kind: 'object', fields };
  }
}
