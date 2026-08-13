// ── QuantScript — LiveWire ──────────────────────────────────────────────────────
// The transport abstraction between LiveBrokerAdapter and the broker backend.
//
// Two implementations:
//   - BrokerAPIWire        — wraps a broker-native BrokerAPI + canonical mappers.
//                            Transitional: Bruno speaks BrokerAPI until its
//                            gateway migrates to the canonical contract.
//   - CanonicalGatewayWire — forwards canonical QS types over HTTP to a gateway
//                            implementing CanonicalSession. Zero mapping.
//
// LiveBrokerAdapter keeps all live-specific concerns (size resolution,
// validation, RiskGuard, metadata stamping, ownership tracking); only the
// dispatch and fetch calls go through the wire.

import type {
  BrokerCapabilities,
  QSOrderRequest, QSOrder, QSFill, QSPosition, QSAccountView, QSSymbolInfoView,
  QSTradeResult, QSCancelOrderParams, QSModifyOrderParams, QSModifyPositionParams,
  QSClosePositionParams, QSOrderStatusResult,
} from '@quantscript/sim-broker';
import type { BrokerCredentials, BrokerConnectionInfo } from './types.ts';

/**
 * Outcome of an order dispatch through the wire: the canonical result plus
 * broker-assigned IDs for real-time ownership tracking, and — when the wire
 * can provide it (BrokerAPIWire) — the broker's order response in canonical
 * form so LiveBrokerAdapter can reflect it in selection.orders immediately.
 */
export interface LiveWireDispatchResult {
  result: QSTradeResult;
  /** Broker-assigned order ID. */
  orderId?: string;
  /** Broker-assigned position ID when the order opened/filled a position. */
  positionId?: string;
  /** Broker order response in canonical form (absent on the canonical wire —
   * the canonical contract returns only QSTradeResult from POST /orders). */
  order?: QSOrder;
}

/**
 * Broker-agnostic live transport contract.
 *
 * Mutations receive the validated, metadata-stamped QSOrderRequest/params and
 * never throw on business failure — they resolve to QSTradeResult with
 * { success: false, error }. Fetchers throw on transport failure (callers are
 * fail-loud by design).
 */
export interface LiveWire {
  /** Wire identifier (broker id for BrokerAPIWire, gateway URL-based for canonical). */
  readonly id: string;

  // ── Mutations ──────────────────────────────────────────────────────────────

  /** Place an order. Returns the canonical result plus broker-assigned IDs. */
  dispatchCreateOrder(req: QSOrderRequest): Promise<LiveWireDispatchResult>;
  /** Modify a pending order. */
  dispatchModifyOrder(p: QSModifyOrderParams): Promise<QSTradeResult>;
  /** Cancel a pending order. */
  dispatchCancelOrder(p: QSCancelOrderParams): Promise<QSTradeResult>;
  /** Close a position (fully or partially). p.metadata carries the closing
   *  order's identity fields (deploymentId etc.) for brokers that persist it. */
  dispatchClosePosition(p: QSClosePositionParams): Promise<QSTradeResult>;
  /** Modify an open position's SL/TP. */
  dispatchModifyPosition(p: QSModifyPositionParams): Promise<QSTradeResult>;

  // ── Canonical fetchers (introspection / state sync / reconciliation) ─────

  /** Fetch open positions, optionally deployment-scoped server-side. */
  fetchPositions(deploymentId?: string): Promise<QSPosition[]>;
  /** Fetch pending/working orders, optionally deployment-scoped server-side. */
  fetchOrders(deploymentId?: string): Promise<QSOrder[]>;
  /** Fetch the account snapshot. Null when unavailable. */
  fetchAccount(): Promise<QSAccountView | null>;
  /** Fetch account-level deals (fills) after `from` (Unix seconds) — used by
   *  deal reconciliation to catch broker-initiated closures. */
  fetchDeals(from?: number): Promise<QSFill[]>;
  /** Fetch trading rules/metadata for one symbol. Null when unknown. */
  fetchSymbolInfo(symbol: string): Promise<QSSymbolInfoView | null>;

  // ── Capabilities & lifecycle ───────────────────────────────────────────────

  /** Synchronous capability snapshot (broker-agnostic). */
  capabilities(): BrokerCapabilities;

  /**
   * Full order status query — explicit capability, present only when the
   * backend supports it. Not auto-invoked; trade.orderStatus uses it for the
   * post-placement probe and script-facing status reads.
   */
  getOrderStatus?(orderId: string): Promise<QSOrderStatusResult | null>;

  /** Establish the backend connection (canonical wires authenticate here). */
  connect?(creds?: BrokerCredentials): Promise<BrokerConnectionInfo>;

  /** Trading account ID in use. */
  getAccountId(): string;
}
