// ── QuantScript — Renderer Type Definitions ─────────────────────────────────────
// Defines the contract between the interpreter's output and any renderer
// (JSON, console, HTML, canvas, DOM, iframe, etc.).
//
// Two contracts:
//   - Renderer → batch: called once after execution with the full snapshot

import type { Candle } from '../types.ts';
import type { ChartData } from '../builtins/chart.ts';
import type { TradingResult } from '../trading/types.ts';
import type { LogLevelName } from '../logger.ts';

// ── Script Metadata ─────────────────────────────────────────────────────────────

export interface ScriptMetadata {
  /** Script name from the declaration, e.g. "SMA Crossover". */
  name: string;
  /** 'indicator' | 'strategy' */
  mode: 'indicator' | 'strategy';
  /** QuantScript compiler version that produced this result. */
  compilerVersion: string;
  /** Language spec version. */
  specVersion: string;
}

// ── Serializable Log Entry ────────────────────────────────────────────────────────

export interface SerializableLogEntry {
  message: string;
  level: LogLevelName;
  tag?: string;
  timestamp: number;
}

// ── Serializable Input Definition ───────────────────────────────────────────────────

export interface SerializableInputDefinition {
  id: string;
  type: 'int' | 'float' | 'bool' | 'string';
  defval: number | boolean | string | null;
  title?: string;
  tooltip?: string;
  minval?: number;
  maxval?: number;
  step?: number;
  options?: string[];
  group?: string;
}

// ── Console Output ──────────────────────────────────────────────────────────────────

export interface ConsoleOutput {
  stdout: string[];
  stderr: string[];
}

// ── ExecutionResult (batch data model) ──────────────────────────────────────────────

export interface ExecutionResult {
  /** Metadata about the script and execution context. */
  metadata: ScriptMetadata;

  /** The OHLCV candle data that was fed into execution. */
  candles: Candle[];

  /** Chart visualization data (plots, hlines, shapes, bgcolors, panes). */
  chart: ChartData;

  /** Trading results — present only if mode === 'strategy'. */
  trading?: TradingResult;

  /** Input definitions registered during execution. */
  inputs: SerializableInputDefinition[];

  /** Collected console.log / console.error output from the script. */
  console: ConsoleOutput;

  /** Structured log entries collected during execution. */
  logs: SerializableLogEntry[];

  /** Number of runtime errors encountered. */
  errorCount: number;

  /** Wall-clock execution duration in milliseconds. */
  executionTimeMs: number;
}

// ── Renderer interface (batch rendering) ────────────────────────────────────────────

export interface Renderer {
  /** Unique name used for --renderer flag lookup (e.g., 'json', 'console'). */
  readonly name: string;
  /** Human-readable description for help text. */
  readonly description: string;
  /**
   * Render the execution result.
   * Implementations may write to stdout, return a string, write to a file,
   * or push to a WebSocket — any side effect is valid.
   */
  render(result: ExecutionResult): void | Promise<void>;
}
