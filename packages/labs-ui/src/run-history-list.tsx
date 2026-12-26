"use client";

import type { LabsReportModel } from '@quantscript/sim-broker';

export interface RunHistoryEntry {
  id: number;
  finishedAt: string;
  report: LabsReportModel;
}

interface RunHistoryListProps {
  runs: RunHistoryEntry[];
  selectedRunId: number | null;
  latestReport: LabsReportModel | null;
  /** null selects the live "Latest result". */
  onSelect: (id: number | null) => void;
}

function runLabel(report: LabsReportModel): string {
  return report.runParameters?.strategy || report.symbol;
}

function pnlClass(netProfit: number): string {
  return netProfit < 0 ? 'qs-run-history-pnl qs-run-history-loss' : 'qs-run-history-pnl qs-run-history-gain';
}

function RunStats({ report }: { report: LabsReportModel }) {
  return (
    <span className="qs-run-history-stats">
      <span className={pnlClass(report.netProfit)}>{report.netProfit.toFixed(2)}</span>
      <span className="qs-run-history-trades">{report.totalTrades} trades</span>
    </span>
  );
}

export function RunHistoryList({ runs, selectedRunId, latestReport, onSelect }: RunHistoryListProps) {
  const latestSelected = selectedRunId === null || !runs.some(run => run.id === selectedRunId);
  return (
    <div className="qs-run-history">
      {runs.length === 0 && (
        <div className="qs-accordion-hint">Completed backtests appear here (last 10).</div>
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
              <RunStats report={latestReport} />
            ) : (
              <span className="qs-run-history-stats qs-run-history-live">Live report of the last run</span>
            )}
          </button>
        </li>
        {runs.map(run => {
          const selected = selectedRunId === run.id;
          return (
            <li key={run.id}>
              <button
                type="button"
                className={selected ? 'qs-run-history-row qs-run-history-row-selected' : 'qs-run-history-row'}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onSelect(run.id)}
              >
                <span className="qs-run-history-row-main">
                  <span className="qs-run-history-name">#{run.id} · {runLabel(run.report)}</span>
                  <span className="qs-run-history-time">{run.finishedAt.slice(11, 19)} UTC</span>
                </span>
                <RunStats report={run.report} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
