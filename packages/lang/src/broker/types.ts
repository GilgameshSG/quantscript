// ── QuantScript — Broker API Type Definitions ─────────────────────────────────
// Broker-agnostic types for trade execution, account management, and instrument info.
// Modeled after TradingView's Broker API REST specification.

import type { AssetClass, CanonicalSymbolSessionPair } from '@quantscript/data';

// ── Connection / Lifecycle ──────────────────────────────────────────────────────

/** Connection status for a broker adapter. */
export type BrokerStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Credentials for authenticating with a broker. */
export interface BrokerCredentials {
  /** API key (for brokers that use key-based auth). */
  apiKey?: string;
  /** API secret (for brokers that use secret-based auth). */
  apiSecret?: string;
  /** OAuth or bearer access token. */
  accessToken?: string;
  /** Broker-specific environment (e.g. 'demo', 'live', 'paper'). */
  environment?: string;
  /** Arbitrary broker-specific configuration. */
  options?: Record<string, string>;
}

/** Current connection state returned by connect/getStatus. */
export interface BrokerConnectionInfo {
  status: BrokerStatus;
  /** Trading account ID in use (may be auto-detected by the adapter). */
  accountId?: string;
  /** Broker server time (Unix timestamp in seconds). */
  serverTime?: number;
  /** Session identifier assigned by the broker. */
  sessionId?: string;
  /** Human-readable error message when status is 'error'. */
  errorMessage?: string;
  /** Position mode supported by this broker account (discovered after connect). */
  positionMode?: 'hedging' | 'netting';
}

// ── Account ──────────────────────────────────────────────────────────────────────

/** Account summary snapshot. */
export interface BrokerAccountInfo {
  /** Account identifier. */
  id: string;
  /** Account display name. */
  name: string;
  /** Cash balance (settled funds). */
  balance: number;
  /** Total equity (balance + unrealized PnL). */
  equity: number;
  /** Margin currently used by open positions. */
  usedMargin: number;
  /** Margin available for new orders. */
  freeMargin: number;
  /** Account leverage ratio (e.g. 100 = 100:1). */
  leverage: number;
  /** Account currency (e.g. 'USD'). */
  currency: string;
  /** Unrealized PnL across all open positions. */
  unrealizedPnl: number;
  /** Realized PnL for the current trading session. */
  realizedPnl: number;
  /** MT5-style credit (bonus/promotional funds). Zero when not applicable. */
  credits?: number;
  /** MT5-style margin level (%): equity / usedMargin * 100. Infinity when no margin used. */
  marginLevel?: number;
  /** MT5-style stop-out level (%). Engine stops opening new positions below this. */
  stopOutLevel?: number;
}

// ── Instrument ───────────────────────────────────────────────────────────────────

/** Trading session hours for an instrument. */
export interface TradingHours {
  /** Session open as HH:MM in the broker's timezone. */
  open: string;
  /** Session close as HH:MM in the broker's timezone. */
  close: string;
  /** IANA timezone name (e.g. 'America/New_York'). */
  timezone: string;
  /** Whether the market is currently open. */
  isOpen: boolean;
}

/** Broker-specific instrument trading rules and metadata. */
export interface BrokerInstrumentInfo {
  /** Broker's symbol identifier. */
  symbol: string;
  /** Human-readable description. */
  description: string;
  /** Minimum price increment (tick size). */
  minTick: number;
  /**
   * Standard lot size (e.g. 100000 for FX, 1 for stocks/crypto).
   * @deprecated Use contractSize instead. This field always equals contractSize.
   */
  lotSize: number;
  /** Minimum order quantity in lots. */
  minLot: number;
  /** Maximum order quantity in lots. */
  maxLot: number;
  /** Lot quantity step increment. */
  lotStep: number;
  /** Minimum order notional in quote currency (exchange filter). Absent/0 = no minimum. */
  minNotional?: number;
  /** Contract multiplier (units per lot). */
  contractSize: number;
  /** Margin rate as a fraction (e.g. 0.01 = 1% margin). */
  marginRate: number;
  /** Currency in which the instrument is quoted. */
  currency: string;
  /** Number of decimal digits for price display. */
  digits: number;
  /** Point value (minimum price movement, often same as minTick). */
  point: number;
  /** Typical spread in points (informational). */
  spread: number;
  /** Trading session info (null = 24/7, e.g. crypto). */
  tradingHours: TradingHours | null;
  /** Canonical lowercase asset class reported by the venue (catalog is the fallback). */
  assetClass?: AssetClass;
  /** True when the venue trades this as a contract for difference. */
  isCfd?: boolean;
  /** Quote and tradable session schedules as published by the venue. */
  sessions?: CanonicalSymbolSessionPair | null;
}

// ── Orders ───────────────────────────────────────────────────────────────────────

/** Order side (direction). */
export type BrokerOrderSide = 'buy' | 'sell';

/** Order type. */
export type BrokerOrderType = 'market' | 'limit' | 'stop' | 'stop_limit';

/** Order lifecycle status. */
export type BrokerOrderStatus =
  | 'pending'
  | 'working'
  | 'filled'
  | 'partially_filled'
  | 'cancelled'
  | 'rejected';

/** Time-in-force policy for an order. */
export type BrokerTimeInForce = 'GTC' | 'IOC' | 'FOK' | 'day' | 'GTD';

/** Request to place a new order. */
export interface BrokerOrderRequest {
  /** Instrument symbol. */
  symbol: string;
  /** Order side. */
  side: BrokerOrderSide;
  /** Order type. */
  type: BrokerOrderType;
  /** Order quantity in base units (e.g., 10000 for 0.1 lot EURUSD). Adapters convert to broker-native units. */
  qty: number;
  /** Limit price (required for limit and stop_limit orders). */
  limitPrice?: number;
  /** Stop/trigger price (required for stop and stop_limit orders). */
  stopPrice?: number;
  /** Time-in-force policy. Default: 'GTC'. */
  timeInForce?: BrokerTimeInForce;
  /** Optional comment attached to the order. */
  comment?: string;
  /** Stop-loss price (bracket order). Sent as stop_loss to V2 API. */
  stopLoss?: number;
  /** Take-profit price (bracket order). Sent as take_profit to V2 API. */
  takeProfit?: number;
  /** Arbitrary JSON metadata attached to the order (stored as JSONB). */
  metadata?: Record<string, unknown>;
  /**
   * @deprecated MT5 Expert Advisor / magic number. The MT5 Manager Web API
   * silently ignores this field (always 0 on server records, verified live
   * 2026-07-28). Retained for interface compatibility; not sent to the server.
   */
  expertId?: number;
}

/** Request to modify an existing order (cancel-and-replace). */
export interface BrokerModifyRequest {
  /** Broker-assigned order ID to modify. */
  orderId: string;
  /** New quantity (omit to keep current). */
  qty?: number;
  /** New limit price (omit to keep current). */
  limitPrice?: number;
  /** New stop price (omit to keep current). */
  stopPrice?: number;
  /** New stop-loss price (omit to keep current, 0 to remove). */
  stopLoss?: number;
  /** New take-profit price (omit to keep current, 0 to remove). */
  takeProfit?: number;
}

/** A live or historical order as returned by the broker. */
export interface BrokerOrder {
  /** Broker-assigned unique order ID. */
  id: string;
  /** Instrument symbol. */
  symbol: string;
  /** Order side. */
  side: BrokerOrderSide;
  /** Order type. */
  type: BrokerOrderType;
  /** Requested quantity in base units. */
  qty: number;
  /** Original requested lots, when available for reporting. */
  lots?: number;
  /** Quantity filled so far in base units. */
  filledQty: number;
  /** Limit price (if applicable). */
  limitPrice?: number;
  /** Stop/trigger price (if applicable). */
  stopPrice?: number;
  /** Average fill price (if any fills occurred). */
  avgFillPrice?: number;
  /** Current order status. */
  status: BrokerOrderStatus;
  /** Time-in-force policy. */
  timeInForce: BrokerTimeInForce;
  /** Order creation timestamp (Unix seconds). */
  createdAt: number;
  /** Last update timestamp (Unix seconds). */
  updatedAt: number;
  /** Optional comment. */
  comment?: string;
  /** Arbitrary JSON metadata attached to the order. */
  metadata?: Record<string, unknown>;
  /** Broker-specific error code (populated for rejected orders). */
  errorCode?: number;
  /** Broker-specific rejection reason code (populated for rejected orders). */
  rejectReason?: number;
  /** Broker-assigned position ID this order belongs to (if any). */
  positionId?: string;
}

// ── Positions ────────────────────────────────────────────────────────────────────

/** Position side (direction). */
export type BrokerPositionSide = 'buy' | 'sell';

/** An open position as reported by the broker. */
export interface BrokerPosition {
  /** Broker-assigned position ID. */
  id: string;
  /** Instrument symbol. */
  symbol: string;
  /** Position side. */
  side: BrokerPositionSide;
  /** Total open quantity in base units. */
  qty: number;
  /** Remaining open lots, when available for reporting. */
  lots?: number;
  /** Average entry price. */
  avgPrice: number;
  /** Current market price used for PnL calculation. */
  currentPrice: number;
  /** Unrealized PnL at currentPrice. */
  unrealizedPnl: number;
  /** Realized PnL from partial closes. */
  realizedPnl: number;
  /** Margin used by this position. Null when the broker does not publish
   *  per-position margin — never a fabricated 0. */
  margin: number | null;
  /** Timestamp when position was opened (Unix seconds). */
  openedAt: number;
  /** Current stop loss price (0 or undefined = none). */
  stopLoss?: number;
  /** Current take profit price (0 or undefined = none). */
  takeProfit?: number;
  /** Optional comment. */
  comment?: string;
  /** Strategy metadata (deploymentId, strategyId, etc.) — from positions-v2 endpoint. */
  metadata?: Record<string, unknown>;
}

// ── Quotes ──────────────────────────────────────────────────────────────────────

/** A real-time bid/ask quote for a symbol. */
export interface BrokerQuote {
  /** Whether the symbol was found and has a valid quote. */
  found: boolean;
  /** Current bid price. */
  bid: number;
  /** Current ask price. */
  ask: number;
  /** Quote timestamp (ISO 8601). */
  timestamp: string;
  /** Market depth level. */
  depth: number;
  /** Quantity available at ask (0 = not provided). */
  askQuantity: number;
  /** Quantity available at bid (0 = not provided). */
  bidQuantity: number;
}

// ── Trades (Executions / Fills) ──────────────────────────────────────────────────

/** Result of a full order status query (order + optional position + deals). */
export interface BrokerOrderStatusResult {
  /** The order with status details. */
  order: BrokerOrder;
  /** The resulting position if the order was executed (filled). */
  position?: BrokerPosition;
  /** Deal/execution records if the order was filled. */
  deals?: BrokerTrade[];
}

/** A single trade execution (fill) reported by the broker. */
export interface BrokerTrade {
  /** Broker-assigned trade/execution ID. */
  id: string;
  /** Broker-assigned order ID that originated this trade (if available from the broker). */
  orderId?: string;
  /** Instrument symbol. */
  symbol: string;
  /** Trade side. */
  side: BrokerOrderSide;
  /** Execution price. */
  price: number;
  /** Executed quantity. */
  qty: number;
  /** Broker lots for the entire fill, when available for reporting. */
  lots?: number;
  /** Commission charged for this fill, as a POSITIVE cost magnitude (deduct it). */
  commission: number;
  /** Swap for this fill, SIGNED: negative = the broker charged it, positive = the
   *  broker credited the account (add it). Reported this way by both gateways. */
  swap?: number;
  /** Execution timestamp (Unix seconds). */
  timestamp: number;
  /** Broker-assigned position ID that this trade belongs to. */
  positionId?: string;
  /** Realized P&L for this fill (populated for OUT/closing deals). */
  pnl?: number;
  /** Deal type: 'IN' for opening deals, 'OUT' for closing deals. */
  entryType?: string;
  /** Free-form comment inherited from the originating order (if the broker provides it). */
  comment?: string;
  /** Metadata inherited from the originating order (parsed; if the broker provides it). */
  metadata?: Record<string, unknown>;
}
