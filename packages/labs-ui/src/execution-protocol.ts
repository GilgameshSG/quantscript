/**
 * Wire protocol between the labs main thread and the execution worker.
 *
 * Types only — no runtime code, no React/DOM/worker globals. Shared by the
 * worker-side execution core, the main-side worker client, and the hook. Only
 * plain-JSON values cross the port: resolved candle series/bars, flat report
 * models, and per-frame plot deltas. Function-valued host sources never cross.
 */
import type {
  Candle,
  CandleSeries,
  ScriptMetadata,
  ChartData,
  TradeEvent,
  InputDefinition,
  JournalOutput,
} from '@quantscript/lang';
import type { LabsReportModel, StrategyConfig } from '@quantscript/sim-broker';

/** Toolbar input overrides keyed by input id/title. */
export type InputOverrides = Record<string, number | boolean | string>;

/** Why a run happened. 'history' marks a pan-triggered re-execution. */
export type RunReason = 'run1' | 'inputs' | 'history';

export interface ConsoleLine {
  line: string;
  level: string;
}

/** One plot's value at a frame. Only defined values are sent; NaN is allowed. */
export interface FramePlotDelta {
  title: string;
  value: number;
}

/** Per-frame plot deltas. frameIndex < plot.values.length on the worker side. */
export interface FrameDelta {
  frameIndex: number;
  plots: FramePlotDelta[];
}

// ── Main → worker requests ──────────────────────────────────────────────────

export type LabsWorkerRequest =
  | { type: 'init'; series: CandleSeries | null; overrides: InputOverrides; brokerConfig?: Partial<StrategyConfig> | null }
  | { type: 'setCandles'; series: CandleSeries }
  | { type: 'prependCandles'; bars: Candle[] } // re-executes iff a cached AST exists
  | { type: 'run'; code: string } // full reset + parse + sanitize + execute
  | { type: 'applyOverrides'; overrides: InputOverrides } // light reset + re-execute cached AST
  | { type: 'primeOverrides'; overrides: InputOverrides } // registry only, no execution
  | { type: 'setBrokerConfig'; config: Partial<StrategyConfig> | null } // stored, applies on next execution
  | { type: 'getJournal'; requestId: number };

// ── Worker → main events ────────────────────────────────────────────────────

/** Effective execution axis model names read from the engine after a run. */
export interface BrokerAxesPayload {
  strategyName: string;
  position: string;
  fill: string;
  fee: string;
  margin: string;
  stopOutLevel: number;
}

/** One symbol declared in candles({ instruments }), as resolved for the run. */
export interface DeclaredSymbolPayload {
  symbol: string;
  contractSize: number;
  point: number;
  digits: number;
  lotStep: number;
  minLot: number;
  maxLot: number;
  assetClass: string;
  isCfd: boolean;
}

/** Flat execution-end payload read from the real FrameModel at run completion. */
export interface ExecutionEndPayload {
  reason: RunReason;
  metadata: ScriptMetadata | null;
  chart: ChartData;
  trades: TradeEvent[];
  inputDefinitions: InputDefinition[];
  errorCount: number;
  framesExecuted: number;
  totalFrames: number;
  executionTimeMs: number;
  report: LabsReportModel | null;
  hasCachedAst: boolean;
  journalEventCount: number;
  /** Effective strategy axes from the engine that ran (absent for indicator runs). */
  brokerAxes?: BrokerAxesPayload;
  /** Symbols the script declared in candles({ instruments }); empty when none. */
  declaredSymbols?: DeclaredSymbolPayload[];
}

export type LabsWorkerEvent =
  | { type: 'console'; lines: ConsoleLine[] } // batched
  | { type: 'execution-start'; metadata: ScriptMetadata | null } // as observed (stale/null)
  | { type: 'frame-batch'; frames: FrameDelta[] }
  | ({ type: 'execution-end' } & ExecutionEndPayload)
  | { type: 'run-failed'; reason: RunReason; status: string; hasCachedAst: boolean }
  | { type: 'journal'; requestId: number; journal: JournalOutput | null };