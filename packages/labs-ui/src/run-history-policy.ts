// ── Run history save policy ───────────────────────────────────────────────────
// History is explicit-save only: executions, input edits, pan re-execution and
// failures never write on their own. A completed run is captured in memory and
// persisted only when the user clicks Save Run. This module turns that capture
// into a manifest-first RunRecord + lazy artifacts (pure, testable).

import type { CandleSeries } from '@quantscript/lang';
import type { LabsReportModel } from '@quantscript/sim-broker';
import type { ChartSelection } from './use-playground';
import type { InputOverrides, RunReason } from './execution-protocol';
import type { WindowSelection } from './chart-window';
import type { BrokerConfigFormState } from './broker-config';
import {
  buildRunArtifacts,
  buildRunRecord,
  newRunId,
  type RunArtifacts,
  type RunRecord,
  type RunRecordStatus,
} from './run-record';

export type HistoryWrite =
  | { mode: 'append'; record: RunRecord }
  | { mode: 'update'; id: string; patch: Partial<RunRecord> }
  | { mode: 'skip' };

/** Everything needed to persist the latest completed run when the user clicks
 *  Save Run. Captured at completion so later editor edits cannot change what
 *  gets saved. */
export interface RunCapture {
  reason: RunReason;
  code: string;
  startedAt: string;
  finishedAt: string;
  selection: ChartSelection;
  requestedWindow: { preset: string; selection: WindowSelection };
  inputs: InputOverrides;
  series: CandleSeries | null;
  meta?: { title?: string; scriptId?: string; brokerForm?: BrokerConfigFormState };
  report: LabsReportModel | null;
  status: RunRecordStatus;
  errorCount: number;
  executionTimeMs: number;
  failureReason?: string;
  consoleLines: readonly { line: string; level: string }[];
}

/** Build the RunRecord and lazy artifacts for an explicit Save Run click. */
export function buildSavedRun(
  capture: RunCapture,
  opts: { scope: string; seq: number },
): { record: RunRecord; artifacts: RunArtifacts | null } {
  const base = buildRunRecord({
    id: newRunId(),
    scope: opts.scope,
    seq: opts.seq,
    reason: capture.reason,
    startedAt: capture.startedAt,
    finishedAt: capture.finishedAt,
    code: capture.code,
    selection: capture.selection,
    requestedWindow: capture.requestedWindow,
    inputs: capture.inputs,
    brokerForm: capture.meta?.brokerForm,
    title: capture.meta?.title,
    scriptId: capture.meta?.scriptId,
    series: capture.series,
    report: capture.report,
    errorCount: capture.errorCount,
    executionTimeMs: capture.executionTimeMs,
    status: capture.status,
    failureReason: capture.failureReason,
    rangeWarnings: capture.consoleLines.filter(({ level, line }) => level === 'warn' && /^⚠ Window /.test(line)).slice(-4).map(({ line }) => line),
  });
  const artifacts = buildRunArtifacts(base.id, capture.report, capture.consoleLines, capture.status);
  if (!artifacts) return { record: base, artifacts: null };
  const record: RunRecord = { ...base, hasArtifacts: true };
  record.bytes = JSON.stringify(record).length;
  return { record, artifacts };
}

function sortNewestFirst(records: RunRecord[]): RunRecord[] {
  return records.sort((a, b) =>
    a.finishedAt < b.finishedAt ? 1 : a.finishedAt > b.finishedAt ? -1 : b.seq - a.seq,
  );
}

/** Pure state transition used by the hook: apply a write, drop evicted ids. */
export function applyWrite(records: RunRecord[], write: HistoryWrite, evicted: string[]): RunRecord[] {
  const evictedSet = new Set(evicted);
  let next = records.filter(r => !evictedSet.has(r.id));
  if (write.mode === 'append') {
    next = [write.record, ...next.filter(r => r.id !== write.record.id)];
  } else if (write.mode === 'update') {
    next = next.map(r => (r.id === write.id ? { ...r, ...write.patch } : r));
  }
  return sortNewestFirst(next);
}
