"use client";

/**
 * Playground engine for the labs workbench.
 *
 * Labs is scoped to indicators and backtests over historical/static candles.
 * The script's candles() owns the instrument; the toolbar owns the window:
 *
 *   mode()    — overridden. forwardtest and live are downgraded to backtest;
 *               indicator (or no mode() at all) stays indicator.
 *   candles() — symbol / resolution honored (first declaration wins, as in the
 *               CLI). The chart follows them; the toolbar's window control
 *               (date range / bar presets) and panning set the window. bars /
 *               from / to / adapter are ignored with a console note. A
 *               declaration the loaded candles do not match is a loud error,
 *               never a silent fallback.
 *   broker()  — seeds the Sim Broker form on first load; the form's settings
 *               take precedence and apply to every execution. Labs always
 *               runs on the simulated broker, never live.
 *   data()    — not loaded. No secondary feeds are fetched or registered.
 *
 * Execution runs in a Web Worker (execution.worker.ts over execution-core.ts).
 * This hook is the main-thread orchestrator: it owns the authoritative candle
 * series and input overrides, hosts data loading through the injected
 * LabsDataSource (so the shared engine never imports a broker adapter), and
 * feeds a FrameModelMirror that ChartPanel subscribes to. Cancel is a hard
 * worker terminate + lazy respawn; the worker is re-seeded from the refs here.
 */
import { useRef, useState, useCallback, useEffect } from 'react';
import type { LabsReportModel, StrategyConfig } from '@quantscript/sim-broker';
import { ChartPanel } from './chart-panel';
import { parseTimeframeToSeconds } from '@quantscript/lang';
import type { JournalOutput, InputDefinition, Candle, CandleSeries } from '@quantscript/lang';
import { pickQuerySource, type LabsDataSource } from './data-source';
import {
  applyWindowToSeries, buildCandleQuery, planRangeLoad, windowWarning,
  utcSecToDateString, COVERAGE_GAP_SECS, resolveFileLoadWindow,
} from './chart-window';
import type { WindowSelection } from './chart-window';
import { createExecutionWorker, ExecutionWorkerClient } from './worker-client';
import { FrameModelMirror } from './frame-model-mirror';
import { extractDeclaredCandles } from './declared-candles';
import { measureClosedLegs } from './trade-excursions';
import type { InputOverrides, LabsWorkerEvent, BrokerAxesPayload, RunReason } from './execution-protocol';
import { useRunHistory } from './use-run-history';
import type { RunCapture } from './run-history-policy';
import type { RunArtifacts, RunRecord } from './run-record';
import type { BrokerConfigFormState } from './broker-config';

// InputOverrides now lives in the wire protocol; re-exported so the public
// surface (index.ts) and existing consumers keep importing it from here.
export type { InputOverrides } from './execution-protocol';

// Bar-count choices live with the window policy (chart-window.ts); re-exported
// so the public surface is unchanged.
export { VIEW_BARS_OPTIONS } from './chart-window';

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

// ── Chart Instrument Selection ─────────────────────────────────────────────────

/** Default symbols offered by the chart's symbol selector, in display order. */
export const DEFAULT_CHART_SYMBOLS = ['XAUUSD', 'BTCUSD', 'EURUSD'] as const;

/** Default timeframes offered by the chart's timeframe selector, in display order. */
export const DEFAULT_CHART_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h', '1d'] as const;

/** Bars to draw when the script's candles() declares no data window. */
export const DEFAULT_VIEW_BARS = 500;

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
  /** Bars-mode default window when `window` is absent (the Window dropdown's
   *  bar preset). */
  viewBars?: number;
  /** The toolbar's window selection (bar presets, "Entire file", date range). */
  window?: WindowSelection;
  /** Called when a newly loaded series has no candles in the active window,
   *  so the host resets the toolbar to the window actually shown. */
  onWindowReset?: (window: WindowSelection) => void;
  /** Current editor source. Only used to re-run a loaded script after the
   *  candles change, so new data never sits under an idle script. */
  code?: string;
  /** Opt-in persistence scope for run history (e.g. "platform-labs"). Absent ⇒
   *  session-only memory history. Mirrors the session persistKey convention. */
  persistKey?: string;
  /** Toolbar window preset id, captured into the run manifest's requestedWindow. */
  windowPreset?: string;
  /** Host-owned run metadata captured into the manifest at execution-end. */
  runMeta?: { title?: string; scriptId?: string; brokerForm?: BrokerConfigFormState };
}

// ── Hook Return Type ──────────────────────────────────────────────────

export interface UsePlaygroundReturn {
  /** Put this ref on the chart's container div; the ChartPanel is created on mount. */
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  consoleLinesRef: React.MutableRefObject<ConsoleEntry[]>;
  /** Execute over the chart's candles. `opts` seeds the candle reload run1
   *  performs when the chart is empty or holds a different instrument.
   *  `window` wins over the legacy `bars` opt. */
  run1: (code: string, opts?: { selection?: Partial<ChartSelection>; bars?: number; window?: WindowSelection }) => Promise<void>;
  clearConsole: () => void;
  /** Drop the last run's status, console, report, inputs and chart outputs and
   *  restart the worker — used when the script is replaced by an empty file. */
  resetRunState: () => void;
  status: string;
  /** Get the JSONL run journal from the worker (null if no journal available). */
  getJournal: () => Promise<JournalOutput | null>;
  /** Input definitions collected after the latest execution. */
  inputDefinitions: InputDefinition[];
  /** Apply input overrides and re-execute the last script. */
  applyInputOverrides: (overrides: InputOverrides) => void;
  /** Store the Sim Broker form override; applies on the next execution of any kind. */
  setBrokerConfig: (cfg: Partial<StrategyConfig> | null) => void;
  /** Increments on every completed execution; the workbench clears its
   *  pending "run again to apply" banner when it changes. */
  executionEndSignal: number;
  /** Effective strategy axes from the latest engine run (null before a run or for indicators). */
  brokerAxes: BrokerAxesPayload | null;
  /** Backtest report from the latest strategy run, shown in the report pane (null before the first strategy run / for indicator runs). */
  backtestSummary: LabsReportModel | null;
  runHistory: RunRecord[];
  /** True once persisted history has loaded (immediate for session-only memory). */
  historyHydrated: boolean;
  /** True when storage was unavailable/full and history fell back to session-only. */
  historyDegraded: boolean;
  deleteRun: (id: string) => Promise<void>;
  clearRunHistory: () => Promise<void>;
  /** Persist the latest completed run into history (explicit Save Run). */
  saveRun: () => void;
  /** 'none' when nothing is savable, 'ready' before saving, 'saved' after. */
  completedWindow: RunCapture['requestedWindow'] | undefined;
  runSaveState: 'none' | 'ready' | 'saved';
  /** Lazily read a historical run's equity curve / trades / console tail. */
  loadRunArtifacts: (runId: string) => Promise<RunArtifacts | null>;
  renameRun: (id: string, name?: string) => void;
  setRunNote: (id: string, note?: string) => void;
  locateTradeCandle: (targets: { time: number; label: string }[], symbol: string) => boolean;
  /** The chart's instrument selection. Also the source of truth for a run's data fetch. */
  chartSelection: ChartSelection;
  /** Metadata of the last loaded file series (file sources only; null otherwise). */
  fileSeriesMeta: { symbol: string; timeframe: string } | null;
  /** Load a user-picked file (or several, merged by the source) into the chart. */
  loadFileToChart: (file: File | File[]) => Promise<void>;
  /** Re-slice the loaded file series to a new window (no-op before a file load). */
  reapplyFileWindow: (window: WindowSelection) => void;
  /** True while the chart's candle reload is in flight. */
  chartLoading: boolean;
  /** Number of candle bars currently loaded into the chart. */
  chartBarCount: number;
  /** First/last candle time (Unix s) of the loaded window; null before a load. */
  loadedWindow: { from: number; to: number } | null;
  /** Change the chart symbol and reload the chart. */
  setChartSymbol: (symbol: string) => Promise<void>;
  /** Change the chart timeframe and reload the chart. */
  setChartTimeframe: (timeframe: string) => Promise<void>;
  /** Change the candle datasource and reload the chart. */
  setChartDatasource: (datasource: string) => Promise<void>;
  /** Refetch candles for the current selection, optionally overriding it and the window.
   *  `window` wins over the legacy `bars` opt. `suppressAutoRun` skips the
   *  re-run of a loaded script after the load — used by the mount sequence and
   *  by reloads a code edit triggers. */
  reloadChart: (opts?: { selection?: Partial<ChartSelection>; bars?: number; window?: WindowSelection; suppressAutoRun?: boolean }) => Promise<void>;
  /** Prime input overrides into the registry without executing (session restore). */
  primeInputOverrides: (overrides: InputOverrides) => void;
  /** True while a worker execution is in flight (Run1 / inputs / history re-run). */
  running: boolean;
  /** Hard-cancel the running execution: terminate the worker and reset the chart to raw candles. */
  cancelRun: () => void;
  /** True when the latest execution produced a journal worth opening. */
  journalReady: boolean;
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
  const windowWarningRef = useRef<ConsoleEntry | null>(null);
  const [status, setStatus] = useState('idle');
  const [inputDefinitions, setInputDefinitions] = useState<InputDefinition[]>([]);
  // Backtest report shown in the persistent report pane; null until a strategy
  // run completes (indicator runs produce no report).
  const [backtestSummary, setBacktestSummary] = useState<LabsReportModel | null>(null);
  const history = useRunHistory({ persistKey: config.persistKey });
  // Chart instrument selection. The ref is what run1 reads, so a fetch
  // always uses the selection shown in the chart header even if it changed
  // between render and the await inside a run.
  const [chartSelection, setChartSelection] = useState<ChartSelection>(initialSelection);
  const chartSelectionRef = useRef<ChartSelection>(initialSelection);
  const [chartLoading, setChartLoading] = useState(false);
  // Bars currently loaded into the chart, mirrored from the FrameModel so the
  // header label reflects every series replacement (selector change, reload, reset).
  const [chartBarCount, setChartBarCount] = useState(0);
  // First/last candle time of the loaded window (Unix s) — drives the toolbar's
  // From/To date display for bar / "Entire file" windows.
  const [loadedWindow, setLoadedWindow] = useState<{ from: number; to: number } | null>(null);
  // Metadata of the last loaded file series. File sources have no meaningful
  // toolbar selection until a file is picked, so the header reads this instead
  // of chartSelection (which would show stale query values).
  const [fileSeriesMeta, setFileSeriesMeta] = useState<{ symbol: string; timeframe: string } | null>(null);
  // Execution lifecycle surfaced to the toolbar (Run↔Cancel) and console.
  const [running, setRunning] = useState(false);
  const [journalReady, setJournalReady] = useState(false);
  // Completion counter + last effective axes, so the form can clear pending edits.
  const [executionEndSignal, setExecutionEndSignal] = useState(0);
  const [brokerAxes, setBrokerAxes] = useState<BrokerAxesPayload | null>(null);

  // The chart's container div. The ChartPanel is built in the mount effect below,
  // alongside the mirror, so the two can never describe different FrameModels.
  const chartContainerRef = useRef<HTMLDivElement | null>(null);

  // The live worker client. Async callbacks guard on its identity so a torn-down
  // mount's fetch/run stops touching the UI (StrictMode remount, cancel, error).
  const clientRef = useRef<ExecutionWorkerClient | null>(null);
  // Main-side model the ChartPanel subscribes to; fed by worker messages.
  const mirrorRef = useRef<FrameModelMirror | null>(null);
  // Authoritative candle series + overrides. The worker is re-seeded from these
  // on (re)spawn, so they — not the worker — are the source of truth.
  const candlesRef = useRef<CandleSeries | null>(null);
  // Full parsed file series (before any window slice), so a window change can
  // re-slice without re-picking the file. Query sources leave this null.
  const fileFullSeriesRef = useRef<CandleSeries | null>(null);
  const overridesRef = useRef<InputOverrides>({});
  // Sim Broker form override; re-seeded into the worker on (re)spawn.
  const brokerConfigRef = useRef<Partial<StrategyConfig> | null>(null);
  // Code snapshot of the last Run1 — handleWorkerEvent has no code argument, and
  // a pan re-execution replays this cached AST.
  const runCodeRef = useRef<string | null>(null);
  // The run handed to the worker (null for pan re-executions / before any run).
  // The generation counter lets a late pan completion detect a newer pending run.
  const pendingRunRef = useRef<{ code: string; startedAt: string; generation: number } | null>(null);
  const runGenerationRef = useRef(0);
  const hasCachedAstRef = useRef(false);
  const runningRef = useRef(false);
  // Snapshot of the last completed run, held in memory until the user clicks
  // Save Run. Captured at completion so later edits cannot change what is saved.
  const runCaptureRef = useRef<RunCapture | null>(null);
  const runSavedRef = useRef(false);
  const [runSaveState, setRunSaveState] = useState<'none' | 'ready' | 'saved'>('none');

  // True while run1's own candle reload is in flight: the post-load auto re-run
  // must not fire on top of the run that started the load.
  const selfLoadRef = useRef(false);
  // Set once run1 exists: called after a candle load run1 did not initiate.
  const autoRunRef = useRef<() => void>(() => {});
  // A load that lands while a run is in flight cannot re-run immediately; the
  // flag makes the re-run happen when that run ends, so new candles never sit
  // under outputs computed for the window they replaced.
  const autoRunPendingRef = useRef(false);
  // True once the in-flight run has been handed to the worker. A load landing
  // before that point is already covered by the run, which waits for it.
  const runPostedRef = useRef(false);
  // Monotonic load id: a load superseded by a newer one must not touch the
  // chart or the worker, or the older window would win the race.
  const loadSeqRef = useRef(0);
  // The newest load, so a run can wait for candles that are still in flight.
  const loadPromiseRef = useRef<Promise<void> | null>(null);

  // The ChartPanel built in the mount effect. The history-loading wiring effect
  // reaches it through this ref; it is nulled in the mount effect's cleanup.
  const chartPanelRef = useRef<ChartPanel | null>(null);

  // Ref mirror of chartLoading so async callbacks (history paging) can bail
  // while a series replacement is in flight without stale state reads.
  const chartLoadingRef = useRef(false);

  // Selection key (`symbol|timeframe|datasource`) whose history fetch returned
  // nothing — the start of available data. Stops repeated fetch attempts (and
  // console messages) while the user keeps panning at the data start.
  const historyExhaustedKeyRef = useRef<string | null>(null);

  // Append a line to console
  const appendLog = useCallback((line: string, level: string) => {
    const rank = LEVEL_RANK[level] ?? 1;
    consoleLinesRef.current.push({ line, level, rank });
  }, []);

  const appendWindowWarning = useCallback((line: string) => {
    const entry = { line, level: 'warn', rank: LEVEL_RANK.warn };
    windowWarningRef.current = entry;
    consoleLinesRef.current.push(entry);
  }, []);

  // A candle load that landed while a run was in flight re-runs now.
  const flushPendingAutoRun = useCallback(() => {
    if (!autoRunPendingRef.current) return;
    autoRunPendingRef.current = false;
    autoRunRef.current();
  }, []);

  const clearRunCapture = useCallback(() => {
    runCaptureRef.current = null;
    runSavedRef.current = false;
    setRunSaveState('none');
  }, []);

  const captureRun = useCallback((capture: RunCapture) => {
    runCaptureRef.current = capture;
    runSavedRef.current = false;
    setRunSaveState('ready');
  }, []);

  const makeCapture = useCallback((opts: {
    reason: RunReason;
    status: 'ok' | 'error' | 'failed';
    report: LabsReportModel | null;
    errorCount: number;
    executionTimeMs: number;
    failureReason?: string;
  }): RunCapture => {
    const now = new Date().toISOString();
    const posted = pendingRunRef.current;
    const meta = configRef.current.runMeta;
    return {
      reason: opts.reason,
      code: posted?.code ?? runCodeRef.current ?? '',
      startedAt: posted?.startedAt ?? now,
      finishedAt: now,
      selection: { ...chartSelectionRef.current },
      requestedWindow: {
        preset: configRef.current.windowPreset ?? 'custom',
        selection: configRef.current.window ?? { kind: 'bars', bars: configRef.current.viewBars ?? DEFAULT_VIEW_BARS },
      },
      inputs: { ...overridesRef.current },
      series: candlesRef.current,
      meta: meta ? { ...meta } : undefined,
      report: opts.report,
      status: opts.status,
      errorCount: opts.errorCount,
      executionTimeMs: opts.executionTimeMs,
      failureReason: opts.failureReason,
      consoleLines: consoleLinesRef.current.map(({ line, level }) => ({ line, level })),
    };
  }, []);

  const saveRun = useCallback(() => {
    const capture = runCaptureRef.current;
    if (!capture || runSavedRef.current) return;
    runSavedRef.current = true;
    history.saveRun(capture);
    setRunSaveState('saved');
  }, [history.saveRun]);

  // ── Worker Message Handling ───────────────────────────────────────────────
  const handleWorkerEvent = useCallback((ev: LabsWorkerEvent) => {
    const mirror = mirrorRef.current;
    switch (ev.type) {
      case 'console':
        for (const { line, level } of ev.lines) appendLog(line, level);
        break;
      case 'execution-start':
        mirror?.applyExecutionStart(ev.metadata);
        break;
      case 'frame-batch':
        mirror?.applyFrameBatch(ev.frames);
        break;
      case 'execution-end': {
        mirror?.applyExecutionEnd(ev);
        setInputDefinitions(ev.inputDefinitions);
        setBrokerAxes(ev.brokerAxes ?? null);
        setExecutionEndSignal(n => n + 1);
        hasCachedAstRef.current = ev.hasCachedAst;
        setJournalReady(ev.journalEventCount > 0);
        // Refresh the report pane on every completed strategy run, including
        // history-page re-executions, so it tracks the loaded window.
        const series = candlesRef.current?.candles;
        const curve = ev.report?.equityCurve;
        let report = ev.report;
        const firstClose = series?.[0]?.close;
        if (report && curve?.length && firstClose && firstClose > 0 && series?.length === curve.length
          && series.every((bar, index) => bar.time === curve[index].time && Number.isFinite(bar.close) && bar.close > 0)) {
          const capital = report.initialCapital;
          report = { ...report, equityCurve: curve.map((point, index) => ({
            ...point, benchmarkEquity: capital * series[index].close / firstClose,
          })) };
        }
        if (report) report = measureClosedLegs(report, series ?? []);
        if (report && ev.errorCount === 0) {
          setBacktestSummary(report);
        }
        if (ev.report || ev.errorCount > 0) {
          captureRun(makeCapture({
            reason: ev.reason,
            status: ev.errorCount > 0 ? 'error' : 'ok',
            report,
            errorCount: ev.errorCount,
            executionTimeMs: ev.executionTimeMs,
          }));
        } else {
          clearRunCapture(); // indicator run — nothing to save
        }
        pendingRunRef.current = null;
        if (ev.errorCount === 0) {
          const ms = ev.executionTimeMs < 10 ? ev.executionTimeMs.toFixed(1) : Math.round(ev.executionTimeMs);
          setStatus(`Done ${ev.framesExecuted}/${ev.totalFrames} in ${ms}ms`);
        } else {
          setStatus(`${ev.errorCount} error(s)`);
        }
        runningRef.current = false;
        setRunning(false);
        flushPendingAutoRun();
        break;
      }
      case 'run-failed':
        hasCachedAstRef.current = ev.hasCachedAst;
        setStatus(ev.status);
        captureRun(makeCapture({
          reason: ev.reason,
          status: 'failed',
          report: null,
          errorCount: 0,
          executionTimeMs: 0,
          failureReason: ev.status,
        }));
        pendingRunRef.current = null;
        runningRef.current = false;
        setRunning(false);
        flushPendingAutoRun();
        break;
    }
  }, [appendLog, flushPendingAutoRun, captureRun, clearRunCapture, makeCapture]);

  // Reuse the live client or create one and re-seed it from the authoritative
  // refs (covers first mount, post-cancel respawn, and session priming).
  const ensureWorker = useCallback((): ExecutionWorkerClient => {
    if (clientRef.current) return clientRef.current;
    const client = new ExecutionWorkerClient(createExecutionWorker(), {
      onEvent: (ev) => {
        if (clientRef.current !== client) return;
        handleWorkerEvent(ev);
      },
      onError: (message) => {
        if (clientRef.current !== client) return;
        appendLog(`✗ Worker error: ${message}`, 'error');
        setStatus('error');
        runningRef.current = false;
        setRunning(false);
        client.terminate();
        clientRef.current = null;
      },
    });
    clientRef.current = client;
    client.post({ type: 'init', series: candlesRef.current, overrides: overridesRef.current, brokerConfig: brokerConfigRef.current });
    return client;
  }, [appendLog, handleWorkerEvent]);

  // Replace the chart's series everywhere it lives (ref, mirror, worker) and
  // republish the loaded window. Callers pass their mirror/sequence guards first.
  const publishSeries = useCallback((series: CandleSeries) => {
    candlesRef.current = series;
    mirrorRef.current?.setCandles(series);
    ensureWorker().post({ type: 'setCandles', series });
    const cs = series.candles;
    setLoadedWindow(cs.length > 0 ? { from: cs[0].time, to: cs[cs.length - 1].time } : null);
  }, [ensureWorker]);

  // Create the mirror, attach the chart, and spin up the execution worker.
  useEffect(() => {
    // A fresh mount has no load in flight; a stale flag from a torn-down mount's
    // fetch must not wedge history paging off.
    chartLoadingRef.current = false;
    historyExhaustedKeyRef.current = null;
    // The torn-down mount's worker is gone, so its run and its loads must not
    // reach this one.
    loadSeqRef.current++;
    loadPromiseRef.current = null;
    runningRef.current = false;
    runPostedRef.current = false;
    autoRunPendingRef.current = false;
    hasCachedAstRef.current = false;
    setRunning(false);

    const mirror = new FrameModelMirror();
    mirrorRef.current = mirror;

    const chartPanel = chartContainerRef.current
      ? new ChartPanel(chartContainerRef.current)
      : null;
    chartPanelRef.current = chartPanel;
    chartPanel?.subscribeToModel(mirror);

    // The mirror only drives the header's loaded-bar count here; ChartPanel has
    // its own subscription for rendering.
    const unsubscribeModel = mirror.subscribe((event, model) => {
      if (event === 'candles' || event === 'clear') {
        setChartBarCount(model.input.series?.candles?.length ?? 0);
      }
    });

    ensureWorker();

    return () => {
      chartPanel?.destroy();
      chartPanelRef.current = null;
      unsubscribeModel();
      clientRef.current?.terminate();
      clientRef.current = null;
      mirrorRef.current = null;
    };
  }, [appendLog, ensureWorker]);

  // ── Chart Instrument Reload ───────────────────────────────────────────────
  //
  // Loads candles for the header's selection through the injected data source
  // and replaces the chart's series. The window is the toolbar's window control
  // (date range / bar presets): bar windows load the last N bars ending now,
  // range windows load [from, to] up front (pre-clamped to the bar cap).
  // candles() symbol / timeframe is synced into the selection by the workbench.
  // Auto-execute is off for labs, so this repaints candles without executing.
  const reloadChart = useCallback(async (opts?: { selection?: Partial<ChartSelection>; bars?: number; window?: WindowSelection; suppressAutoRun?: boolean }) => {
    const seq = ++loadSeqRef.current;
    const load = async () => {
      const mirror = mirrorRef.current;
      if (!mirror) return;

      const previous = chartSelectionRef.current;
      // A load that fails leaves the chart on its old candles, so the toolbar
      // must go back with it — it may never name an instrument that is not
      // charted.
      const restoreSelection = () => {
        chartSelectionRef.current = previous;
        setChartSelection(previous);
      };

      if (opts?.selection) {
        const next = { ...chartSelectionRef.current, ...opts.selection };
        chartSelectionRef.current = next;
        setChartSelection(next);
        if (opts.selection.datasource !== undefined) setFileSeriesMeta(null);
      }

      const { symbol, timeframe, datasource } = chartSelectionRef.current;
      const { dataSources, viewBars } = configRef.current;
      const requested: WindowSelection =
        opts?.window ??
        (opts?.bars != null
          ? { kind: 'bars', bars: opts.bars }
          : configRef.current.window ?? { kind: 'bars', bars: viewBars ?? DEFAULT_VIEW_BARS });
      // 'all' (Entire file) is file-only; on a query source fall back to the
      // default bar window instead of failing the load.
      const sel: WindowSelection = requested.kind === 'all'
        ? { kind: 'bars', bars: viewBars ?? DEFAULT_VIEW_BARS }
        : requested;
      if (requested.kind === 'all') {
        appendLog('⚠ Chart: "Entire file" is only meaningful for file sources — using the default window.', 'warn');
      }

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

      // Range windows validate and parse before any fetch: a bad window never
      // reaches the data source. The workbench validates too; this is the backstop.
      let tfSecs = 0;
      if (sel.kind === 'range') {
        if (!(sel.from < sel.to)) {
          appendLog('✗ Window: "from" must be before "to" — chart left unchanged.', 'error');
          restoreSelection();
          return;
        }
        try {
          tfSecs = parseTimeframeToSeconds(timeframe);
        } catch {
          appendLog(`✗ Window: cannot read timeframe "${timeframe}" — chart left unchanged.`, 'error');
          restoreSelection();
          return;
        }
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const plan = sel.kind === 'range' ? planRangeLoad(sel.from, sel.to, tfSecs) : null;

      appendLog(sel.kind === 'range'
        ? `→ Chart: loading ${symbol} (${timeframe}) from ${source.label} — ${utcSecToDateString(sel.from)} → ${utcSecToDateString(sel.to)}.`
        : `→ Chart: loading ${symbol} (${timeframe}) from ${source.label} — last ${sel.kind === 'bars' ? sel.bars : ''} bars.`, 'info');

      chartLoadingRef.current = true;
      setChartLoading(true);
      try {
        const raw = await source.load(buildCandleQuery(sel, symbol, timeframe, nowSec, tfSecs));

        // The mirror this load was started for may have been torn down while the
        // fetch was in flight (Strict Mode remount, unmount), and a newer load
        // supersedes this one — either way its candles belong to a window that
        // is no longer wanted, so they must not reach the chart or the worker.
        if (mirrorRef.current !== mirror || seq !== loadSeqRef.current) return;

        let effectiveSel: WindowSelection = sel;
        let applied = applyWindowToSeries(raw, sel.kind === 'range' ? sel : { kind: 'all' });
        // A range beyond the available data (e.g. "This month" before the
        // current month has candles) falls back to the latest bars instead of
        // erroring out — the range is a view request, not a hard constraint.
        if (applied.series.candles.length === 0 && sel.kind === 'range') {
          const fallback: WindowSelection = { kind: 'bars', bars: configRef.current.viewBars ?? DEFAULT_VIEW_BARS };
          const retry = await source.load(buildCandleQuery(fallback, symbol, timeframe, nowSec, tfSecs));
          if (mirrorRef.current !== mirror || seq !== loadSeqRef.current) return;
          const retryApplied = applyWindowToSeries(retry, { kind: 'all' });
          if (retryApplied.series.candles.length > 0) {
            appendLog(
              `⚠ Window ${utcSecToDateString(sel.from)} → ${utcSecToDateString(sel.to)} has no candles for ${symbol} (${timeframe}) — showing the last ${fallback.bars} bars instead.`,
              'warn',
            );
            configRef.current.onWindowReset?.(fallback);
            applied = retryApplied;
            effectiveSel = fallback;
          }
        }
        if (applied.series.candles.length === 0) {
          appendLog(`✗ Chart: ${source.label} returned no candles for ${symbol} (${timeframe}) — chart left unchanged.`, 'error');
          restoreSelection();
          return;
        }

        windowWarningRef.current = null;
        if (effectiveSel.kind === 'range' && plan) {
          const actual = { from: applied.actualFrom, to: applied.actualTo };
          if (plan.clamped || applied.trimmed) {
            appendWindowWarning(windowWarning('cap', effectiveSel, actual));
          } else if (Math.max(applied.actualFrom - effectiveSel.from, effectiveSel.to - applied.actualTo) > COVERAGE_GAP_SECS) {
            appendWindowWarning(windowWarning('coverage', effectiveSel, actual));
          }
        }

        publishSeries(applied.series);
        historyExhaustedKeyRef.current = null;
        appendLog(effectiveSel.kind === 'range'
          ? `✓ Chart: ${applied.series.candles.length} bars of ${symbol} (${timeframe}) — ${utcSecToDateString(applied.actualFrom)} → ${utcSecToDateString(applied.actualTo)}.`
          : `✓ Chart: ${applied.series.candles.length} bars of ${symbol} (${timeframe}) from ${source.label}.`, 'info');
        if (!opts?.suppressAutoRun) autoRunRef.current();
      } catch (err) {
        appendLog(`✗ Chart reload failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        // Only the newest load owns the toolbar; a superseded one must not
        // undo the selection its successor already applied.
        if (mirrorRef.current === mirror && seq === loadSeqRef.current) restoreSelection();
      } finally {
        if (mirrorRef.current === mirror && seq === loadSeqRef.current) {
          chartLoadingRef.current = false;
          setChartLoading(false);
        }
      }
    };
    const pending = load();
    loadPromiseRef.current = pending;
    await pending;
  }, [appendLog, appendWindowWarning, ensureWorker, publishSeries]);

  // Cut a full parsed file series to the window, warning loudly on truncation
  // or thin coverage. Null when the slice is empty — the caller leaves the
  // chart alone. Non-range windows never slice.
  const sliceFileSeries = useCallback((full: CandleSeries, sel: WindowSelection): CandleSeries | null => {
    if (sel.kind !== 'range') {
      windowWarningRef.current = null;
      return full;
    }
    const applied = applyWindowToSeries(full, sel);
    if (applied.series.candles.length === 0) {
      appendLog(`✗ Window: no candles inside ${utcSecToDateString(sel.from)} → ${utcSecToDateString(sel.to)} — chart left unchanged.`, 'error');
      return null;
    }
    windowWarningRef.current = null;
    if (applied.trimmed) {
      appendWindowWarning(windowWarning('cap', sel, { from: applied.actualFrom, to: applied.actualTo }));
    } else if (Math.max(applied.actualFrom - sel.from, sel.to - applied.actualTo) > COVERAGE_GAP_SECS) {
      appendWindowWarning(windowWarning('coverage', sel, { from: applied.actualFrom, to: applied.actualTo }));
    }
    return applied.series;
  }, [appendLog, appendWindowWarning]);

  // Load a user-picked file through the active 'file' source. The series' own
  // metadata becomes the toolbar selection so the header never lies about what
  // is charted; Run1 then executes on exactly these bars. Several files at once
  // go through the source's loadFiles, which parses and merges them host-side.
  // The full parsed series is kept (fileFullSeriesRef) so a window change can
  // re-slice it without re-picking the file.
  const loadFileToChart = useCallback(async (fileOrFiles: File | File[]) => {
    const seq = ++loadSeqRef.current;
    const load = async () => {
      const mirror = mirrorRef.current;
      if (!mirror) return;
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

        // The mirror may have been torn down while parsing (Strict Mode remount,
        // unmount), and a newer load supersedes this one — its candles must not
        // reach the chart or the worker.
        if (mirrorRef.current !== mirror || seq !== loadSeqRef.current) return;

        if (result.candles.length === 0) {
          appendLog(`✗ Chart: ${label} contained no candles — chart left unchanged.`, 'error');
          return;
        }

        fileFullSeriesRef.current = result;
        const requestedWindow = configRef.current.window ?? { kind: 'all' };
        const resolved = resolveFileLoadWindow(result, requestedWindow);
        if (resolved.reset && requestedWindow.kind === 'range') {
          configRef.current.onWindowReset?.({ kind: 'all' });
          appendLog(
            `⚠ Window ${utcSecToDateString(requestedWindow.from)} → ${utcSecToDateString(requestedWindow.to)} has no candles in the loaded files — showing the entire file instead.`,
            'warn',
          );
        }
        const published = sliceFileSeries(result, resolved.sel);
        if (!published) return;

        publishSeries(published);
        historyExhaustedKeyRef.current = null;
        const next: ChartSelection = {
          symbol: published.instrument.symbol,
          timeframe: published.timeframe,
          datasource: source.id,
        };
        chartSelectionRef.current = next;
        setChartSelection(next);
        setFileSeriesMeta({ symbol: next.symbol, timeframe: next.timeframe });
        appendLog(`✓ Chart: ${published.candles.length} bars of ${next.symbol} (${next.timeframe}) from ${label}.`, 'info');
        autoRunRef.current();
      } catch (err) {
        appendLog(`✗ File load failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      } finally {
        if (mirrorRef.current === mirror && seq === loadSeqRef.current) {
          chartLoadingRef.current = false;
          setChartLoading(false);
        }
      }
    };
    const pending = load();
    loadPromiseRef.current = pending;
    await pending;
  }, [appendLog, ensureWorker, publishSeries, sliceFileSeries]);

  // Re-slice the already-parsed file series to a new window (the window control
  // on a file source). Publishes the slice and re-runs the loaded script, like
  // a query reload. No-op before any file load.
  const reapplyFileWindow = useCallback((sel: WindowSelection) => {
    const full = fileFullSeriesRef.current;
    if (!full || !mirrorRef.current) return;
    const published = sliceFileSeries(full, sel);
    if (!published) return;
    publishSeries(published);
    historyExhaustedKeyRef.current = null;
    autoRunRef.current();
  }, [sliceFileSeries, publishSeries]);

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

  // Run once: execute the script over the bars the chart has loaded. The worker
  // owns parsing/sanitizing/execution; this guards re-entrancy, resets the UI,
  // and loads candles first when they are empty or differ from the script's
  // candles() declaration (query sources only — file mismatches refuse in the
  // worker).
  const run1 = useCallback(async (code: string, opts?: { selection?: Partial<ChartSelection>; bars?: number; window?: WindowSelection; afterChartLoad?: boolean }) => {
    if (runningRef.current) return;
    runningRef.current = true;
    runCodeRef.current = code;
    runPostedRef.current = false;
    setRunning(true);
    setStatus('running...');
    // Keep the warning from the candles that triggered this automatic run.
    const warning = opts?.afterChartLoad ? windowWarningRef.current : null;
    consoleLinesRef.current = warning ? [warning] : [];
    windowWarningRef.current = null;
    setBacktestSummary(null);
    setJournalReady(false);
    clearRunCapture();

    // A candle load in flight (e.g. local files still parsing) lands the data
    // this run is for — wait for it before deciding the chart is empty.
    const inflight = loadPromiseRef.current;
    if (inflight) await inflight;

    const declared = extractDeclaredCandles(code);
    const series = candlesRef.current;
    const empty = !series || series.candles.length === 0;
    const mismatch = declared != null && series != null && (
      (declared.symbol != null && series.instrument.symbol !== declared.symbol) ||
      (declared.timeframe != null && series.timeframe !== declared.timeframe)
    );
    const source = configRef.current.dataSources.find(d => d.id === chartSelectionRef.current.datasource);
    const isFileSource = source?.kind === 'file';

    if (opts?.selection) {
      // A host-named selection (e.g. Load Example) owns the candles for this
      // run even when a prior script left matching candles from another source
      // or window on the chart.
      selfLoadRef.current = true;
      try {
        await reloadChart({ selection: opts.selection, bars: opts?.bars, window: opts?.window });
      } finally {
        selfLoadRef.current = false;
      }
    } else {
      const declaredSelection = declared != null && (declared.symbol != null || declared.timeframe != null)
        ? {
            symbol: declared.symbol ?? chartSelectionRef.current.symbol,
            timeframe: declared.timeframe ?? chartSelectionRef.current.timeframe,
          }
        : undefined;

      // A candles() declaration can pull the run off a file source (or unknown
      // source) onto a query source that can load the declared instrument.
      const cover = (empty || mismatch) && declaredSelection
        ? pickQuerySource(configRef.current.dataSources, chartSelectionRef.current.datasource)
        : null;
      const switchSource = cover != null && cover.id !== chartSelectionRef.current.datasource ? cover : null;
      const canReload = !isFileSource || switchSource != null;

      // A file source has nothing to reload: say so once and stop instead of
      // announcing a reload and then failing inside the worker.
      if (empty && isFileSource && !canReload) {
        appendLog('✗ No candles loaded — use "Load file…" to pick a CSV/parquet file, then run again.', 'error');
        setStatus('error');
        runningRef.current = false;
        setRunning(false);
        return;
      }
      // A mismatch on a file source can't be reloaded unless a covering query
      // source exists — otherwise the worker refuses with the one message that
      // matters.
      if ((empty || mismatch) && canReload) {
        const selection = switchSource
          ? { datasource: switchSource.id, ...declaredSelection! }
          : declaredSelection;
        appendLog(
          empty
            ? (switchSource
                ? `→ No candles loaded — loading ${declaredSelection!.symbol} (${declaredSelection!.timeframe}) from ${switchSource.label} for candles().`
                : '→ No candles loaded — loading the current chart selection first.')
            : `→ Chart candles differ from candles() — reloading ${declaredSelection ? `${declaredSelection.symbol} (${declaredSelection.timeframe})` : 'the declared symbol / timeframe'}${switchSource ? ` from ${switchSource.label}` : ''}.`,
          'info',
        );
        selfLoadRef.current = true;
        try {
          await reloadChart({ selection, bars: opts?.bars, window: opts?.window });
        } finally {
          selfLoadRef.current = false;
        }
      }
    }

    // Candles a Bars change or a candles() sync is still fetching: run on the
    // window they land, never on the one they are about to replace.
    const pending = loadPromiseRef.current;
    if (pending) await pending;

    runPostedRef.current = true;
    pendingRunRef.current = { code, startedAt: new Date().toISOString(), generation: ++runGenerationRef.current };
    ensureWorker().post({ type: 'run', code });
  }, [appendLog, reloadChart, ensureWorker, clearRunCapture]);

  // A loaded script never sits idle on freshly loaded candles: re-run unless
  // this load was run1's own (it runs right after). A run that has not been
  // handed to the worker yet will execute over these candles itself; one that
  // already has needs a re-run once it ends.
  const autoRunAfterLoad = useCallback(() => {
    if (selfLoadRef.current) return;
    const src = configRef.current.code?.trim();
    if (!src) return;
    if (runningRef.current) {
      if (runPostedRef.current) autoRunPendingRef.current = true;
      return;
    }
    void run1(src, { afterChartLoad: true });
  }, [run1]);

  useEffect(() => {
    autoRunRef.current = autoRunAfterLoad;
  }, [autoRunAfterLoad]);

  // The chart's empty state must not tell someone with no script to press Run.
  useEffect(() => {
    chartPanelRef.current?.setHasCode(Boolean(config.code?.trim()));
  }, [config.code]);

  // Apply input overrides and re-execute the last script in the worker using a
  // light reset. Ignored while a run is in flight or before the first Run1.
  const applyInputOverrides = useCallback((overrides: InputOverrides) => {
    if (runningRef.current || !hasCachedAstRef.current) return;
    runningRef.current = true;
    runPostedRef.current = true;
    setRunning(true);
    setStatus('running...');
    consoleLinesRef.current = [];
    setBacktestSummary(null);
    setJournalReady(false);
    clearRunCapture();

    overridesRef.current = { ...overridesRef.current, ...overrides };
    pendingRunRef.current = { code: runCodeRef.current ?? '', startedAt: new Date().toISOString(), generation: ++runGenerationRef.current };
    ensureWorker().post({ type: 'applyOverrides', overrides });
  }, [ensureWorker, clearRunCapture]);

  // Store the Sim Broker form override. No immediate execution: the value
  // applies on the next run of any kind (Run1, inputs, history). The ref keeps
  // it authoritative across worker respawns.
  const setBrokerConfig = useCallback((cfg: Partial<StrategyConfig> | null) => {
    brokerConfigRef.current = cfg;
    clientRef.current?.post({ type: 'setBrokerConfig', config: cfg });
  }, []);

  // ── Lazy History Loading ──────────────────────────────────────────────────
  //
  // The chart calls this when the user drag-pans left past the loaded window.
  // Per the settled design the callback returns null and the chart rebuilds
  // through its FrameModel subscription: fetch one older page through the
  // injected source, prepend it into the mirror + worker series, and let the
  // worker re-execute the cached AST (reason 'history' — no report spam/popup).
  const loadHistoryPage = useCallback(async (beforeTs: number, count: number): Promise<Candle[] | null> => {
    // A date-range window loads its whole range up front; there is nothing to
    // page past `from` — panning stops like exhausted history.
    if (configRef.current.window?.kind === 'range') return null;
    const mirror = mirrorRef.current;
    if (!mirror || chartLoadingRef.current || runningRef.current) return null;

    const { symbol, timeframe, datasource } = chartSelectionRef.current;
    const selectionKey = `${symbol}|${timeframe}|${datasource}`;
    if (historyExhaustedKeyRef.current === selectionKey) return null;

    const source = configRef.current.dataSources.find(d => d.id === datasource);
    if (!source || source.kind !== 'query') return null;

    const bars = Math.max(100, Math.min(5000, Math.ceil(count)));
    try {
      const result = await source.load({ symbol, timeframe, bars, to: beforeTs - 1 });

      // Bail if the mirror was replaced or the selection moved on while the
      // fetch was in flight — the page belongs to a series no longer shown.
      if (mirrorRef.current !== mirror) return null;
      const cur = chartSelectionRef.current;
      if (cur.symbol !== symbol || cur.timeframe !== timeframe || cur.datasource !== datasource) return null;
      if (chartLoadingRef.current || runningRef.current) return null;

      // Mandatory: frame-model prepend concatenates without filtering, and the
      // source's page can overlap the loaded window at its newest edge.
      const older = result.candles.filter(c => c.time < beforeTs);
      if (older.length === 0) {
        historyExhaustedKeyRef.current = selectionKey;
        appendLog(`→ History: start of available data for ${symbol} (${timeframe}) on ${source.label}.`, 'info');
        return null;
      }

      const series = candlesRef.current;
      if (!series) return null;
      const merged = [...older, ...series.candles];
      candlesRef.current = { ...series, candles: merged };
      setLoadedWindow({ from: merged[0].time, to: merged[merged.length - 1].time });
      mirror.prependCandles(older);
      // A worker spawned here is already seeded with the merged series by init,
      // so prepending as well would count the older bars twice (#144).
      const hadWorker = clientRef.current !== null;
      const worker = ensureWorker();
      if (hadWorker) worker.post({ type: 'prependCandles', bars: older });
      appendLog(`← History: +${older.length} earlier bars of ${symbol} (${timeframe}).`, 'info');

      // The worker re-executes iff a cached AST exists; mirror that in the UI.
      if (hasCachedAstRef.current) {
        clearRunCapture();
        runningRef.current = true;
        setRunning(true);
      }
    } catch (err) {
      appendLog(`✗ History load failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
    // Null by design: the chart rebuilds from the FrameModel 'prepend' event.
    return null;
  }, [appendLog, ensureWorker, clearRunCapture]);

  // Wire the chart's pan-left history seam to the loader. The setter takes a
  // non-nullable function, so teardown installs a no-op rather than null.
  useEffect(() => {
    chartPanelRef.current?.setFetchHistoryCallback(loadHistoryPage);
    return () => {
      chartPanelRef.current?.setFetchHistoryCallback(async () => null);
    };
  }, [loadHistoryPage]);

  // Prime input overrides into the worker registry without executing — used by
  // session restore before the first Run1. Merged into the authoritative ref so
  // a respawn re-seeds them too.
  const primeInputOverrides = useCallback((overrides: InputOverrides) => {
    overridesRef.current = { ...overridesRef.current, ...overrides };
    ensureWorker().post({ type: 'primeOverrides', overrides });
  }, [ensureWorker]);

  // Get the JSONL journal from the worker (lazy RPC; null if no client/journal).
  const getJournal = useCallback((): Promise<JournalOutput | null> => {
    return clientRef.current?.getJournal() ?? Promise.resolve(null);
  }, []);

  // Hard-cancel: terminate the worker (kills runaway sync builtins too), reset
  // the chart to raw candles, and let the next command respawn + re-seed.
  const cancelRun = useCallback(() => {
    const client = clientRef.current;
    if (client) {
      client.terminate();
      clientRef.current = null;
    }
    runningRef.current = false;
    runPostedRef.current = false;
    pendingRunRef.current = null;
    autoRunPendingRef.current = false;
    clearRunCapture();
    // The cached AST died with the terminated worker: a respawn has none, so a
    // history page must not wait for a re-execution that never comes (#145).
    hasCachedAstRef.current = false;
    setRunning(false);
    setStatus('cancelled');
    appendLog('✗ Execution cancelled.', 'warn');
    setJournalReady(false);
    const mirror = mirrorRef.current;
    if (mirror) {
      mirror.clear();
      if (candlesRef.current) mirror.setCandles(candlesRef.current);
    }
  }, [appendLog, clearRunCapture]);

  // Clear console
  const clearConsole = useCallback(() => {
    windowWarningRef.current = null;
    consoleLinesRef.current = [];
    setStatus('idle');
  }, []);

  // The script was replaced by an empty file: drop everything the last run
  // left behind (status, console, report, inputs, chart outputs) and restart
  // the worker so its cached AST and overrides cannot leak into the next run.
  const resetRunState = useCallback(() => {
    clientRef.current?.terminate();
    clientRef.current = null;
    windowWarningRef.current = null;
    consoleLinesRef.current = [];
    overridesRef.current = {};
    hasCachedAstRef.current = false;
    runningRef.current = false;
    runPostedRef.current = false;
    runCodeRef.current = null;
    pendingRunRef.current = null;
    autoRunPendingRef.current = false;
    clearRunCapture();
    setRunning(false);
    setBacktestSummary(null);
    setInputDefinitions([]);
    setBrokerAxes(null);
    setJournalReady(false);
    setStatus('idle');
    const mirror = mirrorRef.current;
    if (mirror) {
      mirror.clear();
      if (candlesRef.current) mirror.setCandles(candlesRef.current);
    }
  }, [clearRunCapture]);

  const locateTradeCandle = useCallback((targets: { time: number; label: string }[], symbol: string) => {
    if (runningRef.current || (symbol && candlesRef.current?.instrument.symbol !== symbol)) return false;
    const found = chartPanelRef.current?.focusTradeCandles(targets) ?? false;
    if (found) chartContainerRef.current?.scrollIntoView({ block: 'nearest' });
    return found;
  }, []);

  return {
    chartContainerRef,
    consoleLinesRef,
    run1,
    clearConsole,
    resetRunState,
    status,
    getJournal,
    inputDefinitions,
    applyInputOverrides,
    setBrokerConfig,
    executionEndSignal,
    brokerAxes,
    backtestSummary,
    runHistory: history.runs,
    historyHydrated: history.hydrated,
    historyDegraded: history.degraded,
    deleteRun: history.deleteRun,
    clearRunHistory: history.clearAll,
    saveRun,
    completedWindow: runCaptureRef.current?.requestedWindow,
    runSaveState,
    loadRunArtifacts: history.loadArtifacts,
    renameRun: history.renameRun,
    setRunNote: history.setRunNote,
    locateTradeCandle,
    chartSelection,
    fileSeriesMeta,
    loadFileToChart,
    reapplyFileWindow,
    chartLoading,
    chartBarCount,
    loadedWindow,
    setChartSymbol,
    setChartTimeframe,
    setChartDatasource,
    reloadChart,
    primeInputOverrides,
    running,
    cancelRun,
    journalReady,
  };
}
