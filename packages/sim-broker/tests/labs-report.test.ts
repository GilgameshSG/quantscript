import { describe, it, expect } from 'vitest';
import { buildLabsReport } from '../src/labs-report.ts';
import type { PerformanceMetrics, TradingResult } from '../src/types.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1704067200; // 2024-01-01T00:00:00Z

function makeBar(time: number): Candle {
  return { time, open: 100, high: 101, low: 99, close: 100, volume: null };
}

function makeMetrics(overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics {
  return {
    netProfit: 500,
    netProfitPercent: 5,
    grossProfit: 900,
    grossLoss: -400,
    profitFactor: 2.25,
    totalTrades: 10,
    winningTrades: 6,
    losingTrades: 4,
    winRate: 60,
    avgWin: 150,
    avgLoss: -100,
    largestWin: 300,
    largestLoss: -200,
    maxDrawdownClosed: 250,
    maxDrawdownClosedPercent: 2.5,
    maxDrawdownOpen: 300,
    maxDrawdownOpenPercent: 3,
    worstOpenPnl: -300,
    minimumBalance: 99_800,
    maxDrawdownDurationBars: 12,
    calmarRatio: 1.5,
    recoveryFactor: 1.66,
    sortinoRatio: 2.1,
    avgTrade: 50,
    sharpeRatio: 1.8,
    annualisationStatus: 'full',
    annualisationDays: 400,
    percentProfitable: 60,
    expectancy: 50,
    totalCommission: 20,
    totalSwap: -5,
    daily: null,
    monthly: null,
    ...overrides,
  };
}

function makeTrading(overrides: Partial<TradingResult> = {}): TradingResult {
  return {
    trades: [],
    equityCurve: [],
    metrics: makeMetrics(),
    openTrades: [],
    closedTrades: [],
    finalEquity: 100_500,
    finalPositionSize: 0,
    initialCapital: 100_000,
    stopOutCount: 0,
    endOfDataAutoCloseCount: 0,
    activity: {
      ordersPlaced: { total: 0, market: 0, limit: 0, stop: 0 },
      rejected: { total: 0, topReason: null },
      fills: { total: 0, market: 0, limit: 0, stop: 0, sl: 0, tp: 0 },
      volume: { lots: 0, units: 0, notional: 0 },
    },
    ...overrides,
  };
}

describe('buildLabsReport', () => {
  it('maps metrics, capital and candle window into the summary model', () => {
    const candles = [makeBar(T0), makeBar(T0 + 86_400)];
    const report = buildLabsReport(makeTrading(), candles, {
      symbol: 'XAUUSD',
      timeframe: '1h',
      inputs: { length: 14 },
      executionTimeMs: 42,
    });

    expect(report.symbol).toBe('XAUUSD');
    expect(report.timeframe).toBe('1h');
    expect(report.barCount).toBe(2);
    expect(report.executionTimeMs).toBe(42);
    expect(report.startTime).toBe(new Date(T0 * 1000).toISOString());
    expect(report.endTime).toBe(new Date((T0 + 86_400) * 1000).toISOString());
    expect(report.initialCapital).toBe(100_000);
    expect(report.finalEquity).toBe(100_500);
    expect(report.netProfit).toBe(500);
    expect(report.netProfitPercent).toBe(5);
    expect(report.profitFactor).toBe(2.25);
    expect(report.totalTrades).toBe(10);
    expect(report.sharpeRatio).toBe(1.8);
    expect(report.sortinoRatio).toBe(2.1);
    expect(report.calmarRatio).toBe(1.5);
    expect(report.annualisationStatus).toBe('full');
    expect(report.annualisationDays).toBe(400);
    expect(report.totalCommission).toBe(20);
    expect(report.totalSwap).toBe(-5);
    expect(report.inputs).toEqual({ length: 14 });
  });

  it('defaults header fields and inputs when no context is given', () => {
    const report = buildLabsReport(makeTrading(), []);
    expect(report.symbol).toBe('');
    expect(report.timeframe).toBe('');
    expect(report.barCount).toBe(0);
    expect(report.executionTimeMs).toBe(0);
    expect(report.startTime).toBe('');
    expect(report.endTime).toBe('');
    expect(report.inputs).toEqual({});
  });

  it('passes null annualised ratios through unchanged', () => {
    const trading = makeTrading({
      metrics: makeMetrics({ sharpeRatio: null, sortinoRatio: null, calmarRatio: null, annualisationStatus: 'insufficient' }),
    });
    const report = buildLabsReport(trading, [makeBar(T0)]);
    expect(report.sharpeRatio).toBeNull();
    expect(report.sortinoRatio).toBeNull();
    expect(report.calmarRatio).toBeNull();
    expect(report.annualisationStatus).toBe('insufficient');
  });
});