import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume: 1000 + i * 10 });
    price = close;
  }
  return bars;
}

const STRATEGY = `
  mode({ type: 'backtest', script_name: 'override-test' });
  candles({ symbol: 'TEST', resolution: '1h' });
  event.onCandle((frame) => {
    if (candleIndex == 5) { trade.buy({ symbol: 'TEST', size: { lots: 1 } }); }
  });
`;

function makeInterpreter() {
  return new QuantScriptInterpreter({ log: () => {}, journalMode: 'buffer' });
}

async function runWith(interpreter: QuantScriptInterpreter, source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);
  const bars = generateBars(20);
  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.setAutoExecute(false);
  interpreter.reset();
  await interpreter.loadCandles(series);
  interpreter.updateCode(source);
  await interpreter.executeWithDataFrame(ast!, new DataFrame(bars), bars, 0);
  return interpreter.getFrameModel().outputs.trading;
}

describe('setSimConfigOverride', () => {
  it('overrides the default initial capital', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ initialCapital: 50_000 });
    const trading = await runWith(interpreter, STRATEGY);
    expect(trading?.initialCapital).toBe(50_000);
  });

  it('wins over the script broker() declaration', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ initialCapital: 50_000 });
    const source = `broker({ adapter: 'sim', config: { initial_capital: 20000 } });\n${STRATEGY}`;
    const trading = await runWith(interpreter, source);
    expect(trading?.initialCapital).toBe(50_000);
  });

  it('survives resetForReExecution (engine is recreated with the override)', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ initialCapital: 50_000 });
    await runWith(interpreter, STRATEGY);

    const { ast } = parse(STRATEGY);
    const bars = interpreter.getFrameModel().input.series!.candles;
    interpreter.resetForReExecution();
    await interpreter.executeWithDataFrame(ast!, new DataFrame(bars), bars, 0);
    expect(interpreter.getFrameModel().outputs.trading?.initialCapital).toBe(50_000);
  });

  it('clearing with null restores the declared config', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ initialCapital: 50_000 });
    const source = `broker({ adapter: 'sim', config: { initial_capital: 20000 } });\n${STRATEGY}`;
    await runWith(interpreter, source);
    interpreter.setSimConfigOverride(null);
    const trading = await runWith(interpreter, source);
    expect(trading?.initialCapital).toBe(20_000);
  });

  it('fee_model override replaces the declared fee axis (per-lot -> none)', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ executionOverrides: { fee_model: 'none' } });
    const source = `broker({ adapter: 'sim', config: { fee_model: 'per-lot', per_lot_fee: 7 } });\n${STRATEGY}`;
    const trading = await runWith(interpreter, source);
    expect(trading?.metrics.totalCommission).toBe(0);
  });

  it('an override without executionOverrides preserves the declared fee axis', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ initialCapital: 50_000 });
    const source = `broker({ adapter: 'sim', config: { fee_model: 'per-lot', per_lot_fee: 7 } });\n${STRATEGY}`;
    const trading = await runWith(interpreter, source);
    expect(trading?.metrics.totalCommission).toBeGreaterThan(0);
  });

  it('getResolvedSimConfig is null before the first execution', () => {
    expect(makeInterpreter().getResolvedSimConfig()).toBeNull();
  });

  it('getResolvedSimConfig exposes the merged effective config to the host', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ spread: 0.35, candlePrice: 'bid' });
    const source = `broker({ adapter: 'sim', config: { fee_model: 'per-lot', per_lot_fee: 7, leverage: 30 } });\n${STRATEGY}`;
    await runWith(interpreter, source);
    const cfg = interpreter.getResolvedSimConfig();
    expect(cfg?.spread).toBe(0.35); // override wins
    expect(cfg?.candlePrice).toBe('bid');
    expect(cfg?.leverage).toBe(30); // broker() survives where the override is silent
    expect(cfg?.executionOverrides).toMatchObject({ fee_model: 'per-lot', per_lot_fee: 7 });
  });

  it('reset() clears the resolved config until the next engine creation', async () => {
    const interpreter = makeInterpreter();
    await runWith(interpreter, STRATEGY);
    expect(interpreter.getResolvedSimConfig()).not.toBeNull();
    interpreter.reset();
    expect(interpreter.getResolvedSimConfig()).toBeNull();
  });

  it('a top-level position_mode drives the sim position axis', async () => {
    const interpreter = makeInterpreter();
    const source = `broker({ adapter: 'sim', position_mode: 'netting' });\n${STRATEGY}`;
    await runWith(interpreter, source);
    expect(interpreter.getTradingEngine()?.strategy.position.model).toBe('netting');
  });

  it('a host position_model override wins over a script position_mode', async () => {
    const interpreter = makeInterpreter();
    interpreter.setSimConfigOverride({ executionOverrides: { position_model: 'hedging' } });
    const source = `broker({ adapter: 'sim', position_mode: 'netting' });\n${STRATEGY}`;
    await runWith(interpreter, source);
    expect(interpreter.getTradingEngine()?.strategy.position.model).toBe('hedging');
  });
});