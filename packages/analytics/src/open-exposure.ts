// ── QuantScript Analytics — Open Exposure ─────────────────────────────────────
// Floating P&L of positions still open at the end of a fill replay.

import type { BrokerTrade } from './broker-trade.ts';

/** Result of {@link computeOpenExposure}. */
export interface OpenExposure {
  /** Price-only floating P&L at lastClose (mid convention; excludes swap and exit commission). */
  openPnl: number;
  /** Number of positions with non-zero remaining signed quantity. */
  openPositionCount: number;
  /** Net signed quantity still open (positive = long, negative = short). */
  openQty: number;
}

const QTY_EPSILON = 1e-9;

/**
 * Compute floating P&L and open position count from fills + the final close.
 *
 * Grouping follows the equity-curve replay: fills accumulate sign from their
 * side (buy +qty, sell −qty) per positionId; fills without a positionId cannot
 * be paired and are ignored. The entry basis is the quantity-weighted average
 * of IN fills. Assumes one direction per positionId (backtest IN/OUT fills);
 * a positionId that reverses direction mid-life is approximated from its IN
 * basis. Open positions are marked at `lastClose` (mid; no spread, swap or
 * exit commission), matching `reconstructEquityCurve`.
 */
export function computeOpenExposure(
  fills: BrokerTrade[],
  lastClose: number | null,
): OpenExposure {
  interface PositionAccum {
    signedQty: number;
    inQty: number;
    inNotional: number;
  }
  const byPosition = new Map<string, PositionAccum>();
  for (const fill of fills) {
    if (fill.positionId == null) continue;
    let acc = byPosition.get(fill.positionId);
    if (!acc) {
      acc = { signedQty: 0, inQty: 0, inNotional: 0 };
      byPosition.set(fill.positionId, acc);
    }
    const signed = fill.side === 'buy' ? fill.qty : -fill.qty;
    acc.signedQty += signed;
    if (fill.entryType === 'IN') {
      acc.inQty += fill.qty;
      acc.inNotional += fill.qty * fill.price;
    }
  }

  let openPnl = 0;
  let openPositionCount = 0;
  let openQty = 0;
  for (const acc of byPosition.values()) {
    if (Math.abs(acc.signedQty) <= QTY_EPSILON) continue;
    openPositionCount++;
    openQty += acc.signedQty;
    if (lastClose == null || acc.inQty <= 0) continue;
    const avgEntry = acc.inNotional / acc.inQty;
    openPnl += (lastClose - avgEntry) * acc.signedQty;
  }

  return {
    openPnl: Number.isFinite(openPnl) ? openPnl : 0,
    openPositionCount,
    openQty: Number.isFinite(openQty) ? openQty : 0,
  };
}
