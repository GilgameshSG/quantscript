// ── Run restore planner ────────────────────────────────────────────────────────
// Pure planner that turns a stored RunRecord back into workbench state, mirroring
// the session restore chain. The workbench applies the plan through the existing
// helpers (restoreWindow / sanitizeBrokerForm / formToOverride / reloadChart / run1).
// A run is only auto-re-run when its data source can actually supply the candles
// and its broker config validates — never with a config that differs from the manifest.

import type { StrategyConfig } from '@quantscript/sim-broker';
import type { LabsDataSource } from './data-source';
import {
  restoreWindow,
  type RestoreWindowResult,
  type SessionWindow,
} from './chart-window';
import {
  overrideToForm,
  sanitizeBrokerForm,
  validateBrokerForm,
  type BrokerConfigFormState,
} from './broker-config';
import { DEFAULT_VIEW_BARS, type ChartSelection } from './use-playground';
import type { InputOverrides } from './execution-protocol';
import type { RunRecord } from './run-record';

export interface RestoreHost {
  dataSources: LabsDataSource[];
  symbols: readonly string[];
  timeframes: readonly string[];
  barsOptions: readonly number[];
  viewBars?: number;
  nowSec: number;
}

export interface RestorePlan {
  selection: Partial<ChartSelection>;
  window: RestoreWindowResult;
  brokerForm: BrokerConfigFormState;
  brokerErrors: Record<string, string>;
  inputs: InputOverrides;
  code: string;
  title?: string;
  canRun: boolean;
  notes: { line: string; level: string }[];
}

function toSessionWindow(manifest: RunRecord['manifest']): SessionWindow {
  const sel = manifest.requestedWindow.selection;
  const sw: SessionWindow = { preset: manifest.requestedWindow.preset };
  if (sel.kind === 'bars') sw.bars = sel.bars;
  if (sel.kind === 'range') {
    sw.from = sel.from;
    sw.to = sel.to;
  }
  return sw;
}

export function planRunRestore(record: RunRecord, host: RestoreHost): RestorePlan {
  const manifest = record.manifest;
  const notes: { line: string; level: string }[] = [];

  const recordedSource = host.dataSources.find(d => d.id === manifest.selection.datasource);
  const source = recordedSource ?? host.dataSources[0];
  const datasourceFound = recordedSource != null;
  if (!datasourceFound) {
    notes.push({
      line: `⚠ Restore: data source "${manifest.selection.datasource}" is no longer available — using ${source?.label ?? 'the default source'}. Load the right data and run again.`,
      level: 'warn',
    });
  }
  const sourceKind = source?.kind ?? 'query';

  const selection: Partial<ChartSelection> = { datasource: source?.id ?? manifest.selection.datasource };
  if (sourceKind === 'query') {
    if (host.symbols.includes(manifest.selection.symbol)) selection.symbol = manifest.selection.symbol;
    if (host.timeframes.includes(manifest.selection.timeframe)) selection.timeframe = manifest.selection.timeframe;
  }

  const window = restoreWindow(
    toSessionWindow(manifest),
    undefined,
    host.barsOptions,
    sourceKind,
    host.nowSec,
    host.viewBars ?? DEFAULT_VIEW_BARS,
  );
  if (window.note) notes.push(window.note);

  const rawForm = manifest.brokerForm ?? overrideToForm(manifest.simulator as Partial<StrategyConfig>);
  const brokerForm = sanitizeBrokerForm(rawForm);
  const brokerErrors = validateBrokerForm(brokerForm);
  if (Object.keys(brokerErrors).length > 0) {
    notes.push({ line: '⚠ Restore: stored broker settings are invalid — fix them in the Sim Broker panel before running.', level: 'warn' });
  }
  if (sourceKind === 'file') {
    notes.push({ line: '⚠ Restore: this run used a local file. Load the matching CSV/parquet, then press Run1 — file candles cannot be restored automatically.', level: 'info' });
  }

  const canRun = datasourceFound && sourceKind !== 'file' && Object.keys(brokerErrors).length === 0;

  return {
    selection,
    window,
    brokerForm,
    brokerErrors,
    inputs: manifest.inputs,
    code: manifest.code,
    title: manifest.title,
    canRun,
    notes,
  };
}