"use client";

import { useId, useState } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { ANNUALISATION_FOOTNOTE, fmtAnnualisedNumber, windowForRisk } from '@quantscript/analytics/annualisation';
import { ReportCharts } from './report-charts';
import { TradeDistribution } from './trade-distribution';
import { TradeExcursions } from './trade-excursions';
import { TradeStreaks } from './trade-streaks';
import { CumulativeRealized } from './cumulative-realized';
import { TradePeriods } from './trade-periods';
import { TradeSeasonality } from './trade-seasonality';
import { DirectionBreakdown } from './trade-direction';
import { DrawdownDuration } from './trade-drawdown-duration';
import { PnlPeriods } from './trade-pnl-periods';
import { BenchmarkPeriods } from './benchmark-periods';
import { downloadTradesCsv } from './trade-export';
import { ClosedTradesTable } from './closed-trades-table';
import { OpenPositionsTable } from './open-positions-table';
import type { RunManifest, RunRecordStatus } from './run-record';

interface ReportPaneProps {
  summary: LabsReportModel | null;
  onLocateTrade?: (targets: { time: number; label: string }[], symbol: string) => boolean;
  onEditCode: () => void;
  /** True when the editor has source; false/omitted shows the load prompt. */
  hasCode?: boolean;
  /** What the last run did, so an empty pane says something true. */
  runState?: ReportRunState;
  /** Host action that loads the built-in example script into the editor. */
  onLoadExample?: () => void;
  /** When set, Load Example renders as a normal link to this URL instead. */
  exampleHref?: string;
  /** Present when a historical run is selected — shows its manifest + restore. */
  manifest?: RunManifest | null;
  requestedWindow?: RunManifest['requestedWindow'];
  savedRunNumber?: number;
  /** User rename; wins over the manifest title in the run context. */
  savedRunName?: string;
  historicalStatus?: RunRecordStatus | null;
  failureReason?: string;
  onRestoreRun?: () => void;
  restoreDisabled?: boolean;
  /** Artifact availability for the selected historical run. */
  artifactsState?: 'absent' | 'loading' | 'loaded';
  /** Console tail captured for a failed/error historical run. */
  consoleTail?: { line: string; level: string }[];
  /** User note attached to the selected historical run. */
  note?: string;
  onNoteSave?: (note: string) => void;
  /** Save Run state for the live (latest) result; absent for historical runs. */
  saveState?: 'none' | 'ready' | 'saved';
  onSaveRun?: () => void;
}

/** State of the latest execution, as far as the report pane cares. */
export type ReportRunState = 'never' | 'running' | 'ok' | 'failed';

function fmt(n: number | null, decimals = 2): string {
  if (n == null) return '—';
  if (!isFinite(n)) return '∞';
  return n.toFixed(decimals);
}

function fmtDate(iso: string): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

function pctClass(n: number): string {
  if (n > 0) return 'qs-bs-positive';
  if (n < 0) return 'qs-bs-negative';
  return '';
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

/** Fee model line for the broker-settings block, mirroring the form's wording. */
function feeText(b: NonNullable<LabsReportModel['broker']>): string {
  switch (b.feeModel) {
    case 'default': return 'Strategy preset';
    case 'none': return 'None';
    case 'percent': return b.feeRate != null ? `${fmt(b.feeRate)}% of notional` : 'Percent';
    case 'per-lot': return b.feeRate != null ? `${fmt(b.feeRate)} ${b.currency}/lot` : 'Per lot';
    case 'maker-taker': return 'Maker/Taker';
    case 'per-share': return 'Per share';
    default: return 'Strategy preset';
  }
}

const MODEL_LABELS: Record<string, string> = {
  'bar-match-netting': 'Bar match — netting',
  'bar-match-hedging': 'Bar match — hedging',
  'bar-wake-hedging': 'Bar wake — hedging',
  'crypto-spot': 'Crypto spot',
  'crypto-futures': 'Crypto futures',
  'us-equities': 'US equities',
  netting: 'Netting',
  hedging: 'Hedging',
  isolated: 'Isolated margin',
  cross: 'Cross margin',
  'bar-touch': 'Bar touch',
  'bar-wake': 'Bar wake',
  'bar-close': 'Bar close',
  'mark-price': 'Mark price',
  none: 'None',
  simple: 'Simple',
  'reg-t': 'Reg-T',
  'funding-rate': 'Funding rate',
  portfolio: 'Portfolio',
  points: 'Points',
  money: 'Money',
  interest: 'Interest (%/yr)',
  disabled: 'Disabled',
};

function modelLabel(v: string | undefined): string {
  if (!v) return '—';
  return MODEL_LABELS[v] ?? v;
}

function swapText(b: NonNullable<LabsReportModel['broker']>): string {
  if (b.swapMode === 'disabled') return 'Disabled';
  const long = typeof b.swapLong === 'number' ? fmt(b.swapLong) : '0.00';
  const short = typeof b.swapShort === 'number' ? fmt(b.swapShort) : '0.00';
  return `${modelLabel(b.swapMode)} · L ${long} / S ${short}`;
}

function NoteEditor({ note, onNoteSave }: { note?: string; onNoteSave?: (note: string) => void }) {
  const [draft, setDraft] = useState(note ?? '');
  if (!onNoteSave) {
    if (!note) return null;
    return (
      <div className="qs-run-note-editor">
        <p className="qs-run-note-text">{note}</p>
      </div>
    );
  }
  return (
    <div className="qs-run-note-editor">
      <textarea
        className="qs-run-note-input"
        aria-label="Run note"
        placeholder="Add a note for this run…"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={2}
      />
      <button type="button" className="qs-accordion-action" onClick={() => onNoteSave(draft)}>
        Save note
      </button>
    </div>
  );
}

function ConsoleTail({ tail }: { tail: { line: string; level: string }[] }) {
  if (tail.length === 0) return null;
  return (
    <div className="qs-report-console-tail" aria-label="Console tail">
      <div className="qs-report-console-tail-title">Console (last {tail.length} lines)</div>
      {tail.map((entry, i) => (
        <div key={i} className={`qs-report-console-tail-line qs-report-console-tail-${entry.level}`}>
          {entry.line}
        </div>
      ))}
    </div>
  );
}

function SaveRunButton({ saveState, onSaveRun }: { saveState: 'ready' | 'saved'; onSaveRun: () => void }) {
  return (
    <button
      type="button"
      className="qs-accordion-action"
      onClick={onSaveRun}
      disabled={saveState === 'saved'}
    >
      {saveState === 'saved' ? 'Saved' : 'Save Run'}
    </button>
  );
}

export function ReportPane({ summary, onLocateTrade, onEditCode, hasCode = false, runState = 'never', onLoadExample, exampleHref, manifest, requestedWindow, savedRunNumber, savedRunName, historicalStatus, failureReason, onRestoreRun, restoreDisabled, artifactsState, consoleTail, note, onNoteSave, saveState, onSaveRun }: ReportPaneProps) {
  const sectionId = useId();
  if (!summary) {
    if (manifest) {
      return (
        <div className="qs-report-pane">
          <div className="qs-report-placeholder">
            <p>This run failed{failureReason ? `: ${failureReason}` : ' — the Console shows why.'} Restore it to edit the code and run again.</p>
            {onRestoreRun && (
              <button className="qs-btn-edit-code qs-btn-edit-code-lg" onClick={onRestoreRun} disabled={restoreDisabled}>
                Restore this run
              </button>
            )}
            <button className="qs-btn-edit-code" onClick={onEditCode}>Edit Code</button>
            {consoleTail && <ConsoleTail tail={consoleTail} />}
            <NoteEditor note={note} onNoteSave={onNoteSave} />
          </div>
        </div>
      );
    }
    if (!hasCode) {
      return (
        <div className="qs-report-pane">
          <div className="qs-report-placeholder">
            <p>
              No strategy loaded yet. Load a strategy, or click below to load an example script.
            </p>
            {exampleHref ? (
              <a
                className="qs-btn-edit-code qs-btn-edit-code-lg"
                href={exampleHref}
              >
                Load Example Script
              </a>
            ) : onLoadExample ? (
              <button
                className="qs-btn-edit-code qs-btn-edit-code-lg"
                onClick={onLoadExample}
              >
                Load Example Script
              </button>
            ) : null}
          </div>
        </div>
      );
    }
    const message =
      runState === 'running' ? 'Running…'
      : runState === 'ok' ? 'This script ran as an indicator, so there is no backtest report. Give it mode({ type: "backtest" }) and trade.* calls to get one.'
      : runState === 'failed' ? 'The last run failed — the Console shows why. Fix it and press Run1 again.'
      : 'No backtest report yet. Edit the code and press Run1 — strategy runs fill this pane; indicator runs produce no report.';
    return (
      <div className="qs-report-pane">
        <div className="qs-report-placeholder">
          <p>{message}</p>
          <button
            className="qs-btn-edit-code qs-btn-edit-code-lg"
            onClick={onEditCode}
          >
            Edit Code
          </button>
          {onSaveRun && (saveState === 'ready' || saveState === 'saved') && (
            <div className="qs-report-save-row">
              <SaveRunButton saveState={saveState} onSaveRun={onSaveRun} />
            </div>
          )}
        </div>
      </div>
    );
  }

  const inputEntries = Object.entries(summary.runParameters?.inputs ?? summary.inputs);
  const profitClass = pctClass(summary.netProfit);
  const closedCount = summary.closedTrades?.length ?? summary.totalTrades;
  const autoClosed = summary.endOfDataAutoCloseCount ?? 0;
  const openTrades = summary.openTrades ?? [];
  const openCount = summary.openPositionCount ?? openTrades.length;
  const openPnl = summary.openPnl ?? 0;
  const openSwap = summary.openSwap ?? 0;
  const openCommission = summary.openCommission ?? 0;
  const currency = summary.broker?.currency ?? '';
  const ddClass = summary.maxDrawdownOpenPercent > 20 ? 'qs-bs-negative' : summary.maxDrawdownOpenPercent > 10 ? 'qs-bs-warn' : '';
  const window = windowForRisk(
    summary,
    summary.startTime ? new Date(summary.startTime).getTime() : null,
    summary.endTime ? new Date(summary.endTime).getTime() : null,
  );
  const ratioWindow = summary.totalTrades > 0 ? window : { ...window, status: 'insufficient' as const };
  const sharpeText = fmtAnnualisedNumber(summary.sharpeRatio, ratioWindow, 3);
  const sortinoText = fmtAnnualisedNumber(summary.sortinoRatio, ratioWindow, 3);
  const calmarText = fmtAnnualisedNumber(summary.calmarRatio, ratioWindow, 3);
  const request = manifest?.requestedWindow ?? requestedWindow;
  const range = request?.selection;
  const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
  const requested = range?.kind === 'range'
    ? `${day(range.from)} → ${day(range.to)} UTC`
    : range?.kind === 'bars' ? `${range.bars} bars` : range?.kind === 'all' ? 'Entire file' : 'Unavailable';
  const actual = manifest?.actualRange;
  const loaded = actual
    ? actual.barCount > 0 ? `${day(actual.from)} → ${day(actual.to)} UTC · ${actual.barCount} bars` : 'No candles'
    : summary.startTime && summary.endTime
      ? `${fmtDate(summary.startTime)} → ${fmtDate(summary.endTime)} UTC · ${summary.barCount} bars`
      : `${summary.barCount} bars`;

  const sharpeTitle =
    summary.totalTrades === 0
      ? 'Needs at least one closed trade'
      : window.status === 'insufficient'
        ? 'Needs at least 30 calendar days of data'
        : window.status === 'extrapolated'
          ? ANNUALISATION_FOOTNOTE
          : undefined;

  return (
    <div className="qs-report-pane">
      <div className="qs-report-scroll">
        {!manifest && onSaveRun && (saveState === 'ready' || saveState === 'saved') && (
          <div className="qs-report-save-row">
            <SaveRunButton saveState={saveState} onSaveRun={onSaveRun} />
          </div>
        )}
        {manifest && (
          <div className="qs-run-history-banner">
            <span className="qs-run-history-banner-label">
              {artifactsState === 'loaded'
                ? `Historical run${historicalStatus ? ` · ${historicalStatus}` : ''} — trade locate is disabled (the chart shows the live window).`
                : artifactsState === 'loading'
                  ? `Historical run${historicalStatus ? ` · ${historicalStatus}` : ''} — loading equity curve and trades…`
                  : `Historical run${historicalStatus ? ` · ${historicalStatus}` : ''} — trade locate is disabled; equity curve and trade details are not stored for historical runs.`}
            </span>
            {onRestoreRun && (
              <button type="button" className="qs-accordion-action" onClick={onRestoreRun} disabled={restoreDisabled}>
                Restore this run
              </button>
            )}
          </div>
        )}
        {manifest && <NoteEditor key={manifest.codeHash} note={note} onNoteSave={onNoteSave} />}
        {manifest && consoleTail && <ConsoleTail tail={consoleTail} />}
        <nav aria-label="Report sections" className="qs-report-nav">
          <a href={`#${sectionId}-overview`}>Overview</a>
          <a href={`#${sectionId}-trades`}>Trades</a>
          <a href={`#${sectionId}-details`}>Run Details</a>
        </nav>
        <dl className="qs-run-context">
          <dt>Run</dt><dd>{savedRunNumber !== undefined ? `Saved run #${savedRunNumber}${(savedRunName ?? manifest?.title) ? ` · ${savedRunName ?? manifest?.title}` : ''}` : manifest ? 'Saved run' : 'Latest result'}</dd>
          <dt>Requested range</dt><dd>{requested}</dd>
          <dt>Loaded range</dt><dd>{loaded}</dd>
        </dl>
        <div id={`${sectionId}-overview`} tabIndex={-1} className="qs-report-meta qs-bs-subtitle">
          {summary.symbol && <span>{summary.symbol}</span>}
          {summary.timeframe && <span> · {summary.timeframe}</span>}
          <span> · {summary.barCount} bars</span>
          {summary.executionTimeMs > 0 && <span> · ran in {fmtDuration(summary.executionTimeMs)}</span>}
          {summary.startTime && <span> · {fmtDate(summary.startTime)} → {fmtDate(summary.endTime)}</span>}
        </div>

        {/* Declaration disclosure (QL-001): candles() picks the instrument when declared, the toolbar picks the window; broker() seeds the Sim Broker form and the form wins. Always simulated, never live. */}
        <div className="qs-bs-note">
          Runs on the chart's loaded candles — candles() sets symbol / timeframe when declared, the toolbar sets the
          window. broker() seeds the Sim Broker form; the form's settings apply. Always the simulated broker — never live.
        </div>

        <section aria-label="Ending equity breakdown" className="qs-bs-section">
          <div className="qs-bs-section-title">Ending equity breakdown</div>
          <div className="qs-bs-grid">
            <span className="qs-bs-label">Ending equity</span>
            <span className="qs-bs-value">{fmt(summary.finalEquity)} {currency}</span>
            <span className="qs-bs-label">Total equity change</span>
            <span className="qs-bs-value">{fmt(summary.finalEquity - summary.initialCapital)} {currency}</span>
            <span className="qs-bs-label">Closed-trade net P&amp;L</span>
            <span className="qs-bs-value">{fmt(summary.netProfit)} {currency}</span>
            <span className="qs-bs-label">Open price P&amp;L</span>
            <span className="qs-bs-value">{fmt(openPnl)} {currency}</span>
            <span className="qs-bs-label">Open swap</span>
            <span className="qs-bs-value">{fmt(openSwap)} {currency}</span>
            <span className="qs-bs-label">Open entry fees</span>
            <span className="qs-bs-value">{fmt(openCommission)} {currency}</span>
          </div>
          <p className="qs-bs-note">Equity is marked to market. Open positions are excluded from closed-trade P&amp;L and trade counts.</p>
        </section>

        {/* Key Metrics Row */}
        <div className="qs-bs-hero">
          <div className="qs-bs-hero-card">
            <div className="qs-bs-hero-label">Net Profit</div>
            <div className={`qs-bs-hero-value ${profitClass}`}>
              {fmt(summary.netProfit)} {currency}
              <span className="qs-bs-hero-pct">({fmt(summary.netProfitPercent)}%)</span>
            </div>
            <div className="qs-bs-subtitle">Closed trades only</div>
          </div>
          {openCount > 0 && (
            <div className="qs-bs-hero-card">
              <div className="qs-bs-hero-label">Open P&amp;L</div>
              <div className={`qs-bs-hero-value ${pctClass(openPnl)}`}>
                {fmt(openPnl)} {currency}
              </div>
              <div className="qs-bs-subtitle">{openCount} open {openCount === 1 ? 'position' : 'positions'}</div>
            </div>
          )}
          <div className="qs-bs-hero-card">
            <div className="qs-bs-hero-label">Max Drawdown</div>
            <div className={`qs-bs-hero-value ${ddClass}`}>
              {fmt(summary.maxDrawdownOpen)} {currency}
              <span className="qs-bs-hero-pct">({fmt(summary.maxDrawdownOpenPercent)}%)</span>
            </div>
            <div className="qs-bs-subtitle">Including floating P&amp;L</div>
            <div className="qs-bs-subtitle">Realized only: {fmt(summary.maxDrawdownClosed)} {currency} ({fmt(summary.maxDrawdownClosedPercent)}%)</div>
          </div>
          <div className="qs-bs-hero-card">
            <div className="qs-bs-hero-label">Closed Trades</div>
            <div className="qs-bs-hero-value">{closedCount}</div>
          </div>
          <div className="qs-bs-hero-card">
            <div className="qs-bs-hero-label">Win Rate</div>
            <div className="qs-bs-hero-value">{closedCount ? `${fmt(summary.winRate, 1)}%` : '—'}</div>
            {closedCount > 0 && <div className="qs-bs-subtitle">{summary.winningTrades} of {closedCount} closed</div>}
          </div>
          <div className="qs-bs-hero-card">
            <div className="qs-bs-hero-label">Profit Factor</div>
            <div className="qs-bs-hero-value" title={!isFinite(summary.profitFactor) ? 'No gross loss' : undefined}>
              {closedCount ? fmt(summary.profitFactor) : '—'}
            </div>
          </div>
        </div>

        {closedCount === 0 && <p className="qs-bs-note">No closed trades. Win rate and profit factor are unavailable.</p>}
        {autoClosed > 0 && <p className="qs-bs-note">Recorded under the old end-of-data policy: the simulator force-closed {autoClosed} {autoClosed === 1 ? 'position' : 'positions'} at the end of the data. These exits are included in the results.</p>}
        <DirectionBreakdown trades={summary.closedTrades} currency={currency} />
        <DrawdownDuration curve={summary.equityCurve} />
        <PnlPeriods trades={summary.closedTrades} initialCapital={summary.initialCapital} currency={currency} />
        {summary.equityCurve && <ReportCharts
          curve={summary.equityCurve} initialCapital={summary.initialCapital} currency={currency || 'Account currency'} />}
        <BenchmarkPeriods curve={summary.equityCurve} initialCapital={summary.initialCapital} />
        <div id={`${sectionId}-trades`} tabIndex={-1}>
        <CumulativeRealized trades={summary.closedTrades} currency={currency} />
        <TradeDistribution trades={summary.closedTrades} currency={currency} />
        <TradeExcursions trades={summary.closedTrades} currency={currency} />
        <TradeStreaks trades={summary.closedTrades} currency={currency} />
        <TradePeriods trades={summary.closedTrades} />
        <TradeSeasonality trades={summary.closedTrades} currency={currency} />
        <div className="qs-trade-export-row">
          <button type="button" className="qs-accordion-action"
            onClick={() => downloadTradesCsv([...(summary.closedTrades ?? []), ...openTrades], summary.symbol)}>
            Export trades CSV
          </button>
          <span>{(summary.closedTrades?.length ?? 0) + openTrades.length} rows · closed and open</span>
        </div>
        <ClosedTradesTable trades={summary.closedTrades} currency={currency} symbol={summary.symbol} onLocate={onLocateTrade} />
        <OpenPositionsTable trades={openTrades} currency={currency} symbol={summary.symbol} />

        </div>

        <div id={`${sectionId}-details`} tabIndex={-1}>
        {summary.runParameters && (
          <details className="qs-run-parameters">
            <summary>Run parameters</summary>
            <dl>
              <dt>Strategy</dt><dd>{summary.runParameters.strategy || '—'}</dd>
              <dt>Data source</dt><dd>{summary.runParameters.source || '—'}</dd>
              <dt>Symbol and timeframe</dt><dd>{summary.symbol} · {summary.timeframe}</dd>
              <dt>Actual range (UTC)</dt><dd>{summary.startTime || '—'} → {summary.endTime || '—'}</dd>
              <dt>Bars</dt><dd>{summary.barCount}</dd>
            </dl>
            <h4>Strategy inputs</h4>
            {inputEntries.length ? <dl>{inputEntries.map(([name, value]) => (
              <div key={name}><dt>{name}</dt><dd>{value == null ? '—' : String(value)}</dd></div>
            ))}</dl> : <p>No strategy inputs.</p>}
            <h4>Effective simulator settings</h4>
            <dl>{Object.entries(summary.runParameters.simulator).map(([name, value]) => (
              <div key={name}><dt>{name}</dt><dd>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></div>
            ))}</dl>
          </details>
        )}

        {manifest && (
          <details className="qs-run-parameters">
            <summary>Run manifest</summary>
            <dl>
              <dt>Code hash</dt><dd>{manifest.codeHash}</dd>
              <dt>Data source</dt><dd>{manifest.data.datasource || '—'}</dd>
              <dt>Requested window</dt><dd>{manifest.requestedWindow.preset}</dd>
              <dt>Actual loaded bars</dt><dd>{manifest.actualRange.barCount}</dd>
              <dt>Data fingerprint</dt><dd>{manifest.data.symbol} · {manifest.data.timeframe} · {manifest.data.barCount} bars · {manifest.data.checksum}</dd>
            </dl>
            <h4>Resolved inputs</h4>
            {Object.keys(manifest.resolvedInputs).length ? (
              <dl>{Object.entries(manifest.resolvedInputs).map(([name, value]) => (
                <div key={name}><dt>{name}</dt><dd>{value == null ? '—' : String(value)}</dd></div>
              ))}</dl>
            ) : <p>No strategy inputs.</p>}
          </details>
        )}

        </div>

        {/* Two-column body */}
        <div className="qs-bs-body">
          {/* Left: Trade Statistics */}
          <div className="qs-bs-section">
            <div className="qs-bs-section-title">Trade Statistics</div>
            <div className="qs-bs-grid">
              <span className="qs-bs-label">Total Trades</span>
              <span className="qs-bs-value">{summary.totalTrades}</span>

              <span className="qs-bs-label">Winning</span>
              <span className="qs-bs-value qs-bs-positive">{summary.winningTrades}</span>

              <span className="qs-bs-label">Losing</span>
              <span className="qs-bs-value qs-bs-negative">{summary.losingTrades}</span>

              <span className="qs-bs-label">Profit Factor</span>
              <span className="qs-bs-value">{fmt(summary.profitFactor)}</span>

              <span className="qs-bs-label">Expectancy</span>
              <span className="qs-bs-value">{fmt(summary.expectancy)}</span>

              <span className="qs-bs-label">Avg Win</span>
              <span className="qs-bs-value qs-bs-positive">{fmt(summary.avgWin)}</span>

              <span className="qs-bs-label">Avg Loss</span>
              <span className="qs-bs-value qs-bs-negative">{fmt(-Math.abs(summary.avgLoss))}</span>

              <span className="qs-bs-label">Largest Win</span>
              <span className="qs-bs-value qs-bs-positive">{fmt(summary.largestWin)}</span>

              <span className="qs-bs-label">Largest Loss</span>
              <span className="qs-bs-value qs-bs-negative">{fmt(summary.largestLoss)}</span>
            </div>
          </div>

          {/* Right: Risk & Capital */}
          <div className="qs-bs-section">
            <div className="qs-bs-section-title">Risk &amp; Capital</div>
            <div className="qs-bs-grid">
              <span className="qs-bs-label">Initial Capital</span>
              <span className="qs-bs-value">{fmt(summary.initialCapital)}</span>

              <span className="qs-bs-label">Final Equity</span>
              <span className="qs-bs-value">{fmt(summary.finalEquity)}</span>

              <span className="qs-bs-label">Open P&amp;L</span>
              <span className={`qs-bs-value ${pctClass(openPnl)}`}>{fmt(openPnl)}</span>

              <span className="qs-bs-label">Open Swap</span>
              <span className="qs-bs-value">{fmt(openSwap)}</span>

              <span className="qs-bs-label">Open Entry Fees</span>
              <span className="qs-bs-value">{fmt(openCommission)}</span>

              <span className="qs-bs-label">Min Balance</span>
              <span className="qs-bs-value">{fmt(summary.minimumBalance)}</span>

              <span className="qs-bs-label">Max DD (open)</span>
              <span className={`qs-bs-value ${ddClass}`}>{fmt(summary.maxDrawdownOpen)} ({fmt(summary.maxDrawdownOpenPercent)}%)</span>

              <span className="qs-bs-label">Max DD (realized)</span>
              <span className="qs-bs-value">{fmt(summary.maxDrawdownClosed)} ({fmt(summary.maxDrawdownClosedPercent)}%)</span>

              <span className="qs-bs-label">Sharpe Ratio</span>
              <span className="qs-bs-value" title={sharpeTitle}>{sharpeText}</span>

              <span className="qs-bs-label">Sortino Ratio</span>
              <span className="qs-bs-value">{sortinoText}</span>

              <span className="qs-bs-label">Calmar Ratio</span>
              <span className="qs-bs-value">{calmarText}</span>

              <span className="qs-bs-label">Commission</span>
              <span className="qs-bs-value">{fmt(summary.totalCommission)}</span>

              <span className="qs-bs-label">Swap</span>
              <span className="qs-bs-value">{fmt(summary.totalSwap)}</span>

              {/* Effective Sim Broker settings (absent on reports saved before this existed) */}
              {summary.broker && (
                <>
                  <span className="qs-bs-label">Spread</span>
                  <span className="qs-bs-value">{Number.isFinite(summary.broker.spread) ? String(summary.broker.spread) : fmt(summary.broker.spread)}</span>

                  <span className="qs-bs-label">Slippage</span>
                  <span className="qs-bs-value">{fmt(summary.broker.slippage)}</span>

                  <span className="qs-bs-label">Candle Price</span>
                  <span className="qs-bs-value" title="What the candle series represents: mid = straddled by bid/ask; bid = candles are bid prices (MT5 convention)">
                    {summary.broker.candlePrice === 'bid' ? 'Bid' : 'Mid'}
                  </span>

                  <span className="qs-bs-label">Leverage</span>
                  <span className="qs-bs-value">1:{fmt(summary.broker.leverage, 0)}</span>

                  <span className="qs-bs-label">Fees</span>
                  <span className="qs-bs-value">{feeText(summary.broker)}</span>

                  {summary.broker.fillTimeframe && (
                    <>
                      <span className="qs-bs-label">Fill Timeframe</span>
                      <span className="qs-bs-value">{summary.broker.fillTimeframe}</span>
                    </>
                  )}

                  {summary.broker.executionStrategy && (
                    <>
                      <span className="qs-bs-label">Strategy</span>
                      <span className="qs-bs-value">{modelLabel(summary.broker.executionStrategy)}</span>
                    </>
                  )}

                  {summary.broker.positionModel && (
                    <>
                      <span className="qs-bs-label">Position</span>
                      <span className="qs-bs-value">{modelLabel(summary.broker.positionModel)}</span>
                    </>
                  )}

                  {summary.broker.fillModel && (
                    <>
                      <span className="qs-bs-label">Fill Model</span>
                      <span className="qs-bs-value">{modelLabel(summary.broker.fillModel)}</span>
                    </>
                  )}

                  {summary.broker.marginModel && (
                    <>
                      <span className="qs-bs-label">Margin</span>
                      <span className="qs-bs-value">{modelLabel(summary.broker.marginModel)}</span>
                    </>
                  )}

                  {summary.broker.stopOutLevel != null && (
                    <>
                      <span className="qs-bs-label">Stop-out</span>
                      <span className="qs-bs-value">{fmt(summary.broker.stopOutLevel, 1)}%</span>
                    </>
                  )}

                  {summary.broker.swapMode && (
                    <>
                      <span className="qs-bs-label">Swaps</span>
                      <span className="qs-bs-value">{swapText(summary.broker)}</span>
                    </>
                  )}

                  <span className="qs-bs-label">Currency</span>
                  <span className="qs-bs-value">{summary.broker.currency}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {summary.totalTrades === 0 ? (
          <div className="qs-bs-note">
            Annualised ratios need at least one closed trade.
          </div>
        ) : window.status === 'insufficient' ? (
          <div className="qs-bs-note">
            Sharpe, Sortino and Calmar are annualised — they are omitted until the backtest covers at least 30 calendar days.
            Increase the date range to make these metrics available.
          </div>
        ) : window.status === 'extrapolated' ? (
          <div className="qs-bs-note">
            {ANNUALISATION_FOOTNOTE}
          </div>
        ) : null}

        {/* Inputs (if any) */}
        {!summary.runParameters && inputEntries.length > 0 && (
          <div className="qs-bs-inputs">
            <div className="qs-bs-section-title">Inputs</div>
            <div className="qs-bs-input-chips">
              {inputEntries.map(([key, val]) => (
                <span key={key} className="qs-bs-chip">
                  <span className="qs-bs-chip-key">{key}</span>
                  <span className="qs-bs-chip-val">{String(val)}</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
