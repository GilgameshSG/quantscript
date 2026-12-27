// ── QuantScript — Canonical Trading Model Types ──────────────────────────────────
// QS-native canonical types for broker-portable trading.
// These types define the universal QuantScript trading model, independent of
// any specific broker (MT5, Binance, Alpaca, IBKR, etc.).
//
// This module lives in @quantscript/sim-broker so the simulated broker and the
// language interpreter share ONE canonical definition. @quantscript/lang
// re-exports it (see packages/lang/src/trading/canonical-types.ts).

import type { CanonicalSymbolSessionPair } from '@quantscript/data';

// ── Order Lifecycle States ───────────────────────────────────────────────────────

/**
 * Canonical order lifecycle states.
 * See docs/canonical-trading-model.md Section 5.
 */
export type QSOrderStatus =
  | 'created'           // QS: order request constructed
  | 'validated'         // QS: passed risk guard checks
  | 'rejected_by_risk'  // QS: rejected by RiskGuard (TERMINAL)
  | 'submitted'         // QS: sent to broker, awaiting acknowledgment
  | 'acknowledged'      // Broker: accepted the order (working/pending)
  | 'partially_filled'  // Broker: some quantity filled, remainder working
  | 'filled'            // Broker: fully filled (TERMINAL)
  | 'cancel_requested'  // QS: cancellation requested, awaiting broker confirmation
  | 'cancelled'         // Broker/QS: order cancelled (TERMINAL)
  | 'expired'           // Broker: order expired (e.g., GTD past deadline) (TERMINAL)
  | 'rejected_by_broker' // Broker: broker rejected the order (TERMINAL)
  | 'failed_unknown'    // QS: network failure or unknown error (TERMINAL)
  | 'desynced';         // QS: state mismatch with broker (requires reconciliation)

// ── Size Specification ────────────────────────────────────────────────────────────

/**
 * Structured size specification for order requests.
 * Exactly one field must be provided. It is resolved to a concrete `qty`
 * (base units) before broker submission (see resolveQSOrderSize).
 */
export interface QSSizeSpec {
  units?: number;          // Base asset units (tokens, shares, raw units)
  lots?: number;           // FX/CFD lots (resolved via contractSize)
  cash?: number;           // Quote-currency notional amount (resolved via current price)
  equity_percent?: number; // % of account equity (resolved via equity + current price)
}

// ── Order Request ────────────────────────────────────────────────────────────────

/**
 * Canonical order request object.
 * See docs/canonical-trading-model.md Section 3.
 */
export interface QSOrderRequest {
  // Core universal fields (always available)
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop' | 'stop_limit';
  qty?: number;  // Required unless size is used

  // Structured sizing (mutually exclusive with qty)
  size?: QSSizeSpec;

  // Common optional fields
  price?: number;     // Limit price (required for limit/stop_limit)
  stopPrice?: number; // Stop/trigger price (required for stop/stop_limit)
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'day' | 'GTD';
  stopLoss?: number;
  takeProfit?: number;
  reduceOnly?: boolean;
  postOnly?: boolean;
  clientOrderId?: string;  // Auto-generated if omitted
  scriptId?: string;  // sanitized script name (canonical ownership key)
  deploymentId?: string;  // cfDeploymentId (unique per deployment)
  strategyId?: string;
  comment?: string;

  // Derivatives-specific fields
  leverage?: number;
  marginMode?: 'cross' | 'isolated';
  positionMode?: 'one-way' | 'hedge';

  // Identity & tracking fields
  runId?: string;
  tags?: Record<string, string>;
  metadata?: Record<string, any>;

  // Broker-specific extensions
  broker?: Record<string, any>;
}

/**
 * Convenience-method order params (trade.buy / trade.sell / trade.buyLimit ...).
 * Identical to QSOrderRequest minus the fields fixed by the method itself
 * (side/type). The same plain object works in .qs and .mjs strategies.
 */
export type QSOrderParams = Omit<QSOrderRequest, 'side' | 'type'>;

/**
 * Validation result for QSOrderRequest.
 */
export interface QSOrderRequestValidation {
  valid: boolean;
  errors: string[];
}

// ── Order ────────────────────────────────────────────────────────────────────────

/**
 * Canonical order object after submission.
 * See docs/canonical-trading-model.md Section 4.
 */
export interface QSOrder {
  id: string;
  clientOrderId: string;
  brokerOrderId: string | null;
  symbol: string;
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop' | 'stop_limit';
  status: QSOrderStatus;
  qty: number;
  filledQty: number;
  remainingQty: number;
  avgFillPrice: number | null;
  price: number | null;
  stopPrice: number | null;
  timeInForce: string;
  deploymentId: string | null;
  strategyId: string | null;
  runId: string | null;
  comment: string | null;
  /** Strategy tags read back from broker metadata. Object form ({key: value})
   * or the documented array form (["tag1", "tag2"]), depending on what the
   * strategy supplied at order placement. */
  tags: Record<string, string> | string[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  rawBrokerPayload: any | null;
  brokerErrors: QSBrokerError[];
}

// ── Fill / Deal ──────────────────────────────────────────────────────────────────

/**
 * Canonical fill (also called "deal" in MQL terminology).
 * See docs/canonical-trading-model.md Section 6.
 */
export interface QSFill {
  id: string;
  brokerFillId: string | null;
  orderId: string;
  brokerOrderId: string | null;
  positionId: string | null;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  fee: number;
  feeCurrency: string | null;
  /** Swap charged for this deal when the broker reports it. */
  swap?: number;
  liquidityRole: 'maker' | 'taker' | 'unknown';
  timestamp: number;
  deploymentId: string | null;
  strategyId: string | null;
  comment: string | null;
  /**
   * Deal direction when the broker reports it: 'IN' (open), 'OUT' (close),
   * 'INOUT' (reversal). Deal reconciliation relies on this to distinguish
   * opening from closing fills.
   */
  entryType?: string | null;
  /** Realized P&L attributed to this fill (closing deals). */
  pnl?: number;
  /** Broker-derived metadata (e.g. deploymentMagic parsed from the ownership comment tag). */
  metadata?: Record<string, unknown>;
  rawBrokerPayload: any | null;
}

// ── Position ─────────────────────────────────────────────────────────────────────

/**
 * Canonical position (aggregate open exposure).
 * See docs/canonical-trading-model.md Section 7.
 */
export interface QSPosition {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  avgEntryPrice: number;
  markPrice: number | null;
  openPnl: number;
  closedPnl: number;
  /** Null when the broker does not publish per-position margin (Bruno open
   *  rows, MT5 wire records). Never a fabricated 0 — see QC-007. */
  marginUsed: number | null;
  leverage: number | null;
  liquidationPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  deploymentId: string | null;
  strategyId: string | null;
  comment: string | null;
  openedAt: number;
  updatedAt: number;
  rawBrokerPayload: any | null;
}

// ── Account ──────────────────────────────────────────────────────────────────────

/**
 * Canonical account snapshot.
 * See docs/canonical-trading-model.md Section 8.
 */
export interface QSAccount {
  id: string;
  brokerId: string;
  accountType: 'cash' | 'margin' | 'futures' | 'swap' | 'options';
  currency: string;
  balance: number;
  equity: number;
  cash: number;
  buyingPower: number;
  marginUsed: number;
  marginAvailable: number;
  openPnl: number;
  closedPnl: number;
  leverage: number;
  tradingPermissions: string[];
  isPaper: boolean;
  positionMode: 'netting' | 'hedging';
  rawBrokerPayload: any | null;
}

/**
 * Script-visible account snapshot returned by trade.account().
 * The exact field set .qs strategies see — identical in .qs and .mjs.
 */
export interface QSAccountView {
  id: string;
  name: string;
  currency: string;
  balance: number;
  equity: number;
  /** Free spendable cash on cash-only accounts (margin model 'none'); reports balance for margin accounts. */
  cash: number;
  buyingPower: number;
  marginUsed: number;
  marginAvailable: number;
  openPnl: number;
  closedPnl: number;
  leverage: number;
  /** Number of open positions. */
  positions: number;
  /** equity / marginUsed ratio (matches .qs trade.account().marginLevel); 0 when no margin used. */
  marginLevel: number;
  /** Broker credit (bonus/promotional funds). Zero when not applicable. */
  credits?: number;
}

// ── Symbol Info ──────────────────────────────────────────────────────────────────

/**
 * Trading session hours.
 */
export interface QSTradingHours {
  open: string;   // HH:MM
  close: string;  // HH:MM
  timezone: string; // IANA timezone
  isOpen: boolean;
}

/**
 * Canonical instrument metadata.
 * See docs/canonical-trading-model.md Section 9.
 */
export interface QSSymbolInfo {
  symbol: string;
  brokerSymbol: string;
  assetClass: 'forex' | 'crypto' | 'equity' | 'futures' | 'options' | 'commodity' | 'index' | 'bond' | 'unknown';
  baseCurrency: string | null;
  quoteCurrency: string | null;
  tickSize: number;
  stepSize: number;
  minQty: number;
  maxQty: number | null;
  /** Minimum order notional in quote currency, from catalog/venue mechanics. 0 = no minimum. */
  minNotional: number;
  contractSize: number;
  /** @deprecated Use contractSize instead. This field always equals contractSize. */
  lotSize: number;
  pointValue: number;
  tradingHours: QSTradingHours | null;
  sessionStatus: 'open' | 'closed' | 'pre-market' | 'after-hours';
  shortable: boolean;
  marginable: boolean;
  fractionalQty: boolean;
  supportedOrderTypes: string[];
  rawBrokerPayload: any | null;
}

/**
 * Script-visible instrument snapshot returned by trade.symbolInfo().
 * The exact field set .qs strategies see — identical in .qs and .mjs —
 * including the live bid/ask/last quote fields.
 */
export interface QSSymbolInfoView {
  symbol: string;
  description: string;
  minTick: number;
  lotSize: number;
  minLot: number;
  maxLot: number;
  lotStep: number;
  contractSize: number;
  marginRate: number;
  currency: string;
  digits: number;
  point: number;
  /** Spread in points. */
  spread: number;
  bid: number;
  ask: number;
  last: number;
  /** Canonical lowercase asset class from the symbol catalog. */
  assetClass?: QSSymbolInfo['assetClass'];
  /** True for contracts-for-difference / margin instruments. */
  isCfd?: boolean;
  /**
   * Live-only, venue-sourced session schedule (quotes / tradable, venue local
   * time). Absent from sim/backtest views; scripts see it only in live mode.
   */
  sessions?: CanonicalSymbolSessionPair | null;
  /** Live-only, venue-sourced session state (`'open'` when the venue is silent). */
  sessionStatus?: 'open' | 'closed';
  /** Minimum order notional in quote currency (catalog/venue mechanics). 0 = no minimum. */
  minNotional?: number;
}

// ── Trade Result ─────────────────────────────────────────────────────────────────

/**
 * Uniform result object from trade execution calls (trade.buy, closePosition, ...).
 * Business failures never throw — they return { success: false, error }.
 */
export interface QSTradeResult {
  success: boolean;
  orderId?: string;
  status?: string;
  symbol?: string;
  side?: 'buy' | 'sell';
  type?: string;
  qty?: number;
  filledQty?: number;
  price?: number;
  stopPrice?: number;
  avgFillPrice?: number;
  clientOrderId?: string;
  positionId?: string;
  error?: { code: string; message: string };
}

// ── Broker Capabilities ──────────────────────────────────────────────────────────

/**
 * Runtime capability discovery model.
 * See docs/canonical-trading-model.md Section 10.
 */
export interface BrokerCapabilities {
  // Order types
  marketOrders: boolean;
  limitOrders: boolean;
  stopOrders: boolean;
  stopLimitOrders: boolean;
  bracketOrders: boolean;

  // Order features
  attachedStopLoss: boolean;
  attachedTakeProfit: boolean;
  reduceOnly: boolean;
  postOnly: boolean;
  clientOrderIds: boolean;
  orderModification: boolean;
  partialFills: boolean;

  // Quantity models
  fractionalQty: boolean;

  // Direction
  shorting: boolean;

  // Leverage & margin
  leverage: boolean;
  isolatedMargin: boolean;
  crossMargin: boolean;

  // Position modes
  hedging: boolean;
  netting: boolean;

  // Data & streaming
  historicalFills: boolean;
  liveAccountStream: boolean;
  pollingOnly: boolean;

  // Account types
  paperMode: boolean;

  // Combined state snapshot (B1)
  /**
   * True when the gateway serves `GET /canonical/state` — account, open
   * positions, pending orders, deals and (optionally) quotes in a single
   * round trip. Optional so existing capability literals stay valid; the
   * consumer treats `undefined`/`false` as "use the individual reads", so a
   * gateway that has not implemented the route is never mis-detected by a 404.
   */
  combinedStateSnapshot?: boolean;

  /**
   * True when the gateway serves `GET /canonical/deals/head` — a cheap
   * newest-deal probe (count + two single-record pages) covering ALL deal
   * types on the login. Optional like combinedStateSnapshot: consumers treat
   * `undefined`/`false` as "no probe available, fetch deals as usual".
   */
  dealsHeadProbe?: boolean;
}

/**
 * Newest-deal head probe payload. `latestTicket` is the highest deal ticket on
 * the login (trade AND accounting deals), `latestTime` its execution time in
 * true UTC Unix seconds, `total` the deal count in the probe window. A null
 * payload means the login has no deal in the lookback window.
 */
export interface QSDealsHead {
  latestTicket: number;
  latestTime: number;
  total: number;
}

// ── Combined State Snapshot (B1) ─────────────────────────────────────────────────

/** One bid/ask quote in the snapshot's `quotes` payload. */
export interface QSQuoteEntry {
  symbol: string;
  bid: number;
  ask: number;
}

/**
 * Payload of `GET /canonical/state` — a single round trip that replaces the
 * per-cycle fan-out of /account + /positions + /orders + /deals (+ /quotes).
 * The server fans these out concurrently and returns one envelope; this is a
 * round-trip reduction, NOT a change-delta cursor (no broker-side change
 * history is assumed). Scoping follows the same rules as the individual reads:
 * positions and pending orders are deployment-scoped on every gateway; deals
 * are deployment-scoped on Bruno and account-wide on MT5 until B2 lands
 * server-side deal ownership. Absent pieces are `null`/omitted, never a
 * fabricated empty array, so a partial failure is distinguishable from "none".
 *
 * `account`, `positions` and `orders` are ALWAYS returned (what the
 * introspection cache needs per cycle). `deals` and `quotes` are returned only
 * when requested (deals when `from=` is supplied, quotes when `symbols=` is) —
 * so a lean account/positions/orders snapshot never drags the whole-login MT5
 * deal stream along with it.
 */
export interface QSStateSnapshot {
  account: QSAccountView;
  positions: QSPosition[];
  orders: QSOrder[];
  /** Deal reconciliation window — present only when `from=` was requested
   *  (deployment-scoped on Bruno, account-wide MT5). */
  deals?: QSFill[];
  /** Present only when the caller requested `symbols=`. */
  quotes?: {
    quotes: QSQuoteEntry[];
    missingSymbols: string[];
  };
  /** Gateway clock (Unix seconds) at response assembly — for latency/watermarks. */
  serverTime: number;
}

// ── Broker Error ─────────────────────────────────────────────────────────────────

/**
 * Structured error model for broker operations.
 * See docs/canonical-trading-model.md Section 16.
 */
export interface QSBrokerError {
  code: string;
  message: string;
  brokerCode: string | null;
  brokerMessage: string | null;
  orderId: string | null;
  recoverable: boolean;
  timestamp: number;
}

// ── Validation Function ──────────────────────────────────────────────────────────

/**
 * Validate a QSOrderRequest according to Section 3.3 rules.
 */
export function validateQSOrderRequest(req: QSOrderRequest): QSOrderRequestValidation {
  const errors: string[] = [];

  // qty or size required
  if (req.qty == null && req.size == null) {
    errors.push('Either qty or size is required');
  }
  if (req.qty != null && req.size != null) {
    errors.push('qty and size are mutually exclusive');
  }

  // size: exactly one field must be provided
  if (req.size != null) {
    const sizeFields = ['units', 'lots', 'cash', 'equity_percent'] as const;
    const provided = sizeFields.filter(k => req.size![k] != null);
    if (provided.length === 0) {
      errors.push('size must have one of: units, lots, cash, equity_percent');
    } else if (provided.length > 1) {
      errors.push(`size fields are mutually exclusive (got: ${provided.join(', ')})`);
    }
    // Validate each size field is positive when present
    if (req.size.units != null && req.size.units <= 0) {
      errors.push('size.units must be positive');
    }
    if (req.size.lots != null && req.size.lots <= 0) {
      errors.push('size.lots must be positive');
    }
    if (req.size.cash != null && req.size.cash <= 0) {
      errors.push('size.cash must be positive');
    }
    if (req.size.equity_percent != null && (req.size.equity_percent <= 0 || req.size.equity_percent > 100)) {
      errors.push('size.equity_percent must be between 0 (exclusive) and 100');
    }
  }

  // price required for limit/stop_limit
  if ((req.type === 'limit' || req.type === 'stop_limit') && req.price == null) {
    errors.push('price is required for limit and stop_limit orders');
  }

  // stopPrice required for stop/stop_limit
  if ((req.type === 'stop' || req.type === 'stop_limit') && req.stopPrice == null) {
    errors.push('stopPrice is required for stop and stop_limit orders');
  }

  // reduceOnly + postOnly mutually exclusive
  if (req.reduceOnly && req.postOnly) {
    errors.push('reduceOnly and postOnly are mutually exclusive');
  }

  // symbol must be non-empty
  if (!req.symbol || req.symbol.trim() === '') {
    errors.push('symbol must be non-empty');
  }

  // qty > 0
  if (req.qty != null && req.qty <= 0) {
    errors.push('qty must be positive');
  }

  // price > 0 (if provided)
  if (req.price != null && req.price <= 0) {
    errors.push('price must be positive');
  }

  // stopPrice > 0 (if provided)
  if (req.stopPrice != null && req.stopPrice <= 0) {
    errors.push('stopPrice must be positive');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
