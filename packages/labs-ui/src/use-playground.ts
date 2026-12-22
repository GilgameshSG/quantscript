"use client";

/**
 * Playground engine for the labs workbench.
 *
 * Labs is scoped to indicators and backtests over historical/static candles.
 * The toolbar is the source of truth: it deliberately overrides the script's
 * own declarations rather than honoring them.
 *
 *   mode()    — overridden. forwardtest and live are downgraded to backtest;
 *               indicator (or no mode() at all) stays indicator.
 *   candles() — overridden. The bars come from the chart, which the header's
 *               symbol / timeframe / datasource selectors choose.
 *   broker()  — overridden. The simulator runs on its own defaults; the
 *               script's capital / spread / fee settings are not applied.
 *   data()    — not loaded. No secondary feeds are fetched or registered.
 *
 * Candles are loaded through an injected LabsDataSource, so this shared engine
 * never imports a broker adapter. The host shell decides which sources exist
 * (broker feeds in the private platform, local files in OSS). Every execution
 * goes through executeLabsAst, which applies the rules above to the AST before
 * the interpreter sees it.
 */
import { useRef, useState, useCallback, useEffect } from 'react';
import {
  QuantScriptInterpreter,
  DataFrame,
  LogLevel,
  logLevelName,
  parse,
  extractModeConfig,
} from '@quantscript/lang';
import { buildLabsReport, type LabsReportModel } from '@quantscript/sim-broker';
import { ANNUALISATION_FOOTNOTE, formatAnnualised } from '@quantscript/analytics/annualisation';
import { ChartPanel } from './chart-panel';
import type { FrameModel, JournalOutput, InputDefinition, Candle } from '@quantscript/lang';
import { qsNumber, qsBool, qsString } from '@quantscript/lang';
import type { LabsDataSource } from './data-source';

// ── Log Level Rankings ────────────────────────────────────────────────

export const LEVEL_RANK: Record<string, number> = {
  debug: 0, info: 1, notice: 2, warn: 3, error: 4,
};

// ── Console Entry Type ────────────────────────────────────────────────

export interface ConsoleEntry {
  line: string;
  level: string;
  rank: number;
}

// ── Interpreter Factory ─────────────────────────────────────────────────────

/**
 * Builds the labs interpreter: console and journal output are routed to the
 * page's log buffer, and auto-execute is switched off so loading candles
 * repaints the chart without re-running a cached script. Called only from the
 * mount effect below — the interpreter's log callbacks write to a ref, which is
 * not something to do while rendering.
 */
function createLabsInterpreter(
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
  // chart, and only Run1 (or the inputs panel) executes. Turning this off here
  // removes the whole class of "loadCandles re-ran a cached script".
  interpreter.setAutoExecute(false);

  return interpreter;
}

// ── Labs Declaration Rules ──────────────────────────────────────────────────
//
// In labs the toolbar decides what runs; script declarations are overridden:
//   mode()    — forwardtest and live are downgraded to backtest; indicator (or
//               no mode() at all) stays indicator.
//   candles() — the bars are whatever the chart has loaded, which the header's
//               symbol / timeframe / datasource selectors chose.
//   broker()  — the sim engine runs on its own defaults.
//   data()    — no secondary feeds are fetched or registered.
// Every execution path goes through executeLabsAst, so no route reaches the
// interpreter with a declaration labs is supposed to disregard.

/** The only modes labs supports. */
type LabsMode = 'backtest' | 'indicator';

/**
 * Map a script's declared mode onto the modes labs supports. forwardtest and
 * live both become backtest; indicator — and a script with no mode() at all —
 * stays indicator, which is also the interpreter's own default.
 */
function resolveLabsMode(declaredMode: string | undefined): LabsMode {
  const m = (declaredMode ?? '').toLowerCase();
  return m === '' || m === 'indicator' ? 'indicator' : 'backtest';
}

/**
 * Strip the declarations labs overrides so the interpreter cannot act on them.
 *
 * candles() keeps a placeholder entry when the script declares none: the
 * interpreter's backtest path refuses to run without at least one candles
 * declaration, and in labs the bars always come from the chart rather than from
 * anything the declaration says. The placeholder carries no arguments, so there
 * is no symbol, resolution or window for anything downstream to read.
 */
function sanitizeAstForLabs<T extends { brokerDecls?: unknown[]; dataLoadCalls?: unknown[]; candlesDecls?: unknown[] }>(ast: T): T {
  return {
    ...ast,
    brokerDecls: [],
    dataLoadCalls: [],
    candlesDecls: ast.candlesDecls?.length
      ? ast.candlesDecls
      : [{ type: 'CandlesDeclaration', args: [] }],
  } as T;
}

// ── Backtest Report Generator ─────────────────────────────────────────

function generateReportLines(
  model: FrameModel,
  symbol?: string,
  timeframe?: string,
): string[] {
  const lines: string[] = [];
  const chart = model.outputs.chart;
  const trading = model.outputs.trading;
  const inputs = model.outputs.inputs;
  const candles = model.input.series?.candles ?? [];
  const separator = '━'.repeat(48);

  const plotCount = chart.plots.length;
  const hlineCount = chart.hlines.length;
  const shapeCount = chart.shapes.length;
  const barCount = candles.length;

  const parts: string[] = [`${barCount} bar${barCount !== 1 ? 's' : ''}`];
  if (plotCount > 0) parts.push(`${plotCount} plot${plotCount !== 1 ? 's' : ''}`);
  if (hlineCount > 0) parts.push(`${hlineCount} hline${hlineCount !== 1 ? 's' : ''}`);
  if (shapeCount > 0) parts.push(`${shapeCount} trade_marker${shapeCount !== 1 ? 's' : ''}`);

  lines.push('');
  lines.push(separator);
  lines.push(`Chart model: ${parts.join(', ')}`);

  if (trading || (inputs && inputs.length > 0)) {
    lines.push(`━━━ Backtest Inputs ━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    const ohlcvParts: string[] = [];
    if (symbol) ohlcvParts.push(`symbol=${symbol}`);
    if (timeframe) ohlcvParts.push(`tf=${timeframe}`);
    if (candles.length > 0) {
      ohlcvParts.push(`start=${candles[0].time}`);
      ohlcvParts.push(`end=${candles[candles.length - 1].time}`);
    }
    if (ohlcvParts.length > 0) {
      lines.push(`OHLCV: ${ohlcvParts.join(',')}`);
    }
    if (inputs && inputs.length > 0) {
      const inputStrs = inputs.map(inp => {
        const label = inp.title ?? inp.id;
        return `${label}=${inp.defval}`;
      });
      lines.push(`Inputs: ${inputStrs.join(',')}`);
    }
  }

  if (trading) {
    const m = trading.metrics;
    lines.push(`━━━ Backtest Results ━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    lines.push(`Net Profit: ${m.netProfit.toFixed(2)} (${m.netProfitPercent.toFixed(2)}%)`);
    lines.push(`Gross Profit: ${m.grossProfit.toFixed(2)}`);
    lines.push(`Gross Loss: ${m.grossLoss.toFixed(2)}`);
    lines.push(`Profit Factor: ${m.profitFactor.toFixed(2)}`);
    lines.push(`Total Trades: ${m.totalTrades}`);
    lines.push(`Winning Trades: ${m.winningTrades}`);
    lines.push(`Losing Trades: ${m.losingTrades}`);
    lines.push(`Win Rate: ${m.winRate.toFixed(1)}%`);
    lines.push(`Avg Win: ${m.avgWin.toFixed(2)}`);
    lines.push(`Avg Loss: ${m.avgLoss.toFixed(2)}`);
    lines.push(`Largest Win: ${m.largestWin.toFixed(2)}`);
    lines.push(`Largest Loss: ${m.largestLoss.toFixed(2)}`);
    lines.push(`Max Drawdown: ${m.maxDrawdownOpen.toFixed(2)} (${m.maxDrawdownOpenPercent.toFixed(2)}%)`);
    lines.push(`Max Drawdown (realized): ${m.maxDrawdownClosed.toFixed(2)} (${m.maxDrawdownClosedPercent.toFixed(2)}%)`);
    lines.push(`Sharpe Ratio: ${formatAnnualised(m.sharpeRatio != null ? m.sharpeRatio.toFixed(3) : null, m.annualisationStatus)}`);
    if (m.totalTrades === 0) {
      lines.push('  Annualised ratios need at least one closed trade.');
    } else if (m.annualisationStatus === 'insufficient') {
      lines.push('  Annualised ratios need at least 30 calendar days of equity history.');
    } else if (m.annualisationStatus === 'extrapolated' && m.sharpeRatio != null) {
      lines.push(`  ${ANNUALISATION_FOOTNOTE}`);
    }
    lines.push(`Expectancy: ${m.expectancy.toFixed(2)}`);
    lines.push(`Initial Capital: ${trading.initialCapital.toFixed(2)}`);
    lines.push(`Final Equity: ${trading.finalEquity.toFixed(2)}`);
    lines.push(`Minimum Balance: ${m.minimumBalance.toFixed(2)}`);
  }

  lines.push(separator);
  return lines;
}

// ── Input Overrides Type ─────────────────────────────────────────────────────

export type InputOverrides = Record<string, number | boolean | string>;

function primitiveToQS(v: number | boolean | string) {
  if (typeof v === 'boolean') return qsBool(v);
  if (typeof v === 'number')  return qsNumber(v);
  return qsString(v);
}

// ── Chart Instrument Selection ─────────────────────────────────────────────────

/** Default symbols offered by the chart's symbol selector, in display order. */
export const DEFAULT_CHART_SYMBOLS = ['XAUUSD', 'BTCUSD', 'EURUSD'] as const;

/** Default timeframes offered by the chart's timeframe selector, in display order. */
export const DEFAULT_CHART_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'] as const;

/** Bars to draw when the script's candles() declares no data window. */
export const DEFAULT_VIEW_BARS = 500;

/** Bar-count choices offered by the toolbar's Bars selector. 5000 is the
 *  adapters' single-page cap; 10000 is the backfill pager's default budget. */
export const VIEW_BARS_OPTIONS = [250, 500, 1000, 2500, 5000, 10000] as const;

export interface ChartSelection {
  symbol: string;
  timeframe: string;
  datasource: string;
}

/** Host-supplied configuration. dataSources is the only required field — the
 *  shared engine has no built-in feeds; the shell injects what it may use. */
export interface LabsConfig {
  dataSources: LabsDataSource[];
  symbols?: readonly string[];
  timeframes?: readonly string[];
  defaultSelection?: Partial<ChartSelection>;
  viewBars?: number;
}

// ── Hook Return Type ──────────────────────────────────────────────────

export interface UsePlaygroundReturn {
  /** Put this ref on the chart's container div; the ChartPanel is created on mount. */
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  consoleLinesRef: React.MutableRefObject<ConsoleEntry[]>;
  run1: (code: string) => Promise<void>;
  clearConsole: () => void;
  status: string;
  /** Get the JSONL run journal from the interpreter (null if no journal available). */
  getJournal: () => JournalOutput | null;
  /** Input definitions collected after the latest execution. */
  inputDefinitions: InputDefinition[];
  /** Apply input overrides and re-execute the last script. */
  applyInputOverrides: (overrides: InputOverrides) => void;
  /** Backtest summary populated at the end of a successful strategy run (null otherwise). Stays cached after the popup is dismissed. */
  backtestSummary: LabsReportModel | null;
  /** Whether the backtest summary popup is currently shown. */
  backtestSummaryOpen: boolean;
  /** Dismiss the backtest summary popup without discarding the cached summary. */
  dismissBacktestSummary: () => void;
  /** Reopen the cached backtest summary popup from the last run. */
  showBacktestSummary: () => void;
  /** The chart's instrument selection. Also the source of truth for a run's data fetch. */
  chartSelection: ChartSelection;
  /** Metadata of the last loaded file series (file sources only; null otherwise). */
  fileSeriesMeta: { symbol: string; timeframe: string } | null;
  /** Load a user-picked file (or several, merged by the source) into the chart. */
  loadFileToChart: (file: File | File[]) => Promise<void>;
  /** True while the chart's candle reload is in flight. */
  chartLoading: boolean;
  /** Number of candle bars currently loaded into the chart. */
  chartBarCount: number;
  /** Change the chart symbol and reload the chart. */
  setChartSymbol: (symbol: string) => Promise<void>;
  /** Change the chart timeframe and reload the chart. */
  setChartTimeframe: (timeframe: string) => Promise<void>;
  /** Change the candle datasource and reload the chart. */
  setChartDatasource: (datasource: string) => Promise<void>;
  /** Refetch candles for the current selection, optionally overriding it and the bar count. */
  reloadChart: (opts?: { selection?: Partial<ChartSelection>; bars?: number }) => Promise<void>;
  /** Prime input overrides into the registry without executing (session restore). */
  primeInputOverrides: (overrides: InputOverrides) => void;
}

// ── usePlayground Hook ────────────────────────────────────────────────

export function usePlayground(config: LabsConfig): UsePlaygroundReturn {
  const symbols = config.symbols ?? DEFAULT_CHART_SYMBOLS;
  const timeframes = config.timeframes ?? DEFAULT_CHART_TIMEFRAMES;
  const initialSelection: ChartSelection = {
    symbol: config.defaultSelection?.symbol ?? symbols[0] ?? '',
    timeframe: config.defaultSelection?.timeframe ?? timeframes[0] ?? '',
    datasource: config.defaultSelection?.datasource ?? config.dataSources[0]?.id ?? '',
  };

  // Latest config readable inside async callbacks (data source list, window).
  const configRef = useRef(config);
  configRef.current = config;

  const consoleLinesRef = useRef<ConsoleEntry[]>([]);
  const [status, setStatus] = useState('idle');
  const [inputDefinitions, setInputDefinitions] = useState<InputDefinition[]>([]);
  // Backtest summary state: the cached result outlives the popup so the user
  // can close the popup to inspect the chart and reopen the same run later.
  const [backtestSummary, setBacktestSummary] = useState<LabsReportModel | null>(null);
  const [backtestSummaryOpen, setBacktestSummaryOpen] = useState(false);
  // Chart instrument selection. The ref is what run1 reads, so a fetch
  // always uses the selection shown in the chart header even if it changed
  // between render and the await inside a run.
  const [chartSelection, setChartSelection] = useState<ChartSelection>(initialSelection);
  const chartSelectionRef = useRef<ChartSelection>(initialSelection);
  const [chartLoading, setChartLoading] = useState(false);
  // Bars currently loaded into the chart, mirrored from the FrameModel so the
  // header label reflects every series replacement (selector change, reload, reset).
  const [chartBarCount, setChartBarCount] = useState(0);
  // Metadata of the last loaded file series. File sources have no meaningful
  // toolbar selection until a file is picked, so the header reads this instead
  // of chartSelection (which would show stale query values).
  const [fileSeriesMeta, setFileSeriesMeta] = useState<{ symbol: string; timeframe: string } | null>(null);

  // The chart's container div. The ChartPanel is built in the mount effect below,
  // alongside the interpreter, so the two can never describe different FrameModels.
  const chartContainerRef = useRef<HTMLDivElement | null>(null);

  // Reads inside async callbacks go through this ref so an in-flight fetch or run
  // stops touching the interpreter once the page has unmounted.
  const interpreterRef = useRef<QuantScriptInterpreter | null>(null);

  // The ChartPanel built in the mount effect. The history-loading wiring effect
  // reaches it through this ref; it is nulled in the mount effect's cleanup.
  const chartPanelRef = useRef<ChartPanel | null>(null);

  // Ref mirror of chartLoading so async callbacks (history paging) can bail
  // while a series replacement is in flight without stale state reads.
  const chartLoadingRef = useRef(false);

  // Set during history-page re-executions: the run still refreshes the cached
  // summary, but the report console lines and the auto-popup are suppressed so
  // panning left doesn't spam the console or steal focus.
  const suppressSummaryRef = useRef(false);

  // Selection key (`symbol|timeframe|datasource`) whose history fetch returned
  // nothing — the start of available data. Stops repeated fetch attempts (and
  // console messages) while the user keeps panning at the data start.
  const historyExhaustedKeyRef = useRef<string | null>(null);

  // Append a line to console
  const appendLog = useCallback((line: string, level: string) => {
    const rank = LEVEL_RANK[level] ?? 1;
    consoleLinesRef.current.push({ line, level, rank });
  }, []);

  // Create the interpreter, subscribe to its FrameModel, and attach the chart.
  useEffect(() => {
    const interpreter = createLabsInterpreter(appendLog);
    interpreterRef.current = interpreter;
    // A fresh interpreter has no load in flight; a stale flag from a torn-down
    // mount's fetch must not wedge history paging off.
    chartLoadingRef.current = false;
    historyExhaustedKeyRef.current = null;
    const frameModel = interpreter.getFrameModel();

    const chartPanel = chartContainerRef.current
      ? new ChartPanel(chartContainerRef.current)
      : null;
    chartPanelRef.current = chartPanel;
    chartPanel?.subscribeToModel(frameModel);

    // Subscribe to execution-end for status updates and backtest report, and to
    // data changes for the chart's loaded-bar count.
    const unsubscribeModel = frameModel.subscribe((event, model) => {
      if (event === 'candles' || event === 'clear') {
        setChartBarCount(model.input.series?.candles?.length ?? 0);
      }
      if (event === 'execution-end') {
        // Generate backtest report for strategy scripts
        if (model.state.scriptMetadata?.mode === 'strategy' && model.outputs.trading) {
          if (!suppressSummaryRef.current) {
            const reportLines = generateReportLines(model);
            for (const line of reportLines) {
              appendLog(line, 'info');
            }
          }

          // Populate backtest summary popup from the shared report model.
          // Always rebuilt so a reopened summary reflects the latest run; the
          // auto-open is suppressed during history-page re-executions.
          const trading = model.outputs.trading;
          const candles = model.input.series?.candles ?? [];
          const inputs = Object.fromEntries(
            (model.outputs.inputs ?? [])
              .filter(inp => inp.defval != null)
              .map(inp => [inp.title ?? inp.id, inp.defval as number | boolean | string])
          );
          if (!suppressSummaryRef.current) setBacktestSummaryOpen(true);
          setBacktestSummary(buildLabsReport(trading, candles, {
            symbol: model.input.series?.instrument.symbol ?? '',
            timeframe: model.input.series?.timeframe ?? '',
            inputs,
          }));
        }

        // Update status badge with execution summary
        const errorCount = model.state.errorCount;
        if (errorCount === 0) {
          const { framesExecuted, totalFrames, executionTimeMs } = model.state;
          const ms = executionTimeMs < 10 ? executionTimeMs.toFixed(1) : Math.round(executionTimeMs);
          setStatus(`Done ${framesExecuted}/${totalFrames} in ${ms}ms`);
        } else {
          setStatus(`${errorCount} error(s)`);
        }
      }
    });

    return () => {
      chartPanel?.destroy();
      chartPanelRef.current = null;
      unsubscribeModel();
      interpreterRef.current = null;
    };
  }, [appendLog]);

  // ── Chart Instrument Reload ───────────────────────────────────────────────
  //
  // Loads candles for the header's selection through the injected data source
  // and replaces the chart's series. The script's candles() is overridden, so
  // the window is always the fixed view-bars count ending now. Auto-execute is
  // off for labs, so this repaints candles without executing.
  const reloadChart = useCallback(async (opts?: { selection?: Partial<ChartSelection>; bars?: number }) => {
    const interpreter = interpreterRef.current;
    if (!interpreter) return;

    if (opts?.selection) {
      const next = { ...chartSelectionRef.current, ...opts.selection };
      chartSelectionRef.current = next;
      setChartSelection(next);
      if (opts.selection.datasource !== undefined) setFileSeriesMeta(null);
    }

    const { symbol, timeframe, datasource } = chartSelectionRef.current;
    const { dataSources, viewBars } = configRef.current;
    const bars = opts?.bars ?? viewBars ?? DEFAULT_VIEW_BARS;

    const source = dataSources.find(d => d.id === datasource);
    if (!source) {
      appendLog(`✗ Chart: unknown data source "${datasource}" — chart left unchanged.`, 'error');
      return;
    }

    // File sources are driven by the picker, not by a query. Run1's empty-bars
    // fallback lands here and then reports "No candles available".
    if (source.kind === 'file') {
      appendLog(`→ Chart: ${source.label} is a file source — use "Load file…" to load candles.`, 'info');
      return;
    }

    appendLog(`→ Chart: loading ${symbol} (${timeframe}) from ${source.label} — last ${bars} bars.`, 'info');

    chartLoadingRef.current = true;
    setChartLoading(true);
    try {
      const result = await source.load({
        symbol,
        timeframe,
        bars,
        to: Math.floor(Date.now() / 1000),
      });

      // The interpreter this load was started for may have been torn down while
      // the fetch was in flight (Strict Mode remount, unmount); its replacement
      // has its own load.
      if (interpreterRef.current !== interpreter) return;

      if (result.candles.length === 0) {
        appendLog(`✗ Chart: ${source.label} returned no candles for ${symbol} (${timeframe}) — chart left unchanged.`, 'error');
        return;
      }

      await interpreter.loadCandles(result);
      historyExhaustedKeyRef.current = null;
      appendLog(`✓ Chart: ${result.candles.length} bars of ${symbol} (${timeframe}) from ${source.label}.`, 'info');
    } catch (err) {
      appendLog(`✗ Chart reload failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      if (interpreterRef.current === interpreter) {
        chartLoadingRef.current = false;
        setChartLoading(false);
      }
    }
  }, [appendLog]);

  // Load a user-picked file through the active 'file' source. The series' own
  // metadata becomes the toolbar selection so the header never lies about what
  // is charted; Run1 then executes on exactly these bars. Several files at once
  // go through the source's loadFiles, which parses and merges them host-side.
  const loadFileToChart = useCallback(async (fileOrFiles: File | File[]) => {
    const interpreter = interpreterRef.current;
    if (!interpreter) return;
    const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
    if (files.length === 0) return;

    const { datasource } = chartSelectionRef.current;
    const source = configRef.current.dataSources.find(d => d.id === datasource);
    if (!source || source.kind !== 'file' || !source.loadFile) {
      appendLog(`✗ File load: "${datasource}" is not a file source.`, 'error');
      return;
    }

    const label = files.length === 1 ? files[0].name : `${files.length} files`;
    appendLog(`→ Chart: loading ${label} via ${source.label}.`, 'info');
    chartLoadingRef.current = true;
    setChartLoading(true);
    try {
      let result;
      if (files.length > 1) {
        if (!source.loadFiles) {
          appendLog(`✗ File load: ${source.label} does not support loading multiple files at once.`, 'error');
          return;
        }
        result = await source.loadFiles(files);
      } else {
        result = await source.loadFile(files[0]);
      }

      // The interpreter may have been torn down while parsing (Strict Mode
      // remount, unmount); its replacement has its own load.
      if (interpreterRef.current !== interpreter) return;

      if (result.candles.length === 0) {
        appendLog(`✗ Chart: ${label} contained no candles — chart left unchanged.`, 'error');
        return;
      }

      await interpreter.loadCandles(result);
      historyExhaustedKeyRef.current = null;
      const next: ChartSelection = {
        symbol: result.instrument.symbol,
        timeframe: result.timeframe,
        datasource: source.id,
      };
      chartSelectionRef.current = next;
      setChartSelection(next);
      setFileSeriesMeta({ symbol: next.symbol, timeframe: next.timeframe });
      appendLog(`✓ Chart: ${result.candles.length} bars of ${next.symbol} (${next.timeframe}) from ${label}.`, 'info');
    } catch (err) {
      appendLog(`✗ File load failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      if (interpreterRef.current === interpreter) {
        chartLoadingRef.current = false;
        setChartLoading(false);
      }
    }
  }, [appendLog]);

  // Apply one selector change, then repaint the chart with the new selection.
  const applyChartSelection = useCallback(async (patch: Partial<ChartSelection>) => {
    const next = { ...chartSelectionRef.current, ...patch };
    chartSelectionRef.current = next;
    setChartSelection(next);
    if (patch.datasource !== undefined) setFileSeriesMeta(null);
    historyExhaustedKeyRef.current = null;
    await reloadChart();
  }, [reloadChart]);

  const setChartSymbol = useCallback(
    (symbol: string) => applyChartSelection({ symbol }),
    [applyChartSelection],
  );
  const setChartTimeframe = useCallback(
    (timeframe: string) => applyChartSelection({ timeframe }),
    [applyChartSelection],
  );
  const setChartDatasource = useCallback(
    (datasource: string) => applyChartSelection({ datasource }),
    [applyChartSelection],
  );

  // ── Execution Under the Labs Rules ────────────────────────────────────────

  // The sanitized AST from the last parse. The inputs panel re-executes this one,
  // so a parameter change cannot slip back to the script's own declarations.
  const labsAstRef = useRef<ReturnType<typeof parse>['ast']>(null);

  /**
   * Parse, sanitize and execute a script the labs way: mode forced by
   * resolveLabsMode, broker()/data()/candles() stripped, and the bars taken from
   * whatever the chart has loaded. Both entry points (Run1 and the inputs panel)
   * come through here.
   */
  const executeLabsAst = useCallback(async (code: string): Promise<boolean> => {
    const interpreter = interpreterRef.current;
    if (!interpreter) return false;

    let ast: NonNullable<ReturnType<typeof parse>['ast']> | null = null;
    try {
      const parsed = parse(code);
      if (parsed.errors.length > 0 || !parsed.ast) {
        appendLog('✗ Script has parse errors. Fix them and try again.', 'error');
        for (const err of parsed.errors) {
          appendLog(`  ${err}`, 'error');
        }
        setStatus('parse error');
        return false;
      }
      ast = parsed.ast;
    } catch (err) {
      appendLog(`✗ Parse error: ${err instanceof Error ? err.message : String(err)}`, 'error');
      setStatus('parse error');
      return false;
    }
    if (!ast) return false;

    // mode() is overridden by labs; forwardtest and live are downgraded to backtest.
    const declaredMode = ast.modeDecl ? extractModeConfig(ast.modeDecl).mode : undefined;
    const labsMode = resolveLabsMode(declaredMode);
    if (declaredMode) {
      if (declaredMode.toLowerCase() !== labsMode) {
        appendLog(`↷ mode() "${declaredMode}" overridden by labs — running as ${labsMode}.`, 'warn');
      } else {
        appendLog(`↷ mode() "${declaredMode}" — labs runs ${labsMode} on the toolbar's candles.`, 'info');
      }
    }
    interpreter.setModeOverride(labsMode);

    // Say which script declarations the toolbar replaces, so the console states
    // which configuration actually took effect.
    if (ast.candlesDecls?.length) {
      appendLog('↷ candles() overridden by the toolbar — runs use the chart’s symbol / timeframe / source selection.', 'info');
    }
    if (ast.brokerDecls?.length) {
      appendLog('↷ broker() overridden by labs — the simulator’s own defaults apply; the effective capital, fees and spread are shown in the Backtest Summary.', 'info');
    }
    if (ast.dataLoadCalls?.length) {
      appendLog(`↷ data() not loaded — labs fetches no secondary feeds; references to them read as null.`, 'warn');
    }
    if (ast.ticksDecls?.length) {
      appendLog('↷ ticks() not streamed — labs runs on historical candles only.', 'info');
    }

    // The bars are the chart's. If Run1 was pressed before the chart's own load
    // landed, load the current selection first rather than executing on nothing.
    let bars = interpreter.getFrameModel().input.series?.candles ?? [];
    if (bars.length === 0) {
      appendLog('→ No candles loaded — loading the current chart selection first.', 'info');
      await reloadChart();
      bars = interpreter.getFrameModel().input.series?.candles ?? [];
    }
    if (bars.length === 0) {
      appendLog('✗ No candles available for this selection — nothing to execute.', 'error');
      setStatus('error');
      return false;
    }

    const labsAst = sanitizeAstForLabs(ast);
    labsAstRef.current = labsAst;

    // updateCode primes the interpreter's cached code and clears its setup flag so
    // this is a cold cycle. It does not execute (auto-execute is off), and the run
    // below uses the sanitized AST rather than the cached one.
    interpreter.updateCode(code);

    try {
      await interpreter.executeWithDataFrame(labsAst, new DataFrame(bars), bars, 0);
    } catch (err) {
      appendLog(`✗ Execution failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      setStatus('error');
      return false;
    }

    setInputDefinitions(interpreter.getInputRegistry().getDefinitions());
    return true;
  }, [appendLog, reloadChart]);

  // Run once: execute the script over the bars the chart has loaded.
  const run1 = useCallback(async (code: string) => {
    const interpreter = interpreterRef.current;
    if (!interpreter) return;

    setStatus('running...');

    // reset() clears the FrameModel, which in labs is where the chart's data
    // lives — so keep the series and put it straight back rather than re-fetch.
    const series = interpreter.getFrameModel().input.series;

    interpreter.reset();
    consoleLinesRef.current = [];
    setBacktestSummary(null);
    setBacktestSummaryOpen(false);

    if (series && series.candles.length > 0) {
      await interpreter.loadCandles(series);
    }

    await executeLabsAst(code);
  }, [executeLabsAst]);

  // Re-execute the cached sanitized AST over the chart's current bars with a
  // light reset (candles preserved). Shared by the inputs panel and lazy
  // history prepends — never the script's own declarations, so every re-run
  // stays inside the labs rules.
  const reexecuteCachedAst = useCallback(async (): Promise<void> => {
    const interpreter = interpreterRef.current;
    const labsAst = labsAstRef.current;
    if (!interpreter || !labsAst) return;

    const bars = interpreter.getFrameModel().input.series?.candles ?? [];
    if (bars.length === 0) {
      appendLog('✗ No candles loaded — nothing to re-run.', 'error');
      setStatus('error');
      return;
    }

    interpreter.resetForReExecution();

    try {
      await interpreter.executeWithDataFrame(labsAst, new DataFrame(bars), bars, 0);
    } catch (err) {
      appendLog(`✗ Execution failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      setStatus('error');
      return;
    }

    // Re-collect input definitions
    setInputDefinitions(interpreter.getInputRegistry().getDefinitions());
  }, [appendLog]);

  // Apply input overrides and re-execute the last script using a light reset.
  // Preserves the chart's candle data and re-runs the sanitized AST from the last
  // Run1 — never the script's own declarations, so a parameter sweep stays inside
  // the labs rules.
  const applyInputOverrides = useCallback(async (overrides: InputOverrides) => {
    const interpreter = interpreterRef.current;
    const labsAst = labsAstRef.current;
    if (!interpreter || !labsAst) return;

    const bars = interpreter.getFrameModel().input.series?.candles ?? [];
    if (bars.length === 0) {
      appendLog('✗ No candles loaded — nothing to re-run.', 'error');
      setStatus('error');
      return;
    }

    setStatus('running...');
    consoleLinesRef.current = [];
    // Dismiss stale summary so the old popup doesn't linger while re-executing
    setBacktestSummary(null);
    setBacktestSummaryOpen(false);

    // Apply overrides to the interpreter's input registry
    const registry = interpreter.getInputRegistry();
    for (const [id, val] of Object.entries(overrides)) {
      registry.setOverride(id, primitiveToQS(val));
    }

    await reexecuteCachedAst();
  }, [appendLog, reexecuteCachedAst]);

  // ── Lazy History Loading ──────────────────────────────────────────────────
  //
  // The chart calls this when the user drag-pans left past the loaded window.
  // Per the settled design (.qoder/plan-dynamic-history-loading.md) the callback
  // returns null and the chart rebuilds through its FrameModel subscription:
  // fetch one older page through the injected source, prepend it into the
  // interpreter's series, and re-execute the cached AST so indicators and
  // trades recompute over the extended window. chart.prependBars is NOT used —
  // it would NaN-pad indicators instead of recomputing them.
  const loadHistoryPage = useCallback(async (beforeTs: number, count: number): Promise<Candle[] | null> => {
    const interpreter = interpreterRef.current;
    if (!interpreter || chartLoadingRef.current) return null;

    const { symbol, timeframe, datasource } = chartSelectionRef.current;
    const selectionKey = `${symbol}|${timeframe}|${datasource}`;
    if (historyExhaustedKeyRef.current === selectionKey) return null;

    const source = configRef.current.dataSources.find(d => d.id === datasource);
    if (!source || source.kind !== 'query') return null;

    const bars = Math.max(100, Math.min(5000, Math.ceil(count)));
    try {
      const result = await source.load({ symbol, timeframe, bars, to: beforeTs - 1 });

      // Bail if the interpreter was replaced or the selection moved on while
      // the fetch was in flight — the page belongs to a series no longer shown.
      if (interpreterRef.current !== interpreter) return null;
      const cur = chartSelectionRef.current;
      if (cur.symbol !== symbol || cur.timeframe !== timeframe || cur.datasource !== datasource) return null;
      if (chartLoadingRef.current) return null;

      // Mandatory: frame-model prepend concatenates without filtering, and the
      // source's page can overlap the loaded window at its newest edge.
      const older = result.candles.filter(c => c.time < beforeTs);
      if (older.length === 0) {
        historyExhaustedKeyRef.current = selectionKey;
        appendLog(`→ History: start of available data for ${symbol} (${timeframe}) on ${source.label}.`, 'info');
        return null;
      }

      await interpreter.prependCandles(older);
      appendLog(`← History: +${older.length} earlier bars of ${symbol} (${timeframe}).`, 'info');

      if (labsAstRef.current) {
        suppressSummaryRef.current = true;
        try {
          await reexecuteCachedAst();
        } finally {
          suppressSummaryRef.current = false;
        }
      }
    } catch (err) {
      appendLog(`✗ History load failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
    // Null by design: the chart rebuilds from the FrameModel 'prepend' event.
    return null;
  }, [appendLog, reexecuteCachedAst]);

  // Wire the chart's pan-left history seam to the loader. The setter takes a
  // non-nullable function, so teardown installs a no-op rather than null.
  useEffect(() => {
    chartPanelRef.current?.setFetchHistoryCallback(loadHistoryPage);
    return () => {
      chartPanelRef.current?.setFetchHistoryCallback(async () => null);
    };
  }, [loadHistoryPage]);

  // Prime input overrides into the registry without executing — used by
  // session restore before the first Run1. Overrides survive interpreter resets.
  const primeInputOverrides = useCallback((overrides: InputOverrides) => {
    const registry = interpreterRef.current?.getInputRegistry();
    if (!registry) return;
    for (const [id, val] of Object.entries(overrides)) {
      registry.setOverride(id, primitiveToQS(val));
    }
  }, []);

  // Get JSONL journal from interpreter
  const getJournal = useCallback((): JournalOutput | null => {
    return interpreterRef.current?.getRunJournal() ?? null;
  }, []);

  // Clear console
  const clearConsole = useCallback(() => {
    consoleLinesRef.current = [];
    setStatus('idle');
  }, []);

  // Hide the popup; keep the cached summary so it can be reopened.
  const dismissBacktestSummary = useCallback(() => {
    setBacktestSummaryOpen(false);
  }, []);

  const showBacktestSummary = useCallback(() => {
    setBacktestSummaryOpen(true);
  }, []);

  return {
    chartContainerRef,
    consoleLinesRef,
    run1,
    clearConsole,
    status,
    getJournal,
    inputDefinitions,
    applyInputOverrides,
    backtestSummary,
    backtestSummaryOpen,
    dismissBacktestSummary,
    showBacktestSummary,
    chartSelection,
    fileSeriesMeta,
    loadFileToChart,
    chartLoading,
    chartBarCount,
    setChartSymbol,
    setChartTimeframe,
    setChartDatasource,
    reloadChart,
    primeInputOverrides,
  };
}