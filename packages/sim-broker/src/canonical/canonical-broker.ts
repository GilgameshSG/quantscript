// ── CanonicalBroker — the mode-agnostic trading abstraction ─────────────────────
//
// The single broker contract that @quantscript/lang's trade.* builtins speak.
// Two implementations:
//   - SimBroker (backtest/forwardtest) — delegates to the sim engine
//   - LiveBrokerAdapter (live) — wraps BrokerAPI + RiskGuard + introspection
//
// All mutating operations return the canonical QSTradeResult; all introspection
// returns canonical QS* shapes. Business failures never throw — they resolve to
// { success: false, error }. Transient/infrastructure failures (network, fetch)
// may throw; callers surface them as BROKER_ERROR.
//
// Lives in @quantscript/sim-broker next to the canonical QS types so both the
// sim engine and the language layer share ONE definition (lang re-exports).

import type { Candle } from '@quantscript/data';
import type {
  QSOrderRequest, QSOrder, QSFill, QSPosition,
  QSAccountView, QSSymbolInfoView, QSTradeResult, BrokerCapabilities,
} from './canonical-types.ts';
import type {
  EntityFilter,
  SimCancelOrderParams,
  SimModifyOrderParams,
  SimModifyPositionParams,
  SimClosePositionParams,
} from '../sim-broker.ts';

// ── Canonical Param Shapes ────────────────────────────────────────────────────────
// The Sim*Params types are already canonical-shaped; the QS* aliases give the
// mode-agnostic names used by the CanonicalBroker contract.

export type QSCancelOrderParams = SimCancelOrderParams;

export type QSModifyOrderParams = SimModifyOrderParams;

export type QSModifyPositionParams = SimModifyPositionParams;

/**
 * Close-position params. `tags` extends the sim shape with the strategy tag
 * list that live brokers persist in order metadata (ignored by the sim engine).
 * `metadata` carries the system identity fields (deploymentId, strategyId,
 * runId, ...) that canonical gateways use for server-side ownership
 * attribution of the closing order.
 */
export interface QSClosePositionParams extends SimClosePositionParams {
  tags?: string[];
  metadata?: Record<string, unknown>;
}

// ── Order Status Query ────────────────────────────────────────────────────────────

/**
 * Canonical result of a full order status query (order + optional position +
 * fills). Mirrors the wire BrokerOrderStatusResult in canonical QS types.
 * Only live brokers support this; SimBroker leaves getOrderStatus undefined.
 */
export interface QSOrderStatusResult {
  /** The order with status details. */
  order: QSOrder;
  /** The resulting position if the order was executed (filled). */
  position?: QSPosition;
  /** Fill/deal records if the order was filled. */
  deals?: QSFill[];
}

// ── CanonicalBroker Interface ─────────────────────────────────────────────────────

export interface CanonicalBroker {
  /** Stable identifier for this broker instance (e.g. 'sim', 'live'). */
  readonly id: string;

  // ── Mutations — all return canonical QSTradeResult ─────────────────────────────

  /** Submit a fully-formed canonical order request (side/type explicit). */
  createOrder(req: QSOrderRequest): Promise<QSTradeResult>;

  /** Cancel-and-replace a pending order. */
  modifyOrder(p: QSModifyOrderParams): Promise<QSTradeResult>;

  /** Cancel a pending order. */
  cancelOrder(p: QSCancelOrderParams): Promise<QSTradeResult>;

  /** Close (fully or partially) an open position. */
  closePosition(p: QSClosePositionParams): Promise<QSTradeResult>;

  /** Modify SL/TP on an open position. */
  modifyPosition(p: QSModifyPositionParams): Promise<QSTradeResult>;

  /**
   * Full order status query. Optional — SimBroker does not implement it
   * (trade.orderStatus reports NOT_SUPPORTED in backtests).
   */
  getOrderStatus?(orderId: string): Promise<QSOrderStatusResult | null>;

  // ── Introspection — all canonical QS shapes ────────────────────────────────────

  positions(filter?: EntityFilter): Promise<QSPosition[]>;
  orders(filter?: EntityFilter): Promise<QSOrder[]>;
  fills(): Promise<QSFill[]>;
  /** Account snapshot; null when no account data is available yet (live). */
  account(): Promise<QSAccountView | null>;

  /** Instrument metadata; null when the symbol is unknown to the broker. */
  symbolInfo(symbol?: string): Promise<QSSymbolInfoView | null>;

  /** All instruments the broker is currently tracking. */
  instruments(): Promise<QSSymbolInfoView[]>;

  /** Latest bid/ask/last quote for a symbol (default symbol when omitted). */
  quotes(symbol?: string): Promise<{ bid: number; ask: number; last: number }>;

  /** The in-progress (unconfirmed) candle, if the engine is mid-bar. */
  formingCandle(symbol?: string): Promise<Candle | null>;

  /** Synchronous capability snapshot (never needs a round-trip). */
  capabilities(): BrokerCapabilities;
}
