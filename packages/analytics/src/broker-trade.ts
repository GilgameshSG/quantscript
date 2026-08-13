// ── QuantScript Analytics — Broker Trade Type ─────────────────────────────────
// Local copy of the BrokerTrade type used by the analytics module.
// This avoids a dependency on @quantscript/lang's broker subsystem.

/** Order side (direction). */
export type BrokerOrderSide = 'buy' | 'sell';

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
  /** Commission charged for this fill. */
  commission: number;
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
