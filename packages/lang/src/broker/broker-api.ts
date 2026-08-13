// ── QuantScript — Broker API Interface ──────────────────────────────────────────
// Broker-agnostic interface for trade execution and account management.
// All methods are async-first to support both simulated and real network brokers.

import type {
  BrokerCredentials,
  BrokerConnectionInfo,
  BrokerAccountInfo,
  BrokerInstrumentInfo,
  BrokerOrderRequest,
  BrokerModifyRequest,
  BrokerOrder,
  BrokerPosition,
  BrokerTrade,
  BrokerOrderStatusResult,
  BrokerQuote,
} from './types.ts';
import type { BrokerCapabilities, QSSymbolInfo } from '../trading/canonical-types.ts';

/**
 * Abstract broker interface for trade execution and account queries.
 * Used by live mode only — simulation modes bind trade.* directly to
 * SimBroker and never go through this async pipeline.
 *
 * Implementations:
 * - `MT5Adapter` / `BrunoAdapter` — MT5 REST APIs
 * - Future: `BinanceAdapter`, `OandaAdapter`, `IBKRAdapter`, etc.
 *
 * All methods return Promises to support network-based brokers.
 */
export interface BrokerAPI {
  // ── Identity (same pattern as DataProvider) ─────────────────────────────────

  /** Unique machine-readable ID (e.g. 'sim-broker', 'binance', 'oanda'). */
  readonly id: string;

  /** Human-readable name (e.g. 'Simulated Broker', 'Binance'). */
  readonly name: string;

  /** Returns the trading account ID in use (may have been auto-detected on connect). */
  getAccountId(): string;

  // ── Connection / Lifecycle ──────────────────────────────────────────────────

  /**
   * Establish connection to the broker.
   * Performs authentication and session setup.
   */
  connect(credentials?: BrokerCredentials): Promise<BrokerConnectionInfo>;

  /**
   * Disconnect from the broker and clean up resources.
   */
  disconnect(): Promise<void>;

  /**
   * Get current connection status and server time.
   */
  getStatus(): Promise<BrokerConnectionInfo>;

  // ── Account ─────────────────────────────────────────────────────────────────

  /**
   * Get current account summary (balance, equity, margin, PnL).
   */
  getAccountInfo(): Promise<BrokerAccountInfo>;

  // ── Instrument ──────────────────────────────────────────────────────────────

  /**
   * Get trading rules and metadata for a specific instrument.
   * Returns null if the symbol is not available from this broker.
   */
  getInstrumentInfo(symbol: string): Promise<BrokerInstrumentInfo | null>;

  /**
   * Get all instruments available for trading through this broker.
   */
  getAvailableInstruments(): Promise<BrokerInstrumentInfo[]>;

  // ── Orders ──────────────────────────────────────────────────────────────────

  /**
   * Submit a new order. Returns the created order with broker-assigned ID.
   */
  placeOrder(request: BrokerOrderRequest): Promise<BrokerOrder>;

  /**
   * Modify an existing pending order (cancel-and-replace).
   * Returns the updated order.
   */
  modifyOrder(request: BrokerModifyRequest): Promise<BrokerOrder>;

  /**
   * Cancel a pending order. Returns the cancelled order.
   */
  cancelOrder(orderId: string): Promise<BrokerOrder>;

  /**
   * Get a specific order by ID. Returns null if not found.
   */
  getOrder(orderId: string): Promise<BrokerOrder | null>;

  /**
   * Get all orders, optionally filtered by symbol.
   * Returns pending and working orders (not filled/cancelled).
   */
  getOrders(symbol?: string): Promise<BrokerOrder[]>;

  /**
   * Scope subsequent introspection reads (getPositions/getOrders) to entities
   * whose metadata.deploymentId matches the given canonical ownership key,
   * using server-side filtering where the broker supports it.
   * Pass null to clear the scope (account-wide reads).
   * Optional — brokers without server-side metadata filtering ignore this.
   */
  setDeploymentScope?(deploymentId: string | null): void;

  /**
   * Get full order status including resulting position and deals.
   * Optional — not all brokers support this endpoint.
   * Returns null if the order is not found.
   */
  getOrderStatus?(orderId: string): Promise<BrokerOrderStatusResult | null>;

  // ── Positions ───────────────────────────────────────────────────────────────

  /**
   * Get all open positions, optionally filtered by symbol.
   */
  getPositions(symbol?: string): Promise<BrokerPosition[]>;

  /**
   * Get positions filtered by deploymentId using positions-v2 endpoint.
   * Returns positions with metadata including deploymentId.
   * Optional — not all brokers may support deployment-scoped filtering.
   */
  getDeploymentPositions?(deploymentId: string): Promise<BrokerPosition[]>;

  /**
   * Get pending orders filtered by deploymentId.
   * Optional -- not all brokers may support deployment-scoped filtering.
   */
  getDeploymentPendingOrders?(deploymentId: string): Promise<BrokerOrder[]>;

  /**
   * Modify an open position's stop loss and/or take profit.
   * @param positionId Broker-assigned position ID.
   * @param options Stop loss and/or take profit prices (omit a field to leave unchanged).
   */
  modifyPosition(positionId: string, options: {
    stopLoss?: number;
    takeProfit?: number;
  }): Promise<void>;

  /**
   * Close a position (fully or partially). Returns the closing order.
   * Uses POST /orders with position_intent: "TO_CLOSE" so metadata is persisted.
   * @param positionId Broker-assigned position ID.
   * @param qty Quantity to close (omit to close the full position).
   * @param metadata Optional metadata to attach to the closing order (deploymentId, etc.).
   */
  closePosition(positionId: string, qty?: number, metadata?: Record<string, unknown>): Promise<BrokerOrder>;

  // ── Trade History ───────────────────────────────────────────────────────────

  /**
   * Get executed trades (fills), optionally filtered by symbol and time range.
   * @param symbol Optional symbol filter.
   * @param from Start of time range (Unix seconds).
   * @param to End of time range (Unix seconds).
   */
  getTrades(symbol?: string, from?: number, to?: number): Promise<BrokerTrade[]>;

  /**
   * Get recent account-level deals (no deploymentId filter).
   * Used for reconciliation to catch broker-initiated closures (SL/TP/stopout).
   * Optional — not all brokers may support this endpoint.
   * @param from Unix seconds timestamp — only return deals after this time.
   */
  getAccountDeals?(from?: number): Promise<BrokerTrade[]>;

  // ── Quotes ───────────────────────────────────────────────────────────────────

  /**
   * Get real-time bid/ask quotes for one or more symbols.
   * Optional — not all brokers support streaming or snapshot quotes.
   * @param symbols Array of symbol names to query.
   * @returns Map of symbol → quote. Symbols not found will have `found: false`.
   */
  getQuotes?(symbols: string[]): Promise<Record<string, BrokerQuote>>;

  // ── Canonical Trading Model ────────────────────────────────────────────────

  /**
   * Get runtime capabilities of this broker adapter.
   * Scripts use capabilities to adapt their behaviour to the connected broker.
   */
  getCapabilities(): BrokerCapabilities;

  /**
   * Get all available instruments in canonical QS format.
   * This is the canonical alternative to getAvailableInstruments().
   */
  getInstruments(): Promise<QSSymbolInfo[]>;
}
