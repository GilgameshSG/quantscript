"use client";

import { useRef, useEffect, useState, useCallback, useImperativeHandle, forwardRef, type ChangeEvent } from 'react';
import {
  usePlayground,
  LEVEL_RANK,
  DEFAULT_CHART_SYMBOLS,
  DEFAULT_CHART_TIMEFRAMES,
  type LabsConfig,
  type ConsoleEntry,
} from './use-playground';
import { useHorizontalSplitter, useVerticalSplitter } from './use-splitter';
import { EditorPanel } from './editor-panel';
import { ConsolePanel } from './console-panel';
import { InputPanel } from './input-panel';
import { BacktestSummaryDialog } from './backtest-summary-dialog';
import type { LabsDataSource } from './data-source';
import './labs.css';

/** Imperative handle so a host shell can append to the console (e.g. save
 *  results) or prime the chart with a bundled sample file. */
export interface LabsWorkbenchHandle {
  appendConsole: (line: string, level: string) => void;
  loadFile: (file: File) => Promise<void>;
}

export interface LabsWorkbenchProps {
  /** Candle sources the host allows. The shared UI has no built-in feeds. */
  dataSources: LabsDataSource[];
  symbols?: readonly string[];
  timeframes?: readonly string[];
  defaultSelection?: LabsConfig['defaultSelection'];
  viewBars?: number;
  /** Controlled editor source (the host owns it, e.g. to load ?scriptId=). */
  code: string;
  onCodeChange: (code: string) => void;
  initialTitle?: string;
  onTitleChange?: (title: string) => void;
  /** When absent, the editor's Save to Cloud item is hidden (e.g. OSS labs). */
  onSaveToCloud?: (code: string, name: string) => void;
}

/**
 * The labs workbench layout: chart pane, editor + console split, inputs popup and
 * backtest summary. Shared by the private platform shell and the OSS shell. The
 * host injects candle sources and owns editor source/title plus any cloud-save or
 * auth dialogs; everything else lives here.
 */
export const LabsWorkbench = forwardRef<LabsWorkbenchHandle, LabsWorkbenchProps>(function LabsWorkbench(
  { dataSources, symbols, timeframes, defaultSelection, viewBars, code, onCodeChange, initialTitle, onTitleChange, onSaveToCloud },
  ref,
) {
  const {
    chartContainerRef, consoleLinesRef, run1, clearConsole, status, getJournal,
    inputDefinitions, applyInputOverrides, backtestSummary, backtestSummaryOpen,
    dismissBacktestSummary, showBacktestSummary, chartSelection, fileSeriesMeta,
    loadFileToChart, chartLoading, chartBarCount, setChartSymbol, setChartTimeframe,
    setChartDatasource, reloadChart,
  } = usePlayground({ dataSources, symbols, timeframes, defaultSelection, viewBars });

  const [logLevel, setLogLevel] = useState('debug');
  const [inputPanelOpen, setInputPanelOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useImperativeHandle(ref, () => ({
    appendConsole: (line: string, level: string) => {
      const rank = LEVEL_RANK[level] ?? 1;
      consoleLinesRef.current.push({ line, level, rank });
    },
    loadFile: (file: File) => loadFileToChart(file),
  }), [consoleLinesRef, loadFileToChart]);

  const {
    splitterRef: hSplitterRef, paneARef: hPaneARef, paneBRef: hPaneBRef, handleMouseDown: onHSplitterDown,
  } = useHorizontalSplitter();
  const {
    splitterRef: vSplitterRef, paneARef: vPaneARef, paneBRef: vPaneBRef, handleMouseDown: onVSplitterDown,
  } = useVerticalSplitter();

  // Open with the default instrument already drawn so the chart is not blank
  // before the first Run1. The guard lives only for this mount: Strict Mode
  // tears down the first mount (and its interpreter) and remounts, so a
  // surviving guard would leave the new interpreter without its initial bars.
  // File sources are primed by the shell (e.g. a bundled sample) via loadFile.
  const chartPrimedRef = useRef(false);
  useEffect(() => {
    if (chartPrimedRef.current) return;
    chartPrimedRef.current = true;
    const initialId = defaultSelection?.datasource ?? dataSources[0]?.id;
    const initialSource = dataSources.find(d => d.id === initialId);
    if (initialSource?.kind !== 'file') void reloadChart();
    return () => {
      chartPrimedRef.current = false;
    };
  }, [reloadChart, dataSources, defaultSelection]);

  const activeSource = dataSources.find(d => d.id === chartSelection.datasource);
  const isFileSource = activeSource?.kind === 'file';

  const handleFilePicked = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void loadFileToChart(file);
  }, [loadFileToChart]);

  const handleEditorTitleChange = useCallback((title: string) => {
    onTitleChange?.(title);
  }, [onTitleChange]);

  const chartSymbols = symbols ?? DEFAULT_CHART_SYMBOLS;
  const chartTimeframes = timeframes ?? DEFAULT_CHART_TIMEFRAMES;

  return (
    <div className="qs-labs">
      {/* Chart pane */}
      <div ref={hPaneARef} className="qs-chart-pane">
        <div className="qs-chart-header" title="The toolbar is the source of truth: these selectors choose the candles Run executes against, and the simulator's own broker defaults apply. Script candles() / broker() / mode() declarations are overridden.">
          <span className="qs-chart-title">Chart</span>
          <div className="qs-chart-controls">
            <span
              className="qs-chart-override"
              title="Script declarations are overridden: the chart selection sets the candles, and broker() runs on the simulator defaults (capital, fees and spread shown in the Backtest Summary)."
            >
              Toolbar overrides script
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
                  title="Load a local CSV or parquet file of OHLC candles"
                >
                  Load file…
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={activeSource?.accept ?? '.csv,.parquet'}
                  style={{ display: 'none' }}
                  onChange={handleFilePicked}
                />
              </>
            ) : (
              <>
                <label className="qs-chart-field">
                  <span className="qs-chart-field-label">Symbol</span>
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
                </label>

                <label className="qs-chart-field">
                  <span className="qs-chart-field-label">Timeframe</span>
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
                </label>
              </>
            )}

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

      {/* Bottom pane: editor + vertical splitter + console */}
      <div ref={hPaneBRef} className="qs-bottom-pane">
        <div ref={vPaneARef} className="qs-editor-pane-wrapper">
          <EditorPanel
            code={code}
            onChange={onCodeChange}
            onRun={run1}
            onSaveToCloud={onSaveToCloud}
            onTitleChange={handleEditorTitleChange}
            initialTitle={initialTitle}
            status={status}
          />
        </div>

        <div ref={vSplitterRef} className="qs-splitter qs-splitter-vertical" onMouseDown={onVSplitterDown} />

        <div ref={vPaneBRef} className="qs-console-pane-wrapper">
          <ConsolePanel
            linesRef={consoleLinesRef}
            level={logLevel}
            onLevelChange={setLogLevel}
            onClear={clearConsole}
            getJournal={getJournal}
            hasSummary={backtestSummary != null}
            onShowSummary={showBacktestSummary}
          />
        </div>
      </div>

      {/* Inputs popup (rendered at top level so it's viewport-relative) */}
      {inputDefinitions.length > 0 && inputPanelOpen && (
        <InputPanel
          definitions={inputDefinitions}
          onChange={applyInputOverrides}
          onClose={() => setInputPanelOpen(false)}
        />
      )}
      {inputDefinitions.length > 0 && !inputPanelOpen && (
        <button className="qs-input-toggle-btn" onClick={() => setInputPanelOpen(true)} title="Open inputs panel">
          &#9881; Inputs
        </button>
      )}

      {/* Backtest Summary Popup */}
      {backtestSummary && backtestSummaryOpen && (
        <BacktestSummaryDialog summary={backtestSummary} onClose={dismissBacktestSummary} />
      )}
    </div>
  );
});

export type { ConsoleEntry };