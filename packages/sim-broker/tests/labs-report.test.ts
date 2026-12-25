import { describe, it, expect } from 'vitest';
import { buildLabsReport } from '../src/labs-report.ts';
import { DEFAULT_STRATEGY_CONFIG, type PerformanceMetrics, type StrategyConfig, type TradingResult } from '../src/types.ts';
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

function makeCfg(overrides: Partial<StrategyConfig> = {}): StrategyConfig {
  return { ...DEFAULT_STRATEGY_CONFIG, ...overrides };
}

describe('buildLabsReport broker snapshot', () => {
  it('omits the broker block when no config is supplied', () => {
    const report = buildLabsReport(makeTrading(), [makeBar(T0)]);
    expect(report.broker).toBeUndefined();
  });

  it('maps spread, slippage, candle price, leverage, currency and fill timeframe', () => {
    const report = buildLabsReport(makeTrading(), [makeBar(T0)], {
      brokerConfig: makeCfg({
        spread: 0.35,
        slippage: 0.02,
        candlePrice: 'bid',
        leverage: 50,
        currency: 'SGD',
        fillTimeframe: '1m',
      }),
    });
    expect(report.broker).toMatchObject({
      spread: 0.35,
      slippage: 0.02,
      candlePrice: 'bid',
      leverage: 50,
      currency: 'SGD',
      feeModel: 'default',
      feeRate: null,
      fillTimeframe: '1m',
    });
  });

  it('reports fee_model none and percent with its rate', () => {
    const none = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { fee_model: 'none' } }),
    });
    expect(none.broker?.feeModel).toBe('none');
    expect(none.broker?.feeRate).toBeNull();

    const pct = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { fee_model: 'percent', fee_percent: 0.05 } }),
    });
    expect(pct.broker?.feeModel).toBe('percent');
    expect(pct.broker?.feeRate).toBe(0.05);
  });

  it('treats per_lot_fee alone as the per-lot model and defaults its rate to 10', () => {
    const withRate = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { per_lot_fee: 3 } }),
    });
    expect(withRate.broker?.feeModel).toBe('per-lot');
    expect(withRate.broker?.feeRate).toBe(3);

    const bare = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { fee_model: 'per-lot' } }),
    });
    expect(bare.broker?.feeModel).toBe('per-lot');
    expect(bare.broker?.feeRate).toBe(10); // SimEngine's own default
  });

  it('falls back to default for preset (cleared) or unknown fee models', () => {
    // The labs form's "preset" emits explicit-undefined fee keys.
    const cleared = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { fee_model: undefined, fee_percent: undefined, per_lot_fee: undefined } }),
    });
    expect(cleared.broker?.feeModel).toBe('default');

    const unknown = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { fee_model: 'tiered' } }),
    });
    expect(unknown.broker?.feeModel).toBe('default'); // SimEngine ignores unknown names
  });

  it('echoes resolved engine axes, stop-out, swaps and currency', () => {
    const report = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({
        executionOverrides: { stop_out_level: 40 },
        swapMode: 'money',
        swapLong: -30,
        swapShort: -12,
      }),
      resolvedAxes: {
        name: 'bar-match-hedging',
        position: 'netting',
        fill: 'bar-wake',
        fee: 'maker-taker',
        margin: 'simple',
      },
    });
    expect(report.broker).toMatchObject({
      executionStrategy: 'bar-match-hedging',
      positionModel: 'netting',
      fillModel: 'bar-wake',
      marginModel: 'simple',
      feeModel: 'maker-taker',
      stopOutLevel: 40,
      swapMode: 'money',
      swapLong: -30,
      swapShort: -12,
    });
  });

  it('uses the resolved preset fee model instead of default when axes are supplied', () => {
    const report = buildLabsReport(makeTrading(), [], {
      brokerConfig: makeCfg({ executionOverrides: { fee_model: undefined } }),
      resolvedAxes: { name: 'bar-match-hedging', position: 'hedging', fill: 'bar-touch', fee: 'none', margin: 'simple' },
    });
    expect(report.broker?.feeModel).toBe('none');
  });
});