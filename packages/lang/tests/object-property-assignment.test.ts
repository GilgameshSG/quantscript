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
    const volume = 1000 + i * 10;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

async function runScript(source: string, barCount = 5) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = generateBars(barCount);
  const df = new DataFrame(bars);
  const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];

  const interpreter = new QuantScriptInterpreter({
    log: (message, level, tag) => logs.push({ message, level, tag }),
    isAborted: () => false,
  });

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, logs, interpreter };
}

describe('Object Property Assignment', () => {
  it('adds a new property to an object', async () => {
    const { result, logs } = await runScript(`
      let pt = { x: 10, y: 20 };
      pt.z = 30;
      console.log(pt.z);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '30')).toBe(true);
  });

  it('updates an existing property on an object', async () => {
    const { result, logs } = await runScript(`
      let pt = { x: 10, y: 20 };
      pt.x = 99;
      console.log(pt.x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '99')).toBe(true);
  });

  it('supports compound assignment on object properties', async () => {
    const { result, logs } = await runScript(`
      let pt = { x: 10, y: 20 };
      pt.x += 5;
      console.log(pt.x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '15')).toBe(true);
  });

  it('handles nested object property assignment', async () => {
    const { result, logs } = await runScript(`
      let obj = { inner: { val: 1 } };
      obj.inner.val = 42;
      console.log(obj.inner.val);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '42')).toBe(true);
  });

  it('adds multiple properties dynamically', async () => {
    const { result, logs } = await runScript(`
      let obj = {};
      obj.a = 1;
      obj.b = 2;
      obj.c = 3;
      console.log(obj.a + obj.b + obj.c);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '6')).toBe(true);
  });

  it('assigns string and boolean properties', async () => {
    const { result, logs } = await runScript(`
      let obj = { name: "test" };
      obj.label = "hello";
      obj.flag = true;
      console.log(obj.label);
      console.log(obj.flag);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'hello')).toBe(true);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('state.* assignments still work correctly', async () => {
    const { result, logs } = await runScript(`
      state.counter = 0;
      state.counter = state.counter + 1;
      console.log(state.counter);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '1')).toBe(true);
  });
});
