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
 *               CLI). The chart follows them; the toolbar's Bars selector and
 *               panning set the window. bars / from / to / adapter are ignored
 *               with a console note. A declaration the loaded candles do not
 *               match is a loud error, never a silent fallback.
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
import type { JournalOutput, InputDefinition, Candle, CandleSeries } from '@quantscript/lang';
import type { LabsDataSource } from './data-source';
import { createExecutionWorker, ExecutionWorkerClient } from './worker-client';
import { FrameModelMirror } from './frame-model-mirror';
import { extractDeclaredCandles } from './declared-candles';
import type { InputOverrides, LabsWorkerEvent } from './execution-protocol';

// InputOverrides now lives in the wire protocol; re-exported so the public
// surface (index.ts) and existing consumers keep importing it from here.
export type { InputOverrides } from './execution-protocol';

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
  /** Get the JSONL run journal from the worker (null if no journal available). */
  getJournal: () => Promise<JournalOutput | null>;
  /** Input definitions collected after the latest execution. */
  inputDefinitions: InputDefinition[];
  /** Apply input overrides and re-execute the last script. */
  applyInputOverrides: (overrides: InputOverrides) => void;
  /** Store the Sim Broker form override; applies on the next execution of any kind. */
  setBrokerConfig: (cfg: Partial<StrategyConfig> | null) => void;
  /** Increments on every failed run (execution errors or run-failed); the
   *  workbench auto-expands the console section when it changes. */
  runErrorSignal: number;
  /** Backtest report from the latest strategy run, shown in the report pane (null before the first strategy run / for indicator runs). */
  backtestSummary: LabsReportModel | null;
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
  const [status, setStatus] = useState('idle');
  const [inputDefinitions, setInputDefinitions] = useState<InputDefinition[]>([]);
  // Backtest report shown in the persistent report pane; null until a strategy
  // run completes (indicator runs produce no report).
  const [backtestSummary, setBacktestSummary] = useState<LabsReportModel | null>(null);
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
  // Execution lifecycle surfaced to the toolbar (Run↔Cancel) and console.
  const [running, setRunning] = useState(false);
  const [journalReady, setJournalReady] = useState(false);
  // Failure counter for the console section's auto-expand.
  const [runErrorSignal, setRunErrorSignal] = useState(0);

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
  const overridesRef = useRef<InputOverrides>({});
  // Sim Broker form override; re-seeded into the worker on (re)spawn.
  const brokerConfigRef = useRef<Partial<StrategyConfig> | null>(null);
  const hasCachedAstRef = useRef(false);
  const runningRef = useRef(false);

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
        hasCachedAstRef.current = ev.hasCachedAst;
        setJournalReady(ev.journalEventCount > 0);
        // Refresh the report pane on every completed strategy run, including
        // history-page re-executions, so it tracks the loaded window.
        if (ev.report) setBacktestSummary(ev.report);
        if (ev.errorCount === 0) {
          const ms = ev.executionTimeMs < 10 ? ev.executionTimeMs.toFixed(1) : Math.round(ev.executionTimeMs);
          setStatus(`Done ${ev.framesExecuted}/${ev.totalFrames} in ${ms}ms`);
        } else {
          setStatus(`${ev.errorCount} error(s)`);
          setRunErrorSignal(n => n + 1);
        }
        runningRef.current = false;
        setRunning(false);
        break;
      }
      case 'run-failed':
        hasCachedAstRef.current = ev.hasCachedAst;
        setStatus(ev.status);
        runningRef.current = false;
        setRunning(false);
        setRunErrorSignal(n => n + 1);
        break;
    }
  }, [appendLog]);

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

  // Create the mirror, attach the chart, and spin up the execution worker.
  useEffect(() => {
    // A fresh mount has no load in flight; a stale flag from a torn-down mount's
    // fetch must not wedge history paging off.
    chartLoadingRef.current = false;
    historyExhaustedKeyRef.current = null;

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
  // and replaces the chart's series. The window is the toolbar's bar count
  // ending now; candles() symbol / timeframe is synced into the selection by
  // the workbench. Auto-execute is off for labs, so this repaints candles
  // without executing.
  const reloadChart = useCallback(async (opts?: { selection?: Partial<ChartSelection>; bars?: number }) => {
    const mirror = mirrorRef.current;
    if (!mirror) return;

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

      // The mirror this load was started for may have been torn down while the
      // fetch was in flight (Strict Mode remount, unmount); its replacement has
      // its own load.
      if (mirrorRef.current !== mirror) return;

      if (result.candles.length === 0) {
        appendLog(`✗ Chart: ${source.label} returned no candles for ${symbol} (${timeframe}) — chart left unchanged.`, 'error');
        return;
      }

      candlesRef.current = result;
      mirror.setCandles(result);
      ensureWorker().post({ type: 'setCandles', series: result });
      historyExhaustedKeyRef.current = null;
      appendLog(`✓ Chart: ${result.candles.length} bars of ${symbol} (${timeframe}) from ${source.label}.`, 'info');
    } catch (err) {
      appendLog(`✗ Chart reload failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      if (mirrorRef.current === mirror) {
        chartLoadingRef.current = false;
        setChartLoading(false);
      }
    }
  }, [appendLog, ensureWorker]);

  // Load a user-picked file through the active 'file' source. The series' own
  // metadata becomes the toolbar selection so the header never lies about what
  // is charted; Run1 then executes on exactly these bars. Several files at once
  // go through the source's loadFiles, which parses and merges them host-side.
  const loadFileToChart = useCallback(async (fileOrFiles: File | File[]) => {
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
      // unmount); its replacement has its own load.
      if (mirrorRef.current !== mirror) return;

      if (result.candles.length === 0) {
        appendLog(`✗ Chart: ${label} contained no candles — chart left unchanged.`, 'error');
        return;
      }

      candlesRef.current = result;
      mirror.setCandles(result);
      ensureWorker().post({ type: 'setCandles', series: result });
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
      if (mirrorRef.current === mirror) {
        chartLoadingRef.current = false;
        setChartLoading(false);
      }
    }
  }, [appendLog, ensureWorker]);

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
  const run1 = useCallback(async (code: string) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setStatus('running...');
    consoleLinesRef.current = [];
    setBacktestSummary(null);
    setJournalReady(false);

    const declared = extractDeclaredCandles(code);
    const series = candlesRef.current;
    const empty = !series || series.candles.length === 0;
    const mismatch = declared != null && series != null && (
      (declared.symbol != null && series.instrument.symbol !== declared.symbol) ||
      (declared.timeframe != null && series.timeframe !== declared.timeframe)
    );
    if (empty || mismatch) {
      const selection = declared != null && (declared.symbol != null || declared.timeframe != null)
        ? {
            symbol: declared.symbol ?? chartSelectionRef.current.symbol,
            timeframe: declared.timeframe ?? chartSelectionRef.current.timeframe,
          }
        : undefined;
      appendLog(empty
        ? '→ No candles loaded — loading the current chart selection first.'
        : '→ Chart candles differ from candles() — reloading the declared symbol / timeframe.', 'info');
      await reloadChart(selection ? { selection } : undefined);
    }

    ensureWorker().post({ type: 'run', code });
  }, [appendLog, reloadChart, ensureWorker]);

  // Apply input overrides and re-execute the last script in the worker using a
  // light reset. Ignored while a run is in flight or before the first Run1.
  const applyInputOverrides = useCallback((overrides: InputOverrides) => {
    if (runningRef.current || !hasCachedAstRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setStatus('running...');
    consoleLinesRef.current = [];
    setBacktestSummary(null);
    setJournalReady(false);

    overridesRef.current = { ...overridesRef.current, ...overrides };
    ensureWorker().post({ type: 'applyOverrides', overrides });
  }, [ensureWorker]);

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
      candlesRef.current = { ...series, candles: [...older, ...series.candles] };
      mirror.prependCandles(older);
      ensureWorker().post({ type: 'prependCandles', bars: older });
      appendLog(`← History: +${older.length} earlier bars of ${symbol} (${timeframe}).`, 'info');

      // The worker re-executes iff a cached AST exists; mirror that in the UI.
      if (hasCachedAstRef.current) {
        runningRef.current = true;
        setRunning(true);
      }
    } catch (err) {
      appendLog(`✗ History load failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
    // Null by design: the chart rebuilds from the FrameModel 'prepend' event.
    return null;
  }, [appendLog, ensureWorker]);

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
    setRunning(false);
    setStatus('cancelled');
    appendLog('✗ Execution cancelled.', 'warn');
    setJournalReady(false);
    const mirror = mirrorRef.current;
    if (mirror) {
      mirror.clear();
      if (candlesRef.current) mirror.setCandles(candlesRef.current);
    }
  }, [appendLog]);

  // Clear console
  const clearConsole = useCallback(() => {
    consoleLinesRef.current = [];
    setStatus('idle');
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
    setBrokerConfig,
    runErrorSignal,
    backtestSummary,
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
    running,
    cancelRun,
    journalReady,
  };
}