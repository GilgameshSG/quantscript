// ── Run record schema ──────────────────────────────────────────────────────────
// A run is a manifest-first record: everything needed to reproduce it (code
// snapshot + hash, resolved inputs, simulator/broker config, datasource, window,
// data fingerprint) plus a metrics-only summary. Heavy artifacts (equity curve,
// trades, console) live in a separate store and are optional. Pure module — no
// React, no DOM except the explicit browser-only download helper.

import type { LabsReportModel } from '@quantscript/sim-broker';
import type { CandleSeries } from '@quantscript/lang';
import { computeHash, computeObjectHash } from '@quantscript/lang';
import type { ChartSelection } from './use-playground';
import type { InputOverrides, RunReason } from './execution-protocol';
import type { WindowSelection } from './chart-window';
import type { BrokerConfigFormState } from './broker-config';

export const RUN_RECORD_SCHEMA_VERSION = 1;

export type RunRecordStatus = 'ok' | 'error' | 'failed';
export type RunKind = 'strategy' | 'indicator';

/** Identity of the exact candles a run executed over. No reference platform pins
 *  data version; this fingerprint is what makes a stored run honestly reproducible. */
export interface DataFingerprint {
  symbol: string;
  timeframe: string;
  /** Toolbar datasource id (ChartSelection.datasource). */
  datasource: string;
  /** CandleSeries.source — provider id baked into the series. */
  source: string;
  /** Unix seconds; 0 when the series is empty. */
  firstTime: number;
  lastTime: number;
  barCount: number;
  /** FNV-1a over `time:close` pairs of every loaded bar (order-sensitive). */
  checksum: string;
  /** CandleSeries.fetchTime (Unix s) — when the data was fetched. */
  fetchTime: number;
}

/** Everything needed to reproduce the run, even with no artifacts stored. */
export interface RunManifest {
  schemaVersion: 1;
  code: string;
  codeHash: string;
  title?: string;
  scriptId?: string;
  selection: ChartSelection;
  requestedWindow: { preset: string; selection: WindowSelection };
  inputs: InputOverrides;
  resolvedInputs: Record<string, number | boolean | string | null>;
  simulator: Record<string, unknown>;
  brokerForm?: BrokerConfigFormState;
  data: DataFingerprint;
  actualRange: { from: number; to: number; barCount: number };
  manifestHash: string;
}

/** Metrics-only report: equityCurve/closedTrades stripped at build time. */
export type RunSummary = Omit<LabsReportModel, 'equityCurve' | 'closedTrades'>;

type EquityPoint = NonNullable<LabsReportModel['equityCurve']>[number];
type ClosedTrade = NonNullable<LabsReportModel['closedTrades']>[number];

/** Phase 2: optional, lazily loaded, stored separately from the manifest. */
export interface RunArtifacts {
  schemaVersion: 1;
  runId: string;
  equityCurve?: EquityPoint[];
  closedTrades?: ClosedTrade[];
  consoleTail?: { line: string; level: string }[];
}

export interface RunRecord {
  schemaVersion: 1;
  id: string;
  scope: string;
  seq: number;
  kind: RunKind;
  status: RunRecordStatus;
  reason: RunReason;
  startedAt: string;
  finishedAt: string;
  failureReason?: string;
  rangeWarnings?: string[];
  errorCount: number;
  executionTimeMs: number;
  manifest: RunManifest;
  summary: RunSummary | null;
  bytes: number;
  hasArtifacts: boolean;
  /** User rename; overrides the manifest-derived label in the history list. */
  name?: string;
  /** User note attached to the run. */
  note?: string;
}

export function newRunId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildDataFingerprint(series: CandleSeries | null, datasource: string): DataFingerprint {
  const candles = series?.candles ?? [];
  const checksum = computeHash(candles.map(c => `${c.time}:${c.close}`).join('|'));
  return {
    symbol: series?.instrument.symbol ?? '',
    timeframe: series?.timeframe ?? '',
    datasource,
    source: series?.source ?? '',
    firstTime: candles.length > 0 ? candles[0].time : 0,
    lastTime: candles.length > 0 ? candles[candles.length - 1].time : 0,
    barCount: candles.length,
    checksum,
    fetchTime: series?.fetchTime ?? 0,
  };
}

export function stripArtifacts(report: LabsReportModel): RunSummary {
  const { equityCurve: _equity, closedTrades: _trades, ...summary } = report;
  return summary;
}

/** Keep every error/warn line plus the most recent other lines up to `max`,
 *  in chronological order. If error/warn lines alone exceed the cap, the most
 *  recent ones win. */
export function buildConsoleTail(
  lines: readonly { line: string; level: string }[],
  max = 200,
): { line: string; level: string }[] {
  if (lines.length <= max) return lines.map(({ line, level }) => ({ line, level }));
  const keep = new Set<number>();
  const prized: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].level === 'error' || lines[i].level === 'warn') prized.push(i);
  }
  const prizedToKeep = prized.length > max ? prized.slice(prized.length - max) : prized;
  for (const i of prizedToKeep) keep.add(i);
  for (let i = lines.length - 1; i >= 0 && keep.size < max; i--) keep.add(i);
  const out: { line: string; level: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (keep.has(i)) out.push({ line: lines[i].line, level: lines[i].level });
  }
  return out;
}

/** Capture the lazy artifacts for a run: equity curve + closed trades from the
 *  report, and a console tail for non-ok runs. Returns null when there is
 *  nothing worth storing. */
export function buildRunArtifacts(
  runId: string,
  report: LabsReportModel | null,
  consoleLines: readonly { line: string; level: string }[] = [],
  status: RunRecordStatus = 'ok',
): RunArtifacts | null {
  const artifacts: RunArtifacts = { schemaVersion: 1, runId };
  let has = false;
  const curve = report?.equityCurve;
  if (curve && curve.length > 0) {
    artifacts.equityCurve = curve;
    has = true;
  }
  if (report && report.closedTrades !== undefined) {
    artifacts.closedTrades = report.closedTrades;
    has = true;
  }
  if (status !== 'ok') {
    const tail = buildConsoleTail(consoleLines);
    if (tail.length > 0) {
      artifacts.consoleTail = tail;
      has = true;
    }
  }
  return has ? artifacts : null;
}

/** Reattach lazily loaded artifacts to a metrics-only summary for display. */
export function mergeArtifacts(summary: RunSummary | null, artifacts: RunArtifacts | null): LabsReportModel | null {
  if (!summary) return null;
  if (!artifacts) return summary;
  return {
    ...summary,
    ...(artifacts.equityCurve !== undefined ? { equityCurve: artifacts.equityCurve } : {}),
    ...(artifacts.closedTrades !== undefined ? { closedTrades: artifacts.closedTrades } : {}),
  };
}

export interface BuildRunRecordInput {
  id: string;
  scope: string;
  seq: number;
  reason: RunReason;
  startedAt: string;
  finishedAt: string;
  code: string;
  selection: ChartSelection;
  requestedWindow: { preset: string; selection: WindowSelection };
  inputs: InputOverrides;
  brokerForm?: BrokerConfigFormState;
  title?: string;
  scriptId?: string;
  series: CandleSeries | null;
  report: LabsReportModel | null;
  errorCount: number;
  executionTimeMs: number;
  status: RunRecordStatus;
  failureReason?: string;
  rangeWarnings?: string[];
}

export function buildRunRecord(input: BuildRunRecordInput): RunRecord {
  const codeHash = computeHash(input.code);
  const data = buildDataFingerprint(input.series, input.selection.datasource);
  const candles = input.series?.candles ?? [];
  const actualRange = {
    from: candles.length > 0 ? candles[0].time : 0,
    to: candles.length > 0 ? candles[candles.length - 1].time : 0,
    barCount: candles.length,
  };
  const resolvedInputs = input.report?.runParameters?.inputs ?? {};
  const simulator = input.report?.runParameters?.simulator ?? {};

  // Hash the reproduction core only — display/restore metadata (title, scriptId,
  // brokerForm) and the version are excluded so equal configs hash equal.
  const core = {
    code: input.code,
    codeHash,
    selection: input.selection,
    requestedWindow: input.requestedWindow,
    inputs: input.inputs,
    resolvedInputs,
    simulator,
    data,
    actualRange,
  };
  const manifest: RunManifest = {
    schemaVersion: RUN_RECORD_SCHEMA_VERSION,
    code: input.code,
    codeHash,
    title: input.title,
    scriptId: input.scriptId,
    selection: input.selection,
    requestedWindow: input.requestedWindow,
    inputs: input.inputs,
    resolvedInputs,
    simulator,
    brokerForm: input.brokerForm,
    data,
    actualRange,
    manifestHash: computeObjectHash(core),
  };

  const record: RunRecord = {
    schemaVersion: RUN_RECORD_SCHEMA_VERSION,
    id: input.id,
    scope: input.scope,
    seq: input.seq,
    kind: 'strategy',
    status: input.status,
    reason: input.reason,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    failureReason: input.failureReason,
    ...(input.rangeWarnings?.length ? { rangeWarnings: input.rangeWarnings } : {}),
    errorCount: input.errorCount,
    executionTimeMs: input.executionTimeMs,
    manifest,
    summary: input.report ? stripArtifacts(input.report) : null,
    bytes: 0,
    hasArtifacts: false,
  };
  record.bytes = JSON.stringify(record).length;
  return record;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNum(v: unknown): v is number {
  return typeof v === 'number';
}

/** Field-level validation. Wrong version or missing core fields → null (nothing
 *  persisted today, so no migration). Tolerates unknown fields and non-finite
 *  numbers — IndexedDB structuredClone preserves Infinity/undefined. */
export function parseRunRecord(raw: unknown): RunRecord | null {
  if (!isPlainObject(raw)) return null;
  if (raw.schemaVersion !== RUN_RECORD_SCHEMA_VERSION) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (typeof raw.scope !== 'string') return null;
  if (!isNum(raw.seq) || !Number.isFinite(raw.seq)) return null;
  if (raw.kind !== 'strategy' && raw.kind !== 'indicator') return null;
  if (raw.status !== 'ok' && raw.status !== 'error' && raw.status !== 'failed') return null;
  if (raw.reason !== 'run1' && raw.reason !== 'inputs' && raw.reason !== 'history') return null;
  if (typeof raw.finishedAt !== 'string' || typeof raw.startedAt !== 'string') return null;
  if (!isNum(raw.errorCount) || !isNum(raw.executionTimeMs)) return null;
  if (typeof raw.hasArtifacts !== 'boolean' || !isNum(raw.bytes)) return null;
  if (raw.name !== undefined && typeof raw.name !== 'string') return null;
  if (raw.note !== undefined && typeof raw.note !== 'string') return null;

  const m = raw.manifest;
  if (!isPlainObject(m)) return null;
  if (m.schemaVersion !== RUN_RECORD_SCHEMA_VERSION) return null;
  if (typeof m.code !== 'string' || typeof m.codeHash !== 'string') return null;
  if (typeof m.manifestHash !== 'string') return null;
  if (!isPlainObject(m.selection)) return null;
  if (!isPlainObject(m.requestedWindow) || !isPlainObject(m.requestedWindow.selection)) return null;
  if (!isPlainObject(m.inputs) || !isPlainObject(m.resolvedInputs) || !isPlainObject(m.simulator)) return null;
  const d = m.data;
  if (!isPlainObject(d)) return null;
  if (!isNum(d.firstTime) || !isNum(d.lastTime) || !isNum(d.barCount) || typeof d.checksum !== 'string') return null;
  if (!isPlainObject(m.actualRange) || !isNum(m.actualRange.barCount)) return null;

  if (raw.summary !== null) {
    if (!isPlainObject(raw.summary)) return null;
    if (!isNum(raw.summary.netProfit) || !isNum(raw.summary.totalTrades)) return null;
  }
  return raw as unknown as RunRecord;
}

/** JSON export normalizes non-finite numbers to null (Infinity → null). This is
 *  the only normalization point; stored records keep Infinity via structuredClone. */
export function serializeRunRecordForExport(record: RunRecord): string {
  return JSON.stringify(record, (_key, value) =>
    typeof value === 'number' && !Number.isFinite(value) ? null : value,
  );
}

/** Browser-only anchor download of the self-contained manifest + summary. */
export function serializeRunSummaryCsv(record: RunRecord): string {
  const { manifest, summary } = record;
  const rows: Array<[string, string | number | undefined]> = [
    ['run_id', record.id], ['run_number', record.seq],
    ['requested_window', JSON.stringify(manifest.requestedWindow)],
    ['loaded_from_epoch_seconds', manifest.actualRange.from], ['loaded_to_epoch_seconds', manifest.actualRange.to],
    ['loaded_bars', manifest.actualRange.barCount],
    ['range_warnings', record.rangeWarnings?.join(' | ')],
    ['initial_capital', summary?.initialCapital], ['final_equity', summary?.finalEquity],
    ['closed_net_pnl', summary?.netProfit], ['closed_trade_count', summary?.totalTrades],
    ['open_price_pnl', summary?.openPnl], ['open_swap', summary?.openSwap],
    ['open_entry_fees', summary?.openCommission], ['open_position_count', summary?.openPositionCount],
    ['open_positions', summary?.openTrades ? JSON.stringify(summary.openTrades) : undefined],
    ['end_of_data_auto_close_count', summary?.endOfDataAutoCloseCount],
  ];
  const cell = (value: string | number | undefined) => {
    const text = typeof value === 'string' && /^[=+@\-\t\r]/.test(value) ? "'" + value : String(value ?? '');
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return [['field', 'value'], ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function downloadRunManifest(record: RunRecord, format: 'json' | 'csv' = 'json'): void {
  if (typeof document === 'undefined') return;
  const content = format === 'csv' ? serializeRunSummaryCsv(record) : serializeRunRecordForExport(record);
  const blob = new Blob([content], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `run-${record.seq}-${record.manifest.codeHash}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}