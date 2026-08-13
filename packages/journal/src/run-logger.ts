// ── QuantScript — RunLogger ──────────────────────────────────────────────────
// Core of the Run Journal subsystem. Emits structured RunEvents to registered
// sinks (StdoutSink, JsonlSink). Manages sequence numbers, run identity,
// bar_time context, and level filtering.

import type {
  RunEvent, RunEventType, RunEventLevel, RunSink, JournalConfig,
} from './types.ts';
import { RUN_EVENT_LEVEL_RANK } from './types.ts';

// ── Run ID Generation ────────────────────────────────────────────────────────

function generateRunId(): string {
  const now = new Date();
  const date = now.toISOString().replace(/[-:T]/g, '').replace(/\.\d{3}Z$/, '');
  const rand = Math.random().toString(36).substring(2, 8);
  return `run_${date}_${rand}`;
}

// ── RunLogger ────────────────────────────────────────────────────────────────

/**
 * Central event emitter for the Run Journal.
 *
 * Usage:
 *   const logger = new RunLogger(config, 'live', 'BTCUSD', '1m');
 *   logger.addSink(new StdoutSink(logFn));
 *   logger.addSink(new JsonlSink({ mode: 'buffer' }));
 *   logger.emit('run.started', 'INFO', 'engine', { config: {...} });
 *   ...
 *   logger.close();
 */
export class RunLogger {
  /** Unique identifier for this run. */
  readonly runId: string;

  /** Journal configuration. */
  readonly config: JournalConfig;

  /** Execution mode. */
  readonly mode: 'backtest' | 'paper' | 'live';

  /** Default symbol (may be overridden per-event). */
  readonly symbol: string | null;

  /** Default timeframe (may be overridden per-event). */
  readonly timeframe: string | null;

  /** Monotonically increasing event sequence counter. */
  private seq = 0;

  /** Current bar/candle time (updated each frame via setBarTime). */
  private currentBarTime: number | null = null;

  /** Registered output sinks. */
  private sinks: RunSink[] = [];

  /** Minimum level rank for filtering. */
  private minLevelRank: number;

  constructor(
    config: Partial<JournalConfig> | undefined,
    mode: string,
    symbol: string | null,
    timeframe: string | null,
  ) {
    this.config = {
      level: config?.level ?? 'INFO',
      stdout: config?.stdout ?? true,
      jsonl: config?.jsonl ?? true,
      runDir: config?.runDir ?? '.qs/runs',
      typeFilter: config?.typeFilter ?? null,
      includeConfig: config?.includeConfig ?? true,
      includeTradeContext: config?.includeTradeContext ?? true,
      includeBrokerRaw: config?.includeBrokerRaw ?? false,
      barLogging: config?.barLogging ?? 'on_trade',
      indicatorLogging: config?.indicatorLogging ?? 'manual',
      snapshotFrequency: config?.snapshotFrequency ?? 'daily',
    };

    this.mode = (mode === 'live' || mode === 'paper' || mode === 'backtest')
      ? mode
      : 'backtest';
    this.symbol = symbol;
    this.timeframe = timeframe;
    this.runId = generateRunId();

    // Resolve minimum level rank
    const levelName = this.config.level.toUpperCase() as RunEventLevel;
    this.minLevelRank = RUN_EVENT_LEVEL_RANK[levelName] ?? RUN_EVENT_LEVEL_RANK.INFO;
  }

  // ── Sink Management ──────────────────────────────────────────────────────

  /** Register an output sink. */
  addSink(sink: RunSink): void {
    this.sinks.push(sink);
  }

  // ── Bar Time Context ─────────────────────────────────────────────────────

  /** Update the current bar/candle time (called each frame). */
  setBarTime(epochSecs: number): void {
    this.currentBarTime = epochSecs;
  }

  /** Get the current bar time. */
  getBarTime(): number | null {
    return this.currentBarTime;
  }

  // ── Event Emission ───────────────────────────────────────────────────────

  /**
   * Emit a structured run event to all registered sinks.
   *
   * @param type   Event type (e.g. 'trade.requested')
   * @param level  Severity level (e.g. 'NOTICE')
   * @param source Event origin (e.g. 'strategy')
   * @param data   Event-specific payload
   * @param symbol Optional symbol override (defaults to logger's symbol)
   */
  emit(
    type: RunEventType,
    level: RunEventLevel,
    source: 'engine' | 'strategy' | 'broker' | 'system',
    data: Record<string, unknown>,
    symbol?: string | null,
  ): void {
    // Level filtering
    const rank = RUN_EVENT_LEVEL_RANK[level];
    if (rank < this.minLevelRank) return;

    // Type filtering (JSONL tier)
    if (this.config.typeFilter && !this.config.typeFilter.includes(type)) return;

    this.seq++;

    const event: RunEvent = {
      seq: this.seq,
      ts: Date.now(),
      bar_time: this.currentBarTime,
      run_id: this.runId,
      mode: this.mode,
      level,
      type,
      source,
      symbol: symbol !== undefined ? symbol : this.symbol,
      timeframe: this.timeframe,
      data,
    };

    for (const sink of this.sinks) {
      sink.write(event);
    }
  }

  // ── Queries ──────────────────────────────────────────────────────────────

  /** Get the total number of events emitted. */
  getEventCount(): number {
    return this.seq;
  }

  /** Get the current run identity and config (for run.started event). */
  getRunManifest(): Record<string, unknown> {
    return {
      run_id: this.runId,
      mode: this.mode,
      symbol: this.symbol,
      timeframe: this.timeframe,
      config: this.config,
    };
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /** Close all sinks and release resources. */
  close(): void {
    for (const sink of this.sinks) {
      sink.flush?.();
      sink.close?.();
    }
  }
}
