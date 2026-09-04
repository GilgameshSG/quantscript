// ── QuantScript — Trade-Level Metrics ──────────────────────────────────────────
// Computes trade-quality statistics from fill/deal data.

import type { BrokerTrade } from './broker-trade.ts';
import type { TradeMetrics } from './types.ts';

/**
 * Compute trade-level metrics from a list of fills/deals.
 *
 * Uses OUT fills (closing deals) for PnL-based metrics, and IN fills
 * (opening deals) for trade count. Trade duration is computed by pairing
 * IN and OUT fills via positionId.
 *
 * @param fills Chronologically sorted fills/deals from the broker.
 * @returns Computed trade metrics.
 */
export function computeTradeMetrics(fills: BrokerTrade[]): TradeMetrics {
  const inFills = fills.filter(f => f.entryType === 'IN');
  const outFills = fills.filter(f => f.entryType === 'OUT');

  // PnL-based metrics from OUT fills
  const winners = outFills.filter(f => (f.pnl ?? 0) > 0);
  const losers = outFills.filter(f => (f.pnl ?? 0) < 0);
  const breakeven = outFills.filter(f => (f.pnl ?? 0) === 0);

  const grossProfit = winners.reduce((sum, f) => sum + (f.pnl ?? 0), 0);
  const grossLoss = Math.abs(losers.reduce((sum, f) => sum + (f.pnl ?? 0), 0));

  const totalOutFills = outFills.length;
  const winRate = totalOutFills > 0 ? winners.length / totalOutFills : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0);
  const averageWin = winners.length > 0 ? grossProfit / winners.length : 0;
  const averageLoss = losers.length > 0 ? grossLoss / losers.length : 0;
  const netProfit = grossProfit - grossLoss;
  const expectancy = totalOutFills > 0
    ? outFills.reduce((sum, f) => sum + (f.pnl ?? 0), 0) / totalOutFills
    : 0;

  // Consecutive wins/losses
  const { maxWins, maxLosses } = computeConsecutiveStreaks(outFills);

  // Total commission drag
  const totalCommission = fills.reduce((sum, f) => sum + (f.commission ?? 0), 0);

  // Gross notional turnover (sum of price * qty across all fills)
  const totalNotional = fills.reduce((sum, f) => sum + f.price * f.qty, 0);

  // Largest win/loss
  const largestWin = winners.length > 0
    ? Math.max(...winners.map(f => f.pnl ?? 0))
    : 0;
  const largestLoss = losers.length > 0
    ? Math.max(...losers.map(f => Math.abs(f.pnl ?? 0)))
    : 0;

  // Average trade duration (pair IN/OUT by positionId)
  const avgDuration = computeAverageTradeDuration(inFills, outFills);

  return {
    totalTrades: inFills.length,
    winningTrades: winners.length,
    losingTrades: losers.length,
    breakevenTrades: breakeven.length,
    winRate,
    grossProfit,
    grossLoss,
    profitFactor,
    averageWin,
    averageLoss,
    expectancy,
    maxConsecutiveWins: maxWins,
    maxConsecutiveLosses: maxLosses,
    totalCommission,
    totalNotional,
    netProfit,
    averageTradeDurationBars: avgDuration,
    largestWin,
    largestLoss,
  };
}

/**
 * Compute the longest consecutive winning and losing streaks in OUT fills.
 */
function computeConsecutiveStreaks(outFills: BrokerTrade[]): {
  maxWins: number;
  maxLosses: number;
} {
  let maxWins = 0;
  let maxLosses = 0;
  let currentWins = 0;
  let currentLosses = 0;

  for (const fill of outFills) {
    const pnl = fill.pnl ?? 0;
    if (pnl > 0) {
      currentWins++;
      currentLosses = 0;
      if (currentWins > maxWins) maxWins = currentWins;
    } else if (pnl < 0) {
      currentLosses++;
      currentWins = 0;
      if (currentLosses > maxLosses) maxLosses = currentLosses;
    } else {
      // Breakeven resets both streaks
      currentWins = 0;
      currentLosses = 0;
    }
  }

  return { maxWins, maxLosses };
}

/**
 * Compute average trade duration in bars by pairing IN and OUT fills
 * via positionId.
 *
 * For each positionId, finds the earliest IN fill and the latest OUT fill,
 * then computes the time difference. Since we don't have bar frequency info
 * here, we return the average duration in seconds. The caller can convert
 * to bars using the timeframe.
 *
 * Returns null if no complete round-trips can be paired.
 */
function computeAverageTradeDuration(
  inFills: BrokerTrade[],
  outFills: BrokerTrade[],
): number | null {
  // Group IN fills by positionId → earliest timestamp
  const entryTimes = new Map<string, number>();
  for (const fill of inFills) {
    if (fill.positionId == null) continue;
    const key = fill.positionId;
    const existing = entryTimes.get(key);
    if (existing == null || fill.timestamp < existing) {
      entryTimes.set(key, fill.timestamp);
    }
  }

  // Group OUT fills by positionId → latest timestamp
  const exitTimes = new Map<string, number>();
  for (const fill of outFills) {
    if (fill.positionId == null) continue;
    const key = fill.positionId;
    const existing = exitTimes.get(key);
    if (existing == null || fill.timestamp > existing) {
      exitTimes.set(key, fill.timestamp);
    }
  }

  // Compute durations for completed round-trips
  const durations: number[] = [];
  for (const [posId, entryTime] of entryTimes) {
    const exitTime = exitTimes.get(posId);
    if (exitTime != null && exitTime > entryTime) {
      durations.push(exitTime - entryTime);
    }
  }

  if (durations.length === 0) return null;
  return durations.reduce((sum, d) => sum + d, 0) / durations.length;
}
