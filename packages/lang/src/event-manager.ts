// ── QuantScript — Event Manager ───────────────────────────────────────────────
// Manages the event-driven subsystem: EventDispatcher, SelectionState, wall-clock
// timer, and reactive candle dispatch. Extracted from the interpreter to isolate
// event coordination from AST tree-walking and execution orchestration.
//
// Responsibilities:
// - Event dispatcher and selection state lifecycle
// - eventDrivenMode flag management
// - Reactive candle buffering and dispatch
// - Wall-clock timer (setInterval-based onTimer dispatch)
// - Data frame loop orchestration (per-row event dispatch)
//
// Callback protocol:
// Complex methods (runDataFrameLoop, startWallClockTimer) receive interpreter
// callbacks via InterpreterEventDeps. This avoids circular imports while keeping
// the orchestration logic in the event module.
//
// Note: the tick engine (onTick/onBarComplete) lives in @quantscript/live-brokers
// — it dispatches through this module's EventDispatcher via TickOrchestrationDeps.

import type { QSValue, QSCallable, ExecutionContext, Environment } from './environment.ts';
import type { Candle } from './types.ts';
import type { DataFrame } from './dataframe.ts';
import type { FrameModel } from './frame-model.ts';
import type { EventDispatcher } from './trading/event-dispatcher.ts';
import type { SelectionState, ChartData } from './builtins/index.ts';
import { EventDispatcher as EventDispatcherClass } from './trading/event-dispatcher.ts';
import { ExitSignal, QuantScriptUnknownFunctionError, QuantScriptUnknownVariableError } from './errors.ts';
import { LogLevel, type LogTag } from './logger.ts';
import { EVENT_NAMES } from './builtins/index.ts';

type LogFn = (message: string, level: LogLevel, tag?: LogTag) => void;

// ── Callback Interface ─────────────────────────────────────────────────────────
// The interpreter provides these callbacks so EventManager can orchestrate
// event dispatch without importing the interpreter class.

export interface InterpreterEventDeps {
  prepareFrame: (df: DataFrame, i: number) => QSValue;
  buildContext: (frameIndex?: number) => ExecutionContext;
  isAborted: () => boolean;
  checkStatementLimit: () => void;
  syncBacktestSelectionState: () => void;
  /** Shared per-frame sync: quote cache, backtest timer, backtest selection state. */
  syncPerFrameState: (i: number) => void;
  logFn: LogFn;
  globalEnv: Environment;
  frameModel: FrameModel;
  mode: () => 'indicator' | 'backtest' | 'forwardtest' | 'live';
}

// ── EventManager ───────────────────────────────────────────────────────────────

export class EventManager {
  // ── Event State ────────────────────────────────────────────────────────────
  eventDispatcher?: EventDispatcher;
  selectionState?: SelectionState;
  eventDrivenMode = false;

  // ── Reactive Candle Buffer ─────────────────────────────────────────────────
  // Candles captured from FrameModel 'candles' event, dispatched as onNewCandle
  // after executeWithDataFrame() completes.
  pendingReactiveCandles: Candle[] = [];

  // ── Wall-Clock Timer ───────────────────────────────────────────────────────
  private wallClockTimer: ReturnType<typeof setInterval> | null = null;

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Full reset: clear all event state and stop timers. */
  reset(): void {
    this.stopWallClockTimer();
    this.eventDispatcher?.reset();
    this.selectionState?.latestQuotes.clear();
    this.pendingReactiveCandles = [];
    this.eventDrivenMode = false;
  }

  /** Attach a newly created EventDispatcher and SelectionState. */
  attachDispatcher(dispatcher: EventDispatcher, selection: SelectionState): void {
    this.eventDispatcher = dispatcher;
    this.selectionState = selection;
  }

  /** Set event-driven mode flag. */
  setEventDrivenMode(value: boolean): void {
    this.eventDrivenMode = value;
  }

  // ── Simple Queries ─────────────────────────────────────────────────────────

  /** Returns true if the script has registered an event.onCandle handler. */
  hasDataFrameHandler(): boolean {
    return this.eventDispatcher?.hasHandler(EVENT_NAMES.ON_DATA_FRAME) ?? false;
  }

  /** Get the EventDispatcher (for external consumers like playground/CLI). */
  getEventDispatcher(): EventDispatcher | undefined {
    return this.eventDispatcher;
  }

  /** Get the SelectionState (for external consumers). */
  getSelectionState(): SelectionState | undefined {
    return this.selectionState;
  }

  // ── Wall-Clock Timer ───────────────────────────────────────────────────────

  /**
   * Start the wall-clock timer for live/paper mode.
   * Fires event.onTimer() at the interval registered by the script.
   * No-op if no timer handler is registered or mode is backtest.
   */
  startWallClockTimer(deps: InterpreterEventDeps): void {
    this.stopWallClockTimer();
    if (!this.eventDispatcher?.hasTimer()) return;
    const intervalMs = this.eventDispatcher.getTimerIntervalMs();
    if (intervalMs <= 0) return;

    deps.logFn(`[timer] Starting wall-clock timer (every ${intervalMs}ms)`, LogLevel.INFO);
    this.wallClockTimer = setInterval(() => {
      if (!this.eventDispatcher) return;
      const ctx = deps.buildContext();
      this.eventDispatcher.fireTimer(deps.globalEnv, deps.logFn, ctx).catch(() => {});
    }, intervalMs);
  }

  /** Stop the wall-clock timer. */
  stopWallClockTimer(): void {
    if (this.wallClockTimer) {
      clearInterval(this.wallClockTimer);
      this.wallClockTimer = null;
    }
  }

  // ── Data Frame Loop ────────────────────────────────────────────────────────

  /**
   * Internal per-row iteration loop, driven by the interpreter instead of user code.
   * Called by executeWithDataFrame() after top-level code completes, if the script
   * registered event.onCandle(). Fires the registered handler for every row.
   *
   * Incomplete (still-forming) candles are skipped — the handler never fires for
   * them. This ensures consistent behaviour across all execution contexts (CLI,
   * playground, CF-DO). The incomplete candle remains in the DataFrame for charting
   * but is excluded from strategy execution.
   *
   * Receives interpreter callbacks via deps to avoid circular imports.
   */
  async runDataFrameLoop(
    df: DataFrame,
    currentBars: Candle[],
    deps: InterpreterEventDeps,
    startBarIndex: number = 0,
  ): Promise<{ exitRequested: boolean; exitReason?: string }> {
    if (!this.eventDispatcher) return { exitRequested: false };

    for (let i = startBarIndex; i < df.length; i++) {
      if (deps.isAborted()) break;
      deps.checkStatementLimit();

      // Skip incomplete (still-forming) candles — strategy only acts on confirmed bars
      if (i < currentBars.length && currentBars[i].incomplete === true) {
        continue;
      }

      const proxyObj = deps.prepareFrame(df, i);

      // Shared per-frame sync: quote cache, backtest timer, backtest selection state
      deps.syncPerFrameState(i);

      // Dispatch the onCandle handler
      const callCtx = deps.buildContext(i);
      try {
        await this.eventDispatcher?.dispatchDataFrame(proxyObj, deps.globalEnv, deps.logFn, callCtx);
      } catch (e) {
        if (e instanceof ExitSignal) {
          deps.logFn(`[EXIT] Script requested exit${e.reason ? `: ${e.reason}` : ''}`, LogLevel.INFO, 'status');
          return { exitRequested: true, exitReason: e.reason };
        }
        if (e instanceof QuantScriptUnknownFunctionError || e instanceof QuantScriptUnknownVariableError) {
          // Logged and counted at its origin; stop replaying bars.
          return { exitRequested: false };
        }
        throw e;
      }

      // Flush lifecycle events (order/deal/position create/update/delete) after handler
      if (this.eventDrivenMode && this.eventDispatcher) {
        const eventCtx = deps.buildContext(i);
        await this.eventDispatcher.flushEvents(deps.globalEnv, deps.logFn, eventCtx);
      }

      // Emit per-frame progress event for renderers
      deps.frameModel.emitFrameUpdate(i);
    }

    return { exitRequested: false };
  }

  // ── Reactive Candle Dispatch ───────────────────────────────────────────────

  /**
   * Dispatch buffered reactive candles (from FrameModel 'candles' events).
   * Called by executeWithDataFrame() after the main execution loop completes.
   */
  async dispatchReactiveCandles(
    bars: Candle[],
    deps: InterpreterEventDeps,
  ): Promise<void> {
    if (!this.eventDrivenMode || !this.eventDispatcher || this.pendingReactiveCandles.length === 0) return;
    const reactiveCtx = deps.buildContext(bars.length - 1);
    await this.eventDispatcher.dispatchReactiveCandles(
      this.pendingReactiveCandles,
      deps.globalEnv,
      deps.logFn,
      reactiveCtx,
    );
    this.pendingReactiveCandles = [];
  }
}
