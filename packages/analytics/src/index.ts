// ── QuantScript — Trading Performance Analytics ────────────────────────────────
// Main entry point: computes a full performance report from fills + OHLC data.

import type { PerformanceInput, PerformanceReport } from './types.ts';
import { reconstructEquityCurve, computeIntraBarMaxDrawdown } from './equity-curve.ts';
import { computeTradeMetrics } from './trade-metrics.ts';
import { computeRiskMetrics } from './risk-metrics.ts';
import { computeBenchmarkMetrics } from './benchmark-metrics.ts';
import { computeDailyDealCounts } from './daily-deals.ts';
import { computeOpenExposure } from './open-exposure.ts';

export type {
  PerformanceInput,
  PerformanceReport,
  EquityCurvePoint,
  TradeMetrics,
  RiskMetrics,
  BenchmarkMetrics,
  DailyDealCounts,
  EquityCurveBasis,
} from './types.ts';

export type { BrokerTrade, BrokerOrderSide } from './broker-trade.ts';

export * from './annualisation.ts';
export { reconstructEquityCurve, computeIntraBarMaxDrawdown } from './equity-curve.ts';
export { computeTradeMetrics } from './trade-metrics.ts';
export { computeRiskMetrics, computeBarsPerYear, measureBarsPerYear } from './risk-metrics.ts';
export { computeBenchmarkMetrics } from './benchmark-metrics.ts';
export { computeDailyDealCounts } from './daily-deals.ts';
export { computeOpenExposure, type OpenExposure } from './open-exposure.ts';

/**
 * Compute a comprehensive trading performance report.
 *
 * This is the main entry point for the analytics module. It takes fills,
 * OHLC candles, and deployment metadata as inputs, and returns a complete
 * performance report including:
 *
 * - Trade-level metrics (win rate, profit factor, expectancy, etc.)
 * - Reconstructed bar-by-bar equity curve
 * - Risk-adjusted metrics (Sharpe, Sortino, max drawdown, etc.)
 * - Benchmark-relative metrics (alpha, beta, information ratio)
 * - Opening/closing deal counts per UTC day
 *
 * The module is pure computation — no I/O. The caller is responsible for
 * fetching fills from the broker and candles from a data provider.
 *
 * @param input Performance input data (fills, candles, initial capital, etc.)
 * @returns Complete performance report.
 *
 * @example
 * ```ts
 * import { computePerformanceReport } from '@quantscript/analytics';
 *
 * const report = computePerformanceReport({
 *   fills: brokerDeals,
 *   candles: ohlcData,
 *   initialCapital: 100000,
 *   symbol: 'BTCUSD',
 *   timeframe: '1h',
 * });
 *
 * console.log(report.trades.winRate);
 * console.log(report.risk?.sharpeRatio);
 * console.log(report.benchmark?.alpha);
 * ```
 */
export function computePerformanceReport(input: PerformanceInput): PerformanceReport {
  const { fills, candles, initialCapital, symbol, timeframe } = input;

  // ── 1. Trade metrics (always computed, even without candles) ────────────────
  const trades = computeTradeMetrics(fills);

  // ── 2. Equity curve reconstruction ──────────────────────────────────────────
  const equityCurve = reconstructEquityCurve(fills, candles, initialCapital);

  // ── 3. Risk metrics (requires equity curve with ≥2 points) ──────────────────
  let risk = null;
  if (equityCurve.length >= 2) {
    const intraBarDD = computeIntraBarMaxDrawdown(fills, candles, initialCapital);
    risk = computeRiskMetrics(equityCurve, initialCapital, timeframe, intraBarDD);
  }

  // ── 4. Benchmark metrics (requires equity curve + candles) ──────────────────
  let benchmark = null;
  if (equityCurve.length >= 2 && candles.length >= 2) {
    benchmark = computeBenchmarkMetrics(equityCurve, candles, initialCapital);
  }

  // ── 5. Per-day deal activity, spanning the candle range when known ─────────
  const dailyDeals = computeDailyDealCounts(
    fills,
    candles.length > 0 ? candles[0].time : undefined,
    candles.length > 0 ? candles[candles.length - 1].time : undefined,
  );

  // ── 6. Metadata ─────────────────────────────────────────────────────────────
  const finalEquity = equityCurve.length > 0
    ? equityCurve[equityCurve.length - 1].equity
    : initialCapital;
  const lastClose = candles.length > 0 ? candles[candles.length - 1].close : null;
  const openExposure = computeOpenExposure(fills, lastClose);

  return {
    trades,
    equityCurve,
    risk,
    benchmark,
    dailyDeals,
    metadata: {
      symbol,
      timeframe,
      initialCapital,
      finalEquity,
      openPnl: openExposure.openPnl,
      openPositionCount: openExposure.openPositionCount,
      endOfDataPolicy: 'keep_open',
      startDate: candles.length > 0 ? candles[0].time : null,
      endDate: candles.length > 0 ? candles[candles.length - 1].time : null,
      totalBars: candles.length,
    },
  };
}
