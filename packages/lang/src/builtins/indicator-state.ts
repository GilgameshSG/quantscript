// ── QuantScript — Indicator State for Incremental Computation ────────────────
// Provides state types and circular-buffer helpers that let ta.* builtins
// compute incrementally (seed once, step per bar) instead of recomputing from
// scratch at every bar.  State objects live in RuntimeContext and are keyed by
// a stable identity string (function + params + source series).

import type { QSValue } from '../environment.ts';
import { qsNumber, qsNull, isNull, toNumber } from '../environment.ts';
import type { Series } from '../series.ts';

// ── Default history buffer depth ─────────────────────────────────────────────
// Covers 99% of real scripts.  If .get(offset) is called with offset > depth
// the caller should fall back to the stateless recompute.
export const DEFAULT_HISTORY_DEPTH = 256;

// ── Base IndicatorState ──────────────────────────────────────────────────────

export interface IndicatorState {
  /** Bar index of the last computation (-1 = unseeded). */
  lastBarIndex: number;

  /** Circular buffer of computed values (newest at head). */
  history: (number | null)[];
  /** Extra per-output buffers for multi-output indicators (channel 1+).
   *  Share historyHead/historyCount with the primary buffer — all channels
   *  are written together via pushHistoryMulti. */
  channels?: (number | null)[][];
  /** Buffer capacity. */
  historyLen: number;
  /** Next write position in the circular buffer. */
  historyHead: number;
  /** Number of values written so far (capped at historyLen). */
  historyCount: number;

  // ── Per-type fields (discriminated by `kind`) ──
  kind: string;
  [key: string]: unknown;
}

// ── Circular-buffer helpers ──────────────────────────────────────────────────

/** Create a new state with an appropriately sized history buffer. */
export function createState(
  barIndex: number,
  historyLen: number = DEFAULT_HISTORY_DEPTH,
  kind: string = 'generic',
): IndicatorState {
  return {
    lastBarIndex: barIndex,
    history: new Array<number | null>(historyLen).fill(null),
    historyLen,
    historyHead: 0,
    historyCount: 0,
    kind,
  };
}

/** Push a value into the circular history buffer (overwrites oldest). */
export function pushHistory(state: IndicatorState, value: number | null): void {
  state.history[state.historyHead] = value;
  state.historyHead = (state.historyHead + 1) % state.historyLen;
  if (state.historyCount < state.historyLen) state.historyCount++;
}

/**
 * Push one value per output channel at the same bar slot (multi-output
 * indicators). values[0] goes to the primary history, values[c] to channel c.
 * All channels advance together so offsets stay bar-aligned.
 */
export function pushHistoryMulti(state: IndicatorState, values: (number | null)[]): void {
  state.history[state.historyHead] = values[0] ?? null;
  if (values.length > 1) {
    if (!state.channels) state.channels = [];
    for (let c = 1; c < values.length; c++) {
      let buf = state.channels[c - 1];
      if (!buf) {
        buf = new Array<number | null>(state.historyLen).fill(null);
        state.channels[c - 1] = buf;
      }
      buf[state.historyHead] = values[c] ?? null;
    }
  }
  state.historyHead = (state.historyHead + 1) % state.historyLen;
  if (state.historyCount < state.historyLen) state.historyCount++;
}

/**
 * Read from history: offset 0 = most recent, offset 1 = one bar before, etc.
 * channel selects the output line (0 = primary). Returns null if the offset
 * is beyond available data or the channel was never written.
 */
export function readHistory(state: IndicatorState, offset: number, channel = 0): number | null {
  if (offset < 0 || offset >= state.historyCount) return null;
  // head points to the NEXT write slot, so the most recent value is at (head - 1).
  const idx = (state.historyHead - 1 - offset + state.historyLen) % state.historyLen;
  if (channel === 0) return state.history[idx];
  return state.channels?.[channel - 1]?.[idx] ?? null;
}

// ── QSValue bridge ───────────────────────────────────────────────────────────

/** Convert a history value to a QSValue (number or NaN for unavailable). */
export function historyToQS(val: number | null): QSValue {
  if (val === null) return qsNumber(NaN);
  return qsNumber(val);
}

// ── Series identity helper ───────────────────────────────────────────────────

/**
 * Produce a stable identity string for a source series.
 * Column series (close, open, etc.) are identified by the _columnId tag
 * set by the interpreter.  For other series we fall back to object identity
 * via a WeakMap-assigned numeric ID.
 */
let _seriesIdCounter = 0;
const _seriesIdMap = new WeakMap<object, number>();

export function seriesId(series: Series<QSValue> | null): string {
  if (!series) return '?';
  // If the series has been tagged with a column name, use it.
  const colId = (series as any)._columnId as string | undefined;
  if (colId) return colId;
  // Otherwise assign a numeric ID.
  let id = _seriesIdMap.get(series);
  if (id === undefined) {
    id = ++_seriesIdCounter;
    _seriesIdMap.set(series, id);
  }
  return `s${id}`;
}

/** Tag a Series with a stable column identity (called by the interpreter). */
export function tagSeriesColumn(series: Series<QSValue>, columnName: string): void {
  (series as any)._columnId = columnName;
}

/** Reset the series ID counter (for testing). */
export function resetSeriesIds(): void {
  _seriesIdCounter = 0;
}

// ── Window Buffer ────────────────────────────────────────────────────────────
// Circular buffer for source values used by window-based indicators.
// Stores the last `capacity` input values so the indicator can recompute
// from the buffer instead of scanning the series each bar.

export class WindowBuffer {
  private buf: Float64Array;
  private head = 0;   // next write position
  private count = 0;  // values written so far (capped at capacity)
  readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.buf = new Float64Array(capacity).fill(NaN);
  }

  /** Push a new value (overwrites oldest). */
  push(value: number): void {
    this.buf[this.head] = value;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  /** Read at logical index: 0 = newest, 1 = one-before-newest, etc. */
  get(offset: number): number {
    if (offset < 0 || offset >= this.count) return NaN;
    const idx = (this.head - 1 - offset + this.capacity) % this.capacity;
    return this.buf[idx];
  }

  /** Number of values stored (capped at capacity). */
  get length(): number { return this.count; }

  /** Iterate from newest (0) to oldest. */
  *[Symbol.iterator](): IterableIterator<number> {
    for (let i = 0; i < this.count; i++) yield this.get(i);
  }
}
