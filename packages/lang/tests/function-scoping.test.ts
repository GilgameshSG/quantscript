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
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume, isCurrent: true });
    price = close;
  }
  return bars;
}

async function runScript(source: string, barCount = 20) {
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

describe('User-Defined Function Scoping', async () => {
  it('functions declared BEFORE event handler can be called from handler', async () => {
    const { result, logs } = await runScript(`

      function myHelper(x) {
        return x * 2;
      }

      event.onCandle((df) => {
        let val = myHelper(5);
        console.log("Result: " + val);
      });
    `);
    expect(result.errors).toBe(0);
    const consoleLogs = logs.filter(l => l.message.includes('Result:'));
    expect(consoleLogs.length).toBeGreaterThan(0);
    expect(consoleLogs[0].message).toContain('10');
  });

  it('functions declared AFTER event handler can be called from handler (hoisting)', async () => {
    const { result, logs } = await runScript(`

      event.onCandle((df) => {
        let val = myHelper(5);
        console.log("Result: " + val);
      });

      function myHelper(x) {
        return x * 2;
      }
    `);
    expect(result.errors).toBe(0);
    const consoleLogs = logs.filter(l => l.message.includes('Result:'));
    expect(consoleLogs.length).toBeGreaterThan(0);
    expect(consoleLogs[0].message).toContain('10');
  });

  it('multiple functions can call each other regardless of order', async () => {
    const { result, logs } = await runScript(`

      event.onCandle((df) => {
        let val = funcA(3);
        console.log("Result: " + val);
      });

      function funcA(x) {
        return funcB(x) + 1;
      }

      function funcB(x) {
        return x * 10;
      }
    `);
    expect(result.errors).toBe(0);
    const consoleLogs = logs.filter(l => l.message.includes('Result:'));
    expect(consoleLogs.length).toBeGreaterThan(0);
    expect(consoleLogs[0].message).toContain('31');
  });

  it('functions with loops and conditionals work correctly', async () => {
    const { result, logs } = await runScript(`

      event.onCandle((df) => {
        let sum = sumRange(1, 5);
        console.log("Sum: " + sum);
      });

      function sumRange(from, to) {
        let total = 0;
        for (let i = from; i <= to; i += 1) {
          total = total + i;
        }
        return total;
      }
    `);
    expect(result.errors).toBe(0);
    const consoleLogs = logs.filter(l => l.message.includes('Sum:'));
    expect(consoleLogs.length).toBeGreaterThan(0);
    expect(consoleLogs[0].message).toContain('15');
  });
});
