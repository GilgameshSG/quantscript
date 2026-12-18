// ── QuantScript — FrameModel ──────────────────────────────────────────────
// The Single Source of Truth (SOT) for a QuantScript execution session.
// Contains three logically separated sections:
//   - input:   immutable raw data (candles, metadata)
//   - outputs: everything the script produces (chart, trades, logs, etc.)
//   - state:   execution lifecycle + engine-internal derived state
//
// FrameModel is both a data container and an event emitter. Applications
// create it, interpreters write to it, and renderers subscribe to it.

import type { Candle, CandleSeries } from './types.ts';
import type { ChartData } from './builtins/chart.ts';
import { createChartData } from './builtins/chart.ts';
import type { TradingResult, TradeEvent } from './trading/types.ts';
import type {
  ScriptMetadata, SerializableInputDefinition,
  SerializableLogEntry, ConsoleOutput, ExecutionResult,
} from './renderers/types.ts';
import type { JournalOutput } from '@quantscript/journal';
import { DataFrame } from './dataframe.ts';

// ── Execution State FSM ──────────────────────────────────────────────────

export type ExecutionState = 'idle' | 'running' | 'done' | 'error';

// ── Events ───────────────────────────────────────────────────────────────

export type FrameModelEvent =
  | 'candles'          // candle data changed (set/prepend/append/update)
  | 'data'             // generic data changed (via setData)
  | 'execution-start'  // script execution beginning
  | 'execution-end'    // script execution finished (done or error)
  | 'frame-update'     // per-frame iteration progress during execution
  | 'clear';           // full reset

// ── Event Payloads ────────────────────────────────────────────────────────

/** Describes what kind of candle mutation occurred. */
export type CandleChangeType = 'set' | 'prepend' | 'append' | 'update';

/** Payload emitted with 'candles' events. */
export interface CandleChangePayload {
  type: CandleChangeType;
  /** Number of bars that matched existing timestamps (updates). */
  updates?: number;
  /** Number of bars with new timestamps. */
  newCount?: number;
  /** The actual candle objects that were added/updated (for append/update only). */
  candles?: Candle[];
}

/** Payload emitted with 'data' events for generic data. */
export interface DataChangePayload {
  type: 'set';
}

/** Payload emitted with 'frame-update' events during iteration. */
export interface FrameUpdatePayload {
  frameIndex: number;
}

/** Discriminated union of all possible event payloads. */
export type FrameModelEventPayload =
  | CandleChangePayload
  | DataChangePayload
  | FrameUpdatePayload
  | undefined;

export type FrameModelListener = (
  event: FrameModelEvent,
  model: FrameModel,
  payload?: FrameModelEventPayload,
) => void;

// ── Input Section ────────────────────────────────────────────────────────

export interface FrameModelInput {
  /**
   * The loaded candle series (instrument + candles + metadata).
   * Null until the first `setCandles()` call.
   */
  series: CandleSeries | null;
  /**
   * The active DataFrame for iteration, derived from the latest data.
   * Populated by setCandles() and setData().
   */
  dataframe: DataFrame | null;
  /**
   * Data-type-agnostic metadata (instrument, timeframe, source, etc.).
   * Populated by setCandles() and setData().
   */
  metadata: Record<string, unknown>;
  /**
   * Named secondary data feeds (from data.loadCandles() calls).
   * Each feed is a CandleSeries aligned to the primary timeline via FeedAccessor.
   */
  feeds: Map<string, CandleSeries>;
}

// ── Outputs Section ──────────────────────────────────────────────────────

export interface FrameModelOutputs {
  /** Chart visualization data (plots, hlines, shapes, bgcolors, panes). */
  chart: ChartData;
  /** Trade events from strategy execution. */
  trades: TradeEvent[];
  /** Trading results (strategy mode only). */
  trading: TradingResult | null;
  /** Input definitions registered during execution. */
  inputs: SerializableInputDefinition[];
  /** Console output (stdout/stderr lines). */
  console: ConsoleOutput;
  /** Structured log entries from execution. */
  logs: SerializableLogEntry[];
  /** Run Journal output (JSONL lines, file path, event count). */
  journal: JournalOutput;
}

// ── State Section ────────────────────────────────────────────────────────

export interface FrameModelState {
  /** Current execution lifecycle state. */
  executionState: ExecutionState;
  /** Script metadata (name, mode, versions). Null until first execution. */
  scriptMetadata: ScriptMetadata | null;
  /** Monotonically increasing version bumped on each execution. */
  scriptVersion: number;
  /** Number of runtime errors. */
  errorCount: number;
  /** Wall-clock execution duration in ms (0 if not yet executed). */
  executionTimeMs: number;
  /** Number of frames iterated in the last execution. */
  framesExecuted: number;
  /** Total frames in the DataFrame. */
  totalFrames: number;
}

// ── FrameModel ────────────────────────────────────────────────────────────

export class FrameModel {
  input: FrameModelInput;
  outputs: FrameModelOutputs;
  state: FrameModelState;

  private listeners: FrameModelListener[] = [];

  constructor() {
    this.input = { series: null, dataframe: null, metadata: {}, feeds: new Map() };
    this.outputs = {
      chart: createChartData(),
      trades: [],
      trading: null,
      inputs: [],
      console: { stdout: [], stderr: [] },
      logs: [],
      journal: { runId: '', filePath: null, lines: [], eventCount: 0 },
    };
    this.state = {
      executionState: 'idle',
      scriptMetadata: null,
      scriptVersion: 0,
      errorCount: 0,
      executionTimeMs: 0,
      framesExecuted: 0,
      totalFrames: 0,
    };
  }

  // ── Candle Operations ───────────────────────────────────────────────

  /** Replace the entire candle series (e.g. on fresh fetch). Clears computed outputs. */
  setCandles(series: CandleSeries): void {
    // Clear isCurrent on all candles (full replacement — nothing is "new")
    for (const c of series.candles) {
      c.isCurrent = false;
    }
    this.input.series = series;
    // Derive the active DataFrame from candle data for generic compatibility
    this.input.dataframe = new DataFrame(series.candles);
    this.input.metadata = {
      symbol: series.instrument.symbol,
      timeframe: series.timeframe,
      source: series.source,
    };
    this.state.executionState = 'idle';
    this.clearComputedOutputs();
    this.emit('candles', { type: 'set' });
  }

  /**
   * Add a named secondary data feed (from data.loadCandles()).
   * The feed is stored alongside the primary candle series.
   * Forward-fill alignment is handled by the interpreter's FeedAccessor.
   */
  addFeed(name: string, series: CandleSeries): void {
    this.input.feeds.set(name, series);
  }

  /**
   * Set a generic DataFrame (non-OHLCV data).
   * Replaces the current data with arbitrary columnar data.
   * Clears the CandleSeries reference — onNewCandle will not fire for this data.
   */
  setData(df: DataFrame, meta?: Record<string, unknown>): void {
    this.input.series = null;
    this.input.dataframe = df;
    this.input.metadata = meta ?? {};
    this.state.executionState = 'idle';
    this.clearComputedOutputs();
    this.emit('data', { type: 'set' });
  }

  /** Prepend historical candles (e.g. on pan-left history load). */
  prependCandles(bars: Candle[]): void {
    if (bars.length === 0 || !this.input.series) return;
    // Clear isCurrent on prepended bars (historical data, not live edge)
    for (const c of bars) {
      c.isCurrent = false;
    }
    const existingTimes = new Set(this.input.series.candles.map(c => c.time));
    let updates = 0;
    let newCount = 0;
    for (const bar of bars) {
      if (existingTimes.has(bar.time)) updates++;
      else newCount++;
    }
    this.input.series.candles = [...bars, ...this.input.series.candles];
    // Recreate the dataframe from scratch since prepend shifts all indices
    this.input.dataframe = new DataFrame(this.input.series.candles);
    this.state.executionState = 'idle';
    this.clearComputedOutputs();
    this.emit('candles', { type: 'prepend', updates, newCount });
  }

  /**
   * Append new candles at the live edge (streaming update).
   * Unlike updateCandles, this does NOT clear computed outputs,
   * allowing the interpreter to continue from the previous state.
   *
   * If the first incoming bar has the same timestamp as the last existing
   * candle (forming-bar completion), the existing candle's OHLCV values are
   * updated in-place rather than appending a duplicate.
   */
  appendCandles(bars: Candle[]): void {
    if (bars.length === 0 || !this.input.series) return;
    // Tag incoming candles as current (live edge)
    for (const c of bars) {
      c.isCurrent = true;
    }
    const existingTimes = new Set(this.input.series.candles.map(c => c.time));
    let updates = 0;
    let newCount = 0;

    // Check if the first incoming bar matches the last existing candle's time.
    // This is the forming-bar completion case: the API returned the completed
    // version of the previously-forming bar with the same timestamp.
    const seriesCandles = this.input.series.candles;
    let startIndex = 0;
    if (bars.length > 0 && seriesCandles.length > 0) {
      const lastExisting = seriesCandles[seriesCandles.length - 1];
      const firstIncoming = bars[0];
      if (firstIncoming.time === lastExisting.time) {
        // Update the existing candle's OHLCV values in-place
        lastExisting.open   = firstIncoming.open;
        lastExisting.high   = firstIncoming.high;
        lastExisting.low    = firstIncoming.low;
        lastExisting.close  = firstIncoming.close;
        lastExisting.volume = firstIncoming.volume;
        lastExisting.incomplete = firstIncoming.incomplete;
        lastExisting.isCurrent  = true;
        // The dataframe holds copied column values, so the in-place series
        // update must be written through to its last row too.
        if (this.input.dataframe) {
          this.input.dataframe.updateRow(seriesCandles.length - 1, lastExisting);
        }
        updates++;
        startIndex = 1; // skip this bar for appending
      }
    }

    // Append remaining new bars
    const remainingBars = bars.slice(startIndex);
    for (const bar of remainingBars) {
      if (existingTimes.has(bar.time)) updates++;
      else newCount++;
    }
    this.input.series.candles.push(...remainingBars);
    // Extend the dataframe to keep it in sync with the series
    if (this.input.dataframe) {
      if (remainingBars.length > 0) {
        this.input.dataframe.extend(remainingBars);
      }
    } else {
      this.input.dataframe = new DataFrame(this.input.series.candles);
    }
    this.state.executionState = 'idle';
    this.emit('candles', { type: 'append', updates, newCount, candles: bars });
  }

  /**
   * Append or overwrite candles at the live edge (for streaming).
   * New bars are matched by timestamp — if a bar with the same time
   * exists, it's overwritten; otherwise it's appended.
   */
  updateCandles(bars: Candle[]): void {
    if (bars.length === 0 || !this.input.series) return;
    // Tag updated candles as current (live edge)
    for (const c of bars) {
      c.isCurrent = true;
    }
    const candleMap = new Map<number, Candle>();
    for (const c of this.input.series.candles) {
      candleMap.set(c.time, c);
    }
    for (const c of bars) {
      candleMap.set(c.time, c);
    }
    this.input.series.candles = Array.from(candleMap.values()).sort((a, b) => a.time - b.time);
    // Rebuild the dataframe: values and row count may both have changed
    // (same pattern as prependCandles).
    this.input.dataframe = new DataFrame(this.input.series.candles);
    this.state.executionState = 'idle';
    this.clearComputedOutputs();
    this.emit('candles', { type: 'update', candles: bars });
  }

  // ── Execution Lifecycle ─────────────────────────────────────────────

  /** Signal that script execution is starting. */
  beginExecution(): void {
    this.state.executionState = 'running';
    this.state.scriptVersion++;
    this.clearComputedOutputs();
    this.emit('execution-start');
  }

  /** Signal that script execution has finished. */
  endExecution(): void {
    this.state.executionState = this.state.errorCount > 0 ? 'error' : 'done';
    this.emit('execution-end');
  }

  // ── Reset ───────────────────────────────────────────────────────────

  /** Clear all data and reset to initial state. Mutates in-place to preserve object references held by the interpreter. */
  clear(): void {
    this.input.series = null;
    this.input.dataframe = null;
    this.input.metadata = {};
    this.input.feeds.clear();
    this.clearComputedOutputs();
    this.state.executionState = 'idle';
    this.state.scriptMetadata = null;
    this.state.scriptVersion = 0;
    this.state.errorCount = 0;
    this.state.executionTimeMs = 0;
    this.state.framesExecuted = 0;
    this.state.totalFrames = 0;
    this.emit('clear');
  }

  // ── Pub/Sub ─────────────────────────────────────────────────────────

  /** Subscribe to state changes. Returns an unsubscribe function. */
  subscribe(listener: FrameModelListener): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  // ── Internal ────────────────────────────────────────────────────────

  private clearComputedOutputs(): void {
    const chart = this.outputs.chart;
    chart.plots = [];
    chart.hlines = [];
    chart.shapes = [];
    chart.bgcolors = [];
    chart.fills = [];
    chart.labels = [];
    chart.panes = [];
    chart.currentPane = undefined;
    this.outputs.trades = [];
    this.outputs.trading = null;
    this.outputs.inputs = [];
    this.outputs.console = { stdout: [], stderr: [] };
    this.outputs.logs = [];
    this.outputs.journal = { runId: '', filePath: null, lines: [], eventCount: 0 };
    this.state.errorCount = 0;
    this.state.executionTimeMs = 0;
    this.state.framesExecuted = 0;
    this.state.totalFrames = 0;
  }

  private emit(event: FrameModelEvent, payload?: FrameModelEventPayload): void {
    for (const listener of this.listeners) {
      listener(event, this, payload);
    }
  }

  /**
   * Emit per-frame iteration progress.
   * Called by the interpreter during event.onCandle / executeAppend iteration.
   * The renderer reads plot values from outputs.chart.plots[frameIndex].
   */
  emitFrameUpdate(frameIndex: number): void {
    this.emit('frame-update', { frameIndex });
  }
}

// ── Factory ──────────────────────────────────────────────────────────────

export function createFrameModel(): FrameModel {
  return new FrameModel();
}

// ── Conversion Utilities ─────────────────────────────────────────────────

/**
 * Derive an ExecutionResult from a completed FrameModel.
 * Used for backward compatibility with CLI renderers.
 */
export function frameModelToExecutionResult(model: FrameModel): ExecutionResult | null {
  if (!model.state.scriptMetadata) return null;
  return {
    metadata: model.state.scriptMetadata,
    candles: model.input.series?.candles ?? [],
    chart: model.outputs.chart,
    trading: model.outputs.trading ?? undefined,
    inputs: model.outputs.inputs,
    console: model.outputs.console,
    logs: model.outputs.logs,
    errorCount: model.state.errorCount,
    executionTimeMs: model.state.executionTimeMs,
  };
}
