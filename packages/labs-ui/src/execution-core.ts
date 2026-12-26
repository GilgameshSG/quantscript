/**
 * Worker-side labs execution funnel.
 *
 * Owns the interpreter and the cached sanitized AST, and replicates the exact
 * run / re-execute / override behavior the main-thread hook used to perform.
 * No React, DOM, or worker globals here so it is unit-testable in node; the
 * worker entry wires its FrameModel events to the port, and the host injects
 * the console queue function. Console clearing and the empty-bars reload
 * fallback stay host-side.
 */
import {
  QuantScriptInterpreter,
  DataFrame,
  LogLevel,
  logLevelName,
  parse,
  extractModeConfig,
  extractDataConfig,
  extractSimEngineConfigFromBrokerDecl,
  prepareAndAssertRunSymbols,
  resolveSymbol,
  qsNumber,
  qsBool,
  qsString,
} from '@quantscript/lang';
import type {
  FrameModel,
  JournalOutput,
  InputDefinition,
  Candle,
  CandleSeries,
} from '@quantscript/lang';
import { buildLabsReport, type LabsReportModel, type StrategyConfig } from '@quantscript/sim-broker';
import type { InputOverrides, RunReason, ExecutionEndPayload, BrokerAxesPayload, DeclaredSymbolPayload } from './execution-protocol';

// ── Interpreter Factory ─────────────────────────────────────────────────────

/**
 * Builds the labs interpreter: console and journal output are routed to the
 * injected queue function, and auto-execute is switched off so loading candles
 * repaints the chart without re-running a cached script.
 */
export function createLabsInterpreter(
  appendLog: (line: string, level: string) => void,
): QuantScriptInterpreter {
  const logFn = (msg: string, level: LogLevel): void => {
    appendLog(msg, logLevelName(level));
  };

  const interpreter = new QuantScriptInterpreter({
    log: logFn,
    stdout: (msg: string) => appendLog(msg, 'info'),
    stderr: (msg: string) => appendLog(msg, 'error'),
    journalMode: 'buffer',
  });

  // Labs never auto-executes on a data change: loading candles repaints the
  // chart, and only Run1 (or the inputs panel) executes.
  interpreter.setAutoExecute(false);

  return interpreter;
}

// ── Labs Declaration Rules ──────────────────────────────────────────────────

/** The only modes labs supports. */
export type LabsMode = 'backtest' | 'indicator';

/**
 * Map a script's declared mode onto the modes labs supports. forwardtest and
 * live both become backtest; indicator — and a script with no mode() at all —
 * stays indicator, which is also the interpreter's own default.
 */
export function resolveLabsMode(declaredMode: string | undefined): LabsMode {
  const m = (declaredMode ?? '').toLowerCase();
  return m === '' || m === 'indicator' ? 'indicator' : 'backtest';
}

/**
 * Strip the declarations labs overrides so the interpreter cannot act on them.
 * candles() keeps a placeholder entry when the script declares none.
 *
 * broker() is kept when `keepBrokerDecls` is set: the interpreter then applies
 * the settings the Sim Broker form does not cover (swaps, execution strategy,
 * fill / margin model), while the form override still wins for its own fields.
 * Dropping the declaration silently would run the script with a different cost
 * model than the same script in the CLI.
 */
export function sanitizeAstForLabs<T extends { brokerDecls?: unknown[]; dataLoadCalls?: unknown[]; candlesDecls?: unknown[] }>(
  ast: T,
  opts: { keepBrokerDecls?: boolean } = {},
): T {
  return {
    ...ast,
    brokerDecls: opts.keepBrokerDecls ? ast.brokerDecls : [],
    dataLoadCalls: [],
    candlesDecls: ast.candlesDecls?.length
      ? ast.candlesDecls
      : [{ type: 'CandlesDeclaration', args: [] }],
  } as T;
}

// ── Input Overrides ─────────────────────────────────────────────────────────

export function primitiveToQS(v: number | boolean | string) {
  if (typeof v === 'boolean') return qsBool(v);
  if (typeof v === 'number')  return qsNumber(v);
  return qsString(v);
}

// ── Execution Core ──────────────────────────────────────────────────────────

/** Outcome of a run / re-execute. status carries the failure badge text. */
export interface LabsRunResult {
  ok: boolean;
  status?: string;
}

/**
 * Owns the interpreter + cached sanitized AST. The worker subscribes to
 * getFrameModel() for streaming events; buildEndPayload reads the same model at
 * completion. Every execution path applies the labs declaration rules.
 */
export class LabsExecutionCore {
  private readonly interpreter: QuantScriptInterpreter;
  private readonly appendLog: (line: string, level: string) => void;
  private cachedLabsAst: ReturnType<typeof parse>['ast'] = null;
  /** Definitions from the last run's candles({ instruments }), as resolved. */
  private declaredSymbols: DeclaredSymbolPayload[] = [];
  /** Per-session ownership key, mirroring the playground/CLI default context. */
  private readonly ownershipKey = Math.floor(Math.random() * 0x10000).toString(16).toUpperCase().padStart(4, '0');

  constructor(appendLog: (line: string, level: string) => void) {
    this.appendLog = appendLog;
    this.interpreter = createLabsInterpreter(appendLog);
  }

  /**
   * Labs is the runtime host: feed the trade builtins the chart's symbol as the
   * default order symbol (the deployed DO supplies the same context from the
   * deployment). Without it, scripts that omit `symbol` on trade.* orders fail
   * with "missing required field(s): symbol".
   */
  private syncTradeContext(): void {
    const symbol = this.interpreter.getFrameModel().input.series?.instrument.symbol ?? '';
    if (!symbol) return;
    this.interpreter.setTradeContext({
      deploymentId: this.ownershipKey,
      strategyId: this.ownershipKey,
      scriptId: 'labs',
      runId: `labs-${Date.now().toString(36)}`,
      symbol,
      mode: 'BACKTEST',
    });
  }

  getFrameModel(): FrameModel {
    return this.interpreter.getFrameModel();
  }

  hasCachedAst(): boolean {
    return this.cachedLabsAst !== null;
  }

  async setCandles(series: CandleSeries): Promise<void> {
    await this.interpreter.loadCandles(series);
  }

  async prependCandles(bars: Candle[]): Promise<void> {
    await this.interpreter.prependCandles(bars);
  }

  /** Registry-only override priming (session restore); no execution. */
  primeOverrides(overrides: InputOverrides): void {
    const registry = this.interpreter.getInputRegistry();
    for (const [id, val] of Object.entries(overrides)) {
      registry.setOverride(id, primitiveToQS(val));
    }
  }

  /**
   * Sim Broker form override. The interpreter holds it across resets and
   * applies it on every engine creation, so this covers Run1, inputs
   * re-execution and history re-execution alike. Null clears back to defaults.
   */
  setBrokerConfigOverride(cfg: Partial<StrategyConfig> | null): void {
    this.interpreter.setSimConfigOverride(cfg);
  }

  /** Full reset + parse + sanitize + execute over the chart's current bars. */
  async run(code: string): Promise<LabsRunResult> {
    // reset() clears the FrameModel where the chart's data lives — preserve the
    // series and put it straight back rather than re-fetch.
    const series = this.interpreter.getFrameModel().input.series;
    this.interpreter.reset();
    if (series && series.candles.length > 0) {
      await this.interpreter.loadCandles(series);
    }
    return this.executeLabsAst(code);
  }

  /** Light reset + re-execute the cached sanitized AST (inputs / history). */
  async reexecute(): Promise<LabsRunResult> {
    const labsAst = this.cachedLabsAst;
    if (!labsAst) return { ok: false };

    const bars = this.interpreter.getFrameModel().input.series?.candles ?? [];
    if (bars.length === 0) {
      this.appendLog('✗ No candles loaded — nothing to re-run.', 'error');
      return { ok: false, status: 'error' };
    }

    this.interpreter.resetForReExecution();
    this.syncTradeContext();
    try {
      await this.interpreter.executeWithDataFrame(labsAst, new DataFrame(bars), bars, 0);
    } catch (err) {
      this.appendLog(`✗ Execution failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return { ok: false, status: 'error' };
    }
    return { ok: true };
  }

  /** Apply overrides to the registry, then re-execute the cached AST. */
  async applyOverrides(overrides: InputOverrides): Promise<LabsRunResult> {
    this.primeOverrides(overrides);
    return this.reexecute();
  }

  getJournal(): JournalOutput | null {
    return this.interpreter.getRunJournal() ?? null;
  }

  /** Read the real FrameModel into the flat execution-end payload. */
  buildEndPayload(reason: RunReason): ExecutionEndPayload {
    const model = this.interpreter.getFrameModel();
    const metadata = model.state.scriptMetadata;
    const trading = model.outputs.trading;
    const candles = model.input.series?.candles ?? [];
    const resolvedConfig = this.interpreter.getResolvedSimConfig();
    const engineStrategy = this.interpreter.getTradingEngine()?.strategy;
    const resolvedAxes = engineStrategy
      ? {
          name: engineStrategy.name,
          position: engineStrategy.position.model,
          fill: engineStrategy.fill.model,
          fee: engineStrategy.fee.model,
          margin: engineStrategy.margin.model,
        }
      : undefined;

    let report: LabsReportModel | null = null;
    if (metadata?.mode === 'strategy' && trading) {
      const inputs = Object.fromEntries(
        (model.outputs.inputs ?? [])
          .filter(inp => inp.defval != null)
          .map(inp => [inp.title ?? inp.id, inp.defval as number | boolean | string])
      );
      report = buildLabsReport(trading, candles, {
        symbol: model.input.series?.instrument.symbol ?? '',
        timeframe: model.input.series?.timeframe ?? '',
        inputs,
        executionTimeMs: model.state.executionTimeMs,
        brokerConfig: resolvedConfig ?? undefined,
        resolvedAxes,
      });
      const { executionStrategy, ...settings } = resolvedConfig ?? {};
      report.runParameters = {
        strategy: metadata.name,
        source: model.input.series?.source ?? '',
        inputs: this.interpreter.getInputRegistry().getResolvedInputs(),
        simulator: resolvedConfig ? JSON.parse(JSON.stringify({
          ...settings,
          executionStrategy: resolvedAxes ?? (typeof executionStrategy === 'string' ? executionStrategy : null),
        })) : {},
      };
    }

    const stopOutOverride = (resolvedConfig?.executionOverrides as Record<string, unknown> | undefined)?.stop_out_level;
    const brokerAxes: BrokerAxesPayload | undefined = resolvedAxes
      ? {
          strategyName: resolvedAxes.name,
          position: resolvedAxes.position,
          fill: resolvedAxes.fill,
          fee: resolvedAxes.fee,
          margin: resolvedAxes.margin,
          stopOutLevel: typeof stopOutOverride === 'number' ? stopOutOverride : 50,
        }
      : undefined;

    return {
      reason,
      metadata,
      chart: model.outputs.chart,
      trades: model.outputs.trades,
      inputDefinitions: this.interpreter.getInputRegistry().getDefinitions(),
      errorCount: model.state.errorCount,
      framesExecuted: model.state.framesExecuted,
      totalFrames: model.state.totalFrames,
      executionTimeMs: model.state.executionTimeMs,
      report,
      hasCachedAst: this.cachedLabsAst !== null,
      journalEventCount: this.interpreter.getRunJournal()?.eventCount ?? 0,
      brokerAxes,
      declaredSymbols: this.declaredSymbols,
    };
  }

  /**
   * Parse, sanitize and execute a script the labs way. The empty-bars reload
   * fallback is host-side; here an empty series is a loud error.
   */
  private async executeLabsAst(code: string): Promise<LabsRunResult> {
    let ast: NonNullable<ReturnType<typeof parse>['ast']> | null = null;
    try {
      const parsed = parse(code);
      if (parsed.errors.length > 0 || !parsed.ast) {
        this.appendLog('✗ Script has parse errors. Fix them and try again.', 'error');
        for (const err of parsed.errors) {
          this.appendLog(`  ${err}`, 'error');
        }
        return { ok: false, status: 'parse error' };
      }
      ast = parsed.ast;
    } catch (err) {
      this.appendLog(`✗ Parse error: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return { ok: false, status: 'parse error' };
    }
    if (!ast) return { ok: false };

    // mode() is overridden by labs; forwardtest and live are downgraded to backtest.
    const declaredMode = ast.modeDecl ? extractModeConfig(ast.modeDecl).mode : undefined;
    const labsMode = resolveLabsMode(declaredMode);
    if (declaredMode) {
      if (declaredMode.toLowerCase() !== labsMode) {
        this.appendLog(`↷ mode() "${declaredMode}" overridden by labs — running as ${labsMode}.`, 'warn');
      } else {
        this.appendLog(`↷ mode() "${declaredMode}" — labs runs ${labsMode} on the chart's candles.`, 'info');
      }
    }
    this.interpreter.setModeOverride(labsMode);

    const dataCfg = ast.candlesDecls?.length ? extractDataConfig(ast.candlesDecls) : {};
    if (ast.brokerDecls?.length) {
      this.appendLog('↷ broker() seeds the Sim Broker form — the form settings apply; swaps and execution / fill / margin settings come from the script. Labs always runs on the simulated broker, never live.', 'info');
    }
    if (ast.dataLoadCalls?.length) {
      this.appendLog(`↷ data() not loaded — labs fetches no secondary feeds; references to them read as null.`, 'warn');
    }
    if (ast.ticksDecls?.length) {
      this.appendLog('↷ ticks() not streamed — labs runs on historical candles only.', 'info');
    }

    const series = this.interpreter.getFrameModel().input.series;
    const bars = series?.candles ?? [];
    if (bars.length === 0) {
      this.appendLog('✗ No candles available for this selection — nothing to execute.', 'error');
      return { ok: false, status: 'error' };
    }

    // candles() owns symbol / timeframe: running on different candles than the
    // script declares is a loud refusal, never a silent fallback.
    const loadedSymbol = series?.instrument.symbol;
    const loadedTf = series?.timeframe;
    if (
      (dataCfg.symbol != null && loadedSymbol !== dataCfg.symbol) ||
      (dataCfg.timeframe != null && loadedTf !== dataCfg.timeframe)
    ) {
      this.appendLog(`✗ candles() declares ${dataCfg.symbol ?? loadedSymbol} (${dataCfg.timeframe ?? loadedTf}) but the chart holds ${loadedSymbol} (${loadedTf}). Load matching candles or edit the declaration.`, 'error');
      return { ok: false, status: 'error' };
    }
    if (dataCfg.symbol != null || dataCfg.timeframe != null) {
      this.appendLog('↷ candles() symbol / timeframe honored — the chart follows the script; the window control (date range / bar presets) and panning set the window.', 'info');
    }

    // ── Symbol catalog: install script-defined symbols, then refuse an unknown
    //    tradable symbol before the engine is built. ──
    try {
      const declaredSymbols = prepareAndAssertRunSymbols(ast, {
        mode: labsMode,
        primarySymbol: loadedSymbol,
      });
      this.declaredSymbols = declaredSymbols.map((symbol) => {
        const resolved = resolveSymbol(symbol);
        return {
          symbol: resolved.symbol,
          contractSize: resolved.mechanics.contractSize,
          point: resolved.mechanics.point,
          digits: resolved.mechanics.digits,
          lotStep: resolved.mechanics.lotStep,
          minLot: resolved.mechanics.minLot,
          maxLot: resolved.mechanics.maxLot,
          assetClass: resolved.identity.assetClass,
          isCfd: resolved.identity.isCfd,
        };
      });
      if (declaredSymbols.length > 0) {
        this.appendLog(`↷ symbols declared in candles(): ${declaredSymbols.join(', ')}`, 'info');
      }
    } catch (err) {
      this.declaredSymbols = [];
      this.appendLog(`✗ ${err instanceof Error ? err.message : String(err)}`, 'error');
      return { ok: false, status: 'error' };
    }
    if (dataCfg.bars != null || dataCfg.from != null || dataCfg.to != null) {
      this.appendLog('↷ candles() window (bars / from / to) ignored — the toolbar’s window control (date range / bar presets) and panning set the range.', 'info');
    }
    if (dataCfg.provider != null) {
      this.appendLog(`↷ candles() adapter "${dataCfg.provider}" ignored — labs uses the chart's data source.`, 'info');
    }
    if (ast.candlesDecls && ast.candlesDecls.length > 1) {
      this.appendLog('↷ multiple candles() declarations — labs uses the first.', 'info');
    }

    // Keep broker() so the settings the form does not cover still apply. A
    // config that throws in extraction (removed keys) is stripped instead: the
    // workbench already reported the seed error and the run proceeds on the form.
    let keepBrokerDecls = false;
    if (ast.brokerDecls?.length) {
      try {
        extractSimEngineConfigFromBrokerDecl(ast.brokerDecls[0]);
        keepBrokerDecls = true;
      } catch {
        keepBrokerDecls = false;
      }
    }

    const labsAst = sanitizeAstForLabs(ast, { keepBrokerDecls });
    this.cachedLabsAst = labsAst;

    // updateCode primes the cached code and clears the setup flag (cold cycle);
    // it does not execute (auto-execute is off). The run uses the sanitized AST.
    this.interpreter.updateCode(code);
    this.syncTradeContext();

    try {
      await this.interpreter.executeWithDataFrame(labsAst, new DataFrame(bars), bars, 0);
    } catch (err) {
      this.appendLog(`✗ Execution failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return { ok: false, status: 'error' };
    }
    return { ok: true };
  }
}
