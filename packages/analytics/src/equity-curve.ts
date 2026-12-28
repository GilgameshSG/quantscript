// ── QuantScript — Equity Curve Reconstruction ──────────────────────────────────
// Reconstructs a bar-by-bar equity curve from fills + OHLC candles.

import type { BrokerTrade } from './broker-trade.ts';
import type { Candle } from '@quantscript/data';
import type { EquityCurvePoint } from './types.ts';

/**
 * Reconstruct a mark-to-market equity curve from fills and candles.
 *
 * Algorithm:
 * 1. Index fills by their bar timestamp for O(1) lookup per candle.
 * 2. Walk through candles chronologically.
 * 3. For each candle, process any fills that occurred at that bar time:
 *    - BUY: cash -= qty * price + commission, positionQty += qty
 *    - SELL: cash += qty * price - commission, positionQty -= qty
 * 4. Compute mark-to-market equity: cash + positionQty * candle.close
 *    (open positions marked at the bar close — mid convention, no spread,
 *    swap or exit commission — so terminal equity includes floating P&L)
 * 5. Track running peak equity and compute drawdown.
 *
 * @param fills Chronologically sorted fills/deals from the broker.
 * @param candles Chronologically sorted OHLC candles.
 * @param initialCapital Starting cash balance.
 * @returns Array of equity curve points, one per candle.
 */
export function reconstructEquityCurve(
  fills: BrokerTrade[],
  candles: Candle[],
  initialCapital: number,
): EquityCurvePoint[] {
  if (candles.length === 0) return [];

  // Index fills by timestamp (Unix seconds) for efficient per-bar lookup.
  // BrokerTrade.timestamp is Unix seconds; Candle.time is also Unix seconds.
  const fillsByTime = new Map<number, BrokerTrade[]>();
  for (const fill of fills) {
    const t = fill.timestamp;
    if (!fillsByTime.has(t)) fillsByTime.set(t, []);
    fillsByTime.get(t)!.push(fill);
  }

  const result: EquityCurvePoint[] = [];
  let cash = initialCapital;
  let positionQty = 0;
  let peakEquity = initialCapital;

  for (const candle of candles) {
    // Process fills that occurred at this bar's timestamp
    const barFills = fillsByTime.get(candle.time);
    if (barFills) {
      for (const fill of barFills) {
        const notional = fill.qty * fill.price;
        const fee = fill.commission;

        if (fill.side === 'buy') {
          cash -= notional + fee;
          positionQty += fill.qty;
        } else {
          // sell
          cash += notional - fee;
          positionQty -= fill.qty;
        }
      }
    }

    // Mark-to-market equity using bar close price
    const equity = cash + positionQty * candle.close;

    // Update peak and compute drawdown
    if (equity > peakEquity) peakEquity = equity;
    const drawdown = peakEquity - equity;
    const drawdownPct = peakEquity > 0 ? (drawdown / peakEquity) * 100 : 0;

    result.push({
      time: candle.time,
      equity,
      cash,
      positionQty,
      drawdown,
      drawdownPct,
    });
  }

  return result;
}

/**
 * Compute intra-bar maximum drawdown using the candle's low price.
 *
 * For each bar where we hold a position, the worst equity within that bar is:
 *   - If long (positionQty > 0): cash + positionQty * low
 *   - If short (positionQty < 0): cash + positionQty * high
 *   - If flat: cash (no intra-bar variation)
 *
 * @param fills Chronologically sorted fills/deals.
 * @param candles Chronologically sorted OHLC candles.
 * @param initialCapital Starting cash balance.
 * @returns The maximum intra-bar drawdown (absolute value).
 */
export function computeIntraBarMaxDrawdown(
  fills: BrokerTrade[],
  candles: Candle[],
  initialCapital: number,
): number {
  if (candles.length === 0) return 0;

  // Index fills by timestamp
  const fillsByTime = new Map<number, BrokerTrade[]>();
  for (const fill of fills) {
    const t = fill.timestamp;
    if (!fillsByTime.has(t)) fillsByTime.set(t, []);
    fillsByTime.get(t)!.push(fill);
  }

  let cash = initialCapital;
  let positionQty = 0;
  let peakEquity = initialCapital;
  let maxDrawdown = 0;

  for (const candle of candles) {
    // Process fills at this bar
    const barFills = fillsByTime.get(candle.time);
    if (barFills) {
      for (const fill of barFills) {
        const notional = fill.qty * fill.price;
        const fee = fill.commission;
        if (fill.side === 'buy') {
          cash -= notional + fee;
          positionQty += fill.qty;
        } else {
          cash += notional - fee;
          positionQty -= fill.qty;
        }
      }
    }

    // Compute worst-case equity within this bar
    let worstEquity: number;
    if (positionQty > 0) {
      // Long position: worst at the low
      worstEquity = cash + positionQty * candle.low;
    } else if (positionQty < 0) {
      // Short position: worst at the high
      worstEquity = cash + positionQty * candle.high;
    } else {
      worstEquity = cash;
    }

    // Update peak using close-price equity (standard)
    const closeEquity = cash + positionQty * candle.close;
    if (closeEquity > peakEquity) peakEquity = closeEquity;

    // Intra-bar drawdown
    const intraBarDD = peakEquity - worstEquity;
    if (intraBarDD > maxDrawdown) maxDrawdown = intraBarDD;
  }

  return maxDrawdown;
}
