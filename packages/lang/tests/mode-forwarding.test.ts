import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { LogLevel, type LogTag } from '../src/logger.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume: 1000 });
    price = close;
  }
  return bars;
}

async function getEngine(source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);

  const bars = generateBars(20);
  const df = new DataFrame(bars);
  const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];

  const interpreter = new QuantScriptInterpreter({
    log: (message, level, tag) => logs.push({ message, level, tag }),
    isAborted: () => false,
  });

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);
  await interpreter.executeWithDataFrame(ast!, df, bars);

  return (interpreter as any).engineLifecycle.tradingEngine;
}

describe('broker("sim") params forwarding to SimEngine', async () => {
  it('forwards execution_strategy: bar-match-netting', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "bar-match-netting" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine).toBeDefined();
    expect(engine.strategy.position.constructor.name).toBe('NettingPosition');
    expect(engine.strategy.fill.constructor.name).toBe('BarTouchFill');
  });

  it('forwards execution_strategy: bar-match-hedging', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "bar-match-hedging" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.position.constructor.name).toBe('HedgingPosition');
  });

  it('forwards execution_strategy: crypto-spot', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "crypto-spot" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.position.constructor.name).toBe('NettingPosition');
    expect(engine.strategy.fill.constructor.name).toBe('BarTouchFill');
    expect(engine.strategy.fee.constructor.name).toBe('MakerTakerFee');
    expect(engine.strategy.margin.constructor.name).toBe('NoMargin');
  });

  it('forwards execution_strategy: crypto-futures', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "crypto-futures" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.position.constructor.name).toBe('IsolatedMarginPosition');
    expect(engine.strategy.fill.constructor.name).toBe('MarkPriceFill');
    expect(engine.strategy.fee.constructor.name).toBe('MakerTakerFee');
    expect(engine.strategy.margin.constructor.name).toBe('FundingRateMargin');
  });

  it('forwards fill_model axis override', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "bar-match-hedging", fill_model: "bar-close" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.fill.constructor.name).toBe('BarCloseFill');
    expect(engine.strategy.position.constructor.name).toBe('HedgingPosition');
  });

  it('forwards fee_model axis override', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "bar-match-hedging", fee_model: "per-lot" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.fee.constructor.name).toBe('PerLotFee');
  });

  it('forwards margin_model axis override', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "bar-match-hedging", margin_model: "simple" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.margin.constructor.name).toBe('SimpleMargin');
  });

  it('forwards multiple axis overrides simultaneously', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      broker({ adapter: "sim", config: { execution_strategy: "bar-match-netting", fill_model: "bar-close", fee_model: "per-lot", margin_model: "simple" } });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.position.constructor.name).toBe('NettingPosition');
    expect(engine.strategy.fill.constructor.name).toBe('BarCloseFill');
    expect(engine.strategy.fee.constructor.name).toBe('PerLotFee');
    expect(engine.strategy.margin.constructor.name).toBe('SimpleMargin');
  });

  it('defaults to bar-match-hedging when no execution_strategy', async () => {
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      trade.buy({ symbol: "TEST", qty: 1 });
    `);
    expect(engine.strategy.position.constructor.name).toBe('HedgingPosition');
    expect(engine.strategy.fill.constructor.name).toBe('BarTouchFill');
  });

  it('risk.portfolio.maxDrawdown(value, type) applies positional config to SimEngine', async () => {
    // Note: risk.* member calls sit inside a handler because a top-level `risk`
    // token is claimed by the risk(...) declaration grammar.
    const engine = await getEngine(`
      mode({ mode_type: 'backtest', script_name: 'test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onCandle((frame) => {
        risk.portfolio.maxDrawdown(10, "percent_of_equity");
      });
    `);
    expect(engine.riskMaxDrawdownValue).toBe(10);
    expect(engine.riskMaxDrawdownType).toBe('percent_of_equity');
  });
});
