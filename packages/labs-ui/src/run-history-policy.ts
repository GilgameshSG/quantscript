// ── Run history write policy ───────────────────────────────────────────────────
// Pure reducer deciding what a worker completion writes to history. Keeping it
// pure makes the whole policy testable without React or a DOM.
//
//   indicator run (no report, no errors) → skip
//   reason 'history' (pan re-execution)  → update the active run in place
//   reason 'run1' / 'inputs'             → append a new record
//   failed run                           → append/update with status 'failed'
//
// Failed runs belong in history (QuantConnect lists them, MT5 marks them red);
// pan re-executions widen the same logical run rather than flooding the list.

import type { CandleSeries } from '@quantscript/lang';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { computeHash } from '@quantscript/lang';
import type { ChartSelection } from './use-playground';
import type { ExecutionEndPayload, InputOverrides, RunReason } from './execution-protocol';
import type { WindowSelection } from './chart-window';
import type { BrokerConfigFormState } from './broker-config';
import {
  buildDataFingerprint,
  buildRunArtifacts,
  buildRunRecord,
  newRunId,
  stripArtifacts,
  type RunArtifacts,
  type RunRecord,
  type RunRecordStatus,
} from './run-record';

export type HistoryWrite =
  | { mode: 'append'; record: RunRecord }
  | { mode: 'update'; id: string; patch: Partial<RunRecord> }
  | { mode: 'skip' };

export interface PostedRun {
  code: string;
  startedAt: string;
  generation: number;
}

export interface RunWriteContext {
  scope: string;
  /** The run handed to the worker (null for pan re-executions / before any run). */
  posted: PostedRun | null;
  /** Last Run1 code (runCodeRef) — the cached AST a pan re-execution replays. */
  code: string | null;
  selection: ChartSelection;
  requestedWindow: { preset: string; selection: WindowSelection };
  inputs: InputOverrides;
  series: CandleSeries | null;
  meta?: { title?: string; scriptId?: string; brokerForm?: BrokerConfigFormState };
  /** This run's console lines at completion (used for the failed-run tail). */
  consoleLines?: readonly { line: string; level: string }[];
  activeRecord: RunRecord | null;
  nextSeq: number;
  finishedAt: string;
}

const SKIP: HistoryWrite = { mode: 'skip' };

function actualRangeOf(series: CandleSeries | null): { from: number; to: number; barCount: number } {
  const candles = series?.candles ?? [];
  return {
    from: candles.length > 0 ? candles[0].time : 0,
    to: candles.length > 0 ? candles[candles.length - 1].time : 0,
    barCount: candles.length,
  };
}

function historyUpdate(ev: ExecutionEndPayload, ctx: RunWriteContext): HistoryWrite {
  // A newer run already handed to the worker owns the next record; a late pan
  // completion must not patch it.
  if (ctx.posted != null) return SKIP;
  const active = ctx.activeRecord;
  if (!active || !ctx.code) return SKIP;
  if (active.manifest.codeHash !== computeHash(ctx.code)) return SKIP;
  return {
    mode: 'update',
    id: active.id,
    patch: {
      finishedAt: ctx.finishedAt,
      summary: ev.report ? stripArtifacts(ev.report) : active.summary,
      status: ev.errorCount > 0 ? 'error' : 'ok',
      errorCount: ev.errorCount,
      executionTimeMs: ev.executionTimeMs,
      manifest: {
        ...active.manifest,
        data: buildDataFingerprint(ctx.series, ctx.selection.datasource),
        actualRange: actualRangeOf(ctx.series),
        requestedWindow: ctx.requestedWindow,
      },
    },
  };
}

export function decideExecutionWrite(ev: ExecutionEndPayload, ctx: RunWriteContext): HistoryWrite {
  if (!ev.report && ev.errorCount === 0) return SKIP; // indicator run
  if (ev.reason === 'history') return historyUpdate(ev, ctx);
  if (!ctx.posted) return SKIP;
  return {
    mode: 'append',
    record: buildRunRecord({
      id: newRunId(),
      scope: ctx.scope,
      seq: ctx.nextSeq,
      reason: ev.reason,
      startedAt: ctx.posted.startedAt,
      finishedAt: ctx.finishedAt,
      code: ctx.posted.code,
      selection: ctx.selection,
      requestedWindow: ctx.requestedWindow,
      inputs: ctx.inputs,
      brokerForm: ctx.meta?.brokerForm,
      title: ctx.meta?.title,
      scriptId: ctx.meta?.scriptId,
      series: ctx.series,
      report: ev.report,
      errorCount: ev.errorCount,
      executionTimeMs: ev.executionTimeMs,
      status: ev.errorCount > 0 ? 'error' : 'ok',
    }),
  };
}

export function decideFailureWrite(
  ev: { reason: RunReason; status: string },
  ctx: RunWriteContext,
): HistoryWrite {
  if (ev.reason === 'history') {
    if (ctx.posted != null) return SKIP;
    const active = ctx.activeRecord;
    if (!active || !ctx.code || active.manifest.codeHash !== computeHash(ctx.code)) return SKIP;
    return {
      mode: 'update',
      id: active.id,
      patch: { status: 'failed', failureReason: ev.status, finishedAt: ctx.finishedAt },
    };
  }
  if (!ctx.posted) return SKIP;
  return {
    mode: 'append',
    record: buildRunRecord({
      id: newRunId(),
      scope: ctx.scope,
      seq: ctx.nextSeq,
      reason: ev.reason,
      startedAt: ctx.posted.startedAt,
      finishedAt: ctx.finishedAt,
      code: ctx.posted.code,
      selection: ctx.selection,
      requestedWindow: ctx.requestedWindow,
      inputs: ctx.inputs,
      brokerForm: ctx.meta?.brokerForm,
      title: ctx.meta?.title,
      scriptId: ctx.meta?.scriptId,
      series: ctx.series,
      report: null,
      errorCount: 0,
      executionTimeMs: 0,
      status: 'failed',
      failureReason: ev.status,
    }),
  };
}

function sortNewestFirst(records: RunRecord[]): RunRecord[] {
  return records.sort((a, b) =>
    a.finishedAt < b.finishedAt ? 1 : a.finishedAt > b.finishedAt ? -1 : b.seq - a.seq,
  );
}

/** Attach the lazy artifacts to a decided write. For append, the record is
 *  cloned with `hasArtifacts` flipped and its `bytes` recomputed; for update the
 *  patch carries `hasArtifacts` and the hook recomputes bytes on the merged
 *  record. Policy stays pure — capture is a separate pure step. */
export function attachArtifacts(
  write: HistoryWrite,
  report: LabsReportModel | null,
  consoleLines: readonly { line: string; level: string }[] = [],
  status: RunRecordStatus = 'ok',
): { write: HistoryWrite; artifacts: RunArtifacts | null } {
  if (write.mode === 'skip') return { write, artifacts: null };
  if (write.mode === 'append') {
    const artifacts = buildRunArtifacts(write.record.id, report, consoleLines, status);
    if (!artifacts) return { write, artifacts: null };
    const record: RunRecord = { ...write.record, hasArtifacts: true };
    record.bytes = JSON.stringify(record).length;
    return { write: { mode: 'append', record }, artifacts };
  }
  const artifacts = buildRunArtifacts(write.id, report, consoleLines, status);
  if (!artifacts) return { write, artifacts: null };
  return {
    write: { mode: 'update', id: write.id, patch: { ...write.patch, hasArtifacts: true } },
    artifacts,
  };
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