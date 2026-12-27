// ── @quantscript/labs-ui — public surface ──────────────────────────────────────
// Shared browser labs workbench. Host shells inject candle sources (LabsDataSource)
// and own editor source/title plus any cloud-save/auth dialogs. This package never
// imports a broker adapter or any host-framework code.

export { LabsWorkbench } from './labs-workbench';
export type { LabsWorkbenchHandle, LabsWorkbenchProps } from './labs-workbench';

export {
  usePlayground,
  LEVEL_RANK,
  DEFAULT_CHART_SYMBOLS,
  DEFAULT_CHART_TIMEFRAMES,
  DEFAULT_VIEW_BARS,
  VIEW_BARS_OPTIONS,
} from './use-playground';
export type {
  UsePlaygroundReturn,
  LabsConfig,
  ChartSelection,
  ConsoleEntry,
  InputOverrides,
} from './use-playground';

export type { LabsDataSource, CandleQuery } from './data-source';

export type {
  WindowSelection,
  BarsWindow,
  AllWindow,
  RangeWindow,
  WindowPresetId,
  WindowPreset,
  SessionWindow,
} from './chart-window';
export { MAX_WINDOW_BARS, QUERY_WINDOW_PRESETS, FILE_WINDOW_PRESETS } from './chart-window';

export { loadLabsSession, saveLabsSession, clearLabsSession } from './session';
export type { LabsSession } from './session';

export { EditorPanel } from './editor-panel';
export { EditorToolbar } from './editor-toolbar';
export { ConsolePanel } from './console-panel';
export { InputsForm } from './input-panel';
export { SimBrokerPanel } from './sim-broker-panel';
export { AccordionSection } from './accordion-section';
export { ReportPane } from './report-pane';
export { EXAMPLE_SCRIPT, EXAMPLE_SCRIPT_TITLE } from './example-script';

export { RunHistoryList } from './run-history-list';
export type {
  RunRecord,
  RunManifest,
  RunSummary,
  RunArtifacts,
  DataFingerprint,
  RunRecordStatus,
  RunKind,
} from './run-record';
export { parseRunRecord, downloadRunManifest, RUN_RECORD_SCHEMA_VERSION } from './run-record';
export { buildConsoleTail, buildRunArtifacts, mergeArtifacts } from './run-record';
export type { RunHistoryStore, PutResult, RetentionLimits } from './run-history-store';
export { createMemoryRunHistoryStore, DEFAULT_RETENTION } from './run-history-store';
export { createIdbRunHistoryStore } from './run-history-idb';