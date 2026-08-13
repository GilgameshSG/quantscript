// ── QuantScript — Runtime Context ─────────────────────────────────────────────
// Manages per-execution mutable state: statement/error counters, frame tracking,
// var persistence, and column series. Extracted from the interpreter to isolate
// execution state from AST tree-walking and orchestration logic.
//
// Responsibilities:
// - Statement limit enforcement (prevents infinite loops)
// - Error counting across execution
// - Frame index tracking (currentFrameIndex, framesIterated)
// - var keyword persistence (initializedVars + varStorage)
// - Column series management for DataFrame iteration
// - Execution lifecycle (begin/reset)
//
// State mutation protocol:
// The interpreter calls lifecycle methods (beginExecution, beginDataFrame,
// advanceToFrame, resetState) and reads state via getters. Direct field access
// is allowed for read-only properties (statementCount, errorCount, etc.).

import type { QSValue } from './environment.ts';
import type { Candle } from './types.ts';
import type { FeedAccessor } from './feed-accessor.ts';
import { Series } from './series.ts';
import { QuantScriptRuntimeError } from './errors.ts';
import {
  serializeQSValue, deserializeQSValue,
  type SerializableQSValue,
} from './state-snapshot.ts';
import type { IndicatorState } from './builtins/indicator-state.ts';

// Per-execution statement budget. Prevents infinite loops from hanging the
// interpreter. Cumulative across all frames of one execution (backtest runs
// can be long), so heavy multi-year backtests may need a larger budget via
// the QS_MAX_STATEMENTS env var (e.g. QS_MAX_STATEMENTS=200000000).
const DEFAULT_MAX_STATEMENTS = 10_000_000;

function resolveMaxStatements(): number {
  const raw =
    typeof process !== 'undefined' ? process.env?.QS_MAX_STATEMENTS : undefined;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_MAX_STATEMENTS;
}

const MAX_STATEMENTS = resolveMaxStatements();

// ── RuntimeContext ─────────────────────────────────────────────────────────────

export class RuntimeContext {
  // ── Execution Counters ─────────────────────────────────────────────────────
  statementCount = 0;
  errorCount = 0;

  // ── Frame Tracking ─────────────────────────────────────────────────────────
  currentFrameIndex = -1;
  framesIterated = 0;

  // ── var Keyword Persistence ────────────────────────────────────────────────
  // Tracks initialized var names and their latest values.
  // `var` declarations persist across frames (unlike `let`/`const`).
  private initializedVars = new Set<string>();
  private varStorage = new Map<string, QSValue>();

  // ── User State (state.*) ───────────────────────────────────────────────────
  // Explicit persistent state object for deployed strategies.
  // Strategies should prefer state.* over var for cross-worker persistence.
  //
  // Persistence semantics:
  // - `state.*` is designed for cross-worker persistence in deployed live/paper runs.
  // - Unlike `var` (which persists across bars within a session but resets in
  //   indicator/backtest mode), `state.*` persists across ALL execution modes
  //   and survives export/import cycles between stateless workers.
  // - `state.*` properties are dynamically created on first assignment.
  // - Reading an unset `state.*` property returns null.
  //
  // Difference from `var`:
  // - `var`: Persists across frames within a single execution session.
  //   In indicator/backtest mode, vars reset on each execution.
  //   In live/paper mode, vars persist across re-executions.
  // - `state.*`: Always persists across export/import cycles.
  //   Designed for the serverless worker pattern where each bar-close
  //   execution runs on a potentially different worker instance.
  //
  // Keys are property names (e.g., "entriesToday"), values are QSValue.
  private userState = new Map<string, QSValue>();

  // ── Column Series ──────────────────────────────────────────────────────────
  // Append-mode column series, used by prepareFrame during onCandle iteration.
  // Created by registerDataFrameMethods, consumed by advanceFrameState.
  columnSeries: Map<string, Series<QSValue>> | null = null;

  // ── Secondary Data Feeds ──────────────────────────────────────────────────────
  // Named FeedAccessor instances for data.loadCandles() secondary datasets.
  // Keyed by variable name (e.g. "vix", "eth").
  // Created by interpreter.registerFeed(), advanced during frame iteration.
  secondaryFeeds: Map<string, FeedAccessor> = new Map();

  // ── Indicator State Registry ────────────────────────────────────────────────
  // Stateful incremental computation cache for ta.* builtins.
  // Each indicator instance is keyed by a stable identity string
  // (function + params + source series).  State persists across bars within a
  // single execution and — in live/forwardtest mode — across warm cycles.
  private indicatorStates = new Map<string, IndicatorState>();

  // ── Statement Limit ────────────────────────────────────────────────────────

  /**
   * Increment statement counter and throw if limit exceeded.
   * Prevents infinite loops from hanging the interpreter.
   */
  checkStatementLimit(): void {
    this.statementCount++;
    if (this.statementCount > MAX_STATEMENTS) {
      throw new QuantScriptRuntimeError(`Statement limit exceeded (${MAX_STATEMENTS})`);
    }
  }

  // ── Execution Lifecycle ────────────────────────────────────────────────────

  /**
   * Begin a new execution: reset counters and optionally clear var state.
   * In live/forwardtest mode, var state persists across re-executions (polling cycles).
   * In backtest/indicator mode, var state is cleared for a fresh execution.
   */
  beginExecution(mode: 'indicator' | 'backtest' | 'forwardtest' | 'live'): void {
    this.errorCount = 0;
    this.statementCount = 0;
    if (mode !== 'live' && mode !== 'forwardtest') {
      this.initializedVars.clear();
      this.varStorage.clear();
      this.indicatorStates.clear();
    }
  }

  /**
   * Set up frame tracking for a DataFrame execution.
   * Called by executeWithDataFrame() before iteration begins.
   */
  beginDataFrame(): void {
    this.framesIterated = 0;
    this.currentFrameIndex = -1;
  }

  /**
   * Advance to frame i: update currentFrameIndex and increment framesIterated.
   * Called by prepareFrame() at the start of each frame.
   */
  advanceToFrame(i: number): void {
    this.currentFrameIndex = i;
    this.framesIterated++;
  }

  /**
   * Full reset: clear all execution state including var persistence.
   * Called by interpreter.reset() for complete state cleanup.
   */
  resetState(): void {
    this.statementCount = 0;
    this.errorCount = 0;
    this.currentFrameIndex = -1;
    this.framesIterated = 0;
    this.initializedVars.clear();
    this.varStorage.clear();
    this.userState.clear();
    this.columnSeries = null;
    this.indicatorStates.clear();
  }

  // ── var Persistence ────────────────────────────────────────────────────────

  /** Check if a var has been initialized (persists across frames). */
  isVarInitialized(name: string): boolean {
    return this.initializedVars.has(name);
  }

  /** Mark a var as initialized and store its value. */
  markVarInitialized(name: string, value: QSValue): void {
    this.initializedVars.add(name);
    this.varStorage.set(name, value);
  }

  /** Sync a var assignment back to storage (called on reassignment). */
  syncVarAssignment(name: string, value: QSValue): void {
    this.varStorage.set(name, value);
  }

  /** Get the stored value for a var. */
  getVarValue(name: string): QSValue | undefined {
    return this.varStorage.get(name);
  }


  // ── User State (state.*) Accessors ─────────────────────────────────────────

  /** Get a user state value. */
  getUserStateValue(key: string): QSValue | undefined {
    return this.userState.get(key);
  }

  /** Set a user state value. */
  setUserStateValue(key: string, value: QSValue): void {
    this.userState.set(key, value);
  }

  /** Iterate over all user state entries. */
  forEachUserState(callback: (key: string, value: QSValue) => void): void {
    this.userState.forEach((value, key) => callback(key, value));
  }

  /** Check if user state has any entries. */
  hasUserState(): boolean {
    return this.userState.size > 0;
  }

  // ── Indicator State Registry ────────────────────────────────────────────────

  /** Get the state for an indicator instance, or undefined if not yet seeded. */
  getIndicatorState(key: string): IndicatorState | undefined {
    return this.indicatorStates.get(key);
  }

  /** Store (or replace) the state for an indicator instance. */
  setIndicatorState(key: string, state: IndicatorState): void {
    this.indicatorStates.set(key, state);
  }

  /** Clear all indicator states (e.g. on data replacement or mode change). */
  clearIndicatorStates(): void {
    this.indicatorStates.clear();
  }

  // ── State Export / Import ────────────────────────────────────────────────────

  /**
   * Export var persistence state and user state as JSON-serializable data.
   * Captures all `var` keyword variables, initialized var names, and state.* values.
   * Series/function QSValue kinds are downgraded to null.
   */
  exportVars(): {
    vars: Record<string, SerializableQSValue>;
    initializedVars: string[];
    userState: Record<string, SerializableQSValue>;
  } {
    const vars: Record<string, SerializableQSValue> = {};
    for (const name of this.initializedVars) {
      const value = this.varStorage.get(name);
      if (value !== undefined) {
        vars[name] = serializeQSValue(value);
      }
    }

    const userStateObj: Record<string, SerializableQSValue> = {};
    for (const [key, value] of this.userState) {
      userStateObj[key] = serializeQSValue(value);
    }

    return {
      vars,
      initializedVars: [...this.initializedVars],
      userState: userStateObj,
    };
  }

  /**
   * Restore var persistence state and user state from a previously exported snapshot.
   * Clears existing state and replaces with the snapshot contents.
   */
  importVars(snap: {
    vars: Record<string, SerializableQSValue>;
    initializedVars?: string[];
    userState?: Record<string, SerializableQSValue>;
  }): void {
    // Restore var storage
    this.initializedVars.clear();
    this.varStorage.clear();
    for (const [name, serialized] of Object.entries(snap.vars)) {
      const value = deserializeQSValue(serialized);
      this.initializedVars.add(name);
      this.varStorage.set(name, value);
    }
    // If initializedVars list is provided separately, use it
    // (handles case where vars keys might differ from initialized set)
    if (snap.initializedVars) {
      this.initializedVars.clear();
      for (const name of snap.initializedVars) {
        if (this.varStorage.has(name)) {
          this.initializedVars.add(name);
        }
      }
    }

    // Restore user state
    this.userState.clear();
    if (snap.userState) {
      for (const [key, serialized] of Object.entries(snap.userState)) {
        const value = deserializeQSValue(serialized);
        this.userState.set(key, value);
      }
    }
  }
}
