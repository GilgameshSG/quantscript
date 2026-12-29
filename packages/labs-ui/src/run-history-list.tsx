"use client";

import { useState } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';
import type { RunRecord } from './run-record';

interface RunHistoryListProps {
  runs: RunRecord[];
  /** null selects the live "Latest result". */
  selectedRunId: string | null;
  latestReport: LabsReportModel | null;
  onSelect: (id: string | null) => void;
  onDelete: (id: string) => void;
  onRestore: (record: RunRecord) => void;
  onExport: (record: RunRecord, format?: 'json' | 'csv') => void;
  onRename: (id: string, name?: string) => void;
  onClearAll: () => void;
  cap: number;
  loading?: boolean;
  degraded?: boolean;
}

function runLabel(run: RunRecord): string {
  return run.name || run.manifest.title || run.summary?.runParameters?.strategy || run.manifest.selection.symbol || 'run';
}

function pnlClass(netProfit: number): string {
  return netProfit < 0 ? 'qs-run-history-pnl qs-run-history-loss' : 'qs-run-history-pnl qs-run-history-gain';
}

function TrashIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

function RunStats({ run }: { run: RunRecord }) {
  if (!run.summary) {
    return <span className="qs-run-history-stats qs-run-history-failed">failed{run.failureReason ? ` — ${run.failureReason}` : ''}</span>;
  }
  return (
    <span className="qs-run-history-stats">
      <span className={pnlClass(run.summary.netProfit)}>{run.summary.netProfit.toFixed(2)}</span>
      <span className="qs-run-history-trades">{run.summary.totalTrades} trades</span>
    </span>
  );
}

function statusBadge(status: RunRecord['status']): string {
  return status === 'ok' ? 'qs-run-history-status qs-run-history-status-ok'
    : status === 'error' ? 'qs-run-history-status qs-run-history-status-error'
    : 'qs-run-history-status qs-run-history-status-failed';
}

export function RunHistoryList({
  runs, selectedRunId, latestReport, onSelect, onDelete, onRestore, onExport, onRename, onClearAll, cap, loading, degraded,
}: RunHistoryListProps) {
  const latestSelected = selectedRunId === null;
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const startRename = (run: RunRecord) => {
    setRenamingId(run.id);
    setDraft(run.name ?? runLabel(run));
  };
  const commitRename = (id: string) => {
    onRename(id, draft.trim() || undefined);
    setRenamingId(null);
  };
  const cancelRename = () => setRenamingId(null);
  // Earliest seq per manifest hash, so a later identical-config run can point back.
  const firstSeqByHash = new Map<string, number>();
  for (const run of runs) {
    const h = run.manifest.manifestHash;
    const prev = firstSeqByHash.get(h);
    if (prev === undefined || run.seq < prev) firstSeqByHash.set(h, run.seq);
  }

  return (
    <div className="qs-run-history">
      {loading && <div className="qs-accordion-hint" role="status">Loading run history…</div>}
      {degraded && (
        <div className="qs-accordion-hint qs-run-history-degraded" role="status">
          Storage unavailable — history is kept for this session only.
        </div>
      )}
      {!loading && runs.length === 0 && (
        <div className="qs-accordion-hint">Completed backtests appear here (last {cap}).</div>
      )}
      {runs.length > 0 && (
        <div className="qs-run-history-toolbar">
          <button
            type="button"
            className="qs-accordion-action"
            onClick={() => { if (typeof confirm !== 'function' || confirm('Clear all run history?')) onClearAll(); }}
          >
            Clear all
          </button>
        </div>
      )}
      <ul className="qs-run-history-list">
        <li>
          <button
            type="button"
            className={latestSelected ? 'qs-run-history-row qs-run-history-row-selected' : 'qs-run-history-row'}
            aria-current={latestSelected ? 'true' : undefined}
            onClick={() => onSelect(null)}
          >
            <span className="qs-run-history-row-main">
              <span className="qs-run-history-name">Latest result</span>
            </span>
            {latestReport ? (
              <span className="qs-run-history-stats">
                <span className={pnlClass(latestReport.netProfit)}>{latestReport.netProfit.toFixed(2)}</span>
                <span className="qs-run-history-trades">{latestReport.totalTrades} trades</span>
              </span>
            ) : (
              <span className="qs-run-history-stats qs-run-history-live">Live report of the last run</span>
            )}
          </button>
        </li>
        {runs.map(run => {
          const selected = selectedRunId === run.id;
          const firstSeq = firstSeqByHash.get(run.manifest.manifestHash);
          const sameConfig = firstSeq !== undefined && firstSeq !== run.seq;
          const renaming = renamingId === run.id;
          return (
            <li key={run.id} className="qs-run-history-item">
              {renaming ? (
                <div className="qs-run-history-row qs-run-history-row-selected qs-run-history-renaming">
                  <span className="qs-run-history-row-main">
                    <input
                      className="qs-run-history-rename"
                      aria-label={`New name for run ${run.seq}`}
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitRename(run.id); }
                        else if (e.key === 'Escape') { e.preventDefault(); cancelRename(); }
                      }}
                    />
                    <button
                      type="button"
                      className="qs-run-history-action"
                      title="Save name"
                      aria-label={`Save name for run ${run.seq}`}
                      onClick={() => commitRename(run.id)}
                    >✓</button>
                    <button
                      type="button"
                      className="qs-run-history-action"
                      title="Cancel rename"
                      aria-label={`Cancel rename for run ${run.seq}`}
                      onClick={cancelRename}
                    >✕</button>
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  className={selected ? 'qs-run-history-row qs-run-history-row-selected' : 'qs-run-history-row'}
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => onSelect(run.id)}
                  title={sameConfig ? `Same configuration as #${firstSeq}` : undefined}
                >
                  <span className="qs-run-history-row-main">
                    <span className="qs-run-history-name">
                      #{run.seq} · {runLabel(run)}
                      {run.note ? (
                        <span
                          className="qs-run-history-note-indicator"
                          title={run.note}
                          aria-label={`Run ${run.seq} has a note`}
                        >✎</span>
                      ) : null}
                    </span>
                    <span className="qs-run-history-time">{run.finishedAt.slice(0, 10)} {run.finishedAt.slice(11, 19)} UTC</span>
                  </span>
                  <span className={statusBadge(run.status)}>{run.status}</span>
                  <RunStats run={run} />
                </button>
              )}
              <span className="qs-run-history-actions">
                <button type="button" className="qs-run-history-action" title="Rename this run" aria-label={`Rename run ${run.seq}`} onClick={() => startRename(run)}>✎</button>
                <button type="button" className="qs-run-history-action" title="Restore this run into the editor and re-run" aria-label={`Restore run ${run.seq}`} onClick={() => onRestore(run)}>↺</button>
                <button type="button" className="qs-run-history-action" title="Export run manifest (JSON)" aria-label={`Export run ${run.seq}`} onClick={() => onExport(run)}>⭳</button>
                <button type="button" className="qs-run-history-action" title="Export run summary (CSV)" aria-label={`Export CSV for run ${run.seq}`} onClick={() => onExport(run, 'csv')}>CSV</button>
                <button type="button" className="qs-run-history-action qs-run-history-action-danger" title="Delete this run" aria-label={`Delete run ${run.seq}`} onClick={() => onDelete(run.id)}><TrashIcon /></button>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
