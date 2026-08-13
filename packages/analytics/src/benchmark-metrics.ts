// ── QuantScript — Benchmark-Relative Metrics ───────────────────────────────────
// Computes alpha, beta, information ratio vs. buy-and-hold benchmark.

import type { Candle } from '@quantscript/data';
import type { EquityCurvePoint, BenchmarkMetrics } from './types.ts';

/**
 * Compute benchmark-relative metrics comparing strategy performance
 * against a buy-and-hold position on the underlying asset.
 *
 * @param equityCurve Strategy's reconstructed bar-by-bar equity curve.
 * @param candles OHLC candles covering the same period.
 * @param initialCapital Strategy's starting capital.
 * @returns Benchmark metrics, or null if insufficient data.
 */
export function computeBenchmarkMetrics(
  equityCurve: EquityCurvePoint[],
  candles: Candle[],
  initialCapital: number,
): BenchmarkMetrics | null {
  if (equityCurve.length < 2 || candles.length < 2) return null;

  // Align candles to equity curve timestamps
  const candleByTime = new Map<number, Candle>();
  for (const c of candles) {
    candleByTime.set(c.time, c);
  }

  // Build aligned series: strategy returns and asset returns
  const strategyReturns: number[] = [];
  const assetReturns: number[] = [];

  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1];
    const curr = equityCurve[i];

    // Strategy return
    if (prev.equity !== 0) {
      strategyReturns.push((curr.equity - prev.equity) / Math.abs(prev.equity));
    } else {
      strategyReturns.push(0);
    }

    // Asset return (buy-and-hold on close prices)
    const prevCandle = candleByTime.get(prev.time);
    const currCandle = candleByTime.get(curr.time);
    if (prevCandle && currCandle && prevCandle.close !== 0) {
      assetReturns.push((currCandle.close - prevCandle.close) / prevCandle.close);
    } else {
      assetReturns.push(0);
    }
  }

  if (strategyReturns.length === 0 || assetReturns.length === 0) return null;

  // ── Benchmark return (buy-and-hold) ─────────────────────────────────────────
  const firstCandle = candles.find(c => c.time <= equityCurve[0].time) ?? candles[0];
  const lastCandle = [...candles].reverse().find(c => c.time <= equityCurve[equityCurve.length - 1].time) ?? candles[candles.length - 1];
  const benchmarkReturn = firstCandle.close !== 0
    ? (lastCandle.close - firstCandle.close) / firstCandle.close
    : 0;

  // ── Strategy total return ───────────────────────────────────────────────────
  const finalEquity = equityCurve[equityCurve.length - 1].equity;
  const strategyTotalReturn = initialCapital !== 0
    ? (finalEquity - initialCapital) / initialCapital
    : 0;

  // ── Alpha (simple excess return) ────────────────────────────────────────────
  const alpha = strategyTotalReturn - benchmarkReturn;

  // ── Beta ────────────────────────────────────────────────────────────────────
  // beta = cov(strategy, asset) / var(asset)
  const n = strategyReturns.length;
  const meanStrategy = mean(strategyReturns);
  const meanAsset = mean(assetReturns);

  let covariance = 0;
  let assetVariance = 0;
  for (let i = 0; i < n; i++) {
    const sDev = strategyReturns[i] - meanStrategy;
    const aDev = assetReturns[i] - meanAsset;
    covariance += sDev * aDev;
    assetVariance += aDev * aDev;
  }

  const beta = assetVariance > 0 ? covariance / assetVariance : 0;

  // ── Information ratio ───────────────────────────────────────────────────────
  // IR = alpha / tracking_error
  // tracking_error = stdev(strategy_returns - asset_returns)
  const activeReturns: number[] = [];
  for (let i = 0; i < n; i++) {
    activeReturns.push(strategyReturns[i] - assetReturns[i]);
  }
  const trackingError = stdev(activeReturns);
  const informationRatio = trackingError > 0
    ? (mean(activeReturns) / trackingError) * Math.sqrt(252) // Annualize assuming ~252 trading days
    : 0;

  return {
    benchmarkReturn,
    alpha,
    beta,
    informationRatio,
  };
}

// ── Statistical helpers ────────────────────────────────────────────────────────

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}
