// ── QuantScript — TickEngine Type Definitions ────────────────────────────────
// Types for the event-driven tick execution engine.

import type { Quote } from '@quantscript/data';
import type { Candle } from '../types.ts';
import type { LogLevel, LogTag } from '../logger.ts';

// ── Tick Event ──────────────────────────────────────────────────────────────────

/**
 * The enriched data object passed to onTick handlers.
 * Combines the raw quote with a snapshot of the forming bar
 * for the handler's subscribed symbol/timeframe.
 */
export interface TickEvent {
  /** The raw quote that triggered this event. */
  quote: Quote;
  /** Symbol this tick belongs to. */
  symbol: string;
  /** Snapshot of the forming OHLC bar at the moment of this tick (updated BEFORE handler fires). */
  formingBar: FormingBarSnapshot;
}

/**
 * Read-only snapshot of a forming (incomplete) OHLC bar.
 * Passed to onTick handlers so they can reference intra-bar price action.
 */
export interface FormingBarSnapshot {
  /** Bar open time (Unix seconds) — the start of the bar period. */
  time: number;
  /** Open price (first tick of this bar period). */
  open: number;
  /** Highest price seen so far in this bar period. */
  high: number;
  /** Lowest price seen so far in this bar period. */
  low: number;
  /** Last price seen (most recent tick). */
  close: number;
  /** Accumulated volume for this bar period. */
  volume: number;
  /** Number of ticks received in this bar period. */
  tickCount: number;
  /** Whether this bar is still forming (always true for snapshots). */
  incomplete: true;
}

// ── Handler Types ───────────────────────────────────────────────────────────────

/**
 * Callback invoked on every incoming tick for a registered symbol.
 * Receives the enriched TickEvent (quote + forming bar snapshot).
 */
export type OnTickHandler = (event: TickEvent) => void;

/**
 * Callback invoked when a forming bar completes (timeframe boundary crossed).
 * Receives the finalized Candle with incomplete=false.
 */
export type OnBarCompleteHandler = (symbol: string, candle: Candle) => void;

/**
 * Callback invoked on engine-level errors (e.g., handler throws).
 */
export type OnErrorHandler = (error: Error, context: { symbol: string; quote?: Quote }) => void;

// ── Subscription Config ─────────────────────────────────────────────────────────

/**
 * Per-symbol subscription configuration.
 * Allows different symbols to have different timeframes and handlers.
 */
export interface TickSubscription {
  /** Symbol to subscribe to (e.g. "EURUSD"). */
  symbol: string;
  /** Bar aggregation timeframe in seconds (e.g. 3600 for 1H). */
  barTimeframe: number;
  /** Tick handler for this symbol. */
  onTick?: OnTickHandler;
  /** Bar completion handler for this symbol. */
  onBarComplete?: OnBarCompleteHandler;
}

/**
 * Options for configuring the TickEngine.
 */
export interface TickEngineOptions {
  /** Default bar timeframe in seconds, applied to subscriptions that don't specify one. */
  defaultBarTimeframe: number;
  /** Optional error handler for uncaught exceptions in user handlers. */
  onError?: OnErrorHandler;
  /** Optional log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

// ── Engine Status ───────────────────────────────────────────────────────────────

export type TickEngineStatus = 'idle' | 'running' | 'paused' | 'stopped';

// ── Engine Stats ────────────────────────────────────────────────────────────────

/**
 * Runtime statistics for monitoring and diagnostics.
 */
export interface TickEngineStats {
  /** Total ticks received since start. */
  totalTicksReceived: number;
  /** Total ticks dispatched to handlers. */
  totalTicksDispatched: number;
  /** Total bars completed since start. */
  totalBarsCompleted: number;
  /** Total handler errors caught since start. */
  totalHandlerErrors: number;
  /** Per-symbol tick counts. */
  ticksBySymbol: Map<string, number>;
  /** Timestamp of the last tick received (Unix ms). */
  lastTickTimestamp: number;
}

// ── Engine Events ───────────────────────────────────────────────────────────────

/**
 * Events emitted by the TickEngine.
 */
export type TickEngineEvent = 'tick' | 'bar-complete' | 'error' | 'status-change';

/**
 * Payload for the 'bar-complete' event.
 */
export interface BarCompletePayload {
  symbol: string;
  candle: Candle;
}

/**
 * Payload for the 'error' event.
 */
export interface ErrorPayload {
  error: Error;
  symbol: string;
  quote?: Quote;
}
