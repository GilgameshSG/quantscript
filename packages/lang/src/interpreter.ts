// ── QuantScript — Tree-Walking Interpreter ────────────────────────────────────
// Executes QuantScript AST with strict booleans, strict equality,
// const/let variable semantics, and DataFrame-driven iteration.

import type * as AST from './ast.ts';
import { Series } from './series.ts';
import {
  Environment, type QSValue, type QSCallable, type ExecutionContext,
  qsNumber, qsBool, qsString, qsNull,
  toString as qsToString, resolveValue,
} from './environment.ts';
import { QuantScriptRuntimeError, QuantScriptFailClosedError, QuantScriptUnknownFunctionError, QuantScriptUnknownVariableError, QuantScriptAbortError, ExitSignal } from './errors.ts';
import { LogLevel, logLevelName, type LogTag } from './logger.ts';
import { syncStrategyProperties, classifyPlotPanes, type ChartData, InputRegistry, EventDispatcher } from './builtins/index.ts';
import { extractObjectFields } from './builtins/types.ts';
import { BuiltinRegistry } from './builtin-registry.ts';
import { RuntimeContext } from './runtime-context.ts';
import { EventManager, type InterpreterEventDeps } from './event-manager.ts';
import { EngineLifecycle } from './engine-lifecycle.ts';
import { withLazySeries, setTaRuntimeContext } from './builtins/ta.ts';
import { tagSeriesColumn } from './builtins/indicator-state.ts';
import type { Candle } from './types.ts';
import type { ITradeEngine } from './trading/trade-engine.ts';
import { DEFAULT_STRATEGY_CONFIG, type StrategyConfig } from './trading/types.ts';
import { sanitizeStrategyId } from './trading/strategy-identity.ts';
import { confirmedCandleCount, parseTimeframeToSeconds, alignIntrabar, resolveSymbol } from '@quantscript/data';
import { extractScriptName, extractRiskConfig, extractModeConfig, extractSimEngineConfigFromBrokerDecl, extractBrokerConfigFromDecl, extractDataConfig } from './strategy-config.ts';
import { prepareAndAssertRunSymbols } from './symbol-resolution.ts';
import type { LiveWire } from './broker/live-wire.ts';
import type { RiskGuardConfig } from './live/types.ts';
import type {
  LiveBrokerRuntime,
  RiskGuardLike,
  LiveBrokerBridgeLike,
  LiveBrokerStateSyncLike,
  TickOrchestrationDeps,
} from './live-runtime.ts';
import { DataFrame, FrameProxy } from './dataframe.ts';
import {
  FeedAccessor,
  DEFAULT_FEED_ALIGN_OPTIONS,
  normalizeFeedOptions,
  derivePrimaryTfSeconds,
  type FeedAlignOptions,
} from './feed-accessor.ts';
import { SecondaryEvaluator, type AlignedSecurityResult } from './secondary-evaluator.ts';
import { DataRequestManager } from './data-request-manager.ts';
import type { DataRequestTransport } from './data-request.ts';
import { LANGUAGE_SPEC_VERSION, COMPILER_VERSION } from './version.ts';
import type { ScriptMetadata, SerializableInputDefinition, SerializableLogEntry } from './renderers/types.ts';
import { createFrameModel, type FrameModel } from './frame-model.ts';
import type { CandleSeries } from './types.ts';
import { parse } from './parser.ts';
import { RunLogger } from '@quantscript/journal';
import { StdoutSink } from '@quantscript/journal';
import { JsonlSink } from '@quantscript/journal';
import type { JournalOutput, AuditSinkFn, JournalConfig } from '@quantscript/journal';
import {
  type StateSnapshot, type TradingEngineSnapshot, CURRENT_SNAPSHOT_VERSION,
  computeHash, computeObjectHash, migrateStateSnapshot,
  serializeQSValue, deserializeQSValue, isLosslesslySerializable,
} from './state-snapshot.ts';
import { StatementExprEvaluator } from './evaluator.ts';



// ── Interpreter Options ─────────────────────────────────────────────────────

export interface QuantScriptInterpreterOptions {
  log: (message: string, level: LogLevel, tag?: LogTag) => void;
  stdout?: (message: string) => void;
  stderr?: (message: string) => void;
  isAborted?: () => boolean;
  /** Journal output mode: 'file' writes JSONL to disk (CLI), 'buffer' keeps in memory (browser). Default: 'file'. */
  journalMode?: 'file' | 'buffer';
  /** Directory for JSONL run files. Default: '.qs/runs'. */
  journalDir?: string;
  /** Override the auto-generated JSONL filename (e.g. "my-strategy_a3f71c.jsonl"). */
  journalName?: string;
  /** Journal configuration overrides (level, stdout, jsonl, runDir, barLogging, ...). */
  journal?: Partial<JournalConfig>;
  /** Absolute path of the source strategy file (.qs) being executed — recorded in run.manifest. */
  sourceFile?: string;
}

// ── QuantScriptInterpreter ──────────────────────────────────────────────────

export class QuantScriptInterpreter {
  private logFn: (message: string, level: LogLevel, tag?: LogTag) => void;
  private stdoutFn?: (message: string) => void;
  private stderrFn?: (message: string) => void;
  private isAborted: () => boolean;

  private builtinRegistry: BuiltinRegistry;
  private runtimeCtx: RuntimeContext;
  private eventMgr: EventManager;
  private engineLifecycle: EngineLifecycle;
  private globalEnv: Environment;
  private chartData: ChartData;
  private currentBars: Candle[] = [];
  private mode: 'indicator' | 'backtest' | 'forwardtest' | 'live' = 'indicator';
  /** When set by the host environment, overrides the script's mode() declaration. Used by CLI `run` to downgrade live→forwardtest. */
  private modeOverride: 'backtest' | 'forwardtest' | 'indicator' | null = null;
  /** When set by the host environment, overrides the simulator config (labs Sim Broker form). Applied on every engine creation. */
  private simConfigOverride: Partial<StrategyConfig> | null = null;
  /** Last fully-resolved simulator config handed to the engine (defaults < broker() < host override). Null until an engine is created. */
  private resolvedSimConfig: StrategyConfig | null = null;
  private scriptName: string = '';
  /** Symbols declared in ticks() for TickEngine subscription. */
  private tickSymbols: string[] = [];
  private frameModel: FrameModel;
  private runLogger: RunLogger | null = null;
  private jsonlSink: JsonlSink | null = null;
  private journalMode: 'file' | 'buffer';
  private journalDir: string;
  private journalName?: string;
  private journalOptions: Partial<JournalConfig> | undefined;
  /** Source strategy file path passed by the host (CLI) — recorded in run.manifest. */
  private sourceFile: string | null = null;

  // var keyword persistence: managed by RuntimeContext
  private inputRegistry = new InputRegistry();

  // exit() builtin support: set when script calls exit(), checked by CLI to trigger shutdown.
  private _exitRequested = false;
  private _exitReason: string | undefined;

  // strategy.setStatus() support: status message set by the strategy, read by host after execution.
  private _statusMessageRef = { current: '' };

  // Guard to emit data() declaration warning only once per execution cycle.
  private _dataWarnEmitted = false;

  // Setup lifecycle flag: true after the first full execute(ast) completes.
  // Cleared by reset(), updateCode(), and resetForReExecution().
  // When true, executeWithDataFrame() skips top-level body execution and goes
  // straight to the event loop — achieving "top-level runs once" semantics.
  private _setupComplete = false;

  // Security call results: aligned Series per variable name (for data.security())
  // Maps varName → { aligned, evaluator } for per-frame advancement.
  private _securityResults: Map<string, { aligned: AlignedSecurityResult; evaluator: SecondaryEvaluator }> = new Map();

  // Counter for data.align() derived accessor names (__aligned_N). Reset when
  // rebuildFeedAccessors() prunes derived accessors at the start of a setup cycle.
  private _alignedFeedCounter = 0;

  // Host-injected network layer for data.request(). Undefined means this runtime
  // cannot serve it (the playground, for instance, must never hold the credential).
  private dataRequestTransport?: DataRequestTransport;

  // data.request() results resolved for the current cycle, keyed by variable name.
  // Filled by ensureDataRequests() at each execution, or earlier by a host that
  // prefetches through requestDataRequests(); bound into the global environment
  // outside the bar loop, which is what keeps it one fetch per cycle rather than
  // one per replayed bar.
  private _dataRequestResults: Map<string, QSValue> = new Map();

  // A host prefetched results and the upcoming execution has not consumed them yet.
  // Signalled by a flag rather than by AST identity: a host parses once for itself
  // (to read declarations before it builds the interpreter) and the interpreter
  // parses again internally for execution, so the two ScriptRoot objects never
  // match — keying on identity would silently double every fetch.
  private _dataRequestPending = false;

  // Statement execution and expression evaluation (extracted to evaluator.ts)
  private evaluator!: StatementExprEvaluator;

  // Track whether event/trade builtins have been registered (reset per interpreter instance).
  // Prevents duplicate registration when ensureTradingEngine() is called multiple times,
  // while still allowing registration when the engine was pre-created by importState().
  private _eventBuiltinsRegistered = false;
  // Trading engine state deferred by importState() in live mode. Live engine creation is
  // owned by the live runtime and must happen after the host connects the transport, so
  // the restore is applied when ensureTradingEngine() creates the live engine.
  private _pendingTradingStateRestore?: TradingEngineSnapshot | null;
  // Pending orders/exits restored by importState() must survive the first setup
  // cycle after a resume; that cycle re-runs top-level code but is not a fresh
  // start, so its stale-pending clear would drop live brackets (#108).
  private _restoredPendingState = false;
  // Top-level `let` globals stashed by importState(). Applied after top-level code
  // re-executes (setup phase) so plain script variables transparently survive
  // worker cold starts — parity with long-running playground/CLI interpreters.
  private _pendingGlobalsRestore: Map<string, QSValue> = new Map();
  private tradeContext?: import('./builtins/trade.ts').TradeContext;
  /** Live runtime injected by the host (strategy-do, CLI `run`) for live mode. */
  private liveRuntime?: LiveBrokerRuntime;
  /** Risk guard facade from the live runtime (present only in live mode). */
  private _liveRiskGuard?: RiskGuardLike;

  // Buffer for forming bars set before selectionState exists (host calls setFormingBar
  // before ensureTradingEngine creates the event infrastructure). Flushed once
  // registerEventDriven() creates the selectionState.
  private _pendingFormingBars: Map<string, import('./types.ts').Candle> = new Map();

  // Entities present in a restored snapshot, seeded into the event dispatcher on
  // the first sim sync after importState() so restored fills/positions are not
  // re-announced as new events (#117). Cleared once primed or on reset.
  private _pendingDispatcherPrime: {
    orders: import('@quantscript/sim-broker').QSOrder[];
    fills: import('@quantscript/sim-broker').QSFill[];
    positions: import('@quantscript/sim-broker').QSPosition[];
  } | null = null;

  // Real bid/ask quotes injected by the host (e.g. CF-DO calling broker.getQuotes()
  // before execution). When present for a symbol, these override the synthesized
  // close ± half-spread quotes everywhere latestQuotes is refreshed — essential for
  // Bruno, whose candle feed carries no spread (instrument.spread is hardcoded 0,
  // so trade.bid() == trade.ask() == trade.last() without an injected quote).
  private _realQuotes: Map<string, { bid: number; ask: number }> = new Map();

  // Intrabar fill simulation (backtest + fill_timeframe in broker("sim") config):
  // finer-TF series loaded via setFillCandles() and per-main-bar sub-bar groups
  // passed to SimEngine.beginBar() so fills/exits use the intra-bar price path.
  private _fillSeries: CandleSeries | null = null;
  private _fillBarGroups: (Candle[] | undefined)[] | null = null;
  private _fillBarMap: Map<number, Candle[]> | null = null; // pre-built alignment (streaming path)
  private _fillTimeframe: string | null = null;
  private _fillWarnEmitted = false;

  constructor(options: QuantScriptInterpreterOptions) {
    this.logFn = options.log;
    this.stdoutFn = options.stdout;
    this.stderrFn = options.stderr;
    this.isAborted = options.isAborted ?? (() => false);
    this.journalMode = options.journalMode ?? 'file';
    this.journalDir = options.journalDir ?? '.qs/runs';
    this.journalName = options.journalName;
    this.journalOptions = options.journal;
    this.sourceFile = options.sourceFile ?? null;

    this.globalEnv = new Environment();
    this.runtimeCtx = new RuntimeContext();
    this.eventMgr = new EventManager();
    this.engineLifecycle = new EngineLifecycle(this.logFn);

    // The interpreter owns the FrameModel — it creates and manages the SOT.
    // Builtins write to chartData; frameModel.outputs.chart IS the same object.
    this.frameModel = createFrameModel();
    this.chartData = this.frameModel.outputs.chart;

    // Set up builtin registration (delegated to BuiltinRegistry)
    this.builtinRegistry = new BuiltinRegistry({
      env: this.globalEnv,
      logFn: this.logFn,
      chartData: this.chartData,
      inputRegistry: this.inputRegistry,
      stdoutFn: this.stdoutFn,
      stderrFn: this.stderrFn,
      statusMessageRef: this._statusMessageRef,
    });

    // Subscribe to FrameModel candle mutations for reactive onNewCandle dispatch.
    // Only 'append' and 'update' types carry candle data (set/prepend do not fire onNewCandle).
    this.frameModel.subscribe((_event, _model, payload) => {
      if (_event !== 'candles' || !payload) return;
      const p = payload as import('./frame-model.ts').CandleChangePayload;
      if ((p.type === 'append' || p.type === 'update') && p.candles) {
        this.eventMgr.pendingReactiveCandles.push(...p.candles);
      }
    });

    // Register core namespace builtins (ta, math, str, array, chart, input)
    // and global constants/functions (Math.*, null, true, false, console.*, alert, nz, etc.)
    this.builtinRegistry.registerCore();
    this.builtinRegistry.registerGlobals();

    // Register data.loadCandles() builtin for secondary OHLCV datasets and callback evaluation
    this.registerDataLoadCandlesBuiltin();

    // Register data.align() / data.age() builtins (explicit alignment & staleness)
    this.registerDataAlignBuiltins();

    // Register the data.request() resolver. Lifted declarations are bound during
    // the setup phase; this exists so an un-lifted call fails loudly instead of
    // resolving to a silent null.
    this.registerDataRequestBuiltin();

    // Callback result storage: aligned Series per variable name (for data.loadCandles with callback)
    this._securityResults = new Map();

    // Initialize the evaluator with interpreter dependencies
    this.evaluator = new StatementExprEvaluator({
      buildContext: (fi) => this.buildContext(fi),
      isAborted: this.isAborted,
      logFn: this.logFn,
      runtimeCtx: this.runtimeCtx,
      globalEnv: this.globalEnv,
      currentBars: this.currentBars,
      advanceFrameState: (df, i, env) => this.advanceFrameState(df, i, env),
      getMode: () => this.mode,
    });
  }

  getTradingEngine(): ITradeEngine | undefined {
    return this.engineLifecycle.tradingEngine;
  }

  /**
   * Register a user-defined builtin function accessible from QuantScript code.
   * Delegates to BuiltinRegistry.registerCustom(). The function becomes available
   * in the interpreter's environment as `namespace.name` (e.g. "mylib.myFn").
   * This is the primary extensibility hook for @quantscript/sdk consumers.
   */
  registerBuiltin(namespace: string, name: string, fn: import('./environment.ts').QSCallable): void {
    this.builtinRegistry.registerCustom(namespace, name, fn);
  }

  /** Set execution mode. In 'forwardtest' mode, strategy.* calls only execute for newly appended bars. In 'live' mode, signals are dispatched to a real broker. */
  setExecutionMode(mode: 'backtest' | 'forwardtest' | 'live'): void {
    this.mode = mode;
    if (this.engineLifecycle.tradingEngine) {
      this.engineLifecycle.tradingEngine.setExecutionMode(mode);
      // When switching to live/forwardtest mode with existing data, skip all historical bars.
      // Only the last confirmed bar is "new" — prevents stale orders from being queued.
      // Trailing forming bars are excluded: they're skipped by runDataFrameLoop, so
      // counting them would gate the last confirmed bar too.
      if ((mode === 'live' || mode === 'forwardtest') && this.frameModel.input.series?.candles.length) {
        this.engineLifecycle.tradingEngine.forwardtestModeProcessedBarCount =
          Math.max(0, confirmedCandleCount(this.frameModel.input.series.candles) - 1);
      }
    }
  }

  /**
   * Force a mode override from the host environment.
   * When set, the script's mode() declaration is ignored and this mode is used instead.
   * Used by CLI `run` to downgrade live scripts to forwardtest mode (SimBroker).
   * Pass null to clear the override and restore script-declared mode behavior.
   */
  setModeOverride(mode: 'backtest' | 'forwardtest' | 'indicator' | null): void {
    this.modeOverride = mode;
    if (mode) {
      this.mode = mode;
    }
  }

  /**
   * Host-side simulator config override (labs Sim Broker form). Merged over
   * defaults and the script's broker() config on every engine creation;
   * executionOverrides merge per key so unrelated axes survive. Pass null to
   * clear and restore script-declared config behavior.
   */
  setSimConfigOverride(cfg: Partial<StrategyConfig> | null): void {
    this.simConfigOverride = cfg;
  }

  /**
   * The fully-resolved simulator config the last engine creation used
   * (defaults < script broker() < host override). The labs report surfaces
   * these settings. Null until the first execution creates an engine.
   */
  getResolvedSimConfig(): StrategyConfig | null {
    return this.resolvedSimConfig;
  }

  /** Get the current execution mode. */
  get executionMode(): 'backtest' | 'forwardtest' | 'live' {
    return this.mode === 'indicator' ? 'backtest' : this.mode;
  }

  /**
   * Set the live transport (canonical gateway path). The wire speaks
   * canonical QS types end-to-end. Harnesses that need broker-native
   * shapes use getLiveBrokerBridge().
   */
  setLiveWire(wire: LiveWire): void {
    this.requireLiveRuntime().setLiveWire(wire);
  }

  /**
   * Set live mode config (e.g. deploymentId) for the BrokerStateSync.
   * Used to filter broker API responses by strategy deployment.
   */
  setLiveConfig(config: Partial<import('./live/types.ts').LiveConfig>): void {
    this.requireLiveRuntime().setLiveConfig(config);
  }

  /**
   * Get the live transport (if connected).
   */
  getLiveWire(): LiveWire | undefined {
    return this.liveRuntime?.getLiveWire();
  }

  /**
   * Broker-native facade over the active live transport for harness reads
   * (account info, deals, deployment-scoped positions/orders, cleanup).
   * Undefined when no live transport is connected.
   */
  getLiveBrokerBridge(): LiveBrokerBridgeLike | undefined {
    return this.liveRuntime?.getLiveBrokerBridge();
  }

  /**
   * Set the trade execution context — auto-attached to every order's metadata JSONB.
   * Must be called before ensureTradingEngine() so trade builtins receive the context.
   */
  setTradeContext(ctx: import('./builtins/trade.ts').TradeContext): void {
    this.tradeContext = ctx;
  }

  /**
   * Clear all live broker state — removes the broker reference, state sync,
   * risk guard, and trading engine. Called when disconnecting from live trading.
   * After this call, scripts with mode({ type: "live" }) but no broker() declaration will
   * fail fast with a clear "broker required" validation error.
   */
  clearLiveBroker(): void {
    this.requireLiveRuntime().clearLiveBroker();
  }

  /**
   * Attach the live-brokers runtime (implementation from @quantscript/live-brokers).
   * Required for live-mode operations; backtest/forwardtest runs can skip it.
   */
  attachLiveRuntime(runtime: LiveBrokerRuntime): void {
    this.liveRuntime = runtime;
  }

  /** Live operations require the @quantscript/live-brokers runtime to be attached. */
  private requireLiveRuntime(): LiveBrokerRuntime {
    if (!this.liveRuntime) {
      throw new Error(
        'Live trading requires the @quantscript/live-brokers runtime. ' +
        'Call interpreter.attachLiveRuntime(runtime) before live operations.',
      );
    }
    return this.liveRuntime;
  }

  /**
   * Allow host (CF-DO) to mark setup as complete, skipping body on next execution.
   * Used on cold-start resume to skip top-level code re-execution entirely.
   */
  setSetupComplete(value: boolean): void {
    this._setupComplete = value;
  }

  /**
   * Auto-connect a live broker from the script's broker() declaration.
   * Delegates to the attached live runtime, which owns the broker-adapter and
   * canonical-gateway connection logic (@quantscript/live-brokers). If the
   * broker() declaration is missing or has no credentials, the runtime throws
   * — live mode requires a working broker connection.
   */
  async autoConnectLiveBroker(ast: AST.ScriptRoot): Promise<void> {
    await this.requireLiveRuntime().autoConnectLiveBroker(ast);
    this.setExecutionMode('live');
  }

  /**
   * Set the quote stream adapter for real-time tick data.
   * Required for reactive onTick() dispatch in live/forwardtest mode.
   * The adapter should already be connected before calling this method.
   */
  setQuoteStreamAdapter(adapter: import('@quantscript/data').QuoteStreamAdapter): void {
    this.requireLiveRuntime().setQuoteStreamAdapter(adapter);
  }

  /**
   * Set the forming (incomplete) bar for a symbol.
   * Updates latestQuotes so trade.symbolInfo().bid/ask reflect the freshest price.
   * Called by the host runtime (CF-DO, CLI) before script execution.
   */
  setFormingBar(symbol: string, bar: Candle): void {
    const sel = this.eventMgr.selectionState;
    if (!sel) {
      // selectionState not yet created (host calls setFormingBar before execution).
      // Buffer it — will be flushed when registerEventDriven() creates selectionState.
      this._pendingFormingBars.set(symbol, bar);
      return;
    }
    sel.formingBars.set(symbol, bar);
    // Also refresh latestQuotes from forming bar close (fresher than confirmed candle close)
    const last = bar.close;
    const realQuote = this._realQuotes.get(symbol);
    const info = sel.instrumentCache.get(symbol);
    if (realQuote) {
      // Host-injected real bid/ask beats the synthesized spread (Bruno's
      // instrument spread is hardcoded 0, which would collapse bid==ask).
      sel.latestQuotes.set(symbol, { bid: realQuote.bid, ask: realQuote.ask, last });
    } else if (info) {
      const halfSpread = (info.spread * info.point) / 2;
      sel.latestQuotes.set(symbol, {
        bid: last - halfSpread,
        ask: last + halfSpread,
        last,
      });
    } else {
      sel.latestQuotes.set(symbol, { bid: last, ask: last, last });
    }
  }

  /**
   * Inject a real bid/ask quote for a symbol (host-provided, e.g. CF-DO fetching
   * broker.getQuotes() before execution). Overrides the synthesized
   * close ± half-spread quote in latestQuotes so trade.bid()/trade.ask() reflect
   * the true market spread. The override persists until the next injection —
   * hosts should refresh it on every run. Malformed quotes are ignored.
   */
  setRealQuote(symbol: string, bid: number, ask: number): void {
    if (!(bid > 0) || !(ask > 0) || ask < bid) return;
    this._realQuotes.set(symbol, { bid, ask });
    const sel = this.eventMgr.selectionState;
    if (sel) {
      const last = sel.formingBars.get(symbol)?.close
        ?? sel.latestQuotes.get(symbol)?.last
        ?? (bid + ask) / 2;
      sel.latestQuotes.set(symbol, { bid, ask, last });
    }
  }

  /**
   * Set the tick symbols for TickEngine subscription.
   * These are the symbols declared in the ticks() declaration.
   * The TickEngine will subscribe to these symbols (plus the primary candle
   * symbol if candles() is also declared) when it starts.
   */
  setTickSymbols(symbols: string[]): void {
    this.tickSymbols = symbols;
  }

  /**
   * Manually start the TickEngine for real-time tick dispatch.
   * Call this after setQuoteStreamAdapter() and setTickSymbols() if the engine
   * needs to be started outside of the normal execution cycle (e.g., after run1).
   * Idempotent — only starts the engine once.
   */
  startTickEngine(): void {
    const runtime = this.liveRuntime;
    if (!runtime) return;
    if (!this.tickSymbols.length) return;
    const deps: TickOrchestrationDeps = {
      logFn: this.logFn,
      dispatchTick: async (event) => {
        const ctx = this.buildContext();
        await this.eventMgr.getEventDispatcher()?.dispatchReactiveTick(event, this.globalEnv, this.logFn, ctx);
      },
      onBarComplete: (symbol, candle) => {
        candle.isCurrent = false;
        candle.incomplete = false;
        this.frameModel.appendCandles([candle]);
      },
      tickSymbols: this.tickSymbols,
      primaryCandleSymbol: this.frameModel.input.series?.instrument?.symbol ?? '',
    };
    runtime.startTickEngine(deps);
  }

  /**
   * Register a callback for TickEngine status changes.
   * Useful for detecting when the QuoteStream disconnects at runtime
   * so the caller can fall back to OHLCV polling.
   *
   * Callback fires with: 'idle' | 'paused' | 'stopped' when stream drops,
   * and 'running' when stream is healthy.
   */
  onTickEngineStatusChange(callback: (status: string) => void): void {
    this.liveRuntime?.onTickEngineStatusChange(callback);
  }

  /**
   * Configure live trading safety guardrails.
   * Merges with defaults; only specified fields are overridden.
   */
  setLiveRiskConfig(config: Partial<RiskGuardConfig>): void {
    this.requireLiveRuntime().setLiveRiskConfig(config);
  }

  /** Get the broker state sync (if in live mode). */
  getBrokerStateSync(): LiveBrokerStateSyncLike | undefined {
    return this.liveRuntime?.getBrokerStateSync();
  }

  /** Pending allocated capital for virtual account (set by host before execution). */
  private _pendingAllocatedCapital: number = 0;

  /** Pending VA starting balance (persisted running total restored by the host). */
  private _pendingInitialBalance: number | undefined;

  /**
   * Set the allocated capital for per-strategy virtual account isolation.
   * Must be called before execution. The virtual account is configured on the
   * BrokerStateSync when the trading engine is created (or on next ensureTradingEngine call).
   * Optional initialBalance restores the persisted running total so the freshly
   * created VA starts from it instead of allocatedCapital.
   */
  setAllocatedCapital(amount: number, initialBalance?: number): void {
    this._pendingAllocatedCapital = amount;
    if (initialBalance != null) this._pendingInitialBalance = initialBalance;
    // Delegate to the live runtime (no-op in backtest/forwardtest).
    this.liveRuntime?.setAllocatedCapital(amount, initialBalance);
  }

  /** Get the risk guard (if in live mode). */
  getRiskGuard(): RiskGuardLike | undefined {
    return this._liveRiskGuard;
  }

  /** Get the event dispatcher (if in event-driven mode). */
  getEventDispatcher(): EventDispatcher | undefined {
    return this.eventMgr.getEventDispatcher();
  }

  /**
   * Lazily ensure a trade engine exists and is configured for the given AST.
   * Called at the start of executeWithDataFrame before execution begins.
   * Creates the engine on first strategy encounter and registers strategy.* property defaults.
   * For indicator mode, the engine (if any) is released.
   * In Forwardtest mode, the engine state is preserved across executions.
   * In Live mode, the engine is set to live mode and a BrokerStateSync is created.
   */
  private ensureTradingEngine(ast: AST.ScriptRoot): void {
    // Always detect event-driven mode first — needed for all script types
    // (indicator scripts can use event.onCandle() for per-row iteration)
    this.eventMgr.setEventDrivenMode(this.builtinRegistry.detectEventDrivenMode(ast));

    // ── Step 1: Resolve mode (single authority) ──────────────────────────────
    // Priority: host override > mode() declaration > indicator default.
    if (this.modeOverride) {
      this.mode = this.modeOverride;
    } else if (ast.modeDecl) {
      const modeCfg = extractModeConfig(ast.modeDecl);
      if (modeCfg.mode) {
        const m = modeCfg.mode.toLowerCase();
        if (m === 'backtest' || m === 'forwardtest' || m === 'live') {
          this.mode = m;
        }
      }
    } else {
      // No mode() → default to indicator with a warning
      if (this.mode !== 'forwardtest' && this.mode !== 'live' && this.mode !== 'backtest') {
        this.logFn(
          '[WARN] No mode() declaration found. Defaulting to indicator mode. ' +
          'Example: mode({ type: "backtest" }) or mode({ type: "live" })',
          LogLevel.WARN,
        );
        this.mode = 'indicator';
      }
    }

    // ── Step 2: Act on resolved mode ─────────────────────────────────────────

    if (this.mode === 'indicator') {
      // Indicator mode — no engine needed; release any existing engine
      this.engineLifecycle.clearForIndicator();
      this.builtinRegistry.registerModeRestricted();

      // Register event.* builtins if the script uses any event handlers.
      // Guard with _eventBuiltinsRegistered to avoid replacing the dispatcher
      // on warm cycles — the existing dispatcher already has handlers registered
      // during the setup cycle's execute(ast).
      if (this.eventMgr.eventDrivenMode && !this._eventBuiltinsRegistered) {
        const indicatorEvent = this.builtinRegistry.registerIndicatorEvent();
        this.eventMgr.attachDispatcher(indicatorEvent.eventDispatcher, indicatorEvent.selectionState);
        this._eventBuiltinsRegistered = true;
      }
      return;
    }

    // ── backtest / forwardtest / live: create trading engine ───────────────────────

    // Backtest mode requires at least one data() declaration — without it the
    // SimEngine has 0 bars to iterate, so orders queue but never fill.
    // Fail fast with a clear error instead of silently producing 0 trades.
    if (this.mode === 'backtest' && !ast.candlesDecls?.length) {
      const msg = 'Backtest mode requires a candles() declaration to supply price bars. ' +
        'Without it the simulation engine has 0 bars to execute against. ' +
        'Example: candles({ symbol: "BTCUSD", resolution: "1m", bars: 120, adapter: "demotrader.net" })';
      this.logFn(`[ERROR] ${msg}`, LogLevel.ERROR);
      this.runtimeCtx.errorCount++;
      throw new Error(msg);
    }

    // ── Symbol catalog: install script-defined symbols, then require the
    //    tradable symbol(s) to be known before an engine is built. ──
    try {
      const seriesSymbol = this.frameModel.input.series?.instrument?.symbol;
      const venueSymbols =
        this.mode === 'live'
          ? Object.values(extractDataConfig(ast.candlesDecls ?? []).symbols ?? {})
          : [];
      prepareAndAssertRunSymbols(ast, {
        mode: this.mode,
        primarySymbol: seriesSymbol,
        venueSymbols,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logFn(`[ERROR] ${message}`, LogLevel.ERROR);
      this.runtimeCtx.errorCount++;
      throw err;
    }

    // For non-backtest modes, candles() is optional — the host environment can
    // supply data externally (e.g., playground toolbar, CLI flags).
    // Warn if missing so script authors know to declare their data source.
    if (!ast.candlesDecls?.length && !this._dataWarnEmitted) {
      this._dataWarnEmitted = true;
      this.logFn(
        '[WARN] No candles() declaration found. The host environment must supply data externally. ' +
        'Example: candles({ symbol: "BTCUSD", resolution: "1m", bars: 120, adapter: "demotrader.net" })',
        LogLevel.WARN,
      );
    }

    // Extract SimEngine config from broker("sim", { ... }) declaration
    const simEngineCfg = ast.brokerDecls?.length
      ? extractSimEngineConfigFromBrokerDecl(ast.brokerDecls[0])
      : {};

    // Config: defaults < broker("sim") SimEngine config < host override (labs form)
    const initialConfig = { ...DEFAULT_STRATEGY_CONFIG, ...simEngineCfg, ...this.simConfigOverride };
    if (simEngineCfg.executionOverrides || this.simConfigOverride?.executionOverrides) {
      initialConfig.executionOverrides = {
        ...simEngineCfg.executionOverrides,
        ...this.simConfigOverride?.executionOverrides,
      };
    }

    // ── fill_timeframe validation (intrabar fill simulation) ──
    this._fillTimeframe = null;
    if (initialConfig.fillTimeframe) {
      if (this.mode !== 'backtest') {
        if (!this._fillWarnEmitted) {
          this._fillWarnEmitted = true;
          this.logFn(`[WARN] fill_timeframe is backtest-only — ignored in ${this.mode} mode`, LogLevel.WARN);
        }
        delete initialConfig.fillTimeframe;
      } else {
        const mainTf = this.frameModel.input.series?.timeframe;
        if (mainTf) {
          const fillSecs = parseTimeframeToSeconds(initialConfig.fillTimeframe);
          const mainSecs = parseTimeframeToSeconds(mainTf);
          if (fillSecs >= mainSecs || mainSecs % fillSecs !== 0) {
            const msg = `fill_timeframe "${initialConfig.fillTimeframe}" must be finer than and evenly divide the primary timeframe "${mainTf}"`;
            this.logFn(`[ERROR] ${msg}`, LogLevel.ERROR);
            this.runtimeCtx.errorCount++;
            throw new Error(msg);
          }
        }
        this._fillTimeframe = initialConfig.fillTimeframe;
      }
    }

    // ── Live mode: broker + runtime are required ──
    if (this.mode === 'live' && !this.liveRuntime?.hasLiveConnection()) {
      throw new Error(
        'Live mode requires a connected broker and the live-brokers runtime. ' +
        'Attach the runtime via interpreter.attachLiveRuntime(), ensure the broker() ' +
        'declaration is present with valid credentials, and the host has connected ' +
        'via setLiveWire() before execution.',
      );
    }

    // ── Process risk() declaration ──
    const riskConfig = extractRiskConfig(ast.riskDecls);

    // Lazily create the engine on first encounter
    if (!this.engineLifecycle.tradingEngine) {
      // Record what the engine is actually built with — after fill_timeframe
      // validation may have dropped it — so hosts can report the effective config.
      this.resolvedSimConfig = initialConfig;
      if (this.mode === 'live') {
        // Live engine creation is owned by the runtime (LiveEngine +
        // BrokerStateSync + LiveBrokerAdapter). Surface the created objects
        // onto the lifecycle so builtin registration sees them.
        const result = this.requireLiveRuntime().ensureLiveEngine(initialConfig);
        this.engineLifecycle.tradingEngine = result.tradingEngine;
        this.engineLifecycle.canonicalBroker = result.canonicalBroker;
        this._liveRiskGuard = result.riskGuard;
      } else {
        this.engineLifecycle.createEngineForMode(this.mode, initialConfig);
      }

      // Apply trading state deferred by importState() (CF worker cold start with a
      // restored snapshot — the live engine didn't exist then, so the restore was
      // stashed until this point).
      if (this._pendingTradingStateRestore) {
        this.engineLifecycle.tradingEngine!.importState(this._pendingTradingStateRestore);
        this._pendingTradingStateRestore = undefined;
        // Snapshots exported by a non-live engine (stale sim-era snapshots) carry
        // a stale executionMode — force the freshly created engine back to the
        // resolved mode.
        this.engineLifecycle.tradingEngine!.setExecutionMode(this.mode);
      }

      // Configure virtual account if allocated_capital was set
      if (this._pendingAllocatedCapital > 0) {
        this.liveRuntime?.setAllocatedCapital(this._pendingAllocatedCapital, this._pendingInitialBalance);
      }

      if (riskConfig) {
        this.liveRuntime?.applyScriptRiskConfig(riskConfig);
      }

      // Register strategy.* per-bar property defaults (available in all non-indicator modes)
      this.builtinRegistry.registerStrategy(this.engineLifecycle.tradingEngine!);

      // If candles are already loaded when the engine is created (e.g., worker flow
      // where loadCandles() runs before ensureTradingEngine()), set the processed bar
      // count so that only the last confirmed bar triggers strategy logic. Without
      // this, all lookback bars would incorrectly trigger trade.* calls. Trailing
      // forming bars are excluded from the count — runDataFrameLoop skips them.
      const loadedCandles = this.frameModel.input.series?.candles;
      if (loadedCandles && loadedCandles.length > 0) {
        const engine = this.engineLifecycle.tradingEngine!;
        if (this.mode === 'live') {
          engine.forwardtestModeProcessedBarCount = Math.max(0, confirmedCandleCount(loadedCandles) - 1);
        } else if (this.mode === 'forwardtest') {
          engine.forwardtestModeProcessedBarCount = 0;
        }
      }
    }

    // Register risk.* and event/trade builtins.
    // This runs whether the engine was just created above OR was pre-created by
    // importState() (CF worker path). The _eventBuiltinsRegistered guard ensures
    // we don't re-register on subsequent ensureTradingEngine() calls within the
    // same interpreter instance.
    if (!this._eventBuiltinsRegistered && this.engineLifecycle.tradingEngine) {
      // Register risk.* builtins (always available in non-indicator modes)
      this.builtinRegistry.registerRisk(this.engineLifecycle.tradingEngine!, this._liveRiskGuard);

      // Register event/trade builtins when event handlers exist or a broker is available
      if (this.eventMgr.eventDrivenMode || this.engineLifecycle.canonicalBroker) {
        // Derive a default TradeContext in live mode when the host didn't set
        // one (playground/CLI). Orders then carry strategyId metadata to the
        // broker exactly like CF-DO deployments, so introspection ownership
        // matching works in every harness. An explicit setTradeContext()
        // (CF-DO) always takes precedence — it runs before execution.
        if (this.mode === 'live' && !this.tradeContext) {
          this.tradeContext = this.deriveDefaultTradeContext(ast);
          this.logFn(`[LIVE] Derived trade context: strategyId=${this.tradeContext.strategyId}`, LogLevel.DEBUG, 'trade');
        }

        // Wire the ownership key into the live runtime, which uses it for
        // introspection ownership filtering by metadata.deploymentId. strategyId
        // and scriptId are deliberately not passed: both derive from the script
        // name, so sibling deployments would match each other's entities.
        if (this.tradeContext) {
          this.liveRuntime?.setOwnershipKey(this.tradeContext.deploymentId);
        }

        // Capture previous selectionState — forming bars set by the host before
        // this point (via setFormingBar) live in the OLD selectionState and must
        // be migrated to the freshly created one (happens on re-runs after reset()).
        const prevSel = this.eventMgr.selectionState;
        const reg = this.builtinRegistry.registerEventDriven(this.engineLifecycle.canonicalBroker, this.tradeContext);
        // Point the sim broker at the strategy's symbol so order requests that
        // omit symbol resolve correctly (series may already be loaded here).
        const simSymbol = this.frameModel.input.series?.instrument.symbol;
        if (simSymbol) this.engineLifecycle.simBroker?.setDefaultSymbol(simSymbol);
        // Always attach so eventMgr.selectionState is available for setFormingBar(),
        // broker state sync, and quote injection — even in non-event-driven scripts.
        this.eventMgr.attachDispatcher(reg.eventDispatcher, reg.selectionState);

        // Wire the fresh selectionState into BrokerStateSync + introspection now
        // (not only at the first execution cycle), so top-level introspection
        // calls write into the same state the builtins read.
        // Rebind the fresh selectionState/tradeContext into the live runtime
        // (BrokerStateSync + LiveBrokerAdapter read the externally-owned state).
        this.liveRuntime?.rebindSelectionState(reg.selectionState, this.tradeContext);

        // Migrate forming bars from previous selectionState (re-run after reset())
        if (prevSel) {
          for (const [sym, bar] of prevSel.formingBars) {
            this.setFormingBar(sym, bar);
          }
        }

        // Flush forming bars buffered before selectionState existed (first run)
        for (const [sym, bar] of this._pendingFormingBars) {
          this.setFormingBar(sym, bar);
        }
        this._pendingFormingBars.clear();

        // Seed real quotes for symbols without a forming bar (setFormingBar
        // already applied the override for symbols that have one).
        for (const [sym, rq] of this._realQuotes) {
          if (!reg.selectionState.latestQuotes.has(sym)) {
            reg.selectionState.latestQuotes.set(sym, { bid: rq.bid, ask: rq.ask, last: (rq.bid + rq.ask) / 2 });
          }
        }
      }

      this._eventBuiltinsRegistered = true;
    }

    // In backtest mode, the engine is re-created on every execution with latest config.
    // In paper/live mode, config was baked in at creation time — keep engine state intact.
    // Note: all config comes from mode() and broker() declarations.
  }

  /**
   * Derive a default TradeContext when the host didn't provide one (playground/
   * CLI live mode). Generates a random 4-hex ownership key per session so
   * even direct interpreter runs get unique deployment IDs. The scriptId
   * remains the sanitized script name for display/provenance.
   */
  private deriveDefaultTradeContext(ast: AST.ScriptRoot): import('./builtins/trade.ts').TradeContext {
    const rawName = (ast.modeDecl ? extractScriptName(ast.modeDecl) : undefined) || this.scriptName;
    const sanitized = rawName ? sanitizeStrategyId(rawName) : '';
    const scriptId = sanitized || `qs-${this.cachedCode ? computeHash(this.cachedCode) : 'unnamed'}`;
    // Random 4-char hex ownership key (per-session unique for local testing)
    const ownershipKey = Math.floor(Math.random() * 0x10000).toString(16).toUpperCase().padStart(4, '0');
    return {
      deploymentId: ownershipKey,
      scriptId,
      strategyId: ownershipKey,
      runId: `local-${Date.now().toString(36)}`,
      symbol: this.frameModel.input.series?.instrument.symbol ?? '',
      mode: this.mode.toUpperCase(),
    };
  }

  /**
   * Initialize the Run Journal for a strategy execution.
   * Creates a RunLogger with StdoutSink and JsonlSink based on config and environment.
   * Called from executeWithDataFrame() after ensureTradingEngine().
   */
  private initRunJournal(ast: AST.ScriptRoot): void {
    // Host-provided journal config (CLI flags / embedding options), merged over
    // RunLogger's built-in defaults. runDir falls back to the legacy option.
    const loggingCfg: Partial<JournalConfig> = {
      runDir: this.journalDir,
      ...this.journalOptions,
    };

    this.runLogger = new RunLogger(loggingCfg, this.mode, 
      this.frameModel.input.series?.instrument.symbol ?? null,
      this.frameModel.input.series?.timeframe ?? null);

    // StdoutSink: delegates to existing logFn/stderrFn callbacks
    if (this.runLogger.config.stdout) {
      this.runLogger.addSink(new StdoutSink(this.logFn, this.stderrFn));
    }

    // JsonlSink: file mode (CLI) or buffer mode (browser)
    if (this.runLogger.config.jsonl) {
      this.jsonlSink = new JsonlSink({
        mode: this.journalMode,
        runDir: this.runLogger.config.runDir,
        runId: this.runLogger.runId,
        symbol: this.runLogger.symbol,
        timeframe: this.runLogger.timeframe,
        filename: this.journalName,
        warnFn: (msg) => this.logFn(msg, LogLevel.WARN, 'status'),
      });
      this.runLogger.addSink(this.jsonlSink);
    }

    // Update the BuiltinRegistry's lazy RunLogger reference so trade.* handlers
    // can emit journal events at call time.
    this.builtinRegistry.setRunLogger(this.runLogger);

    // Propagate to the trading engine so SimEngine fills/closes/cancels emit
    // structured journal events alongside their [TE] log lines.
    this.engineLifecycle.tradingEngine?.setRunLogger?.(this.runLogger);

    // Also propagate to BrokerStateSync if in live mode
    this.getBrokerStateSync()?.setRunLogger(this.runLogger);
    this.liveRuntime?.setRunLogger?.(this.runLogger);
  }

  /**
   * Synchronously update selection state from SimBroker for backtest/forwardtest.
   * Reads canonical snapshots directly from the in-memory SimBroker.
   */
  private syncBacktestSelectionState(): void {
    const sim = this.engineLifecycle.simBroker;
    if (!sim || !this.eventMgr.eventDispatcher) return;

    // Keep the default symbol current (series may load after engine creation)
    const symbol = this.frameModel.input.series?.instrument.symbol;
    if (symbol) sim.setDefaultSymbol(symbol);

    const dispatcher = this.eventMgr.eventDispatcher;
    if (this._pendingDispatcherPrime) {
      const prime = this._pendingDispatcherPrime;
      this._pendingDispatcherPrime = null;
      dispatcher.primeFromSim(prime.orders, prime.fills, prime.positions);
    }

    dispatcher.updateFromSim(
      sim.trade.orders(),
      sim.trade.fills(),
      sim.trade.positions(),
      sim.getOrderOutcomes(),
    );
  }

  /**
   * Shared per-frame sync logic used by EventManager.runDataFrameLoop.
   * Updates quote cache, backtest simulated timer, and backtest selection state.
   */
  private syncPerFrameState(i: number): void {
    // Emit bar.closed for the previous bar (i-1) before processing bar i.
    // At this point, the frame callback for bar i-1 has completed, so
    // barHadTradeRef reflects whether a trade occurred on that bar.
    if (i > 0 && this.runLogger) {
      const barLogging = this.runLogger.config.barLogging;
      const hadTrade = this.builtinRegistry.barHadTradeRef.current;
      if (barLogging === 'on_bar' || (barLogging === 'on_trade' && hadTrade)) {
        const prevBar = this.currentBars[i - 1];
        if (prevBar) {
          this.runLogger.emit('bar.closed', 'DEBUG', 'engine', {
            bar_index: i - 1,
            time: prevBar.time,
            open: prevBar.open,
            high: prevBar.high,
            low: prevBar.low,
            close: prevBar.close,
            volume: prevBar.volume ?? null,
          });
        }
      }
    }
    // Reset trade flag for the current bar
    this.builtinRegistry.barHadTradeRef.current = false;

    // Update latest quote cache and forming bar from current bar.
    // In backtest/forwardtest: synthesize a forming bar from the confirmed candle so
    // trade.formingCandle() / trade.last() / trade.bid() / trade.ask() work identically
    // to live mode — strategies switch modes without code changes.
    // In live mode: the host runtime injects the real forming bar via setFormingBar();
    // only update latestQuotes from confirmed bars if no forming bar is present yet.
    const bar = this.currentBars[i];
    if (bar && this.eventMgr.selectionState) {
      const symbol = this.frameModel.input.series?.instrument.symbol ?? '';
      if (symbol) {
        const sel = this.eventMgr.selectionState;
        const isSimMode = this.mode === 'backtest' || this.mode === 'forwardtest';

        if (isSimMode || !sel.formingBars.has(symbol)) {
          const last = bar.close;
          const realQuote = this._realQuotes.get(symbol);
          const info = sel.instrumentCache.get(symbol);
          if (realQuote) {
            sel.latestQuotes.set(symbol, { bid: realQuote.bid, ask: realQuote.ask, last });
          } else if (info) {
            const halfSpread = (info.spread * info.point) / 2;
            sel.latestQuotes.set(symbol, {
              bid: last - halfSpread,
              ask: last + halfSpread,
              last,
            });
          }

          // Synthesize forming bar in sim modes so trade.formingCandle() is non-null
          if (isSimMode) {
            sel.formingBars.set(symbol, { ...bar, incomplete: true });
          }
        }
      }
    }

    // In event-driven mode: backtest simulated timer (onTick is reactive, not simulated)
    if (this.eventMgr.eventDrivenMode && this.eventMgr.eventDispatcher) {
      if (bar && this.mode !== 'live' && this.mode !== 'forwardtest') {
        this.eventMgr.eventDispatcher.checkTimer(bar.time * 1000);
      }
    }

    // In backtest/forwardtest mode: sync SimEngine state to selection (accountInfo, positions, etc.)
    // This ensures trade.positions(), trade.account().equity etc. reflect engine state.
    // In forwardtest mode, this is essential for trade.positions() to see SimEngine positions.
    // In live mode: selection.positions is synced by BrokerStateSync.syncBeforeBar()
    // (broker-authoritative), and selection.accountInfo is synced after syncBeforeBar()
    // in executeWithDataFrameAsync(). syncBacktestSelectionState() is NOT used in live
    // mode because it would overwrite positions from the engine's openTrades.
    if (this.eventMgr.eventDrivenMode && this.eventMgr.eventDispatcher &&
        (this.mode === 'backtest' || this.mode === 'forwardtest')) {
      this.syncBacktestSelectionState();
    }
  }

  /**
   * Emit bar.closed for the last bar after the iteration loop completes.
   * syncPerFrameState emits for bar i-1 at the start of bar i, so the final
   * bar's event is never emitted during the loop — this handles that case.
   */
  private emitBarClosedForLastBar(lastBarIndex: number): void {
    if (!this.runLogger || lastBarIndex < 0) return;
    const barLogging = this.runLogger.config.barLogging;
    const hadTrade = this.builtinRegistry.barHadTradeRef.current;
    if (barLogging === 'on_bar' || (barLogging === 'on_trade' && hadTrade)) {
      const lastBar = this.currentBars[lastBarIndex];
      if (lastBar) {
        this.runLogger.emit('bar.closed', 'DEBUG', 'engine', {
          bar_index: lastBarIndex,
          time: lastBar.time,
          open: lastBar.open,
          high: lastBar.high,
          low: lastBar.low,
          close: lastBar.close,
          volume: lastBar.volume ?? null,
        });
      }
    }
  }

  getChartData(): ChartData {
    return this.chartData;
  }

  getFrameModel(): FrameModel {
    return this.frameModel;
  }

  /** Whether the script called exit() during execution. CLI checks this to trigger graceful shutdown. */
  isExitRequested(): boolean {
    return this._exitRequested;
  }

  /** The reason string passed to exit(), if any. */
  getExitReason(): string | undefined {
    return this._exitReason;
  }

  /** Get the Run Journal output for the most recent execution (null if no journal). */
  getRunJournal(): JournalOutput | null {
    if (!this.runLogger) return null;
    return {
      runId: this.runLogger.runId,
      filePath: this.jsonlSink?.getFilePath() ?? null,
      lines: this.jsonlSink?.getLines() ?? [],
      eventCount: this.runLogger.getEventCount(),
    };
  }

  /** Get the RunLogger instance for the current run (null if not initialized). */
  getRunLogger(): RunLogger | null {
    return this.runLogger;
  }

  /**
   * Set the host-provided audit sink callback for trade execution events.
   * The sink receives structured AuditEvent objects for trade.requested,
   * trade.filled, and trade.rejected events from the live broker path.
   */
  setAuditSink(sink: AuditSinkFn | null): void {
    this.builtinRegistry.setAuditSink(sink);
  }

  /**
   * Full reset: clears the FrameModel, column series, vars, and AST cache.
   * Use this instead of frameModel.clear() to ensure the interpreter and
   * FrameModel stay in sync.
   */
  reset(): void {
    this.logFn('[reset] clearing interpreter state (FrameModel, vars, AST)', LogLevel.DEBUG);
    this.eventMgr.reset();
    this.frameModel.clear();
    this.runtimeCtx.resetState();
    setTaRuntimeContext(null);
    this.cachedCode = null;
    this.cachedAst = null;
    this.codeDirty = false;
    this.currentBars = [];
    this._fillSeries = null;
    this._fillBarGroups = null;
    this._fillTimeframe = null;
    this._fillWarnEmitted = false;
    // The next run's script/override may resolve a different config; don't
    // let a stale one leak into a report before the engine is rebuilt.
    this.resolvedSimConfig = null;
    this._eventBuiltinsRegistered = false;
    this._setupComplete = false;
    // Drop any restore state imported by importState() — a full reset starts a
    // fresh run, so a previously imported snapshot must not seed the next script.
    this._pendingGlobalsRestore.clear();
    this._pendingTradingStateRestore = null;
    this._restoredPendingState = false;
    this._pendingFormingBars.clear();
    this._pendingDispatcherPrime = null;
    // Drop stale data.loadCandles() callback results — advanceSecurityResults()
    // would otherwise keep re-defining dead variable names into the next
    // script's globalEnv, clobbering any same-named variables it declares.
    this._securityResults.clear();
    this.clearDataRequests();
    // Destroy the trading engine so ensureTradingEngine() recreates it
    // fresh on next execution — prevents accumulated trades/equity from
    // leaking into subsequent runs.
    this.engineLifecycle.clearForIndicator();
    // Clear live broker state to prevent leftover live mode state from affecting
    // subsequent runs (e.g., switching from a live script to a backtest script).
    this.liveRuntime?.clearLiveBroker();
    // Close and discard current run journal so a fresh one is created on next execution.
    if (this.runLogger) {
      this.runLogger.close();
      this.runLogger = null;
      this.jsonlSink = null;
      this.builtinRegistry.setRunLogger(null);
    }
  }

  /**
   * Light reset for re-execution against existing data.
   * Clears execution state (vars, column series, event handlers, computed outputs)
   * but preserves candle data, cached AST, and input overrides.
   * Use this for parameter sweeps / input-only re-runs where data hasn't changed.
   */
  resetForReExecution(): void {
    this.logFn('[reset] light reset for re-execution (preserving candle data)', LogLevel.DEBUG);
    this.eventMgr.reset();
    this.runtimeCtx.resetState();
    this._fillBarGroups = null;
    this._eventBuiltinsRegistered = false;
    this._setupComplete = false;
    // Restore state from an earlier importState() belongs to the run being
    // discarded, not the re-execution.
    this._pendingGlobalsRestore.clear();
    this._pendingTradingStateRestore = null;
    this._restoredPendingState = false;
    this._pendingDispatcherPrime = null;
    // Callback results are rebuilt by processCallbackLoads() on the next setup
    // cycle (input overrides may have changed the values they close over).
    this._securityResults.clear();
    this.clearDataRequests();
    // Destroy the trading engine entirely so ensureTradingEngine() recreates
    // it fresh on next execution. This guarantees clean trading state (no
    // accumulated trades/equity from previous runs) and re-registers all
    // strategy.*/risk.* builtins against the new engine instance.
    this.engineLifecycle.clearForIndicator();
    // Close current run journal for a fresh one on next execution
    if (this.runLogger) {
      this.runLogger.close();
      this.runLogger = null;
      this.jsonlSink = null;
      this.builtinRegistry.setRunLogger(null);
    }
    // Intentionally NOT clearing:
    // - frameModel.input.series (candle data preserved)
    // - cachedAst / cachedCode (AST preserved)
    // - inputRegistry overrides (preserved for re-execution)
    // - globalEnv (const/let re-declaration uses Map.set which overwrites safely)
  }

  // ── State Export / Import ─────────────────────────────────────────────────────
  // Enables pause/resume of deployed live/paper strategies between bar-close
  // executions. The exported snapshot is JSON-serializable and safe to store
  // in a database (Postgres/MySQL) as `state_json`.
  //
  // What is captured:
  // - var keyword persistence (RuntimeContext)
  // - Explicit user state (state.* object for cross-worker persistence)
  // - Trading engine state (open/closed trades, pending orders, cash, risk)
  // - FrameModel execution state (lifecycle, metadata, version)
  // - Interpreter-level state (mode, script name, overlay)
  // - Compatibility metadata (script hash, config hash, platform version)
  // - Resolved input values (informational, not auto-applied on import)
  //
  // What is NOT captured (rebuilt on import):
  // - AST / cached code (host environment manages code)
  // - Candle data (host environment re-fetches data)
  // - Broker connections (host environment reconnects)
  // - Event handlers (re-registered on next execution)
  // - Tick engine / quote stream (host environment restarts)
  // - Derived series cache (rebuilt during execution)
  // - Chart outputs, logs, trade events (output-only)

  /**
   * Export the interpreter's execution state as a JSON-serializable snapshot.
   * Call this after a bar-close cycle to persist state for later resumption.
   *
   * The snapshot includes:
   * - var persistence and state.* user state
   * - Trading engine state (positions, orders, cash, risk counters)
   * - FrameModel execution state
   * - Compatibility hashes (scriptHash, configHash) for mismatch detection
   * - Metadata (exportedAt, lastBarTime, platformVersion)
   *
   * @returns A StateSnapshot safe for JSON.stringify() and database storage.
   */
  exportState(): StateSnapshot {
    this.logFn('[exportState] serializing interpreter state', LogLevel.DEBUG);

    // Compute compatibility hashes
    const scriptHash = this.cachedCode ? computeHash(this.cachedCode) : null;
    const resolvedInputs = this.inputRegistry.getResolvedInputs();
    const configHash = computeObjectHash(resolvedInputs);

    // Collect var persistence + user state from RuntimeContext
    const varExport = this.runtimeCtx.exportVars();

    // Collect top-level `let` globals (transparent cross-worker persistence).
    // Only names declared with `let` in the script's top-level body are captured —
    // this excludes builtin namespaces, dotted state.* keys, and data bindings.
    // Values that are not losslessly serializable (series, functions) are skipped
    // outright rather than downgraded to null; series-backed scalars are captured
    // as plain values.
    const globals: Record<string, ReturnType<typeof serializeQSValue>> = {};
    if (this.cachedAst) {
      const letNames = new Set<string>();
      for (const stmt of this.cachedAst.body) {
        if (stmt.type === 'VariableDeclaration' && stmt.kind === 'let') {
          letNames.add(stmt.name);
        } else if (stmt.type === 'MultiDeclaration' && stmt.kind === 'let') {
          for (const d of stmt.declarations) letNames.add(d.name);
        } else if (stmt.type === 'DestructuringDeclaration' && stmt.kind === 'let') {
          for (const n of stmt.names) letNames.add(n);
        }
      }
      const envSnap = this.globalEnv.snapshot();
      for (const name of letNames) {
        const entry = envSnap.entries.get(name);
        if (entry && entry.varKind === 'let' && isLosslesslySerializable(entry.value)) {
          globals[name] = serializeQSValue(entry.value);
        }
      }
    }

    // Determine last bar time from trading engine
    let lastBarTime: number | null = null;
    const engine = this.engineLifecycle.tradingEngine;
    if (engine) {
      const engineSnap = engine.exportState();
      if (engineSnap.lastBar) {
        lastBarTime = engineSnap.lastBar.time;
      }
    }

    return {
      version: CURRENT_SNAPSHOT_VERSION,
      warnings: [],
      interpreter: {
        mode: this.mode,
        scriptName: this.scriptName,
      },
      runtime: {
        scriptHash,
        configHash,
        platformVersion: COMPILER_VERSION,
        exportedAt: Date.now(),
        lastFrameIndex: this.runtimeCtx.currentFrameIndex >= 0
          ? this.runtimeCtx.currentFrameIndex
          : null,
        lastBarTime,
        vars: varExport.vars,
        initializedVars: varExport.initializedVars,
        userState: varExport.userState,
        globals,
        inputValues: resolvedInputs,
      },
      trading: engine?.exportState() ?? null,
      frameModel: {
        executionState: this.frameModel.state.executionState,
        scriptMetadata: this.frameModel.state.scriptMetadata
          ? { ...(this.frameModel.state.scriptMetadata as unknown as Record<string, unknown>) }
          : null,
        scriptVersion: this.frameModel.state.scriptVersion,
      },
    };
  }

  /**
   * Restore the interpreter's execution state from a previously exported snapshot.
   * Call this before a bar-close cycle to resume from persisted state.
   *
   * Import protocol:
   * 1. Migrate snapshot to current version (handles older formats)
   * 2. Validate script hash (reject on mismatch by default)
   * 3. Validate config hash (warn on mismatch, reset derived state)
   * 4. Restore interpreter-level state (mode, script name)
   * 5. Restore var persistence + user state (RuntimeContext)
   * 6. Restore trading engine state (if snapshot had one)
   * 7. Restore FrameModel execution state
   *
   * Hash mismatch behavior:
   * - Script hash mismatch: By default, throws an error. Pass `{ allowScriptMismatch: true }`
   *   to import only userState and vars (resets trading engine and derived state).
   * - Config hash mismatch: Warns and resets trading engine derived state (equity history,
   *   pending orders) but imports userState and vars normally.
   *
   * The host environment is responsible for:
   * - Re-loading candle data (via loadCandles/appendCandles)
   * - Re-connecting broker (if live mode)
   * - Re-parsing code (via updateCode)
   *
   * @param snap A StateSnapshot previously produced by exportState(), or raw JSON.parse() output.
   * @param options Optional import options.
   * @param options.allowScriptMismatch If true, allow import even when script hash differs.
   *        Only userState and vars are restored; trading engine state is reset.
   * @throws If the snapshot version is unsupported or script hash mismatches (by default).
   */
  importState(snap: StateSnapshot | unknown, options?: { allowScriptMismatch?: boolean }): void {
    // Migrate/validate the snapshot to current version
    const migrated = migrateStateSnapshot(snap);
    const warnings = migrated.warnings;
    const allowScriptMismatch = options?.allowScriptMismatch ?? false;

    this.logFn('[importState] restoring interpreter state', LogLevel.DEBUG);

    // ── Compatibility checks ──────────────────────────────────────────────
    const currentScriptHash = this.cachedCode ? computeHash(this.cachedCode) : null;
    const currentResolvedInputs = this.inputRegistry.getResolvedInputs();
    const currentConfigHash = computeObjectHash(currentResolvedInputs);
    const hasRegisteredInputs = Object.keys(currentResolvedInputs).length > 0;

    // Script hash mismatch detection
    if (migrated.runtime.scriptHash && currentScriptHash &&
        migrated.runtime.scriptHash !== currentScriptHash) {
      if (!allowScriptMismatch) {
        throw new Error(
          `Script hash mismatch: snapshot was exported from a different script ` +
          `(snapshot: ${migrated.runtime.scriptHash}, current: ${currentScriptHash}). ` +
          `Pass { allowScriptMismatch: true } to import only persistent state (vars + state.*).`,
        );
      }
      // Partial import: only restore userState and vars, skip trading engine
      warnings.push(
        `Script hash mismatch — importing only userState and vars ` +
        `(snapshot: ${migrated.runtime.scriptHash}, current: ${currentScriptHash})`,
      );
      this.logFn(`[importState] ${warnings[warnings.length - 1]}`, LogLevel.WARN);

      // Restore interpreter-level state
      this.mode = migrated.interpreter.mode;
      this.scriptName = migrated.interpreter.scriptName;

      // Restore only persistent state (vars + userState + globals)
      this.runtimeCtx.importVars({
        vars: migrated.runtime.vars,
        initializedVars: migrated.runtime.initializedVars,
        userState: migrated.runtime.userState,
      });
      this.stashGlobalsForRestore(migrated.runtime.globals);

      // Do NOT restore trading engine — it belongs to the old script
      // Do NOT restore FrameModel state — it belongs to the old script

      this.logFn(
        `[importState] partial restore (script mismatch): ` +
        `vars=${Object.keys(migrated.runtime.vars).length}, ` +
        `userState=${Object.keys(migrated.runtime.userState).length}, ` +
        `globals=${this._pendingGlobalsRestore.size}`,
        LogLevel.INFO,
      );
      return;
    }

    // Config hash mismatch detection (non-fatal — warn and reset derived state)
    // Skip if input registry is empty (inputs not yet registered — common in worker/serverless contexts)
    if (hasRegisteredInputs && migrated.runtime.configHash && currentConfigHash &&
        migrated.runtime.configHash !== currentConfigHash) {
      warnings.push(
        `Config hash mismatch — inputs changed ` +
        `(snapshot: ${migrated.runtime.configHash}, current: ${currentConfigHash}). ` +
        `Trading engine derived state will be reset.`,
      );
      this.logFn(`[importState] ${warnings[warnings.length - 1]}`, LogLevel.WARN);
    }

    // ── Full import ───────────────────────────────────────────────────────

    // 1. Restore interpreter-level state
    this.mode = migrated.interpreter.mode;
    this.scriptName = migrated.interpreter.scriptName;

    // Propagate mode to the trading engine if it exists
    if (this.engineLifecycle.tradingEngine) {
      this.engineLifecycle.tradingEngine.setExecutionMode(
        this.mode === 'indicator' ? 'backtest' : this.mode,
      );
    }

    // 2. Restore var persistence + user state
    this.runtimeCtx.importVars({
      vars: migrated.runtime.vars,
      initializedVars: migrated.runtime.initializedVars,
      userState: migrated.runtime.userState,
    });
    this.stashGlobalsForRestore(migrated.runtime.globals);

    // 3. Restore trading engine state (if present in snapshot and not a config mismatch)
    const configMismatch = warnings.some(w => w.includes('Config hash mismatch'));
    if (migrated.trading && !configMismatch) {
      if (this.engineLifecycle.tradingEngine) {
        // Engine already exists — restore the mutable state into it
        this.engineLifecycle.tradingEngine.importState(migrated.trading);
      } else if (this.mode === 'live') {
        // Live engine creation is owned by the live runtime (ensureLiveEngine) and
        // must run after the host connects the transport (setLiveWire).
        // Creating a sim engine here via createEngineForMode() would bypass the
        // LiveBrokerAdapter and leave orders local. Defer the restore until
        // ensureTradingEngine() creates the live engine.
        this._pendingTradingStateRestore = migrated.trading;
        this.logFn(
          '[importState] live mode — deferred trading engine restore until live engine creation',
          LogLevel.INFO,
        );
      } else {
        // Create one based on the interpreter mode. Use interpreter.mode (not
        // trading.executionMode) to ensure the engine type matches the intended
        // mode. This handles cases where the snapshot was created with a different
        // engine type (e.g., SIM mode snapshot for a LIVE script).
        const engineMode = this.mode === 'indicator' ? 'backtest' : this.mode;
        this.engineLifecycle.createEngineForMode(
          engineMode,
          migrated.trading.config as unknown as Record<string, unknown>,
        );
        this.engineLifecycle.tradingEngine!.importState(migrated.trading);
      }
    } else if (migrated.trading && configMismatch) {
      // Config changed — restore trading engine but reset derived state
      if (this.engineLifecycle.tradingEngine) {
        this.engineLifecycle.tradingEngine.importState(migrated.trading);
      } else if (this.mode === 'live') {
        // Same as above — defer until the live runtime creates the live engine.
        this._pendingTradingStateRestore = migrated.trading;
        this.logFn(
          '[importState] live mode (config mismatch) — deferred trading engine restore until live engine creation',
          LogLevel.INFO,
        );
      } else {
        const engineMode = this.mode === 'indicator' ? 'backtest' : this.mode;
        this.engineLifecycle.createEngineForMode(
          engineMode,
          migrated.trading.config as unknown as Record<string, unknown>,
        );
        this.engineLifecycle.tradingEngine!.importState(migrated.trading);
      }
      // Note: the engine's importState restores everything; the host environment
      // should be aware that input-dependent derived values may be stale.
    }
    if (migrated.trading) this._restoredPendingState = true;

    // Snapshot the restored sim state for the event dispatcher's first sync —
    // fills and positions from before the snapshot are history, not new events.
    this._pendingDispatcherPrime = null;
    if (migrated.trading && this.engineLifecycle.simBroker) {
      const sim = this.engineLifecycle.simBroker;
      this._pendingDispatcherPrime = {
        orders: sim.trade.orders(),
        fills: sim.trade.fills(),
        positions: sim.trade.positions(),
      };
    }

    // 4. Restore FrameModel execution state
    this.frameModel.state.executionState = migrated.frameModel.executionState;
    this.frameModel.state.scriptMetadata = migrated.frameModel.scriptMetadata as any;
    this.frameModel.state.scriptVersion = migrated.frameModel.scriptVersion;

    this.logFn(
      `[importState] restored: mode=${this.mode}, ` +
      `vars=${Object.keys(migrated.runtime.vars).length}, ` +
      `userState=${Object.keys(migrated.runtime.userState).length}, ` +
      `globals=${this._pendingGlobalsRestore.size}, ` +
      `trading=${migrated.trading ? migrated.trading.type : 'none'}, ` +
      `frameVersion=${migrated.frameModel.scriptVersion}` +
      (warnings.length ? `, warnings=${warnings.length}` : ''),
      LogLevel.INFO,
    );
  }

  getInputRegistry(): InputRegistry {
    return this.inputRegistry;
  }

  /**
   * Stash serialized top-level `let` globals from a snapshot. Applied later by
   * restorePendingGlobals() after top-level code re-executes (setup phase).
   */
  private stashGlobalsForRestore(serialized: Record<string, import('./state-snapshot.ts').SerializableQSValue> | undefined): void {
    if (!serialized) return;
    for (const [name, value] of Object.entries(serialized)) {
      this._pendingGlobalsRestore.set(name, deserializeQSValue(value));
    }
  }

  /**
   * Apply globals stashed by importState() after top-level code re-executed.
   * Only overwrites names still declared as `let` in the current script —
   * renamed/removed variables are silently ignored.
   */
  private restorePendingGlobals(): void {
    if (this._pendingGlobalsRestore.size === 0) return;
    let restored = 0;
    for (const [name, value] of this._pendingGlobalsRestore) {
      const entry = this.globalEnv.getEntry(name);
      if (entry && entry.varKind === 'let') {
        this.globalEnv.set(name, value);
        restored++;
      }
    }
    this._pendingGlobalsRestore.clear();
    if (restored > 0) {
      this.logFn(`[importState] restored ${restored} top-level let global(s) from snapshot`, LogLevel.DEBUG);
    }
  }

  /** Get the status message set by strategy.setStatus(). Empty string if not set. */
  getStatusMessage(): string {
    return this._statusMessageRef.current;
  }

  getEnvironment(): Environment {
    return this.globalEnv;
  }

  // ── state.* Global Initialization ──────────────────────────────────────────
  // Registers the `state` object in the global environment so that scripts can
  // read/write `state.<property>` for cross-worker persistent state.
  //
  // Reads: `state.entriesToday` → env.get("state.entriesToday") via dotted-name lookup
  // Writes: `state.entriesToday = 5` → assignTarget() syncs to runtimeCtx.userState

  /**
   * Initialize the `state` global object from runtimeCtx.userState.
   * Pre-populates dotted-name keys (e.g., `state.entriesToday`) in globalEnv
   * so that reads work via the environment's dotted-name lookup.
   * Also defines `state` as an object QSValue for fallback property access.
   */
  private initializeStateGlobal(): void {
    const env = this.globalEnv;

    // Build a QSValue object for `state` so fallback property access works
    const stateObj: QSValue = { kind: 'object', fields: new Map() };

    // Pre-populate from runtimeCtx.userState
    this.runtimeCtx.forEachUserState((key, value) => {
      env.define(`state.${key}`, value, 'let');
      stateObj.fields.set(key, value);
    });

    // Define `state` itself as an object in the global environment
    env.define('state', stateObj, 'let');
  }

  // ── Renderer Support ──────────────────────────────────────────────────────

  buildScriptMetadata(): ScriptMetadata {
    return {
      name: this.scriptName,
      mode: this.mode === 'indicator' ? 'indicator' : 'strategy',
      compilerVersion: COMPILER_VERSION,
      specVersion: LANGUAGE_SPEC_VERSION,
    };
  }

  // ── Execution ────────────────────────────────────────────────────────────

  async execute(ast: AST.ScriptRoot): Promise<{ errors: number }> {
    this.runtimeCtx.beginExecution(this.mode);
    this.inputRegistry.resetForExecution();
    this._exitRequested = false;
    this._exitReason = undefined;
    this._dataWarnEmitted = false;

    // Process declaration — extract script name from mode() 2nd positional arg
    if (ast.modeDecl) {
      const modeScriptName = extractScriptName(ast.modeDecl);
      if (modeScriptName) {
        this.scriptName = modeScriptName;
      }
    }

    this.logFn(`── Executing QuantScript (${this.mode} mode) ──`, LogLevel.INFO, 'status');

    // Warn if ticks() is declared — tick streaming is not active during one-shot execution
    if (ast.ticksDecls?.length) {
      this.logFn(`ticks() declared — tick streaming is not active during this execution phase. Tick streaming activates in the ongoing Run phase (after run1 completes).`, LogLevel.WARN);
    }

    // Initialize state.* global from runtimeCtx.userState for cross-worker persistence.
    // Must happen before any script code executes so state.* reads/writes work.
    this.initializeStateGlobal();

    // Pre-scan and hoist function declarations to globalEnv.
    // This ensures user-defined functions are available regardless of declaration order,
    // allowing them to be called from within event handlers even if defined after the handler.
    for (const stmt of ast.body) {
      if (stmt.type === 'FunctionDeclaration') {
        this.evaluator.execFuncDecl(stmt, this.globalEnv);
      }
    }

    // Bind secondary data feed variables (data.loadCandles() declarations)
    // The parser extracts these from body, so we bind them here before execution.
    // Callback variants are skipped — their variables hold the evaluated callback
    // result (bound by processCallbackLoads after the body runs), not a FeedAccessor.
    for (const dataLoadCall of ast.dataLoadCalls) {
      if (dataLoadCall.callbackExpr) continue;
      const accessor = this.runtimeCtx.secondaryFeeds.get(dataLoadCall.varName);
      if (accessor) {
        this.globalEnv.define(dataLoadCall.varName, accessor.toQSValue(), 'const');
        this.logFn(`[data.loadCandles] Bound variable '${dataLoadCall.varName}' to feed accessor`, LogLevel.DEBUG);
      } else {
        this.logFn(`[data.loadCandles] Warning: No feed registered for '${dataLoadCall.varName}'`, LogLevel.WARN);
      }
    }

    // Execute body ONCE in globalEnv
    for (const stmt of ast.body) {
      if (this.isAborted()) {
        this.logFn(`[ABORT] Execution stopped`, LogLevel.WARN);
        break;
      }
      this.runtimeCtx.checkStatementLimit();
      try {
        await this.evaluator.execStatement(stmt, this.globalEnv);
      } catch (e) {
        if (e instanceof ExitSignal) {
          this._exitRequested = true;
          this._exitReason = e.reason;
          this.logFn(`[EXIT] Script requested exit${e.reason ? `: ${e.reason}` : ''}`, LogLevel.INFO, 'status');
          break;
        }
        if (e instanceof QuantScriptAbortError) throw e;
        if (e instanceof QuantScriptFailClosedError) {
          // Already logged at its origin — count it and let it reach the host,
          // which stops the deployment rather than starting the next cycle.
          this.runtimeCtx.errorCount++;
          throw e;
        }
        if (e instanceof QuantScriptUnknownFunctionError || e instanceof QuantScriptUnknownVariableError) {
          // Logged and counted at its origin; stop top-level execution.
          break;
        }
        if (e instanceof QuantScriptRuntimeError) {
          this.logFn(`[ERR] ${e.message}`, LogLevel.ERROR);
          this.runtimeCtx.errorCount++;
          break;
        }
        throw e;
      }
    }

    return { errors: this.runtimeCtx.errorCount };
  }

  /**
   * Execute a script with a DataFrame, providing per-frame iteration support.
   * This sets up the DataFrame in the environment and runs the body.
   * Fires the onEnd streaming hook after execution completes.
   */
  async executeWithDataFrame(ast: AST.ScriptRoot, df: DataFrame, bars: Candle[], startBarIndex: number = 0): Promise<{ errors: number; framesExecuted: number; totalFrames: number }> {
    this.runtimeCtx.beginDataFrame();
    this.currentBars = this.frameModel.input.series?.candles ?? [];

    // Wire RuntimeContext into ta.* builtins for stateful incremental computation.
    setTaRuntimeContext(this.runtimeCtx);

    // Determine if this is a setup cycle (first run or after reset/code change)
    // or a warm cycle (subsequent run with same code — skip top-level body).
    const isSetup = !this._setupComplete;

    if (isSetup) {
      // Rebuild feed accessors now that currentBars is populated
      this.rebuildFeedAccessors();

      // Re-bind data.loadCandles() variables to the rebuilt FeedAccessors
      // (registerFeed() was called before currentBars was populated, so the initial
      // bindings pointed to FeedAccessors with empty aligned columns).
      // Callback variants are skipped — they are bound by processCallbackLoads.
      for (const dataLoadCall of ast.dataLoadCalls) {
        if (dataLoadCall.callbackExpr) continue;
        const accessor = this.runtimeCtx.secondaryFeeds.get(dataLoadCall.varName);
        if (accessor) {
          this.globalEnv.define(dataLoadCall.varName, accessor.toQSValue(), 'const');
        }
      }
    }

    // Resolve and bind data.request() results for this cycle. The parser lifted
    // those declarations out of the body, so this is the only place their variables
    // come into existence — and why one request costs one fetch per cycle rather
    // than one per replayed bar: executeWithDataFrame() is the cycle boundary, the
    // bar loop lives inside it.
    //
    // Runs on warm cycles too, so a long-lived interpreter (the CLI's poll loop)
    // does not gate on a sample from its very first cycle forever. Within one
    // execution the AST-identity guard means a host that already prefetched is not
    // charged a second round trip.
    await this.ensureDataRequests(ast);
    this.bindDataRequestVars(ast, isSetup);

    // Ensure trade engine is ready (lazy init for strategy scripts, released for indicators).
    // Idempotent — safe to call on every cycle.
    this.ensureTradingEngine(ast);

    // Build intrabar fill groups (backtest + fill_timeframe declared). Groups are
    // rebuilt each execution — currentBars may have changed since the last run.
    this._fillBarGroups = null;
    if (this.mode === 'backtest' && this._fillTimeframe) {
      if (this._fillSeries || this._fillBarMap) {
        this._fillBarGroups = this.buildFillBarGroups();
      } else if (!this._fillWarnEmitted) {
        this._fillWarnEmitted = true;
        this.logFn(`[WARN] fill_timeframe "${this._fillTimeframe}" declared but no fill series loaded (setFillCandles/setFillBarMap) — running with coarse bar-level fills`, LogLevel.WARN);
      }
    }

    if (isSetup) {
      // Initialize Run Journal for strategy executions (creates RunLogger + sinks).
      if (this.mode !== 'indicator') {
        this.initRunJournal(ast);
      }
    }

    // Clear stale pending orders/exits only on full-replay cycles. Backtest and
    // indicator runs replay every bar and re-place orders, so leftovers would
    // duplicate. In forwardtest/live, incremental appends re-execute too, but
    // orders/brackets placed on the previous batch's last bar are legitimately
    // pending (fills need the next bar) — old bars are gated in both the engine
    // and trade.* builtins, so keeping them causes no historical fills. A full
    // data reload or a script change starts over and must clear.
    const preserveRestoredPending = this._restoredPendingState;
    this._restoredPendingState = false;
    if (this.mode !== 'forwardtest' && this.mode !== 'live' || ((isSetup || this._fullDataReload) && !preserveRestoredPending)) {
      this.engineLifecycle.tradingEngine?.clearAllPending();
    }
    this._fullDataReload = false;

    // Top-level/setup code is never gated by the historical-bar guard — the
    // dataframe loop sets this per frame in prepareFrame(). The suppression
    // counter resets so each run logs at most one suppression WARN.
    this.builtinRegistry.isHistoricalBarRef.current = false;
    this.builtinRegistry.isHistoricalBarRef.suppressedCount = 0;

    // Begin execution (clears outputs, bumps version, emits event).
    // Note: candles are already in frameModel.input.series (set by data adapter).
    this.frameModel.beginExecution();

    // Create a QSValue wrapper for the DataFrame
    const dfObj: QSValue = { kind: 'object', fields: new Map() };
    dfObj._dataframe = df;

    // Make DataFrame accessible as 'df' in the environment
    this.globalEnv.define('df', dfObj, 'let');

    // Register DataFrame-aware methods
    this.registerDataFrameMethods(df);

    // Cold start: columnSeries were just created empty by registerDataFrameMethods.
    // Populate them from raw candle data so ta.* indicators have lookback history
    // when execution starts at startBarIndex > 0. On warm start, columnSeries already
    // have values from the previous execution, so this is skipped.
    if (this.runtimeCtx.columnSeries) {
      let needsInit = false;
      for (const series of this.runtimeCtx.columnSeries.values()) {
        if (series.length === 0) { needsInit = true; break; }
      }
      if (needsInit) {
        for (let i = 0; i < df.length; i++) {
          for (const [col, series] of this.runtimeCtx.columnSeries) {
            const val = df.getValue(col, i);
            series.setAtFrame(i, val !== undefined ? qsNumber(val) : qsNull());
          }
        }
        this.logFn(`[cold-init] Populated columnSeries: ${df.length} bars, ${this.runtimeCtx.columnSeries.size} columns`, LogLevel.DEBUG);
      }
    }

    const startTime = performance.now();

    // Reset per-cycle counters. On setup cycles, execute() calls beginExecution()
    // which resets these. On warm cycles, we must reset them here since execute()
    // is skipped.
    this.runtimeCtx.errorCount = 0;
    this.runtimeCtx.statementCount = 0;

    // Track execution result for FrameModel population below.
    // On setup cycles, this is populated by execute(ast).
    // On warm cycles, we use a default — errors are tracked by runtimeCtx.errorCount.
    let execResult = { errors: 0 };

    try {
      // Emit run.started after FrameModel.beginExecution() but before script code runs
      if (this.runLogger) {
        this.runLogger.emit('run.started', 'INFO', 'engine', {
          ...this.runLogger.getRunManifest(),
          scriptName: this.scriptName,
        });
      }

      if (isSetup) {
        // ── Setup phase: run top-level code ──
        // Run the top-level body FIRST so declarations (input.*, const, var) are
        // defined in globalEnv before callback expressions are evaluated.
        // data.loadCandles() callbacks commonly close over top-level variables
        // (e.g. input-declared indicator lengths); evaluating them before the body
        // runs would resolve those identifiers to null → NaN indicator output.
        execResult = await this.execute(ast);

        // Re-inject persisted top-level `let` globals (cold-start resume).
        // Top-level just re-ran and re-initialized every declaration; overwrite
        // with the snapshot values before callback loads and the bar loop.
        this.restorePendingGlobals();

        // Process data.loadCandles() calls with callbacks: evaluate on secondary
        // bars and bind results (top-level variables are now defined).
        await this.processCallbackLoads(ast);
        this._setupComplete = true;

        this.logFn(`[setup] Top-level code executed (${execResult.errors} errors)`, LogLevel.DEBUG);
      } else {
        this.logFn(`[warm] Skipping top-level code (setup already complete)`, LogLevel.DEBUG);
        // A snapshot imported mid-lifecycle still applies its globals here.
        this.restorePendingGlobals();
      }

      // Reset per-cycle exit flag — must happen every cycle regardless of setup.
      // If top-level called exit() on a previous cycle, warm cycles should not inherit it.
      this._exitRequested = false;
      this._exitReason = undefined;

      // ── Sync broker account info to selection state for live mode ──
      // ensureTradingEngine() above set up the event infrastructure (eventDrivenMode,
      // eventDispatcher, selectionState), but the initial broker sync was skipped
      // during the first execution because eventDrivenMode was false at that point
      // (ensureTradingEngine hadn't run yet).
      // Propagate the broker state sync's cached account info so that
      // trade.account().equity returns the correct value in onCandle().
      // brokerStateSync is guaranteed to exist when mode is 'live'.
      if (this.mode === 'live' && this.eventMgr.selectionState) {
        const accountInfo = this.getBrokerStateSync()?.getCachedAccountInfo();
        if (accountInfo) {
          this.eventMgr.selectionState.accountInfo = accountInfo;
        }
      }

      // ── Internal onCandle iteration loop ──
      // If the script registered event.onCandle(), drive per-row iteration from
      // the interpreter. This drives per-row iteration via event.onCandle().
      if (this.eventMgr.eventDrivenMode && this.eventMgr.hasDataFrameHandler()) {
        const loopResult = await this.eventMgr.runDataFrameLoop(df, this.currentBars, this.buildEventDeps(), startBarIndex);
        if (loopResult.exitRequested) {
          this._exitRequested = true;
          this._exitReason = loopResult.exitReason;
        }
        // Emit bar.closed for the last bar (not covered by syncPerFrameState)
        this.emitBarClosedForLastBar(df.length - 1);
      }

      // Classify plots into panes (main vs oscillator) based on value ranges
      classifyPlotPanes(this.chartData, bars);

      // ── Reactive onNewCandle dispatch ──
      // After the onCandle loop completes, fire onNewCandle for candles that were actually
      // appended/updated (captured from FrameModel 'candles' event).
      await this.eventMgr.dispatchReactiveCandles(bars, this.buildEventDeps());

      // ── Reactive onTick engine ──
      // After execution, check if we should start the TickEngine for reactive
      // tick dispatch. Idempotent — only creates the engine once.
      if (this.eventMgr.eventDrivenMode) {
        this.startTickEngine();
      }

      const executionTimeMs = performance.now() - startTime;

      // Populate FrameModel with execution results.
      // Use runtimeCtx.errorCount (not execResult.errors): execResult is snapshotted
      // before the onCandle loop (and is a zeroed default on warm cycles), so loop
      // errors would otherwise leave executionState at 'done'.
      this.frameModel.state.executionState = this.runtimeCtx.errorCount > 0 ? 'error' : 'done';
      this.frameModel.state.scriptMetadata = this.buildScriptMetadata();
      // Finalize backtest results in backtest mode (single-shot execution):
      // compute metrics + the final mark-to-market snapshot. Open positions stay
      // open in the result — the engine never force-closes at end of data.
      // Forwardtest mode: positions must persist across polling re-executions;
      // live mode: BrokerStateSync manages the trade lifecycle.
      this.frameModel.outputs.trading = (this.engineLifecycle.tradingEngine && this.mode === 'backtest')
        ? this.engineLifecycle.tradingEngine.finalize() ?? null
        : null;
      // Keep events (including fills emitted on the last candle, e.g. genuine exits)
      // aligned with the finalized trading result.
      this.frameModel.outputs.trades = this.engineLifecycle.tradingEngine ? this.engineLifecycle.tradingEngine.getEvents() : [];
      this.frameModel.outputs.inputs = this.inputRegistry.getDefinitions().map(
        (def): SerializableInputDefinition => ({
          id: def.id,
          type: def.type,
          defval: inputDefvalToPrimitive(def.defval),
          title: def.title,
          tooltip: def.tooltip,
          minval: def.min_value,
          maxval: def.max_value,
          step: def.step,
          options: def.options,
          group: def.group,
        })
      );
      // Use runtimeCtx.errorCount (not execResult.errors): it includes both
      // top-level errors and runtime errors raised inside the onCandle loop above.
      this.frameModel.state.errorCount = this.runtimeCtx.errorCount;
      this.frameModel.state.executionTimeMs = executionTimeMs;
      this.frameModel.state.framesExecuted = this.runtimeCtx.framesIterated;
      this.frameModel.state.totalFrames = df.length;

      // Log input parameters used in this execution
      const resolvedInputs = this.inputRegistry.getResolvedInputs();
      if (Object.keys(resolvedInputs).length > 0) {
        this.logFn(`[exec] inputs: ${JSON.stringify(resolvedInputs)}`, LogLevel.INFO);
      }

      // Emit run.summary (machine-readable final metrics) and run.ended,
      // then populate journal output on FrameModel
      if (this.runLogger) {
        const trading = this.frameModel.outputs.trading;
        if (trading) {
          const seriesBars = this.frameModel.input.series?.candles ?? [];
          // run.manifest — source strategy + broker declaration, parity with the .mjs port pipeline
          const mBrokerCfg = ast.brokerDecls?.length
            ? extractSimEngineConfigFromBrokerDecl(ast.brokerDecls[0])
            : {};
          const mSymbol = this.frameModel.input.series?.instrument.symbol ?? null;
          const mResolved = mSymbol ? resolveSymbol(mSymbol) : null;
          this.runLogger.emit('run.manifest', 'INFO', 'engine', {
            strategyFile: this.sourceFile,
            portFile: null,
            endOfDataPolicy: 'keep_open',
            scriptName: this.frameModel.state.scriptMetadata?.name ?? null,
            symbol: mSymbol,
            timeframe: this.frameModel.input.series?.timeframe ?? null,
            // Effective mechanics for the traded symbol (catalog, script or host
            // definition) so report tools never re-derive them without the same catalog.
            symbolMechanics: mResolved
              ? {
                  symbol: mResolved.symbol,
                  contractSize: mResolved.mechanics.contractSize,
                  point: mResolved.mechanics.point,
                  digits: mResolved.mechanics.digits,
                  lotStep: mResolved.mechanics.lotStep,
                  minLot: mResolved.mechanics.minLot,
                  maxLot: mResolved.mechanics.maxLot,
                  assetClass: mResolved.identity.assetClass,
                  isCfd: mResolved.identity.isCfd,
                  provenance: mResolved.provenance,
                }
              : null,
            broker: {
              spread: mBrokerCfg.spread ?? null,
              perLotFee: mBrokerCfg.executionOverrides?.per_lot_fee ?? null,
              capital: mBrokerCfg.initialCapital ?? null,
              fillTimeframe: mBrokerCfg.fillTimeframe ?? null,
              candlePrice: mBrokerCfg.candlePrice ?? null,
              swapLong: mBrokerCfg.swapLong ?? null,
              swapShort: mBrokerCfg.swapShort ?? null,
              swapMode: mBrokerCfg.swapMode ?? null,
            },
          });
          this.runLogger.emit('run.summary', 'INFO', 'engine', {
            metrics: trading.metrics,
            initialCapital: trading.initialCapital,
            finalEquity: trading.finalEquity,
            stopOutCount: trading.stopOutCount,
            endOfDataAutoCloseCount: trading.endOfDataAutoCloseCount,
            openPnl: trading.openPnl,
            openSwap: trading.openSwap,
            openCommission: trading.openCommission,
            openPositionCount: trading.openPositionCount,
            finalPositionSize: trading.finalPositionSize,
            activity: trading.activity,
            symbol: this.frameModel.input.series?.instrument.symbol ?? null,
            timeframe: this.frameModel.input.series?.timeframe ?? null,
            barCount: seriesBars.length,
            startTime: seriesBars.length > 0 ? new Date(seriesBars[0].time * 1000).toISOString() : null,
            endTime: seriesBars.length > 0 ? new Date(seriesBars[seriesBars.length - 1].time * 1000).toISOString() : null,
            inputs: this.inputRegistry.getResolvedInputs(),
          });
        }
        this.runLogger.emit('run.ended', 'INFO', 'engine', {
          eventCount: this.runLogger.getEventCount(),
          errorCount: this.frameModel.state.errorCount,
          tradeCount: this.frameModel.outputs.trading?.metrics.totalTrades
            ?? this.frameModel.outputs.trades?.length ?? 0,
          executionTimeMs,
          framesExecuted: this.runtimeCtx.framesIterated,
        });
        this.frameModel.outputs.journal = {
          runId: this.runLogger.runId,
          filePath: this.jsonlSink?.getFilePath() ?? null,
          lines: this.jsonlSink?.getLines() ?? [],
          eventCount: this.runLogger.getEventCount(),
        };
      }
    } catch (e) {
      const executionTimeMs = performance.now() - startTime;
      this.frameModel.state.errorCount++;
      this.frameModel.state.executionTimeMs = executionTimeMs;
      this.frameModel.state.framesExecuted = this.runtimeCtx.framesIterated;
      this.frameModel.state.totalFrames = df.length;
      throw e;
    } finally {
      // Close run journal before ending execution
      if (this.runLogger) {
        this.runLogger.close();
      }
      // Emit 'execution-end' event so renderers know execution is complete
      this.frameModel.endExecution();
    }

    return { errors: this.frameModel.state.errorCount, framesExecuted: this.runtimeCtx.framesIterated, totalFrames: df.length };
  }

  /**
   * Advance per-frame environment state: candleIndex, candle.*, frame.* variables,
   * derived columns, and trading engine sync. Shared by prepareFrame() and execForOf.
   */
  private advanceFrameState(df: DataFrame, i: number, env: Environment): void {
    env.define('candleIndex', qsNumber(i), 'let');
    env.define('lastCandleIndex', qsNumber(df.length - 1), 'let');
    env.define('candle.isFirst', qsBool(i === 0), 'let');
    env.define('candle.isLast', qsBool(i === df.length - 1), 'let');
    // ── Named bar-status predicates ──────────────────────────────────────────
    // Single source of truth — no raw index arithmetic. A trailing forming bar
    // shifts the array end, so the "live trading edge" is the latest CONFIRMED
    // bar (confirmedCandleCount - 1), NOT the last array element.
    const isForming = i < this.currentBars.length && this.currentBars[i].incomplete === true;
    const isConfirmed = !isForming;
    const lastConfirmedIndex = this.currentBars.length > 0
      ? confirmedCandleCount(this.currentBars) - 1
      : df.length - 1; // no candle metadata (synthetic frames) — fall back to last frame
    const isLive = i === lastConfirmedIndex;
    env.define('candle.isForming', qsBool(isForming), 'let');
    env.define('candle.isConfirmed', qsBool(isConfirmed), 'let');
    env.define('candle.isNew', qsBool(false), 'let');
    // Confirmed bar strictly before the live edge (replay/lookback history)
    env.define('candle.isHistory', qsBool(isConfirmed && i < lastConfirmedIndex), 'let');
    // Convenience: true only on the latest confirmed candle (the live trading edge)
    env.define('candle.isLive', qsBool(isLive), 'let');

    // DEPRECATED: Use candle.getDate() instead. These globals will be removed in a future version.
    // Date/time variables (UTC) — derived from bar timestamp
    if (i < this.currentBars.length) {
      const d = new Date(this.currentBars[i].time * 1000);
      env.define('year', qsNumber(d.getUTCFullYear()), 'let');
      env.define('month', qsNumber(d.getUTCMonth() + 1), 'let');
      env.define('day', qsNumber(d.getUTCDate()), 'let');
      env.define('hour', qsNumber(d.getUTCHours()), 'let');
      env.define('minute', qsNumber(d.getUTCMinutes()), 'let');
      env.define('second', qsNumber(d.getUTCSeconds()), 'let');
      env.define('dayofweek', qsNumber(d.getUTCDay() === 0 ? 7 : d.getUTCDay()), 'let');
    }

    // Timeframe variables — derived from frameModel.input.timeframe
    const tf = this.frameModel.input.series?.timeframe || '';
    env.define('timeframe.period', qsString(tf), 'let');
    env.define('timeframe.multiplier', qsNumber(parseTimeframeMultiplier(tf)), 'let');
    env.define('session', qsString('regular'), 'let');

    for (const col of df.columnNames) {
      const val = df.getValue(col, i);
      const qsVal = val !== undefined ? qsNumber(val) : qsNull();
      if (qsVal.kind === 'number' && this.runtimeCtx.columnSeries) {
        qsVal.series = this.runtimeCtx.columnSeries.get(col);
      }
      env.define(`frame.${col}`, qsVal, 'let');
    }
    for (const [name, val] of df.getDerivedColumns(i)) {
      env.define(`frame.${name}`, val, 'let');
    }

    // Update Run Journal bar_time context from current candle timestamp
    // BEFORE beginBar() so engine-emitted events (trade.filled,
    // margin liquidations) carry THIS bar's timestamp. The .mjs port already
    // orders setBarTime → beginBar; keep the interpreter in parity.
    if (this.runLogger && i < this.currentBars.length) {
      this.runLogger.setBarTime(this.currentBars[i].time);
    }

    if (this.engineLifecycle.tradingEngine && i < this.currentBars.length) {
      if (this.engineLifecycle.simBroker) {
        // Route through SimBroker so its forming-bar quote model stays current
        this.engineLifecycle.simBroker.beginBar(this.currentBars[i], i, this._fillBarGroups?.[i]);
      } else {
        this.engineLifecycle.tradingEngine.beginBar(this.currentBars[i], i, this._fillBarGroups?.[i]);
      }
      syncStrategyProperties(env, this.engineLifecycle.tradingEngine, this.currentBars[i]);
    }

    // Historical-bar guard for canonical trade.* builtins: in live/forwardtest
    // mode, bars below forwardtestModeProcessedBarCount are replayed history —
    // mutating broker operations are rejected for them (only the latest bar(s)
    // may trade). Mirrors LiveEngine.isOldBar() for the broker-direct path.
    this.builtinRegistry.isHistoricalBarRef.current =
      (this.mode === 'live' || this.mode === 'forwardtest') &&
      this.engineLifecycle.tradingEngine != null &&
      i < this.engineLifecycle.tradingEngine.forwardtestModeProcessedBarCount;

    // Update current bar ref for trade audit OHLCV capture
    if (i < this.currentBars.length) {
      this.builtinRegistry.setCurrentBar(this.currentBars[i]);
    }

    // Advance data.security() result Series and re-bind variables
    this.advanceSecurityResults(i);
  }

  /**
   * Shared per-frame iteration logic.
   * Advances DataFrame, column series, frame proxy, env variables,
   * candle state, and trading engine for frame index i.
   */
  private prepareFrame(df: DataFrame, i: number): QSValue {
    const columnSeries = this.runtimeCtx.columnSeries!;
    const env = this.globalEnv;

    this.runtimeCtx.advanceToFrame(i);
    df.advanceFrame(i);

    // Advance all column series and set current values
    for (const [col, series] of columnSeries) {
      series.advanceFrame(i);
      const val = df.getValue(col, i);
      series.set(val !== undefined ? qsNumber(val) : qsNull());
    }

    // Advance all secondary data feeds (data.loadCandles())
    for (const [, accessor] of this.runtimeCtx.secondaryFeeds) {
      accessor.advanceFrame(i);
    }

    // Build QSValue object with all column values, each carrying a .series
    const fields = new Map<string, QSValue>();
    for (const col of df.columnNames) {
      const val = df.getValue(col, i);
      const qsVal = val !== undefined ? qsNumber(val) : qsNull();
      if (qsVal.kind === 'number') {
        qsVal.series = columnSeries.get(col);
      }
      fields.set(col, qsVal);
    }
    const proxyObj: QSValue = { kind: 'object', fields };

    this.advanceFrameState(df, i, env);

    // Also add derived columns to the proxy fields for callback access
    for (const [name, val] of df.getDerivedColumns(i)) {
      fields.set(name, val);
    }

    return proxyObj;
  }


  // ── Candle Loading & Auto-Execution ─────────────────────────────────

  private cachedCode: string | null = null;
  private cachedAst: AST.ScriptRoot | null = null;
  private codeDirty = false;
  /** Set by loadCandles: the next execution is a full data replacement, so pending orders must be cleared even in forwardtest/live. */
  private _fullDataReload = false;

  /** When true (default), data-loading methods auto-execute if code is cached. */
  private _autoExecute = true;

  /** Enable or disable automatic execution on data changes (load/append/prepend). */
  setAutoExecute(enabled: boolean): void {
    this._autoExecute = enabled;
  }

  /** Whether automatic execution on data changes is enabled. */
  get autoExecute(): boolean {
    return this._autoExecute;
  }

  /**
   * Load candle data into the FrameModel and auto-execute if code is cached
   * and autoExecute is enabled.
   * Always triggers a full re-execution since setCandles replaces all data.
   * In Forwardtest mode, resets the processed bar count (full data replacement).
   */
  async loadCandles(series: CandleSeries): Promise<void> {
    // Forwardtest/Live mode: reset processed bar count (full data replacement)
    // In live mode, set to confirmed count - 1 so only the last confirmed bar is
    // treated as "new" (trailing forming bars are skipped by runDataFrameLoop).
    if ((this.mode === 'forwardtest' || this.mode === 'live') && this.engineLifecycle.tradingEngine) {
      this.engineLifecycle.tradingEngine.forwardtestModeProcessedBarCount = this.mode === 'live'
        ? Math.max(0, confirmedCandleCount(series.candles ?? []) - 1)
        : 0;
    }
    this._fullDataReload = true;
    this.frameModel.setCandles(series);
    // Full data replacement — all bar indices change, invalidate indicator state.
    this.runtimeCtx.clearIndicatorStates();
    if (this.cachedAst && this._autoExecute) {
      await this.executeFull();
    }
  }

  /**
   * Load a finer-timeframe candle series for intrabar fill simulation
   * (backtest mode with broker("sim", { config: { fill_timeframe } })).
   * Stores confirmed candles only (sorted, `incomplete` stripped); does NOT
   * touch the FrameModel or trigger execution. Sub-bar groups are rebuilt on
   * the next execution.
   */
  setFillCandles(series: CandleSeries): void {
    const confirmed = (series.candles ?? [])
      .filter(c => c.incomplete !== true)
      .sort((a, b) => a.time - b.time);
    this._fillSeries = { ...series, candles: confirmed };
    this._fillBarGroups = null;
    this._fillBarMap = null; // clear streaming path if set
    this.logFn(`[fill] Loaded fill series: ${series.instrument.symbol} ${series.timeframe} (${confirmed.length} confirmed bars)`, LogLevel.DEBUG);
  }

  /**
   * Set a pre-built intrabar alignment map (streaming path).
   * The map keys are primary bar times; values are the sub-bars within each bar.
   * This avoids re-scanning the fill series at execution time.
   */
  setFillBarMap(map: Map<number, Candle[]>): void {
    this._fillBarMap = map;
    this._fillBarGroups = null;
    let totalSubBars = 0;
    for (const arr of map.values()) totalSubBars += arr.length;
    this.logFn(`[fill] Loaded pre-built intrabar map: ${map.size} primary bars, ${totalSubBars} sub-bars`, LogLevel.DEBUG);
  }

  /**
   * Group the fill series' sub-bars under the main bars they belong to.
   * Sub-bar s belongs to main bar i iff mainTime <= s.time < mainTime + mainTfSecs.
   * Returns an array aligned with currentBars; main bars without coverage get
   * undefined (the engine falls back to coarse bar-level fills for those bars).
   *
   * Two paths:
   * 1. Pre-built map (streaming path): use _fillBarMap directly — O(currentBars)
   * 2. Full series (legacy/API path): align via alignIntrabar — O(currentBars + fill)
   */
  private buildFillBarGroups(): (Candle[] | undefined)[] | null {
    const mainTf = this.frameModel.input.series?.timeframe;
    if (!mainTf || this.currentBars.length === 0) return null;

    // Path 1: pre-built alignment map (streaming CSV path)
    if (this._fillBarMap) {
      const groups: (Candle[] | undefined)[] = new Array(this.currentBars.length);
      let gaps = 0;
      for (let i = 0; i < this.currentBars.length; i++) {
        const bucket = this._fillBarMap.get(this.currentBars[i].time);
        if (bucket) {
          groups[i] = bucket;
        } else {
          groups[i] = undefined;
          gaps++;
        }
      }
      if (gaps > 0) {
        this.logFn(`[WARN] Intrabar fill data: ${gaps}/${this.currentBars.length} main bars have no ${this._fillTimeframe ?? 'fill'} coverage — those bars fall back to coarse bar-level fills`, LogLevel.WARN);
      }
      return groups;
    }

    // Path 2: full series alignment (fill-series fallback)
    const fillCandles = this._fillSeries?.candles;
    if (!fillCandles?.length) return null;

    let mainTfSecs: number;
    try {
      mainTfSecs = parseTimeframeToSeconds(mainTf);
    } catch {
      return null;
    }

    // Two-pointer alignment shared with the standalone backtest scripts
    // (sparse: only main bars with actual sub-bar coverage get entries).
    const byTime = alignIntrabar(this.currentBars, fillCandles, mainTfSecs, /* sparse */ true);
    const groups: (Candle[] | undefined)[] = new Array(this.currentBars.length);
    let gaps = 0;
    for (let i = 0; i < this.currentBars.length; i++) {
      const bucket = byTime.get(this.currentBars[i].time);
      if (bucket) {
        groups[i] = bucket;
      } else {
        groups[i] = undefined;
        gaps++;
      }
    }
    if (gaps > 0) {
      this.logFn(`[WARN] Intrabar fill data: ${gaps}/${this.currentBars.length} main bars have no ${this._fillSeries!.timeframe} coverage — those bars fall back to coarse bar-level fills`, LogLevel.WARN);
    }
    return groups;
  }

  /**
   * Register a secondary data feed (from data.loadCandles()).
   * The host calls this after fetching the secondary candle data.
   * Creates a FeedAccessor with closed-bar alignment to the primary timeline.
   *
   * @param varName - Variable name the feed is assigned to (e.g. "vix")
   * @param series - The fetched CandleSeries for the secondary dataset
   * @param options - Alignment/fill options (default: closed-bar visibility, ffill)
   */
  registerFeed(varName: string, series: CandleSeries, options?: FeedAlignOptions): void {
    this.frameModel.addFeed(varName, series);
    // Build FeedAccessor with closed-bar alignment to primary timeline
    // Note: If currentBars is empty (registerFeed called before executeFull),
    // the accessor will be rebuilt later when currentBars is populated.
    const primaryTimes = this.currentBars.map(b => b.time);
    const accessor = new FeedAccessor(varName, series, primaryTimes, options ?? DEFAULT_FEED_ALIGN_OPTIONS, this.getPrimaryTfSeconds());
    this.runtimeCtx.secondaryFeeds.set(varName, accessor);
    this.logFn(`[data.loadCandles] Registered feed '${varName}': ${series.instrument.symbol} ${series.timeframe} (${series.candles.length} bars)`, LogLevel.DEBUG);
  }

  /**
   * Primary timeframe in seconds for secondary-feed visibility rules.
   * Derived from the declared primary timeframe; falls back to the median
   * consecutive bar delta, then 3600.
   */
  private getPrimaryTfSeconds(): number {
    const tf = this.frameModel.input.series?.timeframe;
    if (tf) {
      try {
        return parseTimeframeToSeconds(tf);
      } catch {
        // fall through to delta derivation
      }
    }
    return derivePrimaryTfSeconds(this.currentBars.map(b => b.time));
  }

  /**
   * Rebuild all registered feed accessors with the current primary timeline.
   * Called after currentBars is populated (in executeWithDataFrame/executeFull).
   * This ensures FeedAccessors have correct closed-bar alignment.
   */
  private rebuildFeedAccessors(): void {
    // Drop runtime-derived accessors created by data.align() — the setup body
    // that created them re-runs this cycle and recreates them.
    for (const name of Array.from(this.runtimeCtx.secondaryFeeds.keys())) {
      if (name.startsWith('__aligned_')) this.runtimeCtx.secondaryFeeds.delete(name);
    }
    this._alignedFeedCounter = 0;

    if (this.runtimeCtx.secondaryFeeds.size === 0) return;
    
    const primaryTimes = this.currentBars.map(b => b.time);
    if (primaryTimes.length === 0) return;
    
    const primaryTfSeconds = this.getPrimaryTfSeconds();
    for (const [varName, oldAccessor] of this.runtimeCtx.secondaryFeeds) {
      const newAccessor = new FeedAccessor(varName, oldAccessor.candleSeries, primaryTimes, oldAccessor.options, primaryTfSeconds);
      this.runtimeCtx.secondaryFeeds.set(varName, newAccessor);
    }
    this.logFn(`[data.loadCandles] Rebuilt ${this.runtimeCtx.secondaryFeeds.size} feed accessor(s) with ${primaryTimes.length} primary bars`, LogLevel.DEBUG);
  }

  /**
   * Append new candles to a secondary feed identified by dedup key (provider:symbol:timeframe).
   * All FeedAccessors sharing the same underlying CandleSeries are updated.
   * Called by host environments during live/forwardtest polling to refresh secondary data.
   *
   * @param dedupKey - Dedup key in format "provider:symbol:timeframe"
   * @param newCandles - New candles to append (must be newer than existing)
   * @returns Number of candles actually appended (0 if feed not found or no new candles)
   */
  appendSecondaryCandles(dedupKey: string, newCandles: Candle[]): number {
    if (newCandles.length === 0) return 0;

    const [provider, symbol, timeframe] = dedupKey.split(':');
    if (!provider || !symbol || !timeframe) {
      this.logFn(`[data.loadCandles] Invalid dedup key: '${dedupKey}'`, LogLevel.WARN);
      return 0;
    }

    // Find the first FeedAccessor matching this dedup key
    let targetSeries: CandleSeries | undefined;
    let matchCount = 0;
    for (const [, accessor] of this.runtimeCtx.secondaryFeeds) {
      const cs = accessor.candleSeries;
      if (cs.source === provider && cs.instrument.symbol === symbol && cs.timeframe === timeframe) {
        if (!targetSeries) targetSeries = cs;
        matchCount++;
      }
    }

    if (!targetSeries) {
      this.logFn(`[data.loadCandles] No feed found for dedup key '${dedupKey}'`, LogLevel.WARN);
      return 0;
    }

    // Append new candles to the shared CandleSeries.
    // If the first incoming candle matches the last existing candle's timestamp
    // (forming-bar completion), update it in-place instead of creating a duplicate.
    let startIndex = 0;
    if (newCandles.length > 0 && targetSeries.candles.length > 0) {
      const lastExisting = targetSeries.candles[targetSeries.candles.length - 1];
      const firstIncoming = newCandles[0];
      if (firstIncoming.time === lastExisting.time) {
        lastExisting.open   = firstIncoming.open;
        lastExisting.high   = firstIncoming.high;
        lastExisting.low    = firstIncoming.low;
        lastExisting.close  = firstIncoming.close;
        lastExisting.volume = firstIncoming.volume;
        lastExisting.incomplete = firstIncoming.incomplete;
        startIndex = 1;
      }
    }
    const remainingBars = newCandles.slice(startIndex);
    if (remainingBars.length > 0) {
      targetSeries.candles.push(...remainingBars);
    }
    targetSeries.fetchTime = Math.floor(Date.now() / 1000);

    // Rebuild ALL FeedAccessors that share this dedup key
    const primaryTimes = this.currentBars.map(b => b.time);
    let rebuiltCount = 0;
    for (const [varName, accessor] of this.runtimeCtx.secondaryFeeds) {
      const cs = accessor.candleSeries;
      if (cs.source === provider && cs.instrument.symbol === symbol && cs.timeframe === timeframe) {
        const newAccessor = new FeedAccessor(varName, cs, primaryTimes, accessor.options, this.getPrimaryTfSeconds());
        this.runtimeCtx.secondaryFeeds.set(varName, newAccessor);
        // Also update frameModel feed storage
        this.frameModel.addFeed(varName, cs);
        rebuiltCount++;
      }
    }

    const appendedCount = remainingBars.length;
    const updatedCount = startIndex > 0 ? 1 : 0;
    this.logFn(
      `[data.loadCandles] Appended ${appendedCount} candle(s) to '${dedupKey}'` +
      (updatedCount ? ` (1 updated in-place)` : '') +
      ` (${targetSeries.candles.length} total bars, rebuilt ${rebuiltCount} accessor(s))`,
      LogLevel.INFO,
    );

    return newCandles.length;
  }

  /**
   * Re-evaluate all data.loadCandles() callback expressions after secondary feeds have been updated.
   * Re-runs the full callback evaluation (SecondaryEvaluator + forward-fill) for each callback
   * dataLoadCall, updating bound variables in globalEnv.
   *
   * Must be called after appendSecondaryCandles() and before the next execution cycle.
   */
  async reevaluateSecondaryCallbacks(): Promise<void> {
    if (!this.cachedAst) return;
    const callbackLoads = this.cachedAst.dataLoadCalls?.filter(dlc => dlc.callbackExpr) ?? [];
    if (callbackLoads.length === 0) return;

    // Clear existing security results — they will be rebuilt
    this._securityResults.clear();

    const primaryTimes = this.currentBars.map(b => b.time);

    for (const dlc of callbackLoads) {
      // Find matching feed by dedup key
      let feedSeries: CandleSeries | undefined;
      for (const [, accessor] of this.runtimeCtx.secondaryFeeds) {
        const cs = accessor.candleSeries;
        if (cs.source === dlc.provider && cs.instrument.symbol === dlc.symbol && cs.timeframe === dlc.timeframe) {
          feedSeries = cs;
          break;
        }
      }

      if (!feedSeries) {
        this.logFn(`[data.loadCandles] No feed for ${dlc.provider}:${dlc.symbol}:${dlc.timeframe} (var: ${dlc.varName})`, LogLevel.WARN);
        this.globalEnv.define(dlc.varName, qsNull(), 'const');
        continue;
      }

      // Re-evaluate the callback expression
      const callbackVal = await this.evaluator.evalExpr(dlc.callbackExpr!, this.globalEnv);
      if (callbackVal.kind !== 'function') {
        this.logFn(`[data.loadCandles] Callback for '${dlc.varName}' is not a function`, LogLevel.WARN);
        this.globalEnv.define(dlc.varName, qsNull(), 'const');
        continue;
      }

      // Create SecondaryEvaluator and evaluate callback over all secondary bars (including newly appended)
      const evaluator = new SecondaryEvaluator(() => this.globalEnv, feedSeries, (m) => this.logFn(m, LogLevel.WARN));
      const resultSeries = await evaluator.evaluate(callbackVal.fn);

      // Align result to primary timeline (closed-bar visibility, fill options)
      const options = normalizeFeedOptions(dlc);
      const aligned = evaluator.alignToPrimary(resultSeries, primaryTimes, options, this.getPrimaryTfSeconds());

      // Store for per-frame advancement
      this._securityResults.set(dlc.varName, { aligned, evaluator });

      // Bind initial value (frame 0)
      this.advanceSecurityResult(dlc.varName, aligned, 0);

      this.logFn(
        `[data.loadCandles] Re-evaluated callback '${dlc.varName}': ${dlc.provider}:${dlc.symbol}:${dlc.timeframe} ` +
        `(${feedSeries.candles.length} secondary bars → ${primaryTimes.length} primary bars)`,
        LogLevel.INFO,
      );
    }
  }

  /**
   * Get the CandleSeries for a secondary feed by dedup key (provider:symbol:timeframe).
   * Returns undefined if no feed matches. Used by host environments to check
   * the last candle time for refresh decisions.
   */
  getSecondaryFeedSeries(dedupKey: string): CandleSeries | undefined {
    const [provider, symbol, timeframe] = dedupKey.split(':');
    if (!provider || !symbol || !timeframe) return undefined;

    for (const [, accessor] of this.runtimeCtx.secondaryFeeds) {
      const cs = accessor.candleSeries;
      if (cs.source === provider && cs.instrument.symbol === symbol && cs.timeframe === timeframe) {
        return cs;
      }
    }
    return undefined;
  }

  /**
   * Process all data.security() calls extracted by the parser.
   * For each SecurityCall:
   *   1. Find the matching pre-loaded secondary feed
   *   2. Evaluate the callback over all secondary bars (via SecondaryEvaluator)
   *   3. Forward-fill the result to the primary timeline
   *   4. Bind the result variable in globalEnv with .series for historical lookback
   *
   * Called in executeWithDataFrame() after execute() (so top-level declarations
   * like input.* values are defined before callback expressions are evaluated)
   * and before the per-frame onCandle loop.
   */
  private async processCallbackLoads(ast: AST.ScriptRoot): Promise<void> {
    // Filter dataLoadCalls that have a callback expression
    const callbackLoads = ast.dataLoadCalls.filter(dlc => dlc.callbackExpr);
    if (callbackLoads.length === 0) return;

    const primaryTimes = this.currentBars.map(b => b.time);

    for (const dlc of callbackLoads) {
      // 1. Find matching feed — prefer the varName registration (exact, and the
      // only option for csv feeds whose symbol/timeframe come from file metadata),
      // fall back to provider/symbol/timeframe matching.
      let feedSeries: CandleSeries | undefined = this.runtimeCtx.secondaryFeeds.get(dlc.varName)?.candleSeries;
      if (!feedSeries) {
        for (const [, accessor] of this.runtimeCtx.secondaryFeeds) {
          const cs = accessor.candleSeries;
          if (cs.source === dlc.provider && cs.instrument.symbol === dlc.symbol && cs.timeframe === dlc.timeframe) {
            feedSeries = cs;
            break;
          }
        }
      }

      if (!feedSeries) {
        this.logFn(`[data.loadCandles] No feed for ${dlc.provider}:${dlc.symbol}:${dlc.timeframe} (var: ${dlc.varName})`, LogLevel.WARN);
        this.globalEnv.define(dlc.varName, qsNull(), 'const');
        continue;
      }

      // 2. Evaluate the callback expression to get a callable
      const callbackVal = await this.evaluator.evalExpr(dlc.callbackExpr!, this.globalEnv);
      if (callbackVal.kind !== 'function') {
        this.logFn(`[data.loadCandles] Callback for '${dlc.varName}' is not a function`, LogLevel.WARN);
        this.globalEnv.define(dlc.varName, qsNull(), 'const');
        continue;
      }

      // 3. Create SecondaryEvaluator and evaluate callback over all secondary bars
      const evaluator = new SecondaryEvaluator(() => this.globalEnv, feedSeries, (m) => this.logFn(m, LogLevel.WARN));
      const resultSeries = await evaluator.evaluate(callbackVal.fn);

      // 4. Align result to primary timeline (closed-bar visibility, fill options)
      const options = normalizeFeedOptions(dlc);
      const aligned = evaluator.alignToPrimary(resultSeries, primaryTimes, options, this.getPrimaryTfSeconds());

      // 5. Store for per-frame advancement
      this._securityResults.set(dlc.varName, { aligned, evaluator });

      // 6. Bind initial value (frame 0)
      this.advanceSecurityResult(dlc.varName, aligned, 0);

      this.logFn(`[data.loadCandles] Evaluated callback '${dlc.varName}': ${dlc.provider}:${dlc.symbol}:${dlc.timeframe} (${feedSeries.candles.length} secondary bars → ${primaryTimes.length} primary bars)`, LogLevel.DEBUG);
    }
  }

  /**
   * Advance security result Series to the current frame and re-bind variables.
   * Called per-frame in advanceFrameState().
   */
  private advanceSecurityResults(frameIndex: number): void {
    if (this._securityResults.size === 0) return;

    for (const [varName, result] of this._securityResults) {
      this.advanceSecurityResult(varName, result.aligned, frameIndex);
    }
  }

  /**
   * Advance an aligned security result to a primary frame and re-bind its variable.
   */
  private advanceSecurityResult(varName: string, aligned: AlignedSecurityResult, frameIndex: number): void {
    if (aligned.mode === 'scalar') {
      aligned.series.advanceFrame(frameIndex);
    } else {
      for (const [, col] of aligned.columns) col.advanceFrame(frameIndex);
    }
    this.bindSecurityValue(varName, aligned);
  }

  /**
   * Bind the current-frame value of an aligned security result into globalEnv.
   * Scalar results bind a number/boolean with .series for [n] lookback; object
   * results bind an object whose fields each carry their column .series.
   */
  private bindSecurityValue(varName: string, aligned: AlignedSecurityResult): void {
    if (aligned.mode === 'scalar') {
      const currentVal = aligned.series.get(0) ?? qsNull();
      // Bind a COPY carrying the aligned series for primary-timeline lookback.
      // Never mutate the stored value: it must stay pristine so a later
      // historical read (h1[1]) attaches a shifted view of the aligned series
      // rather than an unshifted one (issue #96).
      const bound = (currentVal.kind === 'number' || currentVal.kind === 'boolean')
        ? { ...currentVal, series: aligned.series }
        : currentVal;
      this.globalEnv.define(varName, bound, 'let');
      return;
    }

    // Object mode: rebuild the object with per-column current values
    const fields = new Map<string, QSValue>();
    for (const [colName, colSeries] of aligned.columns) {
      const val = colSeries.get(0) ?? qsNull();
      const bound = (val.kind === 'number' || val.kind === 'boolean')
        ? { ...val, series: colSeries }
        : val;
      fields.set(colName, bound);
    }
    this.globalEnv.define(varName, { kind: 'object', fields }, 'let');
  }

  /**
   * Register the data.loadCandles() builtin function in the global environment.
   * Without a callback: returns a QSValue object with OHLCV column accessors (FeedAccessor).
   * With a callback (4th arg): evaluates the callback on native secondary bars via SecondaryEvaluator.
   */
  private registerDataLoadCandlesBuiltin(): void {
    const self = this;
    const loadCandlesFn: QSCallable = async (args) => {
      // Single object parameter — mirrors the parse-time extraction in tryExtractDataLoadCall().
      if (args.length !== 1 || resolveValue(args[0]).kind !== 'object') {
        throw new Error('data.loadCandles() expects a single object argument, e.g. data.loadCandles({ adapter: "...", symbol: "...", resolution_type: "...", callback: (c) => ... })');
      }
      const fields = extractObjectFields(args[0]);
      const provider = fields.adapter ? qsToString(resolveValue(fields.adapter)) : '';
      const symbol = fields.symbol ? qsToString(resolveValue(fields.symbol)) : '';
      const timeframe = fields.resolution_type ? qsToString(resolveValue(fields.resolution_type)) : '';
      const callback = fields.callback; // optional callback function

      // Find the pre-loaded feed
      let feedSeries: CandleSeries | undefined;
      for (const [varName, accessor] of self.runtimeCtx.secondaryFeeds) {
        const cs = accessor.candleSeries;
        if (cs.source === provider && cs.instrument.symbol === symbol && cs.timeframe === timeframe) {
          // If callback provided, evaluate on native secondary bars
          if (callback && callback.kind === 'function') {
            const evaluator = new SecondaryEvaluator(() => self.globalEnv, cs, (m) => self.logFn(m, LogLevel.WARN));
            const resultSeries = await evaluator.evaluate(callback.fn);

            // Align to primary timeline (closed-bar visibility, fill options)
            const primaryTimes = self.currentBars.map(b => b.time);
            const options = normalizeFeedOptions({
              fill: fields.fill && fields.fill.kind === 'string' ? fields.fill.value : undefined,
              fill_limit: fields.fill_limit && fields.fill_limit.kind === 'number' ? fields.fill_limit.value : undefined,
              lookahead: fields.lookahead && fields.lookahead.kind === 'boolean' ? fields.lookahead.value : undefined,
              gaps: fields.gaps && fields.gaps.kind === 'string' ? fields.gaps.value : undefined,
            });
            const aligned = evaluator.alignToPrimary(resultSeries, primaryTimes, options, self.getPrimaryTfSeconds());

            // Advance to the last frame and return the current value with
            // .series for historical lookback
            if (aligned.mode === 'object') {
              for (const [, col] of aligned.columns) col.advanceFrame(col.length - 1);
              const outFields = new Map<string, QSValue>();
              for (const [colName, colSeries] of aligned.columns) {
                const v = colSeries.get(0) ?? qsNull();
                const bound = (v.kind === 'number' || v.kind === 'boolean')
                  ? { ...v, series: colSeries }
                  : v;
                outFields.set(colName, bound);
              }
              return { kind: 'object', fields: outFields };
            }
            aligned.series.advanceFrame(aligned.series.length - 1);
            const currentVal = aligned.series.get(0) ?? qsNull();
            const bound = (currentVal.kind === 'number' || currentVal.kind === 'boolean')
              ? { ...currentVal, series: aligned.series }
              : currentVal;
            return bound;
          }

          // No callback: return FeedAccessor for raw OHLCV access
          return accessor.toQSValue();
        }
      }

      self.logFn(`[data.loadCandles] No pre-loaded feed found for ${provider}:${symbol}:${timeframe}. ` +
        `Make sure the host has called registerFeed() before execution.`, LogLevel.WARN);
      return qsNull();
    };

    this.globalEnv.define('data.loadCandles', { kind: 'function', fn: loadCandlesFn }, 'const');
  }

  /**
   * Register data.align() and data.age() builtins — explicit alignment and
   * staleness surfaces over raw data.loadCandles() feeds.
   *
   * data.align(feed, { fill?, fill_limit?, lookahead? }) re-aligns a raw feed
   * under a different contract and returns a feed object whose columns resolve
   * live per frame. The derived accessor is registered in secondaryFeeds so it
   * participates in per-frame advancement and rebuilds.
   *
   * data.age(feed) returns the current frame's staleness (primary bars elapsed
   * since the visible secondary bar arrived); intended for use inside onCandle.
   */
  private registerDataAlignBuiltins(): void {
    const self = this;

    const alignFn: QSCallable = (args) => {
      const feedVal = resolveValue(args[0]);
      if (!feedVal || feedVal.kind !== 'object' || !feedVal._feedAccessor) {
        self.logFn(
          `[data.align] First argument must be a raw data.loadCandles() feed (no callback). ` +
          `For callback feeds, set fill/fill_limit/lookahead on the declaration instead.`,
          LogLevel.WARN,
        );
        return qsNull();
      }
      const source = feedVal._feedAccessor;

      let opts = DEFAULT_FEED_ALIGN_OPTIONS;
      const rawOpts = args[1] ? resolveValue(args[1]) : undefined;
      if (rawOpts && rawOpts.kind === 'object') {
        const f = extractObjectFields(rawOpts);
        opts = normalizeFeedOptions({
          fill: f.fill && f.fill.kind === 'string' ? f.fill.value : undefined,
          fill_limit: f.fill_limit && f.fill_limit.kind === 'number' ? f.fill_limit.value : undefined,
          lookahead: f.lookahead && f.lookahead.kind === 'boolean' ? f.lookahead.value : undefined,
        });
      }

      const genName = `__aligned_${self._alignedFeedCounter++}`;
      const primaryTimes = self.currentBars.map(b => b.time);
      const aligned = new FeedAccessor(genName, source.candleSeries, primaryTimes, opts, self.getPrimaryTfSeconds());
      self.runtimeCtx.secondaryFeeds.set(genName, aligned);
      self.logFn(
        `[data.align] Derived aligned view '${genName}' from feed '${source.name}' ` +
        `(fill=${opts.fill}${opts.fillLimit !== undefined ? `, fill_limit=${opts.fillLimit}` : ''}${opts.lookahead ? ', lookahead' : ''})`,
        LogLevel.DEBUG,
      );
      return aligned.toQSValue();
    };

    const ageFn: QSCallable = (args) => {
      const feedVal = resolveValue(args[0]);
      if (!feedVal || feedVal.kind !== 'object' || !feedVal._feedAccessor) {
        self.logFn(`[data.age] Expected a raw data.loadCandles() feed (no callback); you can also read the feed's .age column directly.`, LogLevel.WARN);
        return qsNull();
      }
      const ageCol = feedVal._feedAccessor.getColumnSeries('age');
      if (!ageCol) return qsNull();
      const cur = ageCol.get(0);
      if (!cur || cur.kind !== 'number') return qsNull();
      return { kind: 'number', value: cur.value, series: ageCol };
    };

    this.globalEnv.define('data.align', { kind: 'function', fn: alignFn }, 'const');
    this.globalEnv.define('data.age', { kind: 'function', fn: ageFn }, 'const');
  }

  /**
   * Register the data.request() resolver.
   *
   * A well-formed declaration never reaches this function: the parser lifts
   * `var x = data.request({...})` out of the body and bindDataRequestVars() gives
   * it its value. What survives to here is a call written where it cannot be
   * hoisted — inside event.onCandle, inside a function, or with non-literal
   * arguments. That must be an error naming the reason, not a null: in the live DO
   * the bar loop replays from bar 0 every cycle, so a per-bar call would issue
   * hundreds of HTTP requests per cycle against a per-minute vendor budget.
   */
  private registerDataRequestBuiltin(): void {
    const requestFn: QSCallable = (args) => {
      const arg0 = args[0] ? resolveValue(args[0]) : undefined;
      const dataset = arg0 && arg0.kind === 'object' ? arg0.fields.get('dataset') : undefined;
      const label = dataset && dataset.kind === 'string' ? dataset.value : '?';
      throw new QuantScriptRuntimeError(
        `data.request() must be called at top level with a literal argument, e.g. ` +
        `var cv = data.request({ dataset: "${label}", symbol: "ETHUSD" }). ` +
        `A per-bar call would fire once per replayed bar on every execution cycle ` +
        `(the live runtime replays its window from bar 0), which multiplies one ` +
        `decision into hundreds of requests. Lift the declaration to the top level ` +
        `and read the variable inside the handler.`
      );
    };

    this.globalEnv.define('data.request', { kind: 'function', fn: requestFn }, 'const');
  }

  /**
   * Inject the host's network layer for data.request().
   *
   * Kept separate from the fetch so the credential never passes through script
   * space: a strategy names a dataset and an instrument, and the host decides
   * where that is served and with what secret. Passing undefined withdraws the
   * capability (playground), which surfaces as an explicit refusal.
   */
  setDataRequestTransport(transport: DataRequestTransport | undefined): void {
    this.dataRequestTransport = transport;
  }

  /**
   * Resolve every data.request() declaration for one execution cycle.
   *
   * Public and host-driven, exactly like registerFeed(): a host that wants the
   * fetch to land at a chosen point (the DO does, before it touches the broker)
   * calls this with the AST. The next execution consumes those results instead of
   * issuing the same requests again.
   */
  async requestDataRequests(ast: AST.ScriptRoot): Promise<void> {
    const calls = ast.dataRequestCalls ?? [];
    if (calls.length === 0) {
      this.clearDataRequests();
      return;
    }

    const manager = new DataRequestManager({
      log: this.logFn,
      transport: this.dataRequestTransport,
    });
    const resolved = await manager.resolveAll(calls);
    this._dataRequestResults = resolved;
    this._dataRequestPending = true;
    this.logFn(
      `[data.request] Resolved ${resolved.size} request(s) for this cycle`,
      LogLevel.DEBUG,
    );

    // Bind immediately as well: a host may execute with its own AST object, or
    // read the variables through a path that never reaches the setup block.
    this.bindDataRequestVars(ast, true);
  }

  /**
   * Resolve the cycle's dataset reads unless a prefetch is already waiting.
   *
   * Called from every execution, so a host that never thought about
   * data.request() still gets correct values, and one that prefetched is not
   * charged a second round trip.
   */
  private async ensureDataRequests(ast: AST.ScriptRoot): Promise<void> {
    if ((ast.dataRequestCalls ?? []).length === 0) return;
    if (this._dataRequestPending && this._dataRequestResults.size > 0) {
      this._dataRequestPending = false;
      return;
    }
    await this.requestDataRequests(ast);
  }

  /**
   * Drop cached data.request() results and any unconsumed prefetch.
   *
   * A long-running host (the CLI's poll loop) calls this between cycles. Without
   * it nothing changes — each execution already re-resolves once the prefetched
   * batch is consumed — but it makes the intent explicit and prevents a stranded
   * prefetch being mistaken for this cycle's answer.
   */
  invalidateDataRequests(): void {
    this.clearDataRequests();
  }

  /** Withdraw the cache and the pending-prefetch flag together. */
  private clearDataRequests(): void {
    this._dataRequestResults.clear();
    this._dataRequestPending = false;
  }

  /**
   * Define the lifted data.request() variables from the resolved cache.
   *
   * Refuses rather than binding null when nothing was resolved: a strategy that
   * gates on a signal it never received must stop the cycle, not trade the way it
   * would have with the gate absent. Fail-closed so no catch site steps over it.
   */
  private bindDataRequestVars(ast: AST.ScriptRoot, isSetup: boolean): void {
    const calls = ast.dataRequestCalls ?? [];
    if (calls.length === 0) return;

    if (this._dataRequestResults.size === 0) {
      // Warm cycle: the setup pass already defined these names and the script body
      // was skipped, so the existing bindings stand. Nothing new to resolve.
      if (!isSetup) return;
      throw new QuantScriptFailClosedError(
        `data.request() was declared ${calls.length} time(s) but no request was resolved for this ` +
        `cycle. The host must call interpreter.requestDataRequests(ast) before execution. ` +
        `Refusing to run the strategy without its dataset input.`
      );
    }

    for (const call of calls) {
      const value = this._dataRequestResults.get(call.varName);
      if (value) {
        this.globalEnv.define(call.varName, value, 'const');
      } else {
        throw new QuantScriptFailClosedError(
          `data.request() variable '${call.varName}' has no resolved value for this cycle. ` +
          `Refusing to run the strategy without its dataset input.`
        );
      }
    }
  }

  /**
   * Prepend historical candles and auto-execute if code is cached
   * and autoExecute is enabled.
   * Always triggers a full re-execution since prepend shifts all indices.
   * In Forwardtest mode, adjusts the processed bar count for the index shift.
   */
  async prependCandles(bars: Candle[]): Promise<void> {
    // Forwardtest/Live mode: adjust the processed bar count for the index shift
    if ((this.mode === 'forwardtest' || this.mode === 'live') && this.engineLifecycle.tradingEngine) {
      this.engineLifecycle.tradingEngine.forwardtestModeProcessedBarCount += bars.length;
    }
    this.frameModel.prependCandles(bars);
    // Prepending shifts all bar indices — invalidate indicator state.
    this.runtimeCtx.clearIndicatorStates();
    if (this.cachedAst && this._autoExecute) {
      await this.executeFull();
    }
  }

  /**
   * Load a generic DataFrame (non-OHLCV data) and auto-execute if code is cached
   * and autoExecute is enabled.
   * Clears the CandleSeries reference — onNewCandle will not fire for this data.
   */
  async loadData(df: DataFrame, meta?: Record<string, unknown>): Promise<void> {
    this.frameModel.setData(df, meta);
    if (this.cachedAst && this._autoExecute) {
      // For non-OHLCV data, pass empty bars since there is no candle series.
      // executeWithDataFrame gracefully handles empty bars by skipping
      // OHLCV-specific logic (trading engine, date/time env vars, pane classification).
      await this.executeWithDataFrame(this.cachedAst, df, []);
    }
  }

  /**
   * Append new candles at the live edge and auto-execute if code is cached
   * and autoExecute is enabled. Always triggers a full re-execution.
   * In Forwardtest mode, records how many bars were processed before appending.
   */
  async appendCandles(bars: Candle[]): Promise<void> {
    // Forwardtest/Live mode: record how many bars were processed before appending.
    // Use the confirmed count: a trailing forming bar is completed in-place by
    // frameModel.appendCandles() (same index), so counting it would gate the
    // newly confirmed bar and no bar would ever be tradeable.
    if ((this.mode === 'forwardtest' || this.mode === 'live') && this.engineLifecycle.tradingEngine) {
      this.engineLifecycle.tradingEngine.forwardtestModeProcessedBarCount = confirmedCandleCount(this.frameModel.input.series?.candles ?? []);
    }
    this.frameModel.appendCandles(bars);
    if (this.cachedAst && this._autoExecute) {
      await this.executeFull();
    }
  }

  /**
   * Update the script code. Parses immediately and caches the AST.
   * Does NOT execute — call triggerExecution() afterward to run.
   */
  updateCode(code: string): void {
    if (code === this.cachedCode) return;

    this.cachedCode = code;
    this.codeDirty = true;
    this._setupComplete = false;
    // New AST → new data.loadCandles() declarations; stale callback results
    // from the previous script must not leak into the next execution.
    this._securityResults.clear();
    // Same reasoning for data.request(): a resolved sample belongs to the request
    // that produced it. Carrying one into a re-deployed script would let a changed
    // projection read the previous cycle's values.
    this.clearDataRequests();

    const { ast, errors, warnings } = parse(code);
    for (const warn of warnings) {
      this.logFn(warn, LogLevel.WARN);
    }
    if (errors.length > 0 || !ast) {
      this.cachedAst = null;
      for (const err of errors) {
        this.logFn(err, LogLevel.ERROR);
      }
      return;
    }

    this.cachedAst = ast;
  }

  /**
   * Trigger re-execution with the currently cached code and AST.
   * Use this when code hasn't changed but data or input overrides have.
   * If code may have changed, use updateCode() instead.
   */
  async triggerExecution(): Promise<void> {
    if (!this.cachedAst) return;
    // Allow execution even with 0 candles — top-level statements must run
    // regardless of data availability.
    if (!this.frameModel.input.series) return;

    await this.executeFull();
  }

  private async executeFull(startBarIndex: number = 0): Promise<void> {
    if (!this.cachedAst) return;
    this.codeDirty = false;

    const candles = this.frameModel.input.series?.candles ?? [];
    const df = new DataFrame(candles);
    // Sync the frameModel's dataframe so external consumers always have an up-to-date reference
    this.frameModel.input.dataframe = df;
    await this.executeWithDataFrame(this.cachedAst, df, candles, startBarIndex);
  }

  // ── Async Execution (Live Mode) ─────────────────────────────────────────────

  /**
   * Async version of executeWithDataFrame for live mode.
   * Performs pre-bar sync from broker and post-bar dispatch to broker.
   * The core execution (executeWithDataFrame) is now also async, so this
   * method adds live-specific broker sync around the unified async core.
   */
  async executeWithDataFrameAsync(
    ast: AST.ScriptRoot,
    df: DataFrame,
    bars: Candle[],
    startBarIndex: number = 0,
  ): Promise<{ errors: number; framesExecuted: number; totalFrames: number }> {
    // Ensure trade engine exists before pre-execution sync.
    // This must happen before the live mode pre-execution block which uses brokerStateSync.
    // (executeWithDataFrame() also calls this, but it's idempotent — safe to call twice)
    this.ensureTradingEngine(ast);

    // Pre-execution: sync broker state before processing the bar
    // ensureTradingEngine() guarantees the live state sync exists when mode is 'live'.
    if (this.mode === 'live') {
      const lastBarIndex = bars.length - 1;
      const lastBar = bars[lastBarIndex];
      const sync = this.getBrokerStateSync();
      if (lastBar && sync) {
        // Update broker state sync symbol from frame model
        const symbol = this.frameModel.input.series?.instrument.symbol ?? null;
        sync.updateConfig({ symbol });

        // Pass selection state to BrokerStateSync so it can update selection.positions
        // after syncing broker positions. This ensures trade.positions() reflects
        // broker-authoritative state each bar (critical for hedging accounts).
        if (this.eventMgr.selectionState) {
          sync.setSelectionState(this.eventMgr.selectionState);
        }

        // New execution cycle: mark the introspection cache stale. Bumping never
        // fetches — broker calls only happen when something demands the data
        // (script introspection, order risk checks, or standing demand below).
        sync.beginCycle();

        // Standing demand: entity event handlers (onPosition*/onOrder*/onDeal*)
        // need per-cycle diffing, and a virtual account needs positions/account
        // for equity tracking. Otherwise skip the pre-bar sync entirely — an
        // idle cycle causes zero broker calls. AST detection covers the first
        // cycle (handlers register during execution); the dispatcher check
        // covers dynamically registered handlers.
        const standingDemand =
          this.builtinRegistry.detectEntityHandlers(ast) ||
          (this.eventMgr.eventDispatcher?.hasEntityHandlers() ?? false) ||
          !!sync.getVirtualAccount();

        if (standingDemand) {
          await sync.syncBeforeBar(lastBarIndex, lastBar);
        }

        // Quote population for event-driven live mode.
        // Ensure latestQuotes are populated from the most recent bar close + instrument info.
        // Skip if a forming bar is set — it provides a fresher quote.
        if (this.eventMgr.eventDrivenMode && this.eventMgr.eventDispatcher) {
          if (symbol && this.eventMgr.selectionState && lastBar && !this.eventMgr.selectionState.formingBars.has(symbol)) {
            const realQuote = this._realQuotes.get(symbol);
            const info = this.eventMgr.selectionState.instrumentCache.get(symbol);
            const lastPrice = lastBar.close;
            if (realQuote) {
              this.eventMgr.selectionState.latestQuotes.set(symbol, {
                bid: realQuote.bid,
                ask: realQuote.ask,
                last: lastPrice,
              });
            } else if (info) {
              const halfSpread = (info.spread * info.point) / 2;
              this.eventMgr.selectionState.latestQuotes.set(symbol, {
                bid: lastPrice - halfSpread,
                ask: lastPrice + halfSpread,
                last: lastPrice,
              });
            } else {
              // Fallback: use bar close as last price (no spread info available)
              this.eventMgr.selectionState.latestQuotes.set(symbol, {
                bid: lastPrice,
                ask: lastPrice,
                last: lastPrice,
              });
            }
          }
        }
      }
    }

    // Core execution (now async — unified path for all modes)
    const result = await this.executeWithDataFrame(ast, df, bars, startBarIndex);

    return result;
  }

  /**
   * Async version of executeFull for live mode.
   * Wraps the sync execution with broker sync and dispatch.
   */
  async executeFullAsync(startBarIndex: number = 0): Promise<{ errors: number; framesExecuted: number; totalFrames: number } | undefined> {
    if (!this.cachedAst) return undefined;
    this.codeDirty = false;

    // Auto-connect broker from script's broker() declaration if in live mode
    // and no broker is connected yet. This makes the interpreter self-sufficient:
    // any host (playground, CLI) gets live mode working without its own connection logic.
    // Skip if host has overridden the mode (e.g., CLI `run` downgraded live→paper).
    if (!this.modeOverride && this.cachedAst.modeDecl) {
      const modeCfg = extractModeConfig(this.cachedAst.modeDecl);
      if (modeCfg.mode === 'live' && !this.liveRuntime?.hasLiveConnection()) {
        await this.autoConnectLiveBroker(this.cachedAst);
      }
    }

    const candles = this.frameModel.input.series?.candles ?? [];
    const df = new DataFrame(candles);
    // Sync the frameModel's dataframe so external consumers always have an up-to-date reference
    this.frameModel.input.dataframe = df;
    return this.executeWithDataFrameAsync(this.cachedAst, df, candles, startBarIndex);
  }

  /**
   * Async version of appendCandles for live mode.
   * In live mode, records how many bars were processed before appending
   * (same as forwardtest mode) and triggers async execution.
   */
  async appendCandlesAsync(bars: Candle[]): Promise<void> {
    // Live/Forwardtest mode: record how many bars were processed before appending.
    // Confirmed count only — see appendCandles() for the forming-bar rationale.
    if ((this.mode === 'forwardtest' || this.mode === 'live') && this.engineLifecycle.tradingEngine) {
      this.engineLifecycle.tradingEngine.forwardtestModeProcessedBarCount = confirmedCandleCount(this.frameModel.input.series?.candles ?? []);
    }
    this.frameModel.appendCandles(bars);
    if (this.cachedAst && this._autoExecute) {
      await this.executeFullAsync();
    }
  }

  /**
   * Async version of triggerExecution for live mode.
   */
  async triggerExecutionAsync(startBarIndex: number = 0): Promise<{ errors: number; framesExecuted: number; totalFrames: number } | undefined> {
    if (!this.cachedAst) return undefined;
    // Allow execution even with 0 candles — top-level statements (e.g. console.log)
    // must run regardless of data availability.
    if (!this.frameModel.input.series) return undefined;
    return this.executeFullAsync(startBarIndex);
  }

  /**
   * Gracefully shut down the broker state sync (cancel working orders, log summary).
   * Should be called when the user stops live trading or the session ends.
   */
  async shutdownLive(): Promise<void> {
    await this.liveRuntime?.shutdownLive();
  }

  /**
   * Start the wall-clock timer for live/paper mode.
   * Fires event.onTimer() at the interval registered by the script.
   * Delegates to EventManager.
   */
  startWallClockTimer(): void {
    this.eventMgr.startWallClockTimer(this.buildEventDeps());
  }

  /** Stop the wall-clock timer. Delegates to EventManager. */
  stopWallClockTimer(): void {
    this.eventMgr.stopWallClockTimer();
  }


  private registerDataFrameMethods(df: DataFrame): void {
    const env = this.globalEnv;
    const self = this;

    // Create a Series per column for historical access by ta.* builtins.
    // Preserve existing column series across executions (warm start) so that
    // previously computed bar values remain available for ta.* lookback.
    // Only create fresh series on first call or add columns that are new.
    if (!this.runtimeCtx.columnSeries) {
      this.runtimeCtx.columnSeries = new Map<string, Series<QSValue>>();
    }
    for (const col of df.columnNames) {
      if (!this.runtimeCtx.columnSeries.has(col)) {
        const s = new Series<QSValue>();
        tagSeriesColumn(s, col);
        this.runtimeCtx.columnSeries.set(col, s);
      }
    }

    // df.length
    env.define('df.length', qsNumber(df.length), 'let');

    // frame.* proxy — access to current frame data via environment
    // These are updated per-frame during onCandle iteration
    for (const col of df.columnNames) {
      env.define(`frame.${col}`, qsNull(), 'let');
    }
    // Derived bar variables (hl2, hlc3, hlcc4, ohlc4) — null until iteration starts
    for (const name of ['hl2', 'hlc3', 'hlcc4', 'ohlc4']) {
      env.define(`frame.${name}`, qsNull(), 'let');
    }

    // Register frame accessor function
    const frameGetFn: QSCallable = (args) => {
      const col = args[0] && args[0].kind === 'string' ? args[0].value : '';
      const val = env.get(`frame.${col}`);
      return val ?? qsNull();
    };
    env.define('frame.get', { kind: 'function', fn: frameGetFn }, 'const');

    // Register candle.getDate() function — returns Date-like object with UTC date/time parts
    // This replaces the magic global date variables (year, month, day, etc.) with an explicit API.
    const candleGetDateFn: QSCallable = () => {
      const frameIndex = self.runtimeCtx.currentFrameIndex;
      const bar = frameIndex >= 0 && frameIndex < self.currentBars.length ? self.currentBars[frameIndex] : null;
      if (!bar) return qsNull();
      const d = new Date(bar.time * 1000);
      const fields = new Map<string, QSValue>();
      fields.set('year', qsNumber(d.getUTCFullYear()));
      fields.set('month', qsNumber(d.getUTCMonth() + 1));
      fields.set('day', qsNumber(d.getUTCDate()));
      fields.set('hour', qsNumber(d.getUTCHours()));
      fields.set('minute', qsNumber(d.getUTCMinutes()));
      fields.set('second', qsNumber(d.getUTCSeconds()));
      fields.set('dayofweek', qsNumber(d.getUTCDay() === 0 ? 7 : d.getUTCDay()));
      fields.set('time', qsNumber(bar.time));
      return { kind: 'object', fields };
    };
    env.define('candle.getDate', { kind: 'function', fn: candleGetDateFn }, 'const');
  }

  // ── Context Builder ───────────────────────────────────────────────────────

  /**
   * Build the callback dependency object for EventManager methods.
   * Provides the interpreter's internal state and methods to EventManager
   * without circular imports.
   */
  private buildEventDeps(): InterpreterEventDeps {
    return {
      prepareFrame: (df, i) => this.prepareFrame(df, i),
      buildContext: (fi) => this.buildContext(fi),
      isAborted: this.isAborted,
      checkStatementLimit: () => this.runtimeCtx.checkStatementLimit(),
      syncBacktestSelectionState: () => this.syncBacktestSelectionState(),
      syncPerFrameState: (i) => this.syncPerFrameState(i),
      logFn: this.logFn,
      globalEnv: this.globalEnv,
      frameModel: this.frameModel,
      mode: () => this.mode,
    };
  }

  private buildContext(frameIndex?: number): ExecutionContext {
    const fi = frameIndex ?? this.runtimeCtx.currentFrameIndex;
    return {
      frameIndex: fi,
      isHistorical: true,
      isRealtime: false,
      lastFrameIndex: this.currentBars.length - 1,
      time: fi >= 0 && fi < this.currentBars.length
        ? this.currentBars[fi].time : 0,
      timenow: Math.floor(Date.now() / 1000),
      symbol: '',
      timeframe: this.frameModel.input.series?.timeframe || '',
      log: this.logFn,
      stdout: this.stdoutFn,
      stderr: this.stderrFn,
    };
  }
}

// ── Helper: Convert QSValue defval to a JSON-serializable primitive ─────────────

function inputDefvalToPrimitive(v: QSValue): number | boolean | string | null {
  switch (v.kind) {
    case 'number':  return v.value;
    case 'boolean': return v.value;
    case 'string':  return v.value;
    default:        return null;
  }
}

// ── Helper: Extract numeric multiplier from timeframe string ────────────────────

function parseTimeframeMultiplier(tf: string): number {
  const m = tf.match(/^(\d+)/);
  return m ? parseInt(m[1], 10) : 1;
}