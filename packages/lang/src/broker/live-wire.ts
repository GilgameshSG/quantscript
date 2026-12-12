// ── QuantScript — LiveWire ──────────────────────────────────────────────────────
// The transport abstraction between LiveBrokerAdapter and the broker backend.
//
// Single implementation:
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
  QSClosePositionParams, QSOrderStatusResult, QSStateSnapshot, QSDealsHead,
} from '@quantscript/sim-broker';
import type { BrokerCredentials, BrokerConnectionInfo } from './types.ts';

/**
 * Cost hint for an account read. `closedPnl` (lifetime realized P&L for the
 * whole trading account) is not a field every broker returns natively: MT5
 * carries it in its account info, while Bruno reconstructs it by summing the
 * account's entire OUT-deal history.
 *
 * `includeClosedPnl: false` says the caller will not read that field — because
 * a virtual-account overlay is going to replace it with the deployment's own
 * figure — so a gateway that can serve the rest of the view more cheaply should.
 * A gateway where the value arrives free may keep returning it; the flag permits
 * a saving, it does not assert an absence.
 */
export interface LiveWireAccountReadOptions {
  includeClosedPnl?: boolean;
}

/**
 * Parameters for a combined state snapshot read (B1). Kept structurally
 * identical to live-brokers' StateSnapshotParams — declared here because the
 * LiveWire contract lives in lang and cannot import upward from live-brokers.
 */
export interface LiveWireStateSnapshotParams {
  deploymentId?: string;
  /** Deals window start, Unix seconds. */
  from?: number;
  /** Symbols to include live quotes for; omit to skip the quotes fetch. */
  symbols?: string[];
  /** See LiveWireAccountReadOptions — applies to the snapshot's account view. */
  includeClosedPnl?: boolean;
}

/**
 * Outcome of an order dispatch through the wire: the canonical result plus
 * broker-assigned IDs for real-time ownership tracking.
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
  /** Wire identifier (gateway URL-based for canonical wires). */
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
  /** Fetch the account snapshot. Null when unavailable. Pass
   *  `{ includeClosedPnl: false }` when the caller will not read the broker-wide
   *  lifetime realized P&L — see LiveWireAccountReadOptions for why that saves a
   *  full deal-history scan on Bruno. */
  fetchAccount(opts?: LiveWireAccountReadOptions): Promise<QSAccountView | null>;
  /** Fetch account-level deals (fills) after `from` (Unix seconds) — used by
   *  deal reconciliation to catch broker-initiated closures. `deploymentId`
   *  optionally scopes to one deployment server-side (ownership key); wires
   *  without metadata support ignore it. `afterDealId` is a lower bound on the
   *  BROKER deal ticket (the id space QSFill.id carries), honoured only by wires
   *  that scope deals in SQL — see VirtualAccountReader.getFills, which throws if
   *  a client-scoped protocol is asked to use it. */
  fetchDeals(from?: number, deploymentId?: string, afterDealId?: number): Promise<QSFill[]>;
  /** Fetch trading rules/metadata for one symbol. Null when unknown. */
  fetchSymbolInfo(symbol: string): Promise<QSSymbolInfoView | null>;

  /**
   * Combined state snapshot (B1) — account + positions + orders (+ deals and,
   * when requested, quotes) in one round trip. Optional: only wires whose
   * gateway advertises capabilities().combinedStateSnapshot implement it. Resolves
   * null when unsupported so the caller falls back to the individual reads.
   */
  fetchState?(params: LiveWireStateSnapshotParams): Promise<QSStateSnapshot | null>;

  /** True when this wire supports fetchState() (capability + transport present). */
  readonly supportsStateSnapshot?: boolean;

  /**
   * Newest-deal head probe — the highest deal ticket on the login (ALL deal
   * types) without downloading deal bodies. Optional: only wires whose gateway
   * advertises capabilities().dealsHeadProbe implement it. Resolves null when
   * unsupported OR when the login has no recent deal; callers must distinguish
   * those via supportsDealsHeadProbe before treating null as "nothing new".
   */
  fetchDealsHead?(): Promise<QSDealsHead | null>;

  /** True when this wire supports fetchDealsHead() (capability + transport present). */
  readonly supportsDealsHeadProbe?: boolean;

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
