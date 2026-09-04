// ── QuantScript — Run Journal Types ─────────────────────────────────────────
// Structured event envelope, event type vocabulary, sink interface, and
// configuration for the Run Journal logging subsystem.
//
// The Run Journal produces one JSONL file (or in-memory buffer) per run,
// plus human-readable stdout lines. Both come from the same RunEvent stream.

// ── Event Envelope ───────────────────────────────────────────────────────────

/**
 * A single structured run event.
 * Each JSONL line in the journal is one JSON-serialised RunEvent.
 */
export interface RunEvent {
  /** Monotonically increasing sequence number (starts at 1). */
  seq: number;
  /** Unix ms wall-clock timestamp of when the event was created. */
  ts: number;
  /** Unix seconds candle/bar timestamp being evaluated (null for non-bar events). */
  bar_time: number | null;
  /** Unique run identifier (e.g. "run_20260630_101500_abc123"). */
  run_id: string;
  /** Execution mode. */
  mode: 'backtest' | 'paper' | 'live';
  /** Human-readable severity level. */
  level: RunEventLevel;
  /** Structured event type. */
  type: RunEventType;
  /** Origin of the event. */
  source: 'engine' | 'strategy' | 'broker' | 'system';
  /** Instrument symbol (null if not applicable). */
  symbol: string | null;
  /** Timeframe (null if not applicable). */
  timeframe: string | null;
  /** Event-specific payload. */
  data: Record<string, unknown>;
}

// ── Event Levels ─────────────────────────────────────────────────────────────

export type RunEventLevel = 'DEBUG' | 'INFO' | 'NOTICE' | 'WARN' | 'ERROR';

/** Numeric rank for level filtering (higher = more severe). */
export const RUN_EVENT_LEVEL_RANK: Record<RunEventLevel, number> = {
  DEBUG: 0,
  INFO: 1,
  NOTICE: 2,
  WARN: 3,
  ERROR: 4,
};

// ── MVP Event Types ──────────────────────────────────────────────────────────

export type RunEventType =
  // Run lifecycle
  | 'run.started'
  | 'run.summary'
  | 'run.report'
  | 'run.manifest'
  | 'run.ended'
  // Account Snapshots (daily or monthly EOD in backtest, controlled by snapshotFrequency)
  | 'account.snapshot'
  // Bar processing
  | 'bar.closed'
  // Strategy-authored events
  | 'console.journal'
  | 'strategy.decision'
  // Trade intent (from strategy script)
  | 'trade.requested'
  | 'trade.accepted'
  | 'trade.rejected'
  | 'trade.filled'
  // Order lifecycle (from broker/engine)
  | 'order.submitted'
  | 'order.rejected'
  | 'order.cancelled'
  // Position lifecycle
  | 'position.opened'
  | 'position.updated'
  | 'position.closed'
  // Financing
  | 'swap.charge'
  // Broker events
  | 'broker.sync'
  | 'broker.warning'
  // Errors
  | 'error';

// ── Sink Interface ───────────────────────────────────────────────────────────

/**
 * A sink receives serialised RunEvents and writes them somewhere
 * (stdout, file, buffer, network, etc.).
 */
export interface RunSink {
  /** Write a single event. */
  write(event: RunEvent): void;
  /** Flush any buffered output (optional). */
  flush?(): void;
  /** Clean up resources (optional). */
  close?(): void;
}

// ── Journal Configuration ────────────────────────────────────────────────────

/**
 * Logging configuration, typically extracted from `const config.logging`
 * in the strategy script.
 */
export interface JournalConfig {
  /** Minimum severity level to emit. Default: "INFO". */
  level: string;
  /** Whether to emit human-readable stdout lines. Default: true. */
  stdout: boolean;
  /** Whether to emit JSONL output. Default: true. */
  jsonl: boolean;
  /** Directory for JSONL run files (CLI/file mode only). Default: ".qs/runs". */
  runDir: string;
  /** Event type whitelist. Null = all types pass (full mode). */
  typeFilter: RunEventType[] | null;
  /** Include run config/manifest in run.started event. Default: true. */
  includeConfig: boolean;
  /** Include trade context (indicator values, market data) in trade events. Default: true. */
  includeTradeContext: boolean;
  /** Include raw broker responses in events (security-sensitive). Default: false. */
  includeBrokerRaw: boolean;
  /** When to log bar events. Default: "on_trade". */
  barLogging: 'off' | 'on_trade' | 'on_bar';
  /** When to log indicator values. Default: "manual". */
  indicatorLogging: 'manual' | 'on_trade';
  /** Frequency of account.snapshot events. Default: "daily". */
  snapshotFrequency: 'daily' | 'monthly';
}

/** Default journal configuration. */
export const DEFAULT_JOURNAL_CONFIG: JournalConfig = {
  level: 'INFO',
  stdout: true,
  jsonl: true,
  runDir: '.qs/runs',
  typeFilter: null,
  includeConfig: true,
  includeTradeContext: true,
  includeBrokerRaw: false,
  barLogging: 'on_trade',
  indicatorLogging: 'manual',
  snapshotFrequency: 'daily',
};

// ── Journal Output (FrameModel integration) ──────────────────────────────────

/**
 * Journal output written to FrameModel.outputs after a run completes.
 * Provides access to journal data for both CLI and browser environments.
 */
export interface JournalOutput {
  /** The run identifier. */
  runId: string;
  /** Path to the JSONL file (CLI file mode). Null in browser buffer mode. */
  filePath: string | null;
  /** In-memory JSONL lines (browser buffer mode). Empty in CLI file mode. */
  lines: string[];
  /** Total number of events emitted during the run. */
  eventCount: number;
}

// ── Audit Sink (host-provided callback for trade audit events) ───────────────

/**
 * OHLCV snapshot of the bar that triggered a trade request.
 */
export interface AuditBarOHLCV {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Structured audit events emitted by the trade.* builtins (live broker path)
 * and consumed by the host (e.g. CF-DO) via an auditSink callback.
 * These capture the actual broker execution details, not just engine intent.
 */
export type AuditEvent =
  | {
      kind: 'trade.requested';
      orderId: string;
      symbol: string;
      side: string;
      qty: number;
      orderType: string;
      limitPrice?: number;
      stopPrice?: number;
      bar?: AuditBarOHLCV;
    }
  | {
      kind: 'trade.order_placed';
      brokerOrderId: string;
      clientOrderId: string;
      symbol: string;
      side: string;
      qty: number;
      orderType: string;
      status: string;
      limitPrice?: number;
      stopPrice?: number;
      stopLoss?: number;
      takeProfit?: number;
      /** Broker-resolved position this order opened/closed, when known at placement. */
      positionId?: string;
      filledQty?: number;
      avgFillPrice?: number;
    }
  | {
      kind: 'trade.order_status';
      brokerOrderId: string;
      clientOrderId: string;
      symbol: string;
      side: string;
      qty: number;
      filledQty: number;
      status: string;
      avgFillPrice?: number;
      limitPrice?: number;
      stopPrice?: number;
      stopLoss?: number;
      takeProfit?: number;
      createdAt?: number;
      /** Broker-resolved position, from the order/position/deal status response. */
      positionId?: string;
    }
  | {
      kind: 'trade.filled';
      orderId: string;
      symbol: string;
      side: string;
      fillQty: number;
      avgFillPrice: number;
      brokerOrderId: string;
      dealId: string;
      positionId: string;
      pnl?: number;
      entryType?: string;
    }
  | {
      kind: 'trade.rejected';
      orderId: string;
      symbol: string;
      side: string;
      qty: number;
      orderType: string;
      brokerOrderId?: string;
      reason: string;
      /** Broker-specific error code (from GET /orders/:id/status). */
      errorCode?: number;
      /** Broker-specific rejection reason code (from GET /orders/:id/status). */
      brokerReason?: number;
      /** Broker-specific rejection text (from GET /orders/:id/status). */
      errorDescription?: string;
    };

/**
 * Callback signature for the audit sink.
 * The host (CF-DO) provides an implementation that writes to its audit log.
 */
export type AuditSinkFn = (event: AuditEvent) => void;
