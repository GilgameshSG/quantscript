"use client";

import { useRef, useEffect, useState, useCallback, useMemo, useDeferredValue, useImperativeHandle, forwardRef, type ChangeEvent, type ReactNode } from 'react';
import {
  usePlayground,
  LEVEL_RANK,
  DEFAULT_CHART_SYMBOLS,
  DEFAULT_CHART_TIMEFRAMES,
  DEFAULT_VIEW_BARS,
  type LabsConfig,
  type ConsoleEntry,
  type ChartSelection,
  type InputOverrides,
} from './use-playground';
import {
  queryWindowPresets,
  fileWindowPresets,
  presetToRange,
  restoreWindow,
  windowSig,
  utcSecToDateString,
  dateStringToUtcStart,
  dateStringToUtcEnd,
  VIEW_BARS_OPTIONS,
  type WindowSelection,
  type WindowPresetId,
  type TimePresetId,
} from './chart-window';
import { loadLabsSession, saveLabsSession } from './session';
import { DateRangePicker } from './date-range-picker';
import { useHorizontalSplitter, useVerticalSplitter } from './use-splitter';
import { EditorPanel } from './editor-panel';
import { EditorToolbar } from './editor-toolbar';
import type { CurrentFile } from './use-editor-file';
import { ConsolePanel, ConsoleControls, useConsoleControls, applyConsoleLevelFilter } from './console-panel';
import { InputsForm } from './input-panel';
import { SimBrokerPanel } from './sim-broker-panel';
import { AccordionSection } from './accordion-section';
import { ReportPane, type ReportRunState } from './report-pane';
import { RunHistoryList } from './run-history-list';
import { planRunRestore } from './run-restore';
import { downloadRunManifest, mergeArtifacts, type RunArtifacts, type RunRecord } from './run-record';
import { DEFAULT_RETENTION } from './run-history-store';
import { extractDeclaredCandles } from './declared-candles';
import {
  createDefaultBrokerForm,
  formToOverride,
  overrideToForm,
  extractBrokerSeed,
  sanitizeBrokerForm,
  validateBrokerForm,
  type BrokerConfigFormState,
} from './broker-config';
import { pickQuerySource, type LabsDataSource } from './data-source';
import './labs.css';

/** Imperative handle so a host shell can append to the console (e.g. save
 *  results) or prime the chart with a bundled sample file. */
export interface LabsWorkbenchHandle {
  appendConsole: (line: string, level: string) => void;
  loadFile: (file: File) => Promise<void>;
  run: (code: string, opts?: { selection?: Partial<ChartSelection>; window?: WindowSelection }) => Promise<void>;
}

export interface LabsWorkbenchProps {
  /** Candle sources the host allows. The shared UI has no built-in feeds. */
  dataSources: LabsDataSource[];
  symbols?: readonly string[];
  timeframes?: readonly string[];
  defaultSelection?: LabsConfig['defaultSelection'];
  /** Bars-mode default window (the Window dropdown's default bar preset). */
  viewBars?: number;
  /** Opt-in localStorage persistence of code/title/selection/window/inputs under
   *  `qs-labs-session:<key>`. Hosts pass distinct keys so surfaces never share. */
  persistKey?: string;
  /** Host-owned script identity captured into run-history manifests (optional). */
  scriptId?: string;
  /** Controlled editor source (the host owns it, e.g. to load ?scriptId=). */
  code: string;
  onCodeChange: (code: string) => void;
  initialTitle?: string;
  onTitleChange?: (title: string) => void;
  /** When absent, the editor's Save to Cloud item is hidden (e.g. OSS labs). */
  onSaveToCloud?: (code: string, name: string) => void;
  /** When present, the empty report pane can load an example script. */
  onLoadExample?: () => void;
  /** When set, the empty report pane links to this URL for the example script. */
  exampleHref?: string;
  /** Called when Open File or New File replaces the current script. */
  onScriptLoaded?: () => void;
  /** When false, query sources are not fetched on mount; the chart starts
   *  blank until a selector changes or Run1 loads the current selection. */
  autoLoadChart?: boolean;
  /** When true (default), a session-restored script runs automatically on
   *  load. Hosts that are about to load a script of their own (e.g. a pending
   *  ?scriptId= fetch) pass false so the two runs don't race. */
  autoRunOnRestore?: boolean;
  /** Script loaded on a first visit (no saved session code). It is put in the
   *  editor and run once the candles are ready, so the workbench never opens
   *  to an empty chart and an error. */
  defaultCode?: string;
  defaultTitle?: string;
  /** Host dialogs (cloud save / auth gate) rendered last inside the .qs-labs
   *  root so they pick up its scoped CSS and paint above the editor overlay. */
  children?: ReactNode;
}

/**
 * The labs workbench layout: chart pane, report + console split, inputs popup and
 * a full-screen code-editor overlay opened from the report pane. Shared by the
 * private platform shell and the OSS shell. The host injects candle sources and
 * owns editor source/title plus any cloud-save or auth dialogs (passed as
 * children); everything else lives here.
 */
export const LabsWorkbench = forwardRef<LabsWorkbenchHandle, LabsWorkbenchProps>(function LabsWorkbench(
  { dataSources, symbols, timeframes, defaultSelection, viewBars, persistKey, scriptId, code, onCodeChange, initialTitle, onTitleChange, onSaveToCloud, onLoadExample, exampleHref, onScriptLoaded, autoLoadChart = true, autoRunOnRestore = true, defaultCode, defaultTitle, children },
  ref,
) {
  // Memoized so the prime/restore effect's deps stay stable across host
  // re-renders (a re-run would re-restore the session over live edits).
  const chartSymbols = useMemo(() => symbols ?? DEFAULT_CHART_SYMBOLS, [symbols]);
  const chartTimeframes = useMemo(() => timeframes ?? DEFAULT_CHART_TIMEFRAMES, [timeframes]);
  const barsOptions = useMemo(() => {
    const initial = viewBars ?? DEFAULT_VIEW_BARS;
    const options: number[] = [...VIEW_BARS_OPTIONS];
    if (!(VIEW_BARS_OPTIONS as readonly number[]).includes(initial)) {
      options.push(initial);
      options.sort((a, b) => a - b);
    }
    return options;
  }, [viewBars]);

  const [windowSel, setWindowSel] = useState<WindowSelection>({ kind: 'bars', bars: viewBars ?? DEFAULT_VIEW_BARS });
  const [windowPreset, setWindowPreset] = useState<WindowPresetId>(`bars:${viewBars ?? DEFAULT_VIEW_BARS}`);
  const [inputOverrides, setInputOverrides] = useState<InputOverrides>({});
  // The script's first candles() declaration owns symbol / timeframe. Deferred
  // so typing stays responsive; Run1 re-reads the exact code it executes.
  const deferredCode = useDeferredValue(code);
  const declaredCandles = useMemo(() => extractDeclaredCandles(deferredCode), [deferredCode]);
  const scriptPicksSymbol = declaredCandles?.symbol != null;
  const scriptPicksTimeframe = declaredCandles?.timeframe != null;
  // Last window the chart was (re)loaded for, keyed by signature so semantically
  // equal windows (new object identity) never reload.
  const prevWindowSigRef = useRef(windowSig({ kind: 'bars', bars: viewBars ?? DEFAULT_VIEW_BARS }));
  // The window the restore chain loads itself. The window effect skips that one
  // transition and clears the ref unconditionally — a restore equal to the
  // initial window must not leak into (i.e. swallow) a later user change.
  const restoreWindowSigRef = useRef<string | null>(null);
  // Persistence is gated on restore so the debounced save never writes
  // defaults over a saved session before it has been read.
  const restoreDoneRef = useRef(false);
  // A load whose data falls outside the active range resets the toolbar to the
  // window actually shown (Entire file for file loads, default bars for query
  // loads). The signature is updated with it so the window effect does not
  // re-fetch the already-published series.
  const handleWindowReset = useCallback((win: WindowSelection) => {
    const preset: WindowPresetId =
      win.kind === 'all' ? 'all'
      : win.kind === 'bars' ? (`bars:${win.bars}` as WindowPresetId)
      : 'custom';
    prevWindowSigRef.current = windowSig(win);
    restoreWindowSigRef.current = null;
    setWindowPreset(preset);
    setWindowSel(win);
  }, []);

  // Host props the restore chain reads. Held in a ref so a host re-render (new
  // identities for dataSources / defaultSelection / callbacks) cannot re-run
  // the chain and re-restore the session over live edits.
  const hostRef = useRef({
    dataSources, defaultSelection, chartSymbols, chartTimeframes, barsOptions, viewBars,
    onCodeChange, onTitleChange, defaultCode, defaultTitle,
  });
  hostRef.current = {
    dataSources, defaultSelection, chartSymbols, chartTimeframes, barsOptions, viewBars,
    onCodeChange, onTitleChange, defaultCode, defaultTitle,
  };

  // Sim Broker form state lives above the hook call: runMeta captures the
  // user-owned form into each run manifest. broker() seeds it while pristine;
  // the first user edit (or a session-restored form) makes it user-owned.
  const [brokerForm, setBrokerForm] = useState<BrokerConfigFormState>(() => createDefaultBrokerForm());
  const [brokerDirty, setBrokerDirty] = useState(false);

  const {
    chartContainerRef, consoleLinesRef, run1, clearConsole, resetRunState, status, getJournal,
    inputDefinitions, applyInputOverrides, setBrokerConfig, executionEndSignal, backtestSummary, chartSelection, fileSeriesMeta,
    loadFileToChart, reapplyFileWindow, chartLoading, chartBarCount, loadedWindow, setChartSymbol, setChartTimeframe,
    setChartDatasource, reloadChart, primeInputOverrides, running, cancelRun, journalReady,
    runHistory, locateTradeCandle, historyHydrated, historyDegraded, deleteRun, clearRunHistory,
    saveRun, completedWindow, runSaveState, loadRunArtifacts, renameRun, setRunNote,
  } = usePlayground({
    dataSources, symbols: chartSymbols, timeframes: chartTimeframes, defaultSelection,
    window: windowSel, onWindowReset: handleWindowReset, code,
    persistKey, windowPreset,
    runMeta: { title: initialTitle, scriptId, brokerForm: brokerDirty ? brokerForm : undefined },
  });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const selectedRun = runHistory.find(run => run.id === selectedRunId);
  // Lazy-loaded artifacts for the selected historical run (equity curve, trades,
  // console tail). Keyed by runId so a stale load cannot bleed into a new
  // selection; the RunRecord summary stays the source of truth for metrics.
  const [artifactView, setArtifactView] = useState<{ runId: string; artifacts: RunArtifacts | null; loading: boolean } | null>(null);
  const artifactTokenRef = useRef(0);
  const selectedHasArtifacts = selectedRun?.hasArtifacts ?? false;
  useEffect(() => {
    const token = ++artifactTokenRef.current;
    if (!selectedRunId || !selectedHasArtifacts) {
      setArtifactView(null);
      return;
    }
    setArtifactView({ runId: selectedRunId, artifacts: null, loading: true });
    void loadRunArtifacts(selectedRunId).then(artifacts => {
      if (artifactTokenRef.current !== token) return;
      setArtifactView({ runId: selectedRunId, artifacts, loading: false });
    });
  }, [selectedRunId, selectedHasArtifacts, loadRunArtifacts]);
  const artifactsForSelected = selectedRun && artifactView?.runId === selectedRun.id ? artifactView.artifacts : null;
  const visibleReport = selectedRun ? mergeArtifacts(selectedRun.summary, artifactsForSelected) : backtestSummary;
  const artifactsState: 'absent' | 'loading' | 'loaded' | undefined = selectedRun
    ? (!selectedRun.hasArtifacts
        ? 'absent'
        : artifactView?.runId === selectedRun.id && !artifactView.loading
          ? (artifactView.artifacts ? 'loaded' : 'absent')
          : 'loading')
    : undefined;
  const consoleTail = selectedRun && selectedRun.status !== 'ok' && artifactView?.runId === selectedRun.id
    ? artifactView.artifacts?.consoleTail
    : undefined;
  // A selected run that was evicted or deleted must not silently swap the report
  // for the latest one — the workbench shows an explicit notice instead.
  const selectedRunMissing = selectedRunId != null && !selectedRun;

  const [logLevel, setLogLevel] = useState('debug');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Console output element is shared by the panel and its header controls.
  const consoleOutputRef = useRef<HTMLDivElement | null>(null);
  const consoleControls = useConsoleControls({
    linesRef: consoleLinesRef,
    outputRef: consoleOutputRef,
    onClear: clearConsole,
    getJournal,
    journalReady,
  });
  useEffect(() => {
    applyConsoleLevelFilter(consoleOutputRef.current, logLevel);
  }, [logLevel]);

  // Right-pane accordion: Parameters / Sim Broker / Run History. Sections collapse
  // independently; content stays mounted so form state and the run list survive.
  const [accordion, setAccordion] = useState({ parameters: true, simBroker: false, runHistory: true });
  const [consoleCounts, setConsoleCounts] = useState({ warn: 0, error: 0 });
  const [brokerErrors, setBrokerErrors] = useState<Record<string, string>>({});
  const [brokerPending, setBrokerPending] = useState(false);
  const lastSeedSigRef = useRef<string | null>(null);
  const lastSeedErrRef = useRef<string | null>(null);

  // Full-screen code-editor overlay. EditorPanel stays mounted while hidden so
  // undo history and the native file handle survive open/close cycles.
  const [editorOpen, setEditorOpen] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  // Whichever button opened the overlay gets focus back on close.
  const lastOpenerRef = useRef<HTMLButtonElement | null>(null);
  const paramsEditRef = useRef<HTMLButtonElement | null>(null);
  // Shared native file handle: a file opened from the main-screen toolbar can be
  // saved (overwrite) from the overlay editor and vice versa.
  const currentFileRef = useRef<CurrentFile | null>(null);
  const openEditor = useCallback((opener?: HTMLButtonElement | null) => {
    lastOpenerRef.current = opener ?? null;
    setEditorOpen(true);
  }, []);
  const closeEditor = useCallback(() => {
    setEditorOpen(false);
    (lastOpenerRef.current ?? editButtonRef.current)?.focus();
  }, []);
  const handleEditorRun = useCallback((src: string) => {
    closeEditor();
    void run1(src);
  }, [closeEditor, run1]);

  // Full-screen console overlay. Stays mounted while hidden so the imperative
  // console renderer keeps polling and the error/warn badges stay live.
  const [consoleOpen, setConsoleOpen] = useState(false);
  const consoleButtonRef = useRef<HTMLButtonElement | null>(null);
  const lastConsoleOpenerRef = useRef<HTMLButtonElement | null>(null);
  const consoleScrollRef = useRef<{ top: number; atBottom: boolean } | null>(null);
  const editorOpenRef = useRef(editorOpen);
  useEffect(() => { editorOpenRef.current = editorOpen; }, [editorOpen]);
  const openConsole = useCallback((opener?: HTMLButtonElement | null) => {
    lastConsoleOpenerRef.current = opener ?? null;
    setConsoleOpen(true);
  }, []);
  const closeConsole = useCallback(() => {
    // display:none can zero scrollTop, so capture the position before hiding.
    const output = consoleOutputRef.current;
    if (output) {
      consoleScrollRef.current = {
        top: output.scrollTop,
        atBottom: output.scrollHeight - output.scrollTop - output.clientHeight < 40,
      };
    }
    setConsoleOpen(false);
    (lastConsoleOpenerRef.current ?? consoleButtonRef.current)?.focus();
  }, []);
  useEffect(() => {
    if (!consoleOpen) return;
    const output = consoleOutputRef.current;
    const saved = consoleScrollRef.current;
    if (!output || !saved) return;
    output.scrollTop = saved.atBottom ? output.scrollHeight : saved.top;
  }, [consoleOpen]);
  // Opening does not move focus, so Escape is caught at the document level.
  // The editor overlay stops propagation first and also guards here, so
  // editing keeps priority while both are open.
  useEffect(() => {
    if (!consoleOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || editorOpenRef.current) return;
      e.stopPropagation();
      closeConsole();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [consoleOpen, closeConsole]);

  useImperativeHandle(ref, () => ({
    appendConsole: (line: string, level: string) => {
      const rank = LEVEL_RANK[level] ?? 1;
      consoleLinesRef.current.push({ line, level, rank });
    },
    loadFile: (file: File) => loadFileToChart(file),
    run: (src, opts) => {
      if (opts?.window) {
        const win = opts.window;
        const preset: WindowPresetId =
          win.kind === 'all' ? 'all'
          : win.kind === 'bars' ? (`bars:${win.bars}` as WindowPresetId)
          : 'custom';
        // Keep the toolbar in sync with the window this explicit run loads and
        // let the window effect skip the transition (run1 loads it itself).
        prevWindowSigRef.current = windowSig(win);
        restoreWindowSigRef.current = null;
        setWindowPreset(preset);
        setWindowSel(win);
      }
      return run1(src, opts);
    },
  }), [consoleLinesRef, loadFileToChart, run1]);

  const {
    splitterRef: hSplitterRef, paneARef: hPaneARef, paneBRef: hPaneBRef, handleMouseDown: onHSplitterDown,
  } = useHorizontalSplitter();
  const {
    splitterRef: vSplitterRef, paneARef: vPaneARef, paneBRef: vPaneBRef, handleMouseDown: onVSplitterDown,
  } = useVerticalSplitter();

  // Open with the default instrument already drawn unless the host opts out
  // with autoLoadChart={false} — and, when persistence is on, restore the saved
  // session (code/title/selection/bars/inputs) first. The guard lives only for
  // this mount: Strict Mode tears down the first mount (and its interpreter)
  // and remounts, so a surviving guard would leave the new interpreter without
  // its initial bars. File sources are primed by the shell (e.g. a bundled
  // sample) via loadFile — file bytes can't rehydrate from a session.
  const chartPrimedRef = useRef(false);
  // Bumped on every mount/cleanup so a Strict Mode remount's chain supersedes
  // the previous one (which must not run after its mirror is gone).
  const mountTokenRef = useRef(0);
  useEffect(() => {
    if (chartPrimedRef.current) return;
    chartPrimedRef.current = true;

    const host = hostRef.current;
    const session = persistKey ? loadLabsSession(persistKey) : null;

    // Validate the saved selection against what this host actually offers:
    // datasource must exist; symbol/timeframe only apply to query sources.
    const savedSel = session?.selection;
    const datasource = savedSel?.datasource && host.dataSources.some(d => d.id === savedSel.datasource)
      ? savedSel.datasource
      : host.defaultSelection?.datasource ?? host.dataSources[0]?.id;
    const source = host.dataSources.find(d => d.id === datasource);
    const isQuerySource = source != null && source.kind !== 'file';

    const selection: Partial<ChartSelection> = { datasource };
    if (isQuerySource) {
      if (savedSel?.symbol && (host.chartSymbols as readonly string[]).includes(savedSel.symbol)) selection.symbol = savedSel.symbol;
      if (savedSel?.timeframe && (host.chartTimeframes as readonly string[]).includes(savedSel.timeframe)) selection.timeframe = savedSel.timeframe;
    }

    const restored = restoreWindow(
      session?.window,
      session?.bars,
      host.barsOptions,
      source?.kind === 'file' ? 'file' : 'query',
      Math.floor(Date.now() / 1000),
      host.viewBars ?? DEFAULT_VIEW_BARS,
    );
    restoreWindowSigRef.current = windowSig(restored.sel);
    setWindowSel(restored.sel);
    setWindowPreset(restored.preset);
    if (restored.note) {
      consoleLinesRef.current.push({
        line: restored.note.line,
        level: restored.note.level,
        rank: LEVEL_RANK[restored.note.level] ?? 1,
      });
    }

    if (session?.inputs) {
      setInputOverrides(session.inputs);
      primeInputOverrides(session.inputs);
    }
    // A saved broker form is user-owned: it beats script seeding on this load.
    if (session?.brokerConfig) {
      const form = sanitizeBrokerForm(session.brokerConfig);
      const errs = validateBrokerForm(form);
      setBrokerForm(form);
      setBrokerDirty(true);
      setBrokerErrors(errs);
      if (Object.keys(errs).length === 0) setBrokerConfig(formToOverride(form));
    }
    const acc = session?.accordion;
    if (acc) {
      setAccordion({
        parameters: typeof acc.parameters === 'boolean' ? acc.parameters : true,
        simBroker: typeof acc.simBroker === 'boolean' ? acc.simBroker : false,
        runHistory: typeof acc.runHistory === 'boolean' ? acc.runHistory : true,
      });
    }
    // Controlled callbacks: the host owns code/title, so restoring through them
    // updates both the host state and the editor. A platform ?scriptId= load
    // lands after mount and deliberately wins over the session.
    const savedCode = session?.code;
    if (savedCode !== undefined) host.onCodeChange(savedCode);
    else if (host.defaultCode) {
      host.onCodeChange(host.defaultCode);
      if (host.defaultTitle !== undefined) host.onTitleChange?.(host.defaultTitle);
    }
    if (session?.title !== undefined) host.onTitleChange?.(session.title);

    // A restored (or default) script is a loaded script: candles first, then
    // run — never a blank chart with "Press Run", and never a run racing its
    // own candle load. Hosts with their own pending script load pass
    // autoRunOnRestore={false} so the two runs don't race.
    const startCode = savedCode !== undefined ? savedCode : (host.defaultCode ?? '');
    const token = ++mountTokenRef.current;
    const start = async () => {
      if (autoLoadChart) {
        // Query sources load. A file source only adopts the restored selection,
        // so the toolbar and the file picker describe the source the session was
        // on — its candles cannot rehydrate from a session.
        await reloadChart({ selection, window: restored.sel, suppressAutoRun: true });
      }
      // A Strict Mode remount queued its own chain; only the newest one runs.
      if (token !== mountTokenRef.current) return;
      if (autoRunOnRestore && startCode.trim()) await run1(startCode);
    };
    void start();
    restoreDoneRef.current = true;
    return () => {
      chartPrimedRef.current = false;
      restoreDoneRef.current = false;
      mountTokenRef.current++;
    };
  }, [reloadChart, run1, primeInputOverrides, setBrokerConfig, persistKey, autoLoadChart, autoRunOnRestore]);

  const activeSource = dataSources.find(d => d.id === chartSelection.datasource);
  const isFileSource = activeSource?.kind === 'file';

  // The window currently displayed: a range shows the requested dates (the
  // console warning explains any truncation); bar / "Entire file" windows show
  // what is actually loaded, and those dates move as history pages prepend.
  const displayedWindow = windowSel.kind === 'range' ? windowSel : loadedWindow;
  const fromDateStr = displayedWindow ? utcSecToDateString(displayedWindow.from) : '';
  const toDateStr = displayedWindow ? utcSecToDateString(displayedWindow.to) : '';
  // A bars window on a file source is whole-file behavior; the dropdown says so
  // while the underlying bars value survives for when a query source returns.
  const displayedPreset: WindowPresetId = isFileSource && windowSel.kind === 'bars' ? 'all' : windowPreset;
  const windowPresets = useMemo(
    () => (isFileSource ? fileWindowPresets() : queryWindowPresets(barsOptions)),
    [isFileSource, barsOptions],
  );

  // Window control change → reload the window. The restore chain owns the
  // window it loaded itself, so that one transition is skipped here; every
  // later change reloads (or re-slices, for file sources). The restore marker
  // is cleared unconditionally so a restore equal to the initial window can
  // never swallow a later user change.
  useEffect(() => {
    const sig = windowSig(windowSel);
    const restoredSig = restoreWindowSigRef.current;
    restoreWindowSigRef.current = null;
    if (prevWindowSigRef.current === sig) return;
    prevWindowSigRef.current = sig;
    if (restoredSig === sig) return;
    if (isFileSource) void reapplyFileWindow(windowSel);
    else void reloadChart({ window: windowSel });
  }, [windowSel, isFileSource, reloadChart, reapplyFileWindow]);

  // candles() owns the instrument: whenever the declaration changes, the chart
  // selection follows it. A loaded local file that matches the declaration is
  // kept; otherwise (an empty file source, or one holding another instrument)
  // labs looks for a query source that can load the declared candles. A code
  // edit repaints the candles but never runs by itself; Run1 does.
  //
  // A source that cannot serve the declared instrument fails the follow and the
  // toolbar snaps back to what is charted, so the same declaration / source
  // pair is attempted once — retrying it on every snap-back would loop.
  const followedDeclRef = useRef<string | null>(null);
  useEffect(() => {
    if (!declaredCandles || chartLoading) return;
    if (declaredCandles.symbol == null && declaredCandles.timeframe == null) {
      followedDeclRef.current = null;
      return;
    }
    const current = chartSelection;
    const symbol = declaredCandles.symbol ?? current.symbol;
    const timeframe = declaredCandles.timeframe ?? current.timeframe;
    // Already charted on the declared instrument (a loaded local file counts
    // when its symbol / timeframe match): nothing to follow.
    if (chartBarCount > 0 && current.symbol === symbol && current.timeframe === timeframe) {
      followedDeclRef.current = null;
      return;
    }
    // File sources cannot be queried; a declaration moves the chart onto a
    // query source that can load it instead of leaving the empty/mismatched
    // file source in place.
    const activeSource = dataSources.find(d => d.id === current.datasource);
    const target = activeSource?.kind === 'query'
      ? activeSource
      : pickQuerySource(dataSources, current.datasource);
    if (!target) {
      followedDeclRef.current = null;
      return;
    }
    const patch: Partial<ChartSelection> = {};
    if (target.id !== current.datasource) patch.datasource = target.id;
    if (declaredCandles.symbol != null && declaredCandles.symbol !== current.symbol) patch.symbol = declaredCandles.symbol;
    if (declaredCandles.timeframe != null && declaredCandles.timeframe !== current.timeframe) patch.timeframe = declaredCandles.timeframe;
    if (patch.symbol === undefined && patch.timeframe === undefined && patch.datasource === undefined) {
      followedDeclRef.current = null;
      return;
    }
    const sig = `${symbol}|${timeframe}|${target.id}`;
    if (followedDeclRef.current === sig) return;
    followedDeclRef.current = sig;
    void reloadChart({ selection: patch, suppressAutoRun: true });
  }, [declaredCandles, chartLoading, chartBarCount, chartSelection, dataSources, reloadChart]);

  // broker() seeds the Sim Broker form while it is pristine. The signature
  // check means ordinary keystrokes never re-seed; editing broker() itself
  // re-seeds only until the first form edit (or a session restore) makes the
  // form user-owned. Deferred parse keeps typing responsive.
  const brokerSeed = useMemo(() => extractBrokerSeed(deferredCode), [deferredCode]);
  useEffect(() => {
    const sig = brokerSeed.cfg ? JSON.stringify(brokerSeed.cfg) : null;
    if (sig === lastSeedSigRef.current) return;
    lastSeedSigRef.current = sig;
    if (brokerDirty) return;
    // Pristine: post NO override so the script's broker() config (including
    // fee models the form shows as projections) flows through intact. When a
    // script with broker() is replaced by one without, the form returns to
    // defaults instead of showing stale script values that no longer run.
    setBrokerForm(brokerSeed.cfg ? overrideToForm(brokerSeed.cfg) : createDefaultBrokerForm());
    setBrokerErrors({});
    setBrokerConfig(null);
  }, [brokerSeed, brokerDirty, setBrokerConfig]);

  // A broker() config that throws in extraction (e.g. removed commission keys)
  // is reported once; the form stays at its current values and the run proceeds.
  useEffect(() => {
    if (!brokerSeed.error || brokerSeed.error === lastSeedErrRef.current) return;
    lastSeedErrRef.current = brokerSeed.error;
    consoleLinesRef.current.push({
      line: `⚠ broker() config not seeded into the Sim Broker form: ${brokerSeed.error}`,
      level: 'warn',
      rank: LEVEL_RANK.warn,
    });
  }, [brokerSeed.error, consoleLinesRef]);

  // A completed run applied the latest broker settings: clear the pending hint.
  const prevExecutionEndRef = useRef(executionEndSignal);
  useEffect(() => {
    if (executionEndSignal === prevExecutionEndRef.current) return;
    prevExecutionEndRef.current = executionEndSignal;
    setBrokerPending(false);
  }, [executionEndSignal]);

  // Debounced session save. Gated on restore-done so defaults never overwrite
  // a saved session before it was read. The broker form is saved only once
  // user-owned, so a pristine form never blocks seeding on the next load.
  useEffect(() => {
    if (!persistKey || !restoreDoneRef.current) return;
    const timer = setTimeout(() => {
      saveLabsSession(persistKey, {
        version: 1,
        code,
        title: initialTitle,
        selection: chartSelection,
        window: {
          preset: windowPreset,
          bars: windowSel.kind === 'bars' ? windowSel.bars : undefined,
          from: windowSel.kind === 'range' ? windowSel.from : undefined,
          to: windowSel.kind === 'range' ? windowSel.to : undefined,
        },
        bars: windowSel.kind === 'bars' ? windowSel.bars : undefined,
        inputs: inputOverrides,
        brokerConfig: brokerDirty ? brokerForm : undefined,
        accordion,
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [persistKey, code, initialTitle, chartSelection, windowSel, windowPreset, inputOverrides, brokerDirty, brokerForm, accordion]);

  const handleFilePicked = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    void loadFileToChart(files.length === 1 ? files[0] : files);
  }, [loadFileToChart]);

  // Window control: From/To date edits and the preset dropdown both drive the
  // same window selection. Invalid pairs refuse loudly and change nothing.
  const pushWindowError = useCallback(() => {
    consoleLinesRef.current.push({
      line: '✗ Window: "from" must be before "to" — chart left unchanged.',
      level: 'error',
      rank: LEVEL_RANK.error,
    });
  }, [consoleLinesRef]);

  const applyRangeUnix = useCallback((from: number, to: number) => {
    if (!Number.isFinite(from) || !Number.isFinite(to) || !(from < to)) {
      pushWindowError();
      return;
    }
    setWindowPreset('custom');
    setWindowSel({ kind: 'range', from, to });
  }, [pushWindowError]);

  const handleWindowPresetChange = useCallback((raw: string) => {
    const id = raw as WindowPresetId;
    if (id === 'custom') {
      // Freeze whatever the picker currently shows into an explicit range.
      applyRangeUnix(dateStringToUtcStart(fromDateStr), dateStringToUtcEnd(toDateStr));
      return;
    }
    if (id === 'all') {
      setWindowPreset('all');
      setWindowSel({ kind: 'all' });
      return;
    }
    const barsMatch = /^bars:(\d+)$/.exec(id);
    if (barsMatch) {
      setWindowPreset(id);
      setWindowSel({ kind: 'bars', bars: Number(barsMatch[1]) });
      return;
    }
    setWindowPreset(id);
    setWindowSel({ kind: 'range', ...presetToRange(id as TimePresetId, Math.floor(Date.now() / 1000)) });
  }, [applyRangeUnix, fromDateStr, toDateStr]);

  const handleEditorTitleChange = useCallback((title: string) => {
    onTitleChange?.(title);
  }, [onTitleChange]);

  const handleInputsChange = useCallback((overrides: InputOverrides) => {
    setInputOverrides(overrides);
    void applyInputOverrides(overrides);
  }, [applyInputOverrides]);

  // Open File / New File replace the whole script: a loaded script runs
  // immediately instead of waiting for Run1; New File (empty) runs nothing and
  // clears what the previous run left behind.
  const handleScriptLoaded = useCallback((loadedCode: string) => {
    onScriptLoaded?.();
    if (loadedCode.trim()) {
      void run1(loadedCode);
      return;
    }
    setInputOverrides({});
    resetRunState();
  }, [onScriptLoaded, run1, resetRunState]);

  // Broker form edits are stored immediately and apply on the next execution
  // of any kind (Run1, inputs change, history pan) — no per-keystroke re-run.
  const handleBrokerFormChange = useCallback((form: BrokerConfigFormState) => {
    setBrokerDirty(true);
    setBrokerForm(form);
    const errs = validateBrokerForm(form);
    setBrokerErrors(errs);
    if (Object.keys(errs).length === 0) {
      setBrokerConfig(formToOverride(form));
      setBrokerPending(true);
    }
  }, [setBrokerConfig]);

  const handleResetToScript = useCallback(() => {
    const seed = extractBrokerSeed(code);
    const form = seed.cfg ? overrideToForm(seed.cfg) : createDefaultBrokerForm();
    lastSeedSigRef.current = seed.cfg ? JSON.stringify(seed.cfg) : null;
    setBrokerDirty(false);
    setBrokerForm(form);
    setBrokerErrors({});
    setBrokerPending(false);
    setBrokerConfig(null);
  }, [code, setBrokerConfig]);

  const handleResetToDefaults = useCallback(() => {
    const form = createDefaultBrokerForm();
    setBrokerDirty(true);
    setBrokerForm(form);
    setBrokerErrors({});
    setBrokerPending(true);
    setBrokerConfig(formToOverride(form));
  }, [setBrokerConfig]);

  const toggleSection = useCallback((key: 'parameters' | 'simBroker' | 'runHistory') => {
    setAccordion(a => ({ ...a, [key]: !a[key] }));
  }, []);

  // Restore a historical run: re-apply its code/title/inputs/broker form/window
  // through the same helpers the session restore chain uses, then re-run when the
  // data source can supply the candles and the broker config validates. The
  // restored form is user-owned so the code's broker() cannot re-seed over it.
  const restoreRunTokenRef = useRef(0);
  const handleRestoreRun = useCallback((record: RunRecord) => {
    if (running || chartLoading) return;
    const plan = planRunRestore(record, {
      dataSources, symbols: chartSymbols, timeframes: chartTimeframes,
      barsOptions, viewBars, nowSec: Math.floor(Date.now() / 1000),
    });
    onCodeChange(plan.code);
    if (plan.title !== undefined) onTitleChange?.(plan.title);
    setInputOverrides(plan.inputs);
    primeInputOverrides(plan.inputs);
    setBrokerForm(plan.brokerForm);
    setBrokerDirty(true);
    setBrokerErrors(plan.brokerErrors);
    if (Object.keys(plan.brokerErrors).length === 0) setBrokerConfig(formToOverride(plan.brokerForm));
    restoreWindowSigRef.current = windowSig(plan.window.sel);
    setWindowSel(plan.window.sel);
    setWindowPreset(plan.window.preset);
    for (const note of plan.notes) {
      consoleLinesRef.current.push({ line: note.line, level: note.level, rank: LEVEL_RANK[note.level] ?? 1 });
    }
    setSelectedRunId(null);
    if (!plan.canRun) return;
    const token = ++restoreRunTokenRef.current;
    void (async () => {
      await reloadChart({ selection: plan.selection, window: plan.window.sel, suppressAutoRun: true });
      if (token !== restoreRunTokenRef.current) return;
      await run1(plan.code);
    })();
  }, [running, chartLoading, dataSources, chartSymbols, chartTimeframes, barsOptions, viewBars, onCodeChange, onTitleChange, primeInputOverrides, setBrokerConfig, reloadChart, run1]);

  const handleConsoleCounts = useCallback((counts: { warn: number; error: number }) => {
    setConsoleCounts(counts);
  }, []);

  // What the last run did — the empty report pane must not tell someone who
  // just ran an indicator to press Run1.
  const reportRunState: ReportRunState =
    running ? 'running'
    : status === 'idle' ? 'never'
    : status.startsWith('Done') ? 'ok'
    : 'failed';

  return (
    <div className="qs-labs">
      {/* Chart pane */}
      <div ref={hPaneARef} className="qs-chart-pane">
        <div className="qs-chart-header" title="The script's candles() declaration sets symbol and timeframe when present; the window control (date range / bar presets) and panning set the window. broker() seeds the Sim Broker form, whose settings apply; mode() is forced to backtest / indicator. Labs always runs on the simulated broker, never live.">
          <span className="qs-chart-title">Chart</span>
          <div className="qs-chart-controls">
            <span
              className="qs-chart-override"
              title={scriptPicksSymbol || scriptPicksTimeframe
                ? "The script's candles() sets symbol / timeframe; the window control (date range / bar presets) and panning set the window. broker() seeds the Sim Broker form — the form's settings apply (capital, fees and spread shown in the Backtest Summary)."
                : "No candles() declaration: the chart selection sets the candles. broker() seeds the Sim Broker form — the form's settings apply (capital, fees and spread shown in the Backtest Summary)."}
            >
              {scriptPicksSymbol || scriptPicksTimeframe ? 'Script picks symbol / timeframe' : 'Toolbar picks the candles'}
            </span>

            {isFileSource ? (
              <>
                <span className="qs-chart-field">
                  <span className="qs-chart-field-label">Symbol</span>
                  <span className="qs-chart-select qs-chart-file-value">{fileSeriesMeta?.symbol ?? '—'}</span>
                </span>
                <span className="qs-chart-field">
                  <span className="qs-chart-field-label">Timeframe</span>
                  <span className="qs-chart-select qs-chart-file-value">{fileSeriesMeta?.timeframe ?? '—'}</span>
                </span>
                <button
                  className="qs-chart-select qs-chart-load-file"
                  disabled={chartLoading}
                  onClick={() => fileInputRef.current?.click()}
                  title={activeSource?.loadFiles
                    ? 'Load local CSV or parquet files of OHLC candles — pick several at once (e.g. monthly chunks) to merge them into one series; picking again replaces the candles'
                    : 'Load a local CSV or parquet file of OHLC candles'}
                >
                  Load file…
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={activeSource?.accept ?? '.csv,.parquet'}
                  multiple={activeSource?.loadFiles != null}
                  style={{ display: 'none' }}
                  onChange={handleFilePicked}
                />
              </>
            ) : (
              <>
                <label className="qs-chart-field">
                  <span className="qs-chart-field-label">Symbol</span>
                  {scriptPicksSymbol ? (
                    <span
                      className="qs-chart-select qs-chart-file-value"
                      title="Declared by the script's candles() — edit the script to change it."
                    >
                      {chartSelection.symbol}
                    </span>
                  ) : (
                    <select
                      className="qs-chart-select"
                      value={chartSelection.symbol}
                      disabled={chartLoading}
                      onChange={e => void setChartSymbol(e.target.value)}
                    >
                      {chartSymbols.map(s => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  )}
                </label>

                <label className="qs-chart-field">
                  <span className="qs-chart-field-label">Timeframe</span>
                  {scriptPicksTimeframe ? (
                    <span
                      className="qs-chart-select qs-chart-file-value"
                      title="Declared by the script's candles() — edit the script to change it."
                    >
                      {chartSelection.timeframe}
                    </span>
                  ) : (
                    <select
                      className="qs-chart-select"
                      value={chartSelection.timeframe}
                      disabled={chartLoading}
                      onChange={e => void setChartTimeframe(e.target.value)}
                    >
                      {chartTimeframes.map(t => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  )}
                </label>

              </>
            )}

            <label className="qs-chart-field">
              <span className="qs-chart-field-label">Window</span>
              <select
                className="qs-chart-select"
                value={displayedPreset}
                disabled={chartLoading}
                onChange={e => handleWindowPresetChange(e.target.value)}
                title="Quick window presets — calendar periods or bar counts. Edit From/To for a custom date range."
              >
                {windowPresets.map(p => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </label>

            <div className="qs-chart-field">
              <span className="qs-chart-field-label">Range</span>
              <DateRangePicker
                from={displayedWindow?.from ?? null}
                to={displayedWindow?.to ?? null}
                onApply={applyRangeUnix}
                disabled={chartLoading}
              />
            </div>

            <label className="qs-chart-field">
              <span className="qs-chart-field-label">Source</span>
              <select
                className="qs-chart-select"
                value={chartSelection.datasource}
                disabled={chartLoading}
                onChange={e => void setChartDatasource(e.target.value)}
              >
                {dataSources.map(d => (
                  <option key={d.id} value={d.id}>{d.label}</option>
                ))}
              </select>
            </label>

            <span className="qs-chart-candles" title="Bars currently loaded into the chart">
              Candles: {chartBarCount}
            </span>

            {chartLoading && <span className="qs-chart-loading">loading…</span>}
          </div>
        </div>
        <div ref={chartContainerRef} className="qs-chart-container" />
      </div>

      {/* Horizontal splitter */}
      <div ref={hSplitterRef} className="qs-splitter qs-splitter-horizontal" onMouseDown={onHSplitterDown} />

      {/* Bottom pane: report + vertical splitter + console */}
      <div ref={hPaneBRef} className="qs-bottom-pane">
        <div ref={vPaneARef} className="qs-report-pane-wrapper">
          <EditorToolbar
            code={code}
            onCodeChange={onCodeChange}
            onTitleChange={onTitleChange}
            initialTitle={initialTitle}
            onSaveToCloud={onSaveToCloud}
            onScriptLoaded={handleScriptLoaded}
            onRun={(src) => void run1(src)}
            running={running}
            onCancel={cancelRun}
            status={status}
            currentFileRef={currentFileRef}
            onEditCode={() => openEditor(editButtonRef.current)}
            editButtonRef={editButtonRef}
            onConsole={() => openConsole(consoleButtonRef.current)}
            consoleButtonRef={consoleButtonRef}
            consoleCounts={consoleCounts}
          />
          {selectedRunMissing && (
            <div className="qs-run-history-notice" role="status">
              <span>This run is no longer in history (evicted or deleted).</span>
              <button type="button" className="qs-accordion-action" onClick={() => setSelectedRunId(null)}>
                Back to latest result
              </button>
            </div>
          )}
          <ReportPane
            key={selectedRunId ?? 'latest'}
            summary={visibleReport}
            onLocateTrade={selectedRun == null && !running && !chartLoading ? locateTradeCandle : undefined}
            onEditCode={() => openEditor(editButtonRef.current)}
            hasCode={code.trim().length > 0}
            runState={selectedRun ? (selectedRun.status === 'ok' ? 'ok' : 'failed') : reportRunState}
            onLoadExample={onLoadExample}
            exampleHref={exampleHref}
            manifest={selectedRun?.manifest ?? null}
            requestedWindow={completedWindow}
            savedRunNumber={selectedRun?.seq}
            savedRunName={selectedRun?.name}
            historicalStatus={selectedRun?.status ?? null}
            failureReason={selectedRun?.failureReason}
            onRestoreRun={selectedRun ? () => handleRestoreRun(selectedRun) : undefined}
            restoreDisabled={running || chartLoading}
            artifactsState={artifactsState}
            consoleTail={consoleTail}
            note={selectedRun?.note}
            onNoteSave={selectedRun ? (note) => setRunNote(selectedRun.id, note) : undefined}
            saveState={selectedRun ? undefined : runSaveState}
            onSaveRun={selectedRun ? undefined : saveRun}
          />
        </div>

        <div ref={vSplitterRef} className="qs-splitter qs-splitter-vertical" onMouseDown={onVSplitterDown} />

        <div ref={vPaneBRef} className="qs-console-pane-wrapper">
          <div className="qs-accordion">
            <AccordionSection
              title="Strategy Parameters"
              open={accordion.parameters}
              onToggle={() => toggleSection('parameters')}
              headerExtra={
                <button
                  type="button"
                  className="qs-accordion-action"
                  ref={paramsEditRef}
                  onClick={() => openEditor(paramsEditRef.current)}
                  title="Open the full-screen code editor"
                >
                  Edit Code
                </button>
              }
            >
              <div className="qs-accordion-hint">Script inputs (input.*) — edits re-run immediately.</div>
              {inputDefinitions.length > 0 ? (
                <InputsForm
                  definitions={inputDefinitions}
                  onChange={handleInputsChange}
                  initialValues={inputOverrides}
                />
              ) : (
                <div className="qs-accordion-hint">Run a script to see its input parameters.</div>
              )}
            </AccordionSection>

            <AccordionSection
              title="Sim Broker Settings"
              open={accordion.simBroker}
              onToggle={() => toggleSection('simBroker')}
            >
              <SimBrokerPanel
                form={brokerForm}
                onChange={handleBrokerFormChange}
                errors={brokerErrors}
                seedCfg={brokerSeed.cfg}
                onResetToScript={handleResetToScript}
                canResetToScript={brokerSeed.cfg != null}
                onResetToDefaults={handleResetToDefaults}
                pending={brokerPending}
              />
            </AccordionSection>

            <AccordionSection
              title="Run History"
              open={accordion.runHistory}
              onToggle={() => toggleSection('runHistory')}
              className="qs-accordion-run-history-section"
              bodyClassName="qs-accordion-run-history-body"
            >
              {brokerPending && (
                <div className="qs-accordion-hint qs-run-history-pending" role="status">
                  Simulator changes apply on the next run.
                </div>
              )}
              <RunHistoryList
                runs={runHistory}
                selectedRunId={selectedRunId}
                latestReport={backtestSummary}
                onSelect={setSelectedRunId}
                onDelete={deleteRun}
                onRestore={handleRestoreRun}
                onExport={downloadRunManifest}
                onRename={renameRun}
                onClearAll={clearRunHistory}
                cap={DEFAULT_RETENTION.maxRecords}
                loading={!historyHydrated}
                degraded={historyDegraded}
              />
            </AccordionSection>
          </div>
        </div>
      </div>

      {/* Full-screen console overlay. Inserted before the editor overlay so the
          editor paints above it at equal z-index; kept mounted (hidden via CSS)
          so the imperative console renderer keeps polling. */}
      <div
        className={consoleOpen ? 'qs-console-overlay qs-console-overlay-open' : 'qs-console-overlay'}
        role="dialog"
        aria-modal="true"
        aria-label="Console"
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            closeConsole();
          }
        }}
      >
        <div className="qs-editor-header">
          <div className="qs-editor-header-left">
            <span className="qs-editor-title">Console</span>
            {consoleCounts.error > 0 || consoleCounts.warn > 0 ? (
              <span className="qs-console-badges">
                {consoleCounts.error > 0 && (
                  <span className="qs-badge qs-badge-error">{consoleCounts.error} error{consoleCounts.error === 1 ? '' : 's'}</span>
                )}
                {consoleCounts.warn > 0 && (
                  <span className="qs-badge qs-badge-warn">{consoleCounts.warn} warn</span>
                )}
              </span>
            ) : null}
          </div>
          <div className="qs-editor-header-actions">
            <ConsoleControls
              level={logLevel}
              onLevelChange={setLogLevel}
              copied={consoleControls.copied}
              onCopy={consoleControls.handleCopy}
              onClear={consoleControls.handleClear}
              onJsonl={consoleControls.handleShowJsonl}
            />
            <button
              type="button"
              className="qs-editor-close"
              onClick={closeConsole}
              title="Close console (Esc)"
              aria-label="Close console"
            >
              &times;
            </button>
          </div>
        </div>
        <div className="qs-console-popup-body">
          <ConsolePanel
            linesRef={consoleLinesRef}
            outputRef={consoleOutputRef}
            level={logLevel}
            onCountsChange={handleConsoleCounts}
          />
        </div>
      </div>

      {/* Full-screen code editor overlay. Kept mounted (hidden via CSS) to
          preserve editor state. */}
      <div
        className={editorOpen ? 'qs-editor-overlay qs-editor-overlay-open' : 'qs-editor-overlay'}
        role="dialog"
        aria-modal="true"
        aria-label="Code editor"
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            closeEditor();
          }
        }}
      >
        <EditorPanel
          code={code}
          onChange={onCodeChange}
          onRun={handleEditorRun}
          onSaveToCloud={onSaveToCloud}
          onScriptLoaded={onScriptLoaded}
          onTitleChange={handleEditorTitleChange}
          initialTitle={initialTitle}
          status={status}
          running={running}
          onCancel={cancelRun}
          onClose={closeEditor}
          visible={editorOpen}
          currentFileRef={currentFileRef}
        />
      </div>

      {/* Host dialogs paint above the overlay (later in DOM, same z-tier). */}
      {children}
    </div>
  );
});

export type { ConsoleEntry };
