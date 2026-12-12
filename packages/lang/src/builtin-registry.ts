// ── QuantScript — Builtin Registry ────────────────────────────────────────────
// Manages registration of all built-in namespaces (ta, math, str, array, chart,
// input, strategy, trade, event, console, alert, etc.) into the interpreter's
// Environment. Extracted from the interpreter to reduce its responsibility surface.
//
// Responsibilities:
// - Register global constants and functions (Math.*, null, true, false, console.*)
// - Register top-level builtins (alert, nz, toString, toNumber, na, version, etc.)
// - Register strategy.* per-bar property defaults (when a trading engine is available)
// - Register risk.* builtins (risk management, when a trading engine is available)
// - Register event.* and trade.* builtins for event-driven mode
// - Register indicator-mode stubs (warn-and-skip for trade.* in indicator mode)
// - Detect event-driven mode by scanning AST for event.onXxx() calls
//
// State mutation protocol:
// Methods that create EventDispatcher/SelectionState return them to the caller
// (the interpreter) instead of mutating interpreter fields directly. This keeps
// the registry free of back-references to interpreter state.

import type * as AST from './ast.ts';
import type { Environment, QSCallable, QSValue, ExecutionContext } from './environment.ts';
import {
  qsNumber, qsBool, qsString, qsNull,
  toString as qsToString, isNull, resolveValue,
} from './environment.ts';
import { ExitSignal } from './errors.ts';
import { LogLevel, type LogTag } from './logger.ts';
import { LANGUAGE_SPEC_VERSION } from './version.ts';
import type { IStateQuery, IRiskManagement } from './trading/trade-engine.ts';
import type { CanonicalBroker } from '@quantscript/sim-broker';
import type { RiskGuardLike } from './live-runtime.ts';
import type { RunLogger } from '@quantscript/journal';
import type { AuditSinkFn } from '@quantscript/journal';
import type { Candle } from './types.ts';
import type { ChartData, SelectionState, TradeContext } from './builtins/index.ts';
import {
  getStrategyConstants,
  getIndicatorModeConstants,
  getStrategyIntrospectionBuiltins,
  getStrategyIntrospectionStubs,
  getTradeBuiltins, getTradeIndicatorStubs,
  getRiskBuiltins, getRiskIndicatorStubs,
  createSelectionState,
} from './builtins/index.ts';
import { EventDispatcher, getEventBuiltins } from './trading/event-dispatcher.ts';
import type { HistoricalBarRef } from './builtins/trade.ts';
import type { InputRegistry } from './builtins/input.ts';
import { registerBuiltins } from './builtins/index.ts';
import { withArgGuard, withDeprecationWarning } from './builtins/types.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

type LogFn = (message: string, level: LogLevel, tag?: LogTag) => void;

export interface BuiltinRegistryDeps {
  env: Environment;
  logFn: LogFn;
  chartData: ChartData;
  inputRegistry: InputRegistry;
  stdoutFn?: (message: string) => void;
  stderrFn?: (message: string) => void;
  /** Shared ref for strategy.setStatus() — interpreter reads this after execution. */
  statusMessageRef?: { current: string };
}

export interface EventDrivenRegistration {
  eventDispatcher: EventDispatcher;
  selectionState: SelectionState;
  eventCount: number;
  tradeCount: number;
}

// ── BuiltinRegistry ────────────────────────────────────────────────────────────

export class BuiltinRegistry {
  private env: Environment;
  private logFn: LogFn;
  private chartData: ChartData;
  private inputRegistry: InputRegistry;
  private stdoutFn?: (message: string) => void;
  private stderrFn?: (message: string) => void;

  /** Shared ref for strategy.setStatus() — interpreter reads this after execution. */
  private statusMessageRef: { current: string };

  /**
   * Lazy reference to the current RunLogger.
   * Updated each execution by the interpreter via setRunLogger().
   * Trade builtin handlers read this at call time so they always use the current run's logger.
   */
  private runLoggerRef: { current: RunLogger | null } = { current: null };

  /**
   * Shared flag set to true when a trade.requested event is emitted during a bar's frame callback.
   * Read and reset by the interpreter in syncPerFrameState for bar.closed journal events.
   */
  barHadTradeRef: { current: boolean } = { current: false };

  /**
   * Lazy reference to the current bar's Candle.
   * Updated each frame by the interpreter via setCurrentBar().
   * Trade builtins read this at call time to include OHLCV in audit events.
   */
  private currentBarRef: { current: Candle | null } = { current: null };

  /**
   * Lazy reference to the host-provided audit sink callback.
   * Set once by the interpreter via setAuditSink().
   * Trade builtins call this for live broker trade lifecycle events.
   */
  private auditSinkRef: { current: AuditSinkFn | null } = { current: null };

  /**
   * Shared flag set to true while the dataframe loop is replaying a historical
   * (already-processed) bar in live/forwardtest mode. Updated each frame by the
   * interpreter. Trade builtins reject mutating broker operations while it is
   * true — only the latest bar may trade (mirrors LiveEngine.isOldBar()).
   * suppressedCount is reset each execution; the first suppression logs a WARN,
   * the rest are silent (replay can span thousands of bars).
   */
  readonly isHistoricalBarRef: HistoricalBarRef = { current: false, suppressedCount: 0 };

  /**
   * Deprecated builtins already warned about this execution (keyed by
   * "namespace.name"). Shared across registration paths so each deprecated
   * builtin warns at most once per run regardless of where it was registered.
   */
  private readonly deprecatedWarned = new Set<string>();

  constructor(deps: BuiltinRegistryDeps) {
    this.env = deps.env;
    this.logFn = deps.logFn;
    this.chartData = deps.chartData;
    this.inputRegistry = deps.inputRegistry;
    this.stdoutFn = deps.stdoutFn;
    this.stderrFn = deps.stderrFn;
    this.statusMessageRef = deps.statusMessageRef ?? { current: '' };
  }

  /** Update the RunLogger reference for the current execution. Called by the interpreter each run. */
  setRunLogger(logger: RunLogger | null): void {
    this.runLoggerRef.current = logger;
  }

  /** Update the current bar's OHLCV. Called by the interpreter each frame. */
  setCurrentBar(candle: Candle | null): void {
    this.currentBarRef.current = candle;
  }

  /**
   * Set the host-provided audit sink callback. Called once by the interpreter after construction.
   *
   * ISOLATION BOUNDARY: the sink runs inline inside trade builtins, after the
   * order has already reached the broker. Host sink code (e.g. strategy-do's
   * SQLite writes) must never be able to abort the trade flow, so the guard
   * lives HERE — once, at the invocation choke point — instead of relying on
   * every operation inside every host sink remembering to be fail-soft. An
   * audit failure degrades to a WARN log; execution continues. Keep sink work
   * cheap and local: this is not a place for network I/O.
   */
  setAuditSink(sink: AuditSinkFn | null): void {
    this.auditSinkRef.current = sink
      ? (event) => {
          try {
            sink(event);
          } catch (err) {
            this.logFn(
              `[audit] sink failed for ${event.kind} (trade flow unaffected): ${err instanceof Error ? err.message : String(err)}`,
              LogLevel.WARN,
              'trade',
            );
          }
        }
      : null;
  }

  // ── Core Registration (called once in interpreter constructor) ─────────────

  /**
   * Register all core namespace builtins (ta, math, str, array, chart, input).
   * Delegates to the shared registerBuiltins() function.
   */
  registerCore(): void {
    registerBuiltins(this.env, this.chartData, undefined, this.inputRegistry);
  }

  /**
   * Register global constants and functions:
   * Math.*, null, true, false, console.*, alert, nz, na, toString, etc.
   */
  registerGlobals(): void {
    const env = this.env;

    // Math constants (JavaScript-compatible uppercase names)
    env.define('Math.PI', qsNumber(Math.PI), 'const');
    env.define('Math.E', qsNumber(Math.E), 'const');
    env.define('Math.PHI', qsNumber(1.618033988749895), 'const');

    // Global values
    env.define('null', qsNull(), 'const');
    env.define('true', qsBool(true), 'const');
    env.define('false', qsBool(false), 'const');

    // ES6 numeric constants
    env.define('NaN', qsNumber(NaN), 'const');
    env.define('Infinity', qsNumber(Infinity), 'const');

    // isNaN(x) — global function matching JavaScript's global isNaN().
    // Coerces argument to number first, then checks for NaN.
    const isNaNFn: QSCallable = (args) => {
      const v = args[0];
      if (!v) return qsBool(true);
      if (v.kind === 'number') return qsBool(isNaN(v.value));
      if (v.kind === 'boolean') return qsBool(false);
      if (v.kind === 'null') return qsBool(false);
      if (v.kind === 'string') return qsBool(isNaN(Number(v.value)));
      return qsBool(true);
    };
    env.define('isNaN', { kind: 'function', fn: isNaNFn }, 'const');

    // console.* namespace
    const consoleLogFn: QSCallable = (args, ctx) => {
      const parts = args.map(a => qsToString(resolveValue(a)));
      const message = parts.join(' ');
      if (ctx.stdout) {
        ctx.stdout(message);
      } else {
        ctx.log(message, LogLevel.INFO, 'alert');
      }
      return qsNull();
    };
    const consoleErrorFn: QSCallable = (args, ctx) => {
      const parts = args.map(a => qsToString(resolveValue(a)));
      const message = parts.join(' ');
      if (ctx.stderr) {
        ctx.stderr(message);
      } else {
        ctx.log(message, LogLevel.ERROR);
      }
      return qsNull();
    };
    env.define('console.log', { kind: 'function', fn: consoleLogFn }, 'const');
    env.define('console.error', { kind: 'function', fn: consoleErrorFn }, 'const');

    // console.journal(message, params?)
    // Writes a strategy-authored note to the Run Journal.
    // Uses runLoggerRef (set later by setRunLogger) so the handler is safe to call
    // even before the journal is initialised (no-op when ref.current is null).
    const ref = this.runLoggerRef;
    const consoleJournalFn: QSCallable = (args) => {
      const message = qsToString(args[0] ?? qsNull());
      const fields: Record<string, QSValue> = {};
      if (args[1] && args[1].kind === 'object') {
        for (const [k, v] of args[1].fields) fields[k] = v;
      }

      // Extract optional metadata
      const reason = fields.reason?.kind === 'string' ? fields.reason.value : '';
      const tags: string[] = [];
      if (fields.tags) {
        if (fields.tags.kind === 'array') {
          for (const v of fields.tags.values) {
            if (v.kind === 'string') tags.push(v.value);
          }
        } else if (fields.tags.kind === 'object') {
          for (const [k] of fields.tags.fields) tags.push(k);
        }
      }

      if (ref.current) {
        const data: Record<string, unknown> = { message };
        if (reason) data.reason = reason;
        if (tags.length > 0) data.tags = tags;
        // Pass through any additional structured fields so strategy-authored
        // context (e.g. basket geometry) is machine-readable in the journal,
        // not just a prose message. Values are unwrapped to JS primitives
        // (resolveValue collapses a series-backed value to its current-frame
        // scalar — without this a series variable like `close` would serialize
        // its entire history). Non-primitive values are skipped. Reserved keys
        // (reason/tags) are handled above; `message` is never overwritten.
        for (const [k, v] of Object.entries(fields)) {
          if (k === 'reason' || k === 'tags' || k === 'message') continue;
          const resolved = resolveValue(v);
          if (resolved.kind === 'number' || resolved.kind === 'string' || resolved.kind === 'boolean') {
            data[k] = resolved.value;
          } else if (isNull(resolved)) {
            data[k] = null;
          }
        }
        ref.current.emit('console.journal', 'INFO', 'strategy', data);
      }
      return qsNull();
    };
    env.define('console.journal', { kind: 'function', fn: consoleJournalFn }, 'const');

    // Top-level builtins
    this.registerTopLevelBuiltins();
  }

  // ── Strategy Registration (called when trading engine is created) ──────────

  /**
   * Register strategy.* per-bar property defaults with the current trading engine.
   * Called by the interpreter after creating the trading engine.
   */
  registerStrategy(engine: IStateQuery & IRiskManagement): void {
    const constants = getStrategyConstants();
    for (const { name, value } of constants) {
      this.env.define(name, value, 'const');
    }

    // strategy.setStatus(message) — set a status message visible via /status endpoint
    const setStatusFn: QSCallable = (args) => {
      const message = args[0] && !isNull(args[0]) ? qsToString(args[0]) : '';
      this.statusMessageRef.current = message;
      return qsNull();
    };
    this.env.define('strategy.setStatus', { kind: 'function', fn: setStatusFn }, 'const');
  }

  /**
   * Register risk.* builtins (risk management) with the current trading engine.
   * Called by the interpreter after creating the trading engine.
   */
  registerRisk(engine: IRiskManagement, riskGuard?: RiskGuardLike): void {
    const riskBuiltins = getRiskBuiltins(engine, riskGuard);
    for (const builtin of riskBuiltins) {
      this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }
  }

  // ── Event-Driven Registration (called for strategy mode with event handlers) ─

  /**
   * Register MQL5-style event.* and trade.* builtins.
   * Creates the EventDispatcher and selection state, registers all event handlers
   * and trade functions.
   *
   * Returns the created EventDispatcher and SelectionState so the interpreter
   * can store them as its own fields (the registry does not mutate interpreter state).
   */
  registerEventDriven(broker?: CanonicalBroker, tradeContext?: TradeContext): EventDrivenRegistration {
    // Create selection state and event dispatcher
    const selection = createSelectionState();
    const eventDispatcher = new EventDispatcher(selection);

    // Register event.* builtins (handler registration) — always available
    const eventBuiltins = getEventBuiltins(eventDispatcher);
    for (const builtin of eventBuiltins) {
      this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }

    // Register trade.* builtins (trade execution + introspection) — with the
    // mode's CanonicalBroker (SimBroker in backtest/forwardtest,
    // LiveBrokerAdapter in live). Deprecated builtins (e.g. trade.positions —
    // superseded by strategy.positions) warn once per run via the wrapper.
    let tradeCount = 0;
    if (broker) {
      const tradeBuiltins = getTradeBuiltins(broker, this.runLoggerRef, this.barHadTradeRef, this.logFn, this.currentBarRef, this.auditSinkRef, tradeContext, this.isHistoricalBarRef);
      for (const builtin of tradeBuiltins) {
        this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withDeprecationWarning(builtin, this.deprecatedWarned) }, 'const');
      }
      tradeCount = tradeBuiltins.length;

      // strategy.* introspection builtins — the strategy-scoped view of its
      // own entities and (virtual) account. Same CanonicalBroker; scoping is
      // applied upstream (BrokerIntrospection ownership in live, single-
      // strategy SimBroker in backtest).
      const strategyIntrospectionBuiltins = getStrategyIntrospectionBuiltins(broker);
      for (const builtin of strategyIntrospectionBuiltins) {
        this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
      }
    }

    this.logFn(`[Engine] Event-driven mode enabled with ${eventBuiltins.length} event handlers and ${tradeCount} trade functions`, LogLevel.INFO, 'trade');

    return { eventDispatcher, selectionState: selection, eventCount: eventBuiltins.length, tradeCount };
  }

  // ── Indicator Mode Registration ────────────────────────────────────────────

  /**
   * Register warn-and-skip stubs for trade.* and risk.* functions in indicator mode.
   * Calls produce a clear warning instead of silently resolving to null.
   * Strategy per-bar property defaults are registered as read-only constants.
   */
  registerModeRestricted(): void {
    const warnFn = (msg: string) => this.logFn(msg, LogLevel.WARN, 'trade');
    // strategy.* per-bar property defaults
    const constants = getIndicatorModeConstants();
    for (const { name, value } of constants) {
      this.env.define(name, value, 'const');
    }
    // trade.* stubs
    const tradeStubs = getTradeIndicatorStubs(warnFn);
    for (const builtin of tradeStubs) {
      this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }
    // strategy.* introspection stubs (per-bar property defaults above stay)
    const strategyIntrospectionStubs = getStrategyIntrospectionStubs(warnFn);
    for (const builtin of strategyIntrospectionStubs) {
      this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }
    // risk.* stubs
    const riskStubs = getRiskIndicatorStubs(warnFn);
    for (const builtin of riskStubs) {
      this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }
  }

  /**
   * Register event.* builtins for indicator mode (no broker required).
   * Creates a lightweight EventDispatcher for handler registration and dispatch.
   * Does NOT register trade.* builtins — those require a broker connection.
   *
   * Returns the created EventDispatcher and SelectionState so the interpreter
   * can store them as its own fields.
   */
  registerIndicatorEvent(): EventDrivenRegistration {
    const selection = createSelectionState();
    const eventDispatcher = new EventDispatcher(selection);

    const eventBuiltins = getEventBuiltins(eventDispatcher);
    for (const builtin of eventBuiltins) {
      this.env.define(`${builtin.namespace}.${builtin.name}`, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }

    this.logFn(`[event] Registered ${eventBuiltins.length} event handlers (indicator mode)`, LogLevel.INFO);

    return { eventDispatcher, selectionState: selection, eventCount: eventBuiltins.length, tradeCount: 0 };
  }

  // ── Event-Driven Mode Detection ────────────────────────────────────────────

  /**
   * Detect event-driven mode by scanning the AST body for event.onXxx() calls.
   * Returns true if any event handler registration call is found.
   */
  detectEventDrivenMode(ast: AST.ScriptRoot): boolean {
    const eventHandlerNames = new Set([
      'event.onCandle', 'event.onTick', 'event.onNewCandle', 'event.onTimer',
      'event.onFill', 'event.onReject', 'event.onCancel',
      'event.onPositionOpened', 'event.onPositionChanged', 'event.onPositionClosed',
    ]);

    for (const stmt of ast.body) {
      if (stmt.type === 'ExpressionStatement') {
        const expr = stmt.expression;
        if (expr.type === 'FunctionCall') {
          const calleeName = this.exprToDottedName(expr.callee);
          if (calleeName && eventHandlerNames.has(calleeName)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Statically detect whether the script registers broker-entity event handlers
   * (onFill, onReject, onCancel, onPosition*). These constitute standing demand
   * for per-cycle broker polling — diffing requires fetching. AST-based so the
   * demand is known before the first cycle's handlers are registered.
   */
  detectEntityHandlers(ast: AST.ScriptRoot): boolean {
    const entityHandlerNames = new Set([
      'event.onFill', 'event.onReject', 'event.onCancel',
      'event.onPositionOpened', 'event.onPositionChanged', 'event.onPositionClosed',
    ]);

    for (const stmt of ast.body) {
      if (stmt.type === 'ExpressionStatement') {
        const expr = stmt.expression;
        if (expr.type === 'FunctionCall') {
          const calleeName = this.exprToDottedName(expr.callee);
          if (calleeName && entityHandlerNames.has(calleeName)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // ── Custom Builtin Registration (SDK / host extensibility) ──────────────────

  /**
   * Register a user-defined builtin function accessible from QuantScript code.
   * The function is stored in the environment as `namespace.name` (e.g. "mylib.myFn").
   * This is the extensibility hook for the @quantscript/sdk package — external
   * users can inject custom indicators, utilities, or data helpers into the
   * interpreter's namespace without modifying the lang source.
   */
  registerCustom(namespace: string, name: string, fn: QSCallable): void {
    this.env.define(`${namespace}.${name}`, { kind: 'function', fn }, 'const');
  }

  // ── Private Helpers ────────────────────────────────────────────────────────

  /**
   * Register top-level builtins: version, DataFrame, exit.
   */
  private registerTopLevelBuiltins(): void {
    const env = this.env;

    // version() — returns the language spec version
    const versionFn: QSCallable = () => qsString(LANGUAGE_SPEC_VERSION);
    env.define('version', { kind: 'function', fn: versionFn }, 'const');

    // DataFrame constructor-like helper
    const dataFrameFn: QSCallable = (args, _ctx) => {
      // DataFrame can be passed in from outside as a QSValue
      // This is a no-op placeholder; actual DataFrames are created externally
      return args[0] ?? qsNull();
    };
    env.define('DataFrame', { kind: 'function', fn: dataFrameFn }, 'const');

    // exit(reason?) — terminates script execution immediately.
    // In backtest/indicator: stops frame iteration and ends execution.
    // In live/paper: triggers graceful shutdown (stops polling, disconnects broker).
    const exitFn: QSCallable = (args) => {
      const reason = args[0] && !isNull(args[0]) ? qsToString(args[0]) : undefined;
      throw new ExitSignal(reason);
    };
    env.define('exit', { kind: 'function', fn: exitFn }, 'const');
  }

  /**
   * Convert an AST expression to a dotted name string (e.g., "event.onCandle").
   * Returns null if the expression is not a simple dotted path.
   */
  private exprToDottedName(expr: AST.Expr): string | null {
    if (expr.type === 'Identifier') return expr.name;
    if (expr.type === 'MemberAccess') {
      const obj = this.exprToDottedName(expr.object);
      return obj ? `${obj}.${expr.property}` : null;
    }
    return null;
  }
}
