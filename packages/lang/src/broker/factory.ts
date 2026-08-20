// ── QuantScript — Broker Factory Types ─────────────────────────────────────────
// Shared option types for broker adapter construction. The legacy BrokerFactory
// class and defaultBrokerFactory singleton have been removed — all brokers are
// now served via the canonical gateway registry in @quantscript/live-brokers.

import type { LogLevel, LogTag } from '../logger.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

/** Common options passed to broker adapters. */
export interface BrokerFactoryOptions {
  /** Log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
  /** Account ID override (optional — many adapters auto-detect). */
  accountId?: string;
}
