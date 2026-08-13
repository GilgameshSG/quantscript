// ── QuantScript — Live Mode Type Definitions ────────────────────────────────────
// Types for the live trading coordinator, risk guard, and dispatch results.

import type { Direction } from '../trading/types.ts';

// ── Risk Guard ──────────────────────────────────────────────────────────────────

/**
 * Application-level pre-trade safety configuration for live trading.
 * Distinct from engine's `risk.*` (which is script-level).
 * These checks run before orders are dispatched to the broker.
 */
export interface RiskGuardConfig {
  // ── Order-level guards (existing) ──────────────────────────────────────────
  /** Maximum order quantity (absolute). Orders exceeding this are rejected. */
  maxOrderQty: number;
  /** Maximum notional value per order (in account currency). */
  maxOrderNotional: number;
  /** Maximum number of order submissions per trading day. */
  maxDailyOrders: number;
  /** Maximum number of open positions. */
  maxOpenPositions: number;
  /** If true, all order dispatch is blocked (kill switch). */
  killSwitch: boolean;
  /** Allowed symbols (whitelist). Empty array means all symbols allowed. */
  allowedSymbols: string[];
  /** Minimum time between orders in milliseconds (rate limiter). */
  minOrderIntervalMs: number;

  // ── Per-trade risk guards ──────────────────────────────────────────────────
  /** Max risk as % of equity per order (0 = disabled). */
  maxRiskPctPerTrade: number;
  /** Max absolute loss per single trade (0 = disabled). */
  maxLossPerTrade: number;
  /** Max single position notional as % of equity (0 = disabled). */
  maxPositionPct: number;

  // ── Session-level guards ────────────────────────────────────────────────────
  /** Max filled trades per day (0 = disabled). Distinct from maxDailyOrders (submissions). */
  maxTradesPerDay: number;
  /** Halt all trading after daily realized loss reaches this (0 = disabled). */
  dailyLossLimit: number;
  /** Stop trading after daily realized profit reaches this (0 = disabled). */
  dailyProfitTarget: number;
  /** Halt all trading after weekly realized loss reaches this (0 = disabled). */
  weeklyLossLimit: number;
  /** Halt after N consecutive losing trades (0 = disabled). */
  maxConsecutiveLosses: number;

  // ── Account-level guards ────────────────────────────────────────────────────
  /** Halt if account balance drops below this (0 = disabled). */
  minBalance: number;
  /** Halt if account equity drops below this (0 = disabled). */
  minEquity: number;
  /** Max margin usage as % of balance (0 = disabled). */
  maxMarginPct: number;

  // ── Pre-flight assertions (connection-time) ─────────────────────────────────
  /** Required account currency ('' = any). */
  requiredCurrency: string;
  /** Minimum required leverage (0 = disabled). */
  minLeverage: number;
  /** Required position type ('' = any). */
  requiredPositionType: string;
}

export const DEFAULT_RISK_GUARD_CONFIG: RiskGuardConfig = {
  // Order-level
  maxOrderQty: 1_000_000,
  maxOrderNotional: 100_000_000,
  maxDailyOrders: 1_000,
  maxOpenPositions: 100,
  killSwitch: false,
  allowedSymbols: [],
  minOrderIntervalMs: 0,
  // Per-trade
  maxRiskPctPerTrade: 0,
  maxLossPerTrade: 0,
  maxPositionPct: 0,
  // Session
  maxTradesPerDay: 0,
  dailyLossLimit: 0,
  dailyProfitTarget: 0,
  weeklyLossLimit: 0,
  maxConsecutiveLosses: 0,
  // Account
  minBalance: 0,
  minEquity: 0,
  maxMarginPct: 0,
  // Pre-flight
  requiredCurrency: '',
  minLeverage: 0,
  requiredPositionType: '',
};

// ── Dispatch ────────────────────────────────────────────────────────────────────

/** Result of a single dispatched order. */
export interface DispatchedOrder {
  /** Engine order sequence ID. */
  seqId: number;
  /** Broker-assigned order ID. */
  brokerOrderId: string;
  /** Dispatch status ('dispatched', 'rejected', 'error'). */
  status: string;
  /** Error message if status is 'rejected' or 'error'. */
  error?: string;
}

/** Result of dispatching signals to the broker after a bar execution. */
export interface DispatchResult {
  /** Number of orders successfully dispatched to the broker. */
  dispatched: number;
  /** Number of orders rejected by risk guard or broker. */
  rejected: number;
  /** Error messages from failed dispatches. */
  errors: string[];
  /** Details of each order dispatch attempt. */
  orders: DispatchedOrder[];
}

// ── Live Config ─────────────────────────────────────────────────────────────────

/**
 * Configuration for the live trading coordinator.
 * Controls timeouts, staleness, and other live-specific behavior.
 */
export interface LiveConfig {
  /**
   * Canonical ownership key for this strategy instance (sanitized strategy
   * name — same value all harnesses stamp into metadata.deploymentId on
   * orders). Config plumbing/provenance only; ownership matching lives in
   * BrokerIntrospection's OwnershipIdentity.
   */
  deploymentId: string | null;

  /**
   * Maximum number of bars an order can remain pending (not dispatched) before
   * being automatically discarded. Prevents stale signals from being sent long
   * after market conditions changed.
   */
  maxPendingBarAge: number;
  /**
   * Symbol for order placement. Typically comes from the chart's current symbol.
   * If null, orders cannot be dispatched (no symbol context).
   */
  symbol: string | null;
  /**
   * Default time-in-force policy for dispatched orders.
   * Can be overridden per-order in Phase 2.
   */
  defaultTimeInForce: 'GTC' | 'IOC' | 'FOK' | 'day' | 'GTD';

  /**
   * Tick/point size for converting distance-based exit parameters (profit/loss)
   * to absolute stop/limit prices. Default 0.01 (typical for forex pairs).
   */
  tickSize: number;

  /**
   * TTL in milliseconds for broker introspection data (positions/orders/account).
   * 0 (default) = strictly per-execution-cycle freshness: data fetched in one
   * cycle is stale in the next. When set, data fetched within the TTL stays
   * fresh across cycles — the fetch-rate floor for 1s timeframes.
   */
  introspectionTtlMs: number;
}

export const DEFAULT_LIVE_CONFIG: LiveConfig = {
  deploymentId: null,
  maxPendingBarAge: 2,
  symbol: null,
  defaultTimeInForce: 'GTC',
  tickSize: 0.01,
  introspectionTtlMs: 0,
};

// ── External Position (for syncExternalPositions) ────────────────────────────────

/** Broker-reported position used for engine state synchronization. */
export interface ExternalPosition {
  /** Script-provided entry ID (correlation ID). */
  entryId: string;
  /** Position direction. */
  direction: Direction;
  /** Average entry price reported by broker. */
  entryPrice: number;
  /** Current open quantity reported by broker. */
  qty: number;
  /** Timestamp when position was opened (Unix seconds). */
  openedAt: number;
}
