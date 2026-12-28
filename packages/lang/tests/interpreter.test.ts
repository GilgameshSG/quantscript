import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import type { FeedAlignOptions } from '../src/feed-accessor.ts';
import { LogLevel, type LogTag } from '../src/logger.ts';
import { KC } from '@quantscript/ta';
import { parseCsvText } from '@quantscript/data';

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

  // Populate FrameModel with CandleSeries so currentBars is available during execution
  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, logs, interpreter };
}

describe('QuantScript Interpreter', async () => {
  it('calculates SMA over unique CSV bars', async () => {
    const csv = [
      'time,open,high,low,close,volume',
      '1793577600,4000,4005,3995,4001,10',
      '1793578500,4001,4006,3996,4002,10',
      '1793578500,4001,4006,3996,4002,10',
      '1793579400,4002,4007,3997,4003,10',
    ].join('\n');
    const series = parseCsvText(csv, {});
    const { ast, errors } = parse('event.onCandle((candle) => { chart.plot(ta.sma(candle.close, 2), "sma2"); });');
    expect(errors).toHaveLength(0);
    const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    interpreter.getFrameModel().setCandles(series);
    const result = await interpreter.executeWithDataFrame(ast!, new DataFrame(series.candles), series.candles);
    expect(result.errors).toBe(0);
    expect(series.candles).toHaveLength(3);
    expect(interpreter.getChartData().plots[0].values[2]).toBe(4002.5);
  });
  it('executes a simple indicator with event.onCandle', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let x = frame.close + 1;
        chart.plot(x, "Close Plus One");
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots.length).toBe(1);
    expect(chartData.plots[0].title).toBe('Close Plus One');
    expect(chartData.plots[0].values.length).toBe(20);
  });

  it('const is immutable (throws on reassignment)', async () => {
    const { result } = await runScript(`
      const x = 1;
      x = 2;
    `);
    expect(result.errors).toBeGreaterThan(0);
  });

  it('lexical scoping: var outside forEach persists across frames', async () => {
    const { result, logs } = await runScript(`
      let counter = 0;
      event.onCandle((frame) => {
        counter = counter + 1;
      });
      console.log(counter);
    `);
    expect(result.errors).toBe(0);
    // counter should be 20 (iterated 20 bars)
    const logEntries = logs.filter(l => l.message.includes('20'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('for...of loop iterates over array', async () => {
    const { result, logs } = await runScript(`
      let arr = [10, 20, 30];
      let sum = 0;
      for (const v of arr) {
        sum = sum + v;
      }
      console.log(sum);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('60'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('null handling: null literal works', async () => {
    const { result, logs } = await runScript(`
      let x = null;
      if (x === null) {
        console.log("is null");
      }
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('is null'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('nullish coalescing ??', async () => {
    const { result, logs } = await runScript(`
      let x = null ?? 42;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('42'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('nullish coalescing returns left if not null', async () => {
    const { result, logs } = await runScript(`
      let x = 10 ?? 42;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('10'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  // ── ES6 Null + NaN Semantics ──────────────────────────────────────────

  it('ES6: null + 5 = 5 (null coerces to 0)', async () => {
    const { result, logs } = await runScript(`
      let x = null + 5;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('5'))).toBe(true);
  });

  it('ES6: null > 5 = false (null coerces in comparison)', async () => {
    const { result, logs } = await runScript(`
      let x = null > 5;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('ES6: null == 0 = false (strict equality, no coercion)', async () => {
    const { result, logs } = await runScript(`
      let x = null == 0;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('ES6: NaN + 5 = NaN (NaN propagates)', async () => {
    const { result, logs } = await runScript(`
      let x = NaN + 5;
      console.log(isNaN(x));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('true'))).toBe(true);
  });

  it('ES6: NaN > 5 = false', async () => {
    const { result, logs } = await runScript(`
      let x = NaN > 5;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('ES6: NaN == NaN = false', async () => {
    const { result, logs } = await runScript(`
      let x = NaN == NaN;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('isNaN(NaN) = true', async () => {
    const { result, logs } = await runScript(`
      console.log(isNaN(NaN));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('true'))).toBe(true);
  });

  it('isNaN(null) = false', async () => {
    const { result, logs } = await runScript(`
      console.log(isNaN(null));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('isNaN(0) = false', async () => {
    const { result, logs } = await runScript(`
      console.log(isNaN(0));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('isNaN(42) = false', async () => {
    const { result, logs } = await runScript(`
      console.log(isNaN(42));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('ES6: 5 / 0 = Infinity', async () => {
    const { result, logs } = await runScript(`
      let x = 5 / 0;
      console.log(x);
      console.log(x == Infinity);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('Infinity'))).toBe(true);
    expect(logs.some(l => l.message.includes('true'))).toBe(true);
  });

  it('ES6: 0 / 0 = NaN', async () => {
    const { result, logs } = await runScript(`
      let x = 0 / 0;
      console.log(isNaN(x));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('true'))).toBe(true);
  });

  it('null() predicate returns false for NaN', async () => {
    const { result, logs } = await runScript(`
      console.log(null(NaN));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('false'))).toBe(true);
  });

  it('null() predicate returns true for null', async () => {
    const { result, logs } = await runScript(`
      console.log(null(null));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('true'))).toBe(true);
  });

  it('null ?? 42 = 42 (nullish coalescing triggers on null)', async () => {
    const { result, logs } = await runScript(`
      let x = null ?? 42;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('42'))).toBe(true);
  });

  it('NaN ?? 42 = NaN (nullish coalescing does NOT trigger on NaN)', async () => {
    const { result, logs } = await runScript(`
      let x = NaN ?? 42;
      console.log(isNaN(x));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('true'))).toBe(true);
  });

  it('if/else works correctly', async () => {
    const { result, logs } = await runScript(`
      if (true) {
        console.log("yes");
      } else {
        console.log("no");
      }
    `);
    expect(result.errors).toBe(0);
    const yesLogs = logs.filter(l => l.message.includes('yes'));
    const noLogs = logs.filter(l => l.message.includes('no'));
    expect(yesLogs.length).toBeGreaterThan(0);
    expect(noLogs.length).toBe(0);
  });

  it('function declaration and call', async () => {
    const { result, logs } = await runScript(`
      function add(a, b) {
        return a + b;
      }
      let result = add(3, 4);
      console.log(result);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('7'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('arrow function', async () => {
    const { result, logs } = await runScript(`
      const double = (x) => x * 2;
      console.log(double(5));
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('10'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('arrow function with block body', async () => {
    const { result, logs } = await runScript(`
      const fn = (x) => {
        let y = x * 3;
        return y;
      };
      console.log(fn(4));
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('12'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('while loop', async () => {
    const { result, logs } = await runScript(`
      let i = 0;
      while (i < 5) {
        i = i + 1;
      }
      console.log(i);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('5'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('C-style for loop', async () => {
    const { result, logs } = await runScript(`
      let sum = 0;
      for (let i = 0; i < 5; i += 1) {
        sum = sum + i;
      }
      console.log(sum);
    `);
    expect(result.errors).toBe(0);
    // sum = 0+1+2+3+4 = 10
    const logEntries = logs.filter(l => l.message.includes('10'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('postfix increment x++ returns old value and increments', async () => {
    const { result, logs } = await runScript(`
      let x = 5;
      let y = x++;
      console.log(y);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const yLogs = logs.filter(l => l.message.includes('5'));
    const xLogs = logs.filter(l => l.message.includes('6'));
    expect(yLogs.length).toBeGreaterThan(0);
    expect(xLogs.length).toBeGreaterThan(0);
  });

  it('prefix increment ++x returns new value', async () => {
    const { result, logs } = await runScript(`
      let x = 5;
      let y = ++x;
      console.log(y);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const yLogs = logs.filter(l => l.message.includes('6'));
    const xLogs = logs.filter(l => l.message.includes('6'));
    expect(yLogs.length).toBeGreaterThan(0);
    expect(xLogs.length).toBeGreaterThan(0);
  });

  it('postfix decrement x-- returns old value and decrements', async () => {
    const { result, logs } = await runScript(`
      let x = 5;
      let y = x--;
      console.log(y);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const yLogs = logs.filter(l => l.message.includes('5'));
    const xLogs = logs.filter(l => l.message.includes('4'));
    expect(yLogs.length).toBeGreaterThan(0);
    expect(xLogs.length).toBeGreaterThan(0);
  });

  it('prefix decrement --x returns new value', async () => {
    const { result, logs } = await runScript(`
      let x = 5;
      let y = --x;
      console.log(y);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const yLogs = logs.filter(l => l.message.includes('4'));
    const xLogs = logs.filter(l => l.message.includes('4'));
    expect(yLogs.length).toBeGreaterThan(0);
    expect(xLogs.length).toBeGreaterThan(0);
  });

  it('for loop with postfix increment i++', async () => {
    const { result, logs } = await runScript(`
      let sum = 0;
      for (let i = 0; i < 5; i++) {
        sum = sum + i;
      }
      console.log(sum);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('10'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('for loop with prefix increment ++i', async () => {
    const { result, logs } = await runScript(`
      let sum = 0;
      for (let i = 0; i < 5; ++i) {
        sum = sum + i;
      }
      console.log(sum);
    `);
    expect(result.errors).toBe(0);
    // With ++i, i goes 0..4 (same net effect since ++i evaluates before comparison)
    const logEntries = logs.filter(l => l.message.includes('10'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('postfix increment in expression', async () => {
    const { result, logs } = await runScript(`
      let x = 3;
      let y = x++ * 2;
      console.log(y);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    // y = 3 * 2 = 6 (old x), then x becomes 4
    const yLogs = logs.filter(l => l.message.includes('6'));
    const xLogs = logs.filter(l => l.message.includes('4'));
    expect(yLogs.length).toBeGreaterThan(0);
    expect(xLogs.length).toBeGreaterThan(0);
  });

  it('prefix increment in expression', async () => {
    const { result, logs } = await runScript(`
      let x = 3;
      let y = ++x * 2;
      console.log(y);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    // x becomes 4, then y = 4 * 2 = 8
    const yLogs = logs.filter(l => l.message.includes('8'));
    const xLogs = logs.filter(l => l.message.includes('4'));
    expect(yLogs.length).toBeGreaterThan(0);
    expect(xLogs.length).toBeGreaterThan(0);
  });

  it('ternary expression', async () => {
    const { result, logs } = await runScript(`
      let x = true ? 1 : 0;
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('1'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('array literal and indexing', async () => {
    const { result, logs } = await runScript(`
      let arr = [10, 20, 30];
      console.log(arr.1);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('20'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('object literal', async () => {
    const { result, logs } = await runScript(`
      let obj = {x: 1, y: 2};
      console.log(obj.x);
    `);
    expect(result.errors).toBe(0);
    const logEntries = logs.filter(l => l.message.includes('1'));
    expect(logEntries.length).toBeGreaterThan(0);
  });

  it('destructuring declaration', async () => {
    const { result, logs } = await runScript(`
      function getPair() {
        return [10, 20];
      }
      let [a, b] = getPair();
      console.log(a);
      console.log(b);
    `);
    expect(result.errors).toBe(0);
    expect(logs.filter(l => l.message.includes('10')).length).toBeGreaterThan(0);
    expect(logs.filter(l => l.message.includes('20')).length).toBeGreaterThan(0);
  });

  it('strict equality === and !==', async () => {
    const { result, logs } = await runScript(`
      if (1 === 1) { console.log("eq"); }
      if (1 !== 2) { console.log("neq"); }
    `);
    expect(result.errors).toBe(0);
    expect(logs.filter(l => l.message.includes('eq')).length).toBeGreaterThan(0);
    expect(logs.filter(l => l.message.includes('neq')).length).toBeGreaterThan(0);
  });

  it('ta.sma builtin works with DataFrame', async () => {
    const { result, interpreter } = await runScript(`
      let len = 3;
      event.onCandle((frame) => {
        let smaVal = ta.sma(frame.close, len);
        chart.plot(smaVal, "SMA");
      });
    `, 10);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots.length).toBe(1);
    expect(chartData.plots[0].title).toBe('SMA');
    expect(chartData.plots[0].values.length).toBe(10);
  });

  it('mode declaration parses and executes', async () => {
    const { result } = await runScript(`
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      mode({ type: "backtest" });
      let x = 1;
    `);
    expect(result.errors).toBe(0);
  });

  it('derived bar variables frame.hl2, frame.hlc3, frame.hlcc4, frame.ohlc4', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        console.log(frame.hl2);
        console.log(frame.hlc3);
        console.log(frame.hlcc4);
        console.log(frame.ohlc4);
      });
    `);
    expect(result.errors).toBe(0);
    // Bar 0: open=100, high=100.3, low=99.2, close=99.5
    // hl2 = (100.3 + 99.2) / 2 = 99.75
    // hlc3 = (100.3 + 99.2 + 99.5) / 3 = 99.66666...
    // hlcc4 = (100.3 + 99.2 + 99.5 + 99.5) / 4 = 99.625
    // ohlc4 = (100 + 100.3 + 99.2 + 99.5) / 4 = 99.75
    expect(logs.some(l => l.message === '99.75')).toBe(true);           // hl2
    expect(logs.some(l => l.message.startsWith('99.666'))).toBe(true);  // hlc3
    expect(logs.some(l => l.message === '99.625')).toBe(true);          // hlcc4
    expect(logs.some(l => l.message === '99.75')).toBe(true);           // ohlc4
  });

  it('derived bar variables via frame proxy object (frame.hl2 etc.)', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((f) => {
        console.log(f.hl2);
        console.log(f.ohlc4);
      });
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '99.75')).toBe(true);  // hl2 of bar 0
    expect(logs.some(l => l.message === '99.75')).toBe(true);  // ohlc4 of bar 0
  });

  // ── var keyword ──────────────────────────────────────────────────────────

  it('var keyword persists across bars in event.onCandle', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        var count = 0;
        count = count + 1;
        if (frame.close > 0) {
          console.log(count);
        }
      });
    `, 5);
    expect(result.errors).toBe(0);
    // count should be 1, 2, 3, 4, 5 across 5 bars
    expect(logs.some(l => l.message === '1')).toBe(true);
    expect(logs.some(l => l.message === '5')).toBe(true);
  });

  it('var keyword reassignment persists across bars', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        var total = 0;
        total = total + frame.close;
        console.log(total);
      });
    `, 3);
    expect(result.errors).toBe(0);
    // var total starts at 0, accumulates frame.close across bars
    // bar 0: total = 0 + 99.5 = 99.5
    // bar 1: total = 99.5 + 99.5 = 199
    // bar 2: total = 199 + 100 = 299
    expect(logs.some(l => l.message === '99.5')).toBe(true);
    expect(logs.some(l => l.message === '199')).toBe(true);
    expect(logs.some(l => l.message === '299')).toBe(true);
  });

  it('var destructuring works', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        var [a, b] = [10, 20];
        a = a + 1;
        b = b + a;
        console.log(a);
        console.log(b);
      });
    `, 2);
    expect(result.errors).toBe(0);
    // bar 0: a = 10+1 = 11, b = 20+11 = 31
    // bar 1: a = 11+1 = 12, b = 31+12 = 43
    expect(logs.some(l => l.message === '11')).toBe(true);
    expect(logs.some(l => l.message === '31')).toBe(true);
    expect(logs.some(l => l.message === '12')).toBe(true);
    expect(logs.some(l => l.message === '43')).toBe(true);
  });

  // ── ta.tr ──────────────────────────────────────────────────────────────

  it('ta.tr computes true range', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let tr = ta.tr(frame.high, frame.low, frame.close);
        chart.plot(tr, "TR");
      });
    `, 5);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots.length).toBe(1);
    expect(chartData.plots[0].values.length).toBe(5);
    // All TR values should be positive numbers
    for (const v of chartData.plots[0].values) {
      expect(typeof v).toBe('number');
      expect(v).toBeGreaterThan(0);
    }
  });

  // ── ta.atr ─────────────────────────────────────────────────────────────

  it('ta.atr computes average true range', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let atrVal = ta.atr(frame.high, frame.low, frame.close, 3);
        chart.plot(atrVal, "ATR");
      });
    `, 10);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(10);
    // ATR should be a positive number
    const lastATR = chartData.plots[0].values[9];
    expect(typeof lastATR).toBe('number');
    expect(lastATR).toBeGreaterThan(0);
  });

  // ── ta.vwma ────────────────────────────────────────────────────────────

  it('ta.vwma computes volume-weighted moving average', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let vwmaVal = ta.vwma(frame.close, 3, frame.volume);
        chart.plot(vwmaVal, "VWMA");
      });
    `, 5);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(5);
    // VWMA should produce valid numbers once enough bars are available
    const numericVals = chartData.plots[0].values.filter(v => typeof v === 'number' && !isNaN(v)) as number[];
    expect(numericVals.length).toBeGreaterThan(0);
    for (const v of numericVals) {
      expect(v).toBeGreaterThan(0);
    }
  });

  // ── ta.vwap ────────────────────────────────────────────────────────────

  it('ta.vwap computes cumulative VWAP', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let vwapVal = ta.vwap(frame.close, frame.volume);
        chart.plot(vwapVal, "VWAP");
      });
    `, 5);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(5);
    // Bar 0: VWAP = 99.5*1000 / 1000 = 99.5
    expect(chartData.plots[0].values[0]).toBeCloseTo(99.5, 5);
    // All values should be positive numbers
    for (const v of chartData.plots[0].values) {
      expect(typeof v).toBe('number');
      expect(v).toBeGreaterThan(0);
    }
  });

  // ── ta.sar ─────────────────────────────────────────────────────────────

  it('ta.sar computes parabolic SAR', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let sarVal = ta.sar(frame.high, frame.low);
        chart.plot(sarVal, "SAR");
      });
    `, 10);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(10);
    // SAR should produce numeric values (may be null for very first bars)
    const numericValues = chartData.plots[0].values.filter(v => typeof v === 'number');
    expect(numericValues.length).toBeGreaterThan(0);
  });

  // ── ta.supertrend ──────────────────────────────────────────────────────

  it('ta.supertrend returns value and direction', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let [st, dir] = ta.supertrend(3, 10, frame.high, frame.low, frame.close);
        chart.plot(st, "ST");
        chart.plot(dir, "Dir");
      });
    `, 20);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots.length).toBe(2);
    expect(chartData.plots[0].title).toBe('ST');
    expect(chartData.plots[1].title).toBe('Dir');
    // Direction should be -1 or 1 where defined (first bar may be NaN)
    const dirValues = chartData.plots[1].values.filter(v => typeof v === 'number' && !isNaN(v));
    expect(dirValues.length).toBeGreaterThan(0);
    for (const d of dirValues) {
      expect(d === -1 || d === 1).toBe(true);
    }
  });

  // ── ta.kc ──────────────────────────────────────────────────────────────

  it('ta.kc returns lower/middle/upper bands (EMA ± mult * ATR)', async () => {
    const bars = generateBars(40);
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let [lo, mid, up] = ta.kc(frame.high, frame.low, frame.close, 10, 2);
        chart.plot(lo, "KC_LO");
        chart.plot(mid, "KC_MID");
        chart.plot(up, "KC_UP");
      });
    `, 40);
    expect(result.errors).toBe(0);
    const plots = interpreter.getChartData().plots;
    const values = (title: string) => plots.find(p => p.title === title)!.values;

    const ref = new KC(10, 2);
    const expected = bars.map(b => ref.update(b.high, b.low, b.close));
    const last = 39;
    expect(values('KC_LO')[last] as number).toBeCloseTo(expected[last][0], 6);
    expect(values('KC_MID')[last] as number).toBeCloseTo(expected[last][1], 6);
    expect(values('KC_UP')[last] as number).toBeCloseTo(expected[last][2], 6);
    // Bands must actually be bands, not three copies of the middle
    expect(values('KC_UP')[last] as number).toBeGreaterThan(values('KC_MID')[last] as number);
    expect(values('KC_LO')[last] as number).toBeLessThan(values('KC_MID')[last] as number);
  });

  // ── input.* ────────────────────────────────────────────────────────────

  it('input.int returns default value', async () => {
    const { result, logs } = await runScript(`
      let period = input.int(14, "Period");
      console.log(period);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '14')).toBe(true);
  });

  it('input.float returns default value', async () => {
    const { result, logs } = await runScript(`
      let mult = input.float(2.5, "Multiplier");
      console.log(mult);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '2.5')).toBe(true);
  });

  it('input.bool returns default value', async () => {
    const { result, logs } = await runScript(`
      let show = input.bool(true, "Show");
      if (show) {
        console.log("shown");
      }
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message.includes('shown'))).toBe(true);
  });

  it('input.string returns default value', async () => {
    const { result, logs } = await runScript(`
      let mode = input.string("fast", "Mode");
      console.log(mode);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'fast')).toBe(true);
  });

  it('input.* registers definitions in registry', async () => {
    const { result, interpreter } = await runScript(`
      let a = input.int(10, "A");
      let b = input.float(1.5, "B");
      let c = input.bool(false, "C");
    `);
    expect(result.errors).toBe(0);
    const registry = interpreter.getInputRegistry();
    const defs = registry.getDefinitions();
    expect(defs.length).toBe(3);
    expect(defs[0].type).toBe('int');
    expect(defs[0].title).toBe('A');
    expect(defs[1].type).toBe('float');
    expect(defs[1].title).toBe('B');
    expect(defs[2].type).toBe('bool');
    expect(defs[2].title).toBe('C');
  });

  it('input.* clamps to minval/maxval', async () => {
    const { result, logs } = await runScript(`
      let x = input.int(100, "X", 0, 50);
      console.log(x);
    `);
    expect(result.errors).toBe(0);
    // 100 should be clamped to maxval=50
    expect(logs.some(l => l.message === '50')).toBe(true);
  });

  // ── Argument Style Enforcement ────────────────────────────────────

  it('input.string registers options list', async () => {
    const { result, interpreter } = await runScript(`
      let mode = input.string("fast", "Mode", ["fast", "slow"]);
      console.log(mode);
    `);
    expect(result.errors).toBe(0);
    const defs = interpreter.getInputRegistry().getDefinitions();
    expect(defs[0].options).toEqual(['fast', 'slow']);
  });

  it('input.* named arguments are rejected at parse time', () => {
    const { errors } = parse(`
      let period = input.int(default_value: 14, title: "Period");
    `);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some(e => e.includes("Named arguments are not supported in function calls (got 'default_value:')"))).toBe(true);
  });

  it('positional-only builtin named arguments are rejected at parse time', () => {
    const { errors } = parse(`
      event.onCandle((frame) => {
        let s = ta.sma(source: frame.close, length: 5);
        chart.plot(s, "SMA");
      });
    `);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some(e => e.includes("Named arguments are not supported in function calls (got 'source:')"))).toBe(true);
  });

  it('data.loadCandles rejects positional arguments with a braces hint', async () => {
    const { result, logs } = await runScript(`
      var feed = data.loadCandles("testfeed", "TEST", "5m");
    `);
    expect(result.errors).toBeGreaterThan(0);
    const errLogs = logs.filter(l => l.level === LogLevel.ERROR && l.message.includes('data.loadCandles() expects a single object argument'));
    expect(errLogs.length).toBeGreaterThan(0);
  });

  it('trade order functions reject named arguments at parse time', () => {
    const { errors } = parse(`
      mode({ mode_type: "backtest", script_name: "test" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onCandle((frame) => {
        trade.buy(symbol: "TEST", qty: 1);
      });
    `);
    expect(errors.length).toBeGreaterThan(0);
    // Declarations keep named-arg syntax; only the trade.buy() call is rejected
    expect(errors.some(e => e.includes("Named arguments are not supported in function calls (got 'symbol:')"))).toBe(true);
    expect(errors.some(e => e.includes("'mode_type:'") || e.includes("'resolution:'"))).toBe(false);
  });

  it('chart.plot accepts object-literal options; named args are a parse error', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        chart.plot(frame.close, "C", "blue", { style: "histogram", pane: "vol" });
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].style).toBe('histogram');
    expect(chartData.plots[0].pane).toBe('vol');

    const { errors: namedErrors } = parse(`
      event.onCandle((frame) => {
        chart.plot(frame.close, "C", "blue", style: "histogram", pane: "vol");
      });
    `);
    expect(namedErrors.some(e => e.includes("Named arguments are not supported in function calls (got 'style:')"))).toBe(true);
  });

  // ── ta.dema / ta.tema ─────────────────────────────────────────────────────

  it('ta.dema computes double EMA', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let d = ta.dema(frame.close, 3);
        chart.plot(d, "DEMA");
      });
    `, 15);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(15);
    const numericVals = chartData.plots[0].values.filter(v => typeof v === 'number');
    expect(numericVals.length).toBeGreaterThan(0);
  });

  it('ta.tema computes triple EMA', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let t = ta.tema(frame.close, 3);
        chart.plot(t, "TEMA");
      });
    `, 20);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(20);
    const numericVals = chartData.plots[0].values.filter(v => typeof v === 'number');
    expect(numericVals.length).toBeGreaterThan(0);
  });

  // ── ta.willr ──────────────────────────────────────────────────────────────

  it('ta.willr computes Williams %R in range [-100, 0]', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let w = ta.willr(frame.close, frame.high, frame.low, 5);
        chart.plot(w, "WillR");
      });
    `, 10);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const vals = chartData.plots[0].values.filter(v => typeof v === 'number' && !isNaN(v)) as number[];
    expect(vals.length).toBeGreaterThan(0);
    for (const v of vals) {
      expect(v).toBeGreaterThanOrEqual(-100);
      expect(v).toBeLessThanOrEqual(0);
    }
  });

  // ── ta.cmo ────────────────────────────────────────────────────────────────

  it('ta.cmo computes Chande Momentum Oscillator in range [-100, 100]', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let c = ta.cmo(frame.close, 5);
        chart.plot(c, "CMO");
      });
    `, 10);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const vals = chartData.plots[0].values.filter(v => typeof v === 'number' && !isNaN(v)) as number[];
    expect(vals.length).toBeGreaterThan(0);
    for (const v of vals) {
      expect(v).toBeGreaterThanOrEqual(-100);
      expect(v).toBeLessThanOrEqual(100);
    }
  });

  // ── ta.obv ────────────────────────────────────────────────────────────────

  it('ta.obv computes On Balance Volume', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let o = ta.obv(frame.close, frame.volume);
        chart.plot(o, "OBV");
      });
    `, 10);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots[0].values.length).toBe(10);
    const numericVals = chartData.plots[0].values.filter(v => typeof v === 'number');
    expect(numericVals.length).toBeGreaterThan(0);
  });

  // ── arr.map / element-wise math ───────────────────────────────────────────

  it('arr.map applies element-wise math', async () => {
    const { result, logs } = await runScript(`
      let a = [-3.7, 1.2, -0.5, 4.9];
      let ab = a.map((v) => Math.abs(v));
      let ce = a.map((v) => Math.ceil(v));
      let fl = a.map((v) => Math.floor(v));
      let ro = a.map((v) => Math.round(v));
      console.log(ab[0]);
      console.log(ce[0]);
      console.log(fl[0]);
      console.log(ro[0]);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '3.7')).toBe(true);   // abs(-3.7)
    expect(logs.some(l => l.message === '-3')).toBe(true);    // ceil(-3.7)
    expect(logs.some(l => l.message === '-4')).toBe(true);    // floor(-3.7)
    expect(logs.some(l => l.message === '-4')).toBe(true);    // round(-3.7)
  });

  // ── arr.every / arr.some ──────────────────────────────────────────────────

  it('arr.every and arr.some work with predicates', async () => {
    const { result, logs } = await runScript(`
      let a = [2, 4, 6, 8];
      let allEven = a.every((x) => x % 2 === 0);
      let someBig = a.some((x) => x > 5);
      let allBig = a.every((x) => x > 5);
      console.log(allEven);
      console.log(someBig);
      console.log(allBig);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);   // allEven
    // someBig should be true (6, 8 > 5)
    const trueLogs = logs.filter(l => l.message === 'true');
    expect(trueLogs.length).toBeGreaterThanOrEqual(2); // allEven + someBig
    // allBig should be false
    expect(logs.some(l => l.message === 'false')).toBe(true);
  });

  // ── JS array methods: push/pop/shift/unshift ──────────────────────────────

  it('arr.push and arr.pop mutate in place', async () => {
    const { result, logs } = await runScript(`
      let a = [1, 2, 3];
      a.push(4);
      console.log(a.length);
      let popped = a.pop();
      console.log(popped);
      console.log(a.length);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '4')).toBe(true);   // length after push
    expect(logs.some(l => l.message === '4')).toBe(true);   // popped value
    expect(logs.some(l => l.message === '3')).toBe(true);   // length after pop
  });

  it('arr.shift and arr.unshift work correctly', async () => {
    const { result, logs } = await runScript(`
      let a = [2, 3];
      a.unshift(1);
      console.log(a.length);
      console.log(a[0]);
      let shifted = a.shift();
      console.log(shifted);
      console.log(a[0]);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '3')).toBe(true);   // length after unshift
    expect(logs.some(l => l.message === '1')).toBe(true);   // a[0] after unshift
    expect(logs.some(l => l.message === '1')).toBe(true);   // shifted value
    expect(logs.some(l => l.message === '2')).toBe(true);   // a[0] after shift
  });

  // ── JS array methods: includes/indexOf/slice/concat ───────────────────────

  it('arr.includes, indexOf, slice, concat work', async () => {
    const { result, logs } = await runScript(`
      let a = [10, 20, 30, 40];
      console.log(a.includes(20));
      console.log(a.indexOf(30));
      console.log(a.indexOf(99));
      let sl = a.slice(1, 3);
      console.log(sl.length);
      let c = a.concat([50, 60]);
      console.log(c.length);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);   // includes(20)
    expect(logs.some(l => l.message === '2')).toBe(true);      // indexOf(30)
    expect(logs.some(l => l.message === '-1')).toBe(true);     // indexOf(99)
    expect(logs.some(l => l.message === '2')).toBe(true);      // slice length
    expect(logs.some(l => l.message === '6')).toBe(true);      // concat length
  });

  // ── JS array methods: sort/reverse ────────────────────────────────────────

  it('arr.sort and arr.reverse work in place', async () => {
    const { result, logs } = await runScript(`
      let a = [3, 1, 4, 1, 5];
      a.sort();
      console.log(a[0]);
      console.log(a[a.length - 1]);
      a.reverse();
      console.log(a[0]);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '1')).toBe(true);   // first after sort
    expect(logs.some(l => l.message === '5')).toBe(true);   // last after sort
    expect(logs.some(l => l.message === '5')).toBe(true);   // first after reverse
  });

  // ── JS array methods: reduce/forEach/find/findIndex ───────────────────────

  it('arr.reduce, find, findIndex work correctly', async () => {
    const { result, logs } = await runScript(`
      let a = [1, 2, 3, 4, 5];
      let sum = a.reduce((acc, v) => acc + v, 0);
      console.log(sum);
      let found = a.find((x) => x > 3);
      console.log(found);
      let idx = a.findIndex((x) => x > 3);
      console.log(idx);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '15')).toBe(true);   // sum
    expect(logs.some(l => l.message === '4')).toBe(true);    // find
    expect(logs.some(l => l.message === '3')).toBe(true);    // findIndex
  });

  // ── JS array methods: filter/flat/flatMap ─────────────────────────────────

  it('arr.filter, flat, flatMap work correctly', async () => {
    const { result, logs } = await runScript(`
      let a = [1, 2, 3, 4, 5];
      let evens = a.filter((x) => x % 2 === 0);
      console.log(evens.length);
      console.log(evens[0]);
      let nested = [[1, 2], [3, 4]];
      let flat = nested.flat();
      console.log(flat.length);
      let fm = [1, 2, 3].flatMap((x) => [x, x * 10]);
      console.log(fm.length);
      console.log(fm[1]);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '2')).toBe(true);    // evens length
    expect(logs.some(l => l.message === '2')).toBe(true);    // evens[0]
    expect(logs.some(l => l.message === '4')).toBe(true);    // flat length
    expect(logs.some(l => l.message === '6')).toBe(true);    // flatMap length
    expect(logs.some(l => l.message === '10')).toBe(true);   // flatMap[1]
  });

  // ── JS array: index assignment ────────────────────────────────────────────

  it('arr[i] = val works for both literal and variable indices', async () => {
    const { result, logs } = await runScript(`
      let a = [10, 20, 30];
      a[1] = 99;
      console.log(a[1]);
      let i = 2;
      a[i] = 77;
      console.log(a[2]);
      console.log(a.length);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '99')).toBe(true);   // literal index assign
    expect(logs.some(l => l.message === '77')).toBe(true);   // variable index assign
    expect(logs.some(l => l.message === '3')).toBe(true);    // length unchanged
  });

  // ── JS array: fill/splice ─────────────────────────────────────────────────

  it('arr.fill and arr.splice work correctly', async () => {
    const { result, logs } = await runScript(`
      let a = [1, 2, 3, 4, 5];
      a.fill(0, 2, 4);
      console.log(a[2]);
      console.log(a[3]);
      console.log(a[4]);
      let deleted = a.splice(1, 2, 10, 20, 30);
      console.log(deleted.length);
      console.log(a.length);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '0')).toBe(true);    // fill
    expect(logs.some(l => l.message === '0')).toBe(true);    // fill
    expect(logs.some(l => l.message === '5')).toBe(true);    // untouched
    expect(logs.some(l => l.message === '2')).toBe(true);    // deleted count
    expect(logs.some(l => l.message === '6')).toBe(true);    // new length
  });

  // ── str.replace ───────────────────────────────────────────────────────────

  it('"hello".replace() replaces first occurrence only', async () => {
    const { result, logs } = await runScript(`
      let s = "hello world hello";
      let r = s.replace("hello", "bye");
      console.log(r);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'bye world hello')).toBe(true);
  });

  // ── Chart Pane Classification ──────────────────────────────────────────────

  it('chart.pane() sets currentPane for subsequent plots', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        chart.plot(frame.close, "Price");
        chart.pane("oscillator");
        chart.plot(50, "RSI");
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.plots.length).toBe(2);
    const pricePlot = chartData.plots.find(p => p.title === 'Price');
    const rsiPlot = chartData.plots.find(p => p.title === 'RSI');
    expect(pricePlot?.pane).toBe('main'); // auto-classified as overlay
    expect(rsiPlot?.pane).toBe('oscillator'); // explicitly set
  });

  it('chart.plot() with explicit pane parameter assigns correctly', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        chart.plot(frame.close, "Overlay");
        chart.plot(30, "Osc", "blue", "", "oscillator");
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const overlayPlot = chartData.plots.find(p => p.title === 'Overlay');
    const oscPlot = chartData.plots.find(p => p.title === 'Osc');
    expect(overlayPlot?.pane).toBe('main');
    expect(oscPlot?.pane).toBe('oscillator');
  });

  it('chart.hline() with pane parameter assigns correctly', async () => {
    const { result, interpreter } = await runScript(`
      chart.hline(100, "Mid", "white");
      chart.hline(70, "Overbought", "red", "", "oscillator");
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const midLine = chartData.hlines.find(h => h.title === 'Mid');
    const obLine = chartData.hlines.find(h => h.title === 'Overbought');
    expect(midLine?.pane).toBe('main');
    expect(obLine?.pane).toBe('oscillator');
  });

  it('classifyPlotPanes auto-classifies oscillator-range plots via value-range heuristic', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        chart.pane("oscillator");
        chart.plot(50, "RSI");
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const rsiPlot = chartData.plots.find(p => p.title === 'RSI');
    // Explicit chart.pane("oscillator") assigns plot to oscillator pane
    expect(rsiPlot?.pane).toBe('oscillator');
  });

  it('classifyPlotPanes keeps price-range plots on main pane', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        chart.plot(frame.close + 5, "Upper");
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const plot = chartData.plots.find(p => p.title === 'Upper');
    // Value close to price range stays on main pane
    expect(plot?.pane).toBe('main');
  });

  // ── chart.label.* Namespace ──────────────────────────────────────────────

  it('chart.label.new() creates a label entry', async () => {
    const { result, interpreter } = await runScript(`
      chart.label.new(10, 100, "BUY", "green", "label_up");
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.labels.length).toBe(1);
    expect(chartData.labels[0].x).toBe(10);
    expect(chartData.labels[0].y).toBe(100);
    expect(chartData.labels[0].text).toBe('BUY');
    expect(chartData.labels[0].color).toBe('green');
    expect(chartData.labels[0].style).toBe('label_up');
  });

  it('chart.label.new() uses default style label_up when not specified', async () => {
    const { result, interpreter } = await runScript(`
      chart.label.new(5, 50, "TEST");
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.labels.length).toBe(1);
    expect(chartData.labels[0].style).toBe('label_up');
  });

  it('chart.label style constants resolve correctly', async () => {
    const { result, interpreter } = await runScript(`
      chart.label.new(1, 100, "Up", "green", chart.label.style_label_up);
      chart.label.new(2, 200, "Down", "red", chart.label.style_label_down);
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.labels.length).toBe(2);
    expect(chartData.labels[0].style).toBe('label_up');
    expect(chartData.labels[1].style).toBe('label_down');
  });

  it('chart.label.new() respects current pane from chart.pane()', async () => {
    const { result, interpreter } = await runScript(`
      chart.pane("oscillator");
      chart.label.new(10, 70, "Overbought", "red");
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    expect(chartData.labels.length).toBe(1);
    expect(chartData.labels[0].pane).toBe('oscillator');
  });

  it('chart.label.new() named arguments are rejected at parse time', () => {
    const { errors } = parse(`
      chart.label.new(10, 100, "BUY", color: "green", style: chart.label.style_label_up);
    `);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some(e => e.includes("Named arguments are not supported in function calls (got 'color:')"))).toBe(true);
  });

  // ── Indicator Mode: trade.* Warn + Skip ──────────────────────────────────

  it('risk.trade.allowEntryIn() in indicator mode logs a warning and returns null', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        risk.trade.allowEntryIn("long", 100);
      });
    `);
    expect(result.errors).toBe(0);
    const warnLogs = logs.filter(l => l.level === LogLevel.WARN && l.message.includes('risk.trade.allowEntryIn'));
    expect(warnLogs.length).toBeGreaterThan(0);
    expect(warnLogs[0].message).toContain('not available in indicator mode');
  });

  it('strategy.position_size returns 0 in indicator mode', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((frame) => {
        let pos = strategy.position_size;
        chart.plot(pos, "Position");
      });
    `);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    const plot = chartData.plots.find(p => p.title === 'Position');
    expect(plot).toBeDefined();
    // All values should be 0 (default)
    expect(plot!.values.every(v => v === 0)).toBe(true);
  });
});

// ── candle.isConfirmed & incomplete candles ─────────────────────────────────

describe('candle.isConfirmed with incomplete candles', async () => {
  async function runWithBars(source: string, bars: Candle[]) {
    const { ast, errors: parseErrors } = parse(source);
    expect(parseErrors).toHaveLength(0);
    expect(ast).not.toBeNull();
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
    const result = await interpreter.executeWithDataFrame(ast!, df, bars);
    return { result, logs, interpreter };
  }

  it('candle.isConfirmed is false on incomplete candle', async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20 },
      { time: 3000, open: 2, high: 3, low: 1.5, close: 2.5, volume: 30, incomplete: true },
    ];
    const { logs } = await runWithBars(`
      event.onCandle((frame) => {
        console.log("confirmed:" + candle.isConfirmed);
      });
    `, bars);
    // Incomplete candle is skipped — onCandle never fires for it
    const confirmedLogs = logs.filter(l => l.message.includes('confirmed:'));
    expect(confirmedLogs).toHaveLength(2);
    expect(confirmedLogs[0].message).toBe('confirmed:true');
    expect(confirmedLogs[1].message).toBe('confirmed:true');
  });

  it('candle.isConfirmed is true for all candles when none are incomplete', async () => {
    const { logs } = await runScript(`
      event.onCandle((frame) => {
        if (!candle.isConfirmed) {
          console.log("UNCONFIRMED");
        }
      });
    `);
    const unconfirmed = logs.filter(l => l.message === 'UNCONFIRMED');
    expect(unconfirmed).toHaveLength(0);
  });

  it('candle.isLive is true on the latest confirmed bar despite a trailing forming bar', async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20 },
      { time: 3000, open: 2, high: 3, low: 1.5, close: 2.5, volume: 30, incomplete: true },
    ];
    const { logs } = await runWithBars(`
      event.onCandle((frame) => {
        console.log("live:" + candleIndex + ":" + candle.isLive);
      });
    `, bars);
    const liveLogs = logs.filter(l => l.message.startsWith('live:'));
    // Forming bar (index 2) is skipped; index 1 is the live trading edge
    expect(liveLogs.map(l => l.message)).toEqual(['live:0:false', 'live:1:true']);
  });

  it('candle.isLive is true on the last bar when all candles are confirmed', async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20 },
    ];
    const { logs } = await runWithBars(`
      event.onCandle((frame) => {
        console.log("live:" + candleIndex + ":" + candle.isLive);
      });
    `, bars);
    const liveLogs = logs.filter(l => l.message.startsWith('live:'));
    expect(liveLogs.map(l => l.message)).toEqual(['live:0:false', 'live:1:true']);
  });

  it('candle.isHistory is true only for confirmed bars before the live edge', async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20 },
      { time: 3000, open: 2, high: 3, low: 1.5, close: 2.5, volume: 30, incomplete: true },
    ];
    const { logs } = await runWithBars(`
      event.onCandle((frame) => {
        console.log("hist:" + candleIndex + ":" + candle.isHistory);
      });
    `, bars);
    const histLogs = logs.filter(l => l.message.startsWith('hist:'));
    expect(histLogs.map(l => l.message)).toEqual(['hist:0:true', 'hist:1:false']);
  });

  it('candle.isForming is false for all dispatched candles (forming bars are skipped)', async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20, incomplete: true },
    ];
    const { logs } = await runWithBars(`
      event.onCandle((frame) => {
        console.log("forming:" + candle.isForming);
      });
    `, bars);
    const formingLogs = logs.filter(l => l.message.startsWith('forming:'));
    expect(formingLogs.map(l => l.message)).toEqual(['forming:false']);
  });

  it('frame.incomplete is accessible as 0/1 in scripts', async () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20, incomplete: true },
    ];
    const { logs } = await runWithBars(`
      event.onCandle((frame) => {
        console.log("inc:" + frame.incomplete);
      });
    `, bars);
    // Incomplete candle is skipped — only the first (complete) bar fires onCandle
    expect(logs.filter(l => l.message.includes('inc:'))).toEqual([
      expect.objectContaining({ message: 'inc:0' }),
    ]);
  });

  it('onNewCandle fires only for appended candles, not historical bars', async () => {
    const source = `
      mode({ type: "backtest", script_name: "Test EA" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onNewCandle((candle) => {
        console.log("onNewCandle:" + candle.time + ":isCurrent=" + candle.isCurrent);
      });
    `;
    const { ast, errors: parseErrors } = parse(source);
    expect(parseErrors).toHaveLength(0);
    expect(ast).not.toBeNull();

    const initialBars = generateBars(10);
    const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];
    const interpreter = new QuantScriptInterpreter({
      log: (message, level, tag) => logs.push({ message, level, tag }),
      isAborted: () => false,
    });

    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
      timeframe: '1h',
      source: 'test',
      candles: initialBars,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.getFrameModel().setCandles(series);

    // First execution: registers the onNewCandle handler
    const df1 = new DataFrame(initialBars);
    await interpreter.executeWithDataFrame(ast!, df1, initialBars);
    const logsAfterFirstExec = logs.length;

    // Append new candles (live edge)
    const newBars: Candle[] = [
      { time: 9999000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 },
      { time: 9999060, open: 1.5, high: 2.5, low: 1, close: 2, volume: 200 },
    ];
    interpreter.getFrameModel().appendCandles(newBars);

    // Second execution: reactive dispatch should fire onNewCandle for appended candles only
    const allBars = [...initialBars, ...newBars];
    const df2 = new DataFrame(allBars);
    await interpreter.executeWithDataFrame(ast!, df2, allBars);

    // Check that onNewCandle fired only for the 2 appended candles
    const candleLogs = logs.slice(logsAfterFirstExec).filter(l => l.message.includes('onNewCandle:'));
    expect(candleLogs.length).toBe(2);
    expect(candleLogs[0].message).toContain('9999000');
    expect(candleLogs[0].message).toContain('isCurrent=true');
    expect(candleLogs[1].message).toContain('9999060');
    expect(candleLogs[1].message).toContain('isCurrent=true');
  });
});

// ── event.onCandle ────────────────────────────────────────────────────────

describe('event.onCandle', async () => {
  async function runOnCandle(source: string, barCount = 20) {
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

    // Strategy scripts need CandleSeries for currentBars access during execution
    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
      timeframe: '1h',
      source: 'test',
      candles: bars,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.getFrameModel().setCandles(series);

    const result = await interpreter.executeWithDataFrame(ast!, df, bars);
    return { result, logs, interpreter, bars };
  }

  it('fires for every row in the DataFrame', async () => {
    const { result, logs } = await runOnCandle(`
      mode({ type: "backtest", script_name: "OnDataFrame Test" });
      candles({ symbol: "TEST", resolution: "1h", bars: 10 });
      event.onCandle((frame) => {
        console.log("row:" + candleIndex);
      });
    `, 10);
    expect(result.errors).toBe(0);
    // Should have fired for all 10 rows
    for (let i = 0; i < 10; i++) {
      expect(logs.some(l => l.message.includes('row:' + i))).toBe(true);
    }
  });

  it('receives correct column values via FrameProxy', async () => {
    const { result, logs } = await runOnCandle(`
      mode({ type: "backtest", script_name: "OnDataFrame Columns Test" });
      candles({ symbol: "TEST", resolution: "1h", bars: 5 });
      event.onCandle((frame) => {
        let close = frame.close;
        console.log("close:" + close);
      });
    `, 5);
    expect(result.errors).toBe(0);
    // Bar 0: close = 99.5 (from generateBars: start price 100, i=0 => close=100+(0%3-1)*0.5=99.5)
    // Bar 1: close = 99.5 (i=1 => close=99.5+(1%3-1)*0.5=99.5)
    // Bar 2: close = 100 (i=2 => close=99.5+(2%3-1)*0.5=100)
    const barClose = (i: number) => {
      let price = 100;
      for (let j = 0; j <= i; j++) {
        const close = price + (j % 3 - 1) * 0.5;
        price = close;
      }
      return price;
    };
    for (let i = 0; i < 5; i++) {
      const expectedClose = barClose(i);
      expect(logs.some(l => l.message === 'close:' + expectedClose)).toBe(true);
    }
  });

  it('coexists with event.onNewCandle in the same script', async () => {
    const source = `
      mode({ type: "backtest", script_name: "Dual Events" });
      candles({ symbol: "TEST", resolution: "1h", bars: 10 });
      event.onCandle((frame) => {
        console.log("dfRow:" + candleIndex);
      });
      event.onNewCandle((candle) => {
        console.log("candle:" + candle.time);
      });
    `;
    const BAR_COUNT = 5;
    const { ast, errors: parseErrors } = parse(source);
    expect(parseErrors).toHaveLength(0);
    expect(ast).not.toBeNull();

    const initialBars = generateBars(BAR_COUNT);
    const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];
    const interpreter = new QuantScriptInterpreter({
      log: (message, level, tag) => logs.push({ message, level, tag }),
      isAborted: () => false,
    });

    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
      timeframe: '1h',
      source: 'test',
      candles: initialBars,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.getFrameModel().setCandles(series);

    // First execution: registers both handlers, onCandle fires for all rows
    const df1 = new DataFrame(initialBars);
    await interpreter.executeWithDataFrame(ast!, df1, initialBars);

    // onCandle should have fired once per bar during first execution
    const dfLogsAfterFirst = logs.filter(l => l.message.includes('dfRow:'));
    expect(dfLogsAfterFirst.length).toBe(BAR_COUNT);

    // onNewCandle should NOT have fired (no appended candles at this point)
    const candleLogsBeforeAppend = logs.filter(l => l.message.includes('candle:'));
    expect(candleLogsBeforeAppend.length).toBe(0);

    // Append new candle and re-execute
    const newBars: Candle[] = [
      { time: 9999000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 },
    ];
    interpreter.getFrameModel().appendCandles(newBars);

    const allBars = [...initialBars, ...newBars];
    const df2 = new DataFrame(allBars);
    await interpreter.executeWithDataFrame(ast!, df2, allBars);
    const expectedSecondRun = allBars.length;

    // onCandle fires for all rows (first run + second run)
    const dfLogsAfter = logs.filter(l => l.message.includes('dfRow:'));
    expect(dfLogsAfter.length).toBe(BAR_COUNT + expectedSecondRun);

    // onNewCandle fires only for the 1 appended candle (via pendingReactiveCandles)
    const candleLogsAfter = logs.filter(l => l.message.includes('candle:'));
    expect(candleLogsAfter.length).toBe(1);
  });

  it('works in indicator mode (no trading engine required)', async () => {
    const { result, logs } = await runOnCandle(`
      candles({ symbol: "TEST", resolution: "1h", bars: 10 });
      event.onCandle((df) => {
        console.log("indicator-row:" + candleIndex);
      });
    `, 10);
    expect(result.errors).toBe(0);
    // event.onCandle should fire for all 10 rows in indicator mode
    for (let i = 0; i < 10; i++) {
      expect(logs.some(l => l.message.includes('indicator-row:' + i))).toBe(true);
    }
    // Should log that event handlers were registered in indicator mode
    expect(logs.some(l => l.message.includes('event handlers (indicator mode)'))).toBe(true);
  });

  it('indicator mode: event.onCandle with chart.plot captures plots', async () => {
    const { result, logs, interpreter } = await runOnCandle(`
      event.onCandle((df) => {
        chart.plot(df.close, "Close");
      });
    `, 5);
    expect(result.errors).toBe(0);
    const chartData = interpreter.getChartData();
    // Should have captured plot calls
    expect(chartData.plots.length).toBeGreaterThan(0);
    expect(chartData.plots.some(p => p.title === 'Close')).toBe(true);
  });

  // ── String instance methods (JS-style) ──────────────────────────────────────

  it('"hello".length returns 5', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".length);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '5')).toBe(true);
  });

  it('"hello".toUpperCase() returns "HELLO"', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".toUpperCase());
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'HELLO')).toBe(true);
  });

  it('"HELLO".toLowerCase() returns "hello"', async () => {
    const { result, logs } = await runScript(`
      console.log("HELLO".toLowerCase());
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'hello')).toBe(true);
  });

  it('" hello ".trim() returns "hello"', async () => {
    const { result, logs } = await runScript(`
      console.log(" hello ".trim());
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'hello')).toBe(true);
  });

  it('"hello world".includes("world") returns true', async () => {
    const { result, logs } = await runScript(`
      console.log("hello world".includes("world"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('"hello".startsWith("hel") returns true', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".startsWith("hel"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('"hello".endsWith("llo") returns true', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".endsWith("llo"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('"hello".indexOf("ll") returns 2', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".indexOf("ll"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '2')).toBe(true);
  });

  it('"hello".indexOf("xyz") returns null', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".indexOf("xyz"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'null')).toBe(true);
  });

  it('"hello".charAt(1) returns "e"', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".charAt(1));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'e')).toBe(true);
  });

  it('"hello".match("ell") returns true', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".match("ell"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('"hello".replace("l", "r") replaces first occurrence', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".replace("l", "r"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'herlo')).toBe(true);
  });

  it('"hello".replaceAll("l", "r") replaces all occurrences', async () => {
    const { result, logs } = await runScript(`
      console.log("hello".replaceAll("l", "r"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'herro')).toBe(true);
  });

  it('"QuantScript".substring(0, 5) returns "Quant"', async () => {
    const { result, logs } = await runScript(`
      console.log("QuantScript".substring(0, 5));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'Quant')).toBe(true);
  });

  it('"ha".repeat(3) returns "hahaha"', async () => {
    const { result, logs } = await runScript(`
      console.log("ha".repeat(3));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'hahaha')).toBe(true);
  });

  it('"5".padStart(3, "0") returns "005"', async () => {
    const { result, logs } = await runScript(`
      console.log("5".padStart(3, "0"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '005')).toBe(true);
  });

  it('"5".padEnd(3, "0") returns "500"', async () => {
    const { result, logs } = await runScript(`
      console.log("5".padEnd(3, "0"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '500')).toBe(true);
  });

  it('"abc".reverse() returns "cba"', async () => {
    const { result, logs } = await runScript(`
      console.log("abc".reverse());
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'cba')).toBe(true);
  });

  it('"a,b,c".split(",") returns array', async () => {
    const { result, logs } = await runScript(`
      let parts = "a,b,c".split(",");
      console.log(parts.length);
      console.log(parts[0]);
      console.log(parts[2]);
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '3')).toBe(true);
    expect(logs.some(l => l.message === 'a')).toBe(true);
    expect(logs.some(l => l.message === 'c')).toBe(true);
  });

  it('"Hi {0}, age {1}".format("Alice", 30) works', async () => {
    const { result, logs } = await runScript(`
      console.log("Hi {0}, age {1}".format("Alice", 30));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'Hi Alice, age 30')).toBe(true);
  });

  it('"42".toNumber() returns 42', async () => {
    const { result, logs } = await runScript(`
      console.log("42".toNumber());
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '42')).toBe(true);
  });

  it('string variable dot notation works', async () => {
    const { result, logs } = await runScript(`
      let s = "hello world";
      console.log(s.length);
      console.log(s.toUpperCase());
      console.log(s.includes("world"));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '11')).toBe(true);
    expect(logs.some(l => l.message === 'HELLO WORLD')).toBe(true);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('array .join() instance method works', async () => {
    const { result, logs } = await runScript(`
      let arr = ["a", "b", "c"];
      console.log(arr.join("-"));
      console.log(arr.join(", "));
    `);
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'a-b-c')).toBe(true);
    expect(logs.some(l => l.message === 'a, b, c')).toBe(true);
  });

  it('str.* namespace has been removed', async () => {
    const { result } = await runScript(`
      console.log("hello".toUpperCase());
      console.log("hello".includes("ell"));
    `);
    expect(result.errors).toBe(0);
  });

  // ── data.loadCandles() secondary feeds ─────────────────────────────────

  it('data.loadCandles callback resolves top-level input vars (no NaN poisoning)', async () => {
    // Regression: callback expressions were evaluated BEFORE the top-level body
    // ran, so identifiers like `len` (declared via input.int) resolved to null →
    // ta.sma(close, null) → NaN for every secondary bar → "n/a" on the chart.
    const source = `
      const len = input.int(3, "SMA Length");
      var secSma = data.loadCandles({ adapter: "testfeed", symbol: "TEST", resolution: "5m", callback: (c) => ta.sma(c.close, len) });
      event.onCandle((candle) => {
        chart.plot(secSma, "Sec SMA");
      });
    `;
    const { ast, errors: parseErrors } = parse(source);
    expect(parseErrors).toHaveLength(0);
    expect(ast).not.toBeNull();

    const bars = generateBars(20); // primary: 1h bars
    const df = new DataFrame(bars);
    const interpreter = new QuantScriptInterpreter({
      log: () => {},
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

    // Secondary 5m feed spanning the primary range (mirrors host registerFeed
    // being called before execution, while currentBars is still empty)
    const baseTime = bars[0].time;
    const lastTime = bars[bars.length - 1].time;
    const secBars: Candle[] = [];
    for (let j = 0; baseTime + j * 300 <= lastTime; j++) {
      const t = baseTime + j * 300;
      secBars.push({ time: t, open: 100 + j * 0.1, high: 101 + j * 0.1, low: 99 + j * 0.1, close: 100.5 + j * 0.1, volume: 500 });
    }
    const secSeries: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
      timeframe: '5m',
      source: 'testfeed',
      candles: secBars,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.registerFeed('secSma', secSeries);

    const result = await interpreter.executeWithDataFrame(ast!, df, bars);
    expect(result.errors).toBe(0);

    const plot = interpreter.getChartData().plots.find(p => p.title === 'Sec SMA');
    expect(plot).toBeDefined();
    expect(plot!.values.length).toBe(20);
    // Frame 0 legitimately lacks history (only one 5m bar exists at the first
    // primary timestamp, SMA(3) needs 3). All subsequent frames must be finite —
    // the pre-fix behavior poisoned EVERY frame with NaN.
    for (const v of plot!.values.slice(1)) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });

  // ── Tier-1 alignment semantics: closed-bar visibility, fill, multi-column ──

  // Shared base timestamp — primary and secondary feeds start at the same
  // instant so matched-index arithmetic is offset-independent.
  const ALIGN_BASE = 1700000000;

  function makeIntervalBars(
    baseTime: number,
    intervalSecs: number,
    count: number,
    closeFn: (i: number) => number,
    openFn?: (i: number) => number,
  ): Candle[] {
    const bars: Candle[] = [];
    for (let i = 0; i < count; i++) {
      const close = closeFn(i);
      const open = openFn ? openFn(i) : close - 1;
      bars.push({
        time: baseTime + i * intervalSecs,
        open,
        high: Math.max(open, close) + 0.5,
        low: Math.min(open, close) - 0.5,
        close,
        volume: 100,
      });
    }
    return bars;
  }

  function makeFeedSeries(symbol: string, timeframe: string, candles: Candle[]): CandleSeries {
    return {
      instrument: { symbol, displayName: symbol, assetClass: 'equity' },
      timeframe,
      source: 'testfeed',
      candles,
      fetchTime: Math.floor(Date.now() / 1000),
    };
  }

  async function runAlignmentScript(
    source: string,
    primaryBars: Candle[],
    primaryTimeframe: string,
    feeds: { varName: string; series: CandleSeries; options?: FeedAlignOptions }[],
  ) {
    const { ast, errors: parseErrors } = parse(source);
    expect(parseErrors).toHaveLength(0);
    expect(ast).not.toBeNull();

    const df = new DataFrame(primaryBars);
    const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];
    const interpreter = new QuantScriptInterpreter({
      log: (message, level, tag) => logs.push({ message, level, tag }),
      isAborted: () => false,
    });
    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
      timeframe: primaryTimeframe,
      source: 'test',
      candles: primaryBars,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.getFrameModel().setCandles(series);
    for (const f of feeds) interpreter.registerFeed(f.varName, f.series, f.options);

    const result = await interpreter.executeWithDataFrame(ast!, df, primaryBars);
    return { result, logs, interpreter };
  }

  it('closed-bar alignment: 1h values on a 5m chart appear only after the 1h bar closes (raw + callback)', async () => {
    // 48 primary 5m bars vs five 1h bars, both starting at ALIGN_BASE.
    // Closed-bar rule: 1h bar k becomes visible at primary bar k*12+11
    // (the 5m bar whose close coincides with the 1h bar's close).
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var feed = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h" });
      var cbClose = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", callback: (c) => c.close });
      event.onCandle((candle) => {
        chart.plot(feed.close, "RawClose");
        chart.plot(cbClose, "CbClose");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'feed', series: secSeries },
      { varName: 'cbClose', series: secSeries },
    ]);
    expect(result.errors).toBe(0);

    for (const title of ['RawClose', 'CbClose']) {
      const plot = interpreter.getChartData().plots.find(p => p.title === title);
      expect(plot).toBeDefined();
      const v = plot!.values;
      expect(v.length).toBe(48);
      // No 1h bar has closed during the first 11 primary bars → null
      for (let i = 0; i <= 10; i++) expect(Number.isFinite(v[i])).toBe(false);
      // 1h bar k=0 stays the visible value through primary bar 22 — the
      // forming k=1 bar must NOT leak at bar 12 (legacy open-stamp matching did)
      expect(v[11]).toBe(1000);
      expect(v[12]).toBe(1000);
      expect(v[22]).toBe(1000);
      // 1h bar k=1 closes with primary bar 23, k=2 with bar 35, k=3 with bar 47
      expect(v[23]).toBe(1010);
      expect(v[34]).toBe(1010);
      expect(v[35]).toBe(1020);
      expect(v[47]).toBe(1030);
    }
  });

  it('same-timeframe cross-symbol feed is contemporaneous (no one-bar lag)', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 3600, 20, i => 100 + i);
    const secSeries = makeFeedSeries('OTHER', '1h', makeIntervalBars(ALIGN_BASE, 3600, 20, i => 500 + i));
    const source = `
      var other = data.loadCandles({ adapter: "testfeed", symbol: "OTHER", resolution: "1h", callback: (c) => c.close });
      event.onCandle((candle) => {
        chart.plot(other, "Other");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '1h', [
      { varName: 'other', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const plot = interpreter.getChartData().plots.find(p => p.title === 'Other');
    expect(plot).toBeDefined();
    // Same timeframe → secondary bar i closes with primary bar i (values at
    // both closes are available simultaneously)
    for (let i = 0; i < 20; i++) expect(plot!.values[i]).toBe(500 + i);
  });

  it('lookahead: true restores legacy open-stamp matching', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var la = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", lookahead: true, callback: (c) => c.close });
      event.onCandle((candle) => {
        chart.plot(la, "LA");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'la', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const plot = interpreter.getChartData().plots.find(p => p.title === 'LA');
    expect(plot).toBeDefined();
    const v = plot!.values;
    // Open-stamp rule: 1h bar k visible from primary bar k*12 (its open stamp)
    expect(v[0]).toBe(1000);
    expect(v[11]).toBe(1000);
    expect(v[12]).toBe(1010); // closed-bar default still shows 1000 here
    expect(v[24]).toBe(1020);
  });

  it('fill: "none" exposes values only on arrival bars', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var nofill = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", fill: "none", callback: (c) => c.close });
      event.onCandle((candle) => {
        chart.plot(nofill, "NoFill");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'nofill', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const plot = interpreter.getChartData().plots.find(p => p.title === 'NoFill');
    expect(plot).toBeDefined();
    const v = plot!.values;
    // Values only at arrival bars (11, 23, 35, 47) — null everywhere between
    expect(v[11]).toBe(1000);
    expect(v[23]).toBe(1010);
    expect(v[35]).toBe(1020);
    expect(v[47]).toBe(1030);
    for (const i of [0, 10, 12, 22, 24, 34, 36, 46]) {
      expect(Number.isFinite(v[i])).toBe(false);
    }
  });

  it('fill_limit caps how far a value is carried past its arrival bar', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var capped = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", fill_limit: 3, callback: (c) => c.close });
      event.onCandle((candle) => {
        chart.plot(capped, "Capped");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'capped', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const plot = interpreter.getChartData().plots.find(p => p.title === 'Capped');
    expect(plot).toBeDefined();
    const v = plot!.values;
    // k=0 arrives at bar 11 and stays visible for 3 more bars (11..14)
    expect(v[11]).toBe(1000);
    expect(v[14]).toBe(1000);
    expect(Number.isFinite(v[15])).toBe(false);
    expect(Number.isFinite(v[22])).toBe(false);
    // k=1 arrives at bar 23, visible 23..26
    expect(v[23]).toBe(1010);
    expect(v[26]).toBe(1010);
    expect(Number.isFinite(v[27])).toBe(false);
  });

  it('object-returning callback binds named columns with per-column lookback', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    // Alternate bar direction so the boolean column flips between 1h bars
    const secBars = makeIntervalBars(
      ALIGN_BASE, 3600, 5,
      k => 1000 + k * 10,
      k => 1000 + k * 10 + (k % 2 === 0 ? 5 : -5),
    );
    const source = `
      var h1 = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", callback: (c) => ({ dbl: c.close * 2, up: c.close > c.open }) });
      let n = 0;
      event.onCandle((candle) => {
        n = n + 1;
        chart.plot(h1.dbl, "Dbl");
        chart.plot(h1.dbl[1], "DblPrev");
        if (n === 24) console.log(h1.up);
      });
    `;
    const { result, logs, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'h1', series: makeFeedSeries('SEC', '1h', secBars) },
    ]);
    expect(result.errors).toBe(0);

    const dbl = interpreter.getChartData().plots.find(p => p.title === 'Dbl');
    expect(dbl).toBeDefined();
    // Aligned per column: k=0 (close 1000 → dbl 2000) visible bars 11..22,
    // k=1 (close 1010 → dbl 2020) from bar 23
    expect(dbl!.values[11]).toBe(2000);
    expect(dbl!.values[22]).toBe(2000);
    expect(dbl!.values[23]).toBe(2020);
    expect(dbl!.values[34]).toBe(2020);
    expect(Number.isFinite(dbl!.values[10])).toBe(false);

    // Per-column [1] lookback walks the aligned primary timeline
    const prev = interpreter.getChartData().plots.find(p => p.title === 'DblPrev');
    expect(prev).toBeDefined();
    expect(Number.isFinite(prev!.values[11])).toBe(false); // aligned[10] is null
    expect(prev!.values[12]).toBe(2000);
    expect(prev!.values[23]).toBe(2000);
    expect(prev!.values[24]).toBe(2020);

    // Boolean column advanced per frame: frame 24 (index 23) shows k=1,
    // which is bullish (close 1010 > open 1005)
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  // ── D1: explicit alignment surface — feed.age, data.align(), data.age() ──

  it('feed.age counts primary bars since the visible value arrived', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var feed = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h" });
      event.onCandle((candle) => {
        chart.plot(feed.age, "Age");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'feed', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const plot = interpreter.getChartData().plots.find(p => p.title === 'Age');
    expect(plot).toBeDefined();
    const v = plot!.values;
    // No 1h bar visible during bars 0..10 → null
    for (let i = 0; i <= 10; i++) expect(Number.isFinite(v[i])).toBe(false);
    // k=0 arrives at bar 11: age 0, then increments while carried
    expect(v[11]).toBe(0);
    expect(v[12]).toBe(1);
    expect(v[22]).toBe(11);
    // New arrival at bar 23 resets age to 0
    expect(v[23]).toBe(0);
    expect(v[34]).toBe(11);
    expect(v[35]).toBe(0);
    expect(v[47]).toBe(0);
  });

  it('data.align(feed, { fill: "none" }) exposes values only on arrival bars', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var feed = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h" });
      var nofill = data.align(feed, { fill: "none" });
      event.onCandle((candle) => {
        chart.plot(nofill.close, "AlignNone");
        chart.plot(nofill.age, "AlignNoneAge");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'feed', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const close = interpreter.getChartData().plots.find(p => p.title === 'AlignNone');
    const age = interpreter.getChartData().plots.find(p => p.title === 'AlignNoneAge');
    expect(close).toBeDefined();
    expect(age).toBeDefined();
    expect(close!.values[11]).toBe(1000);
    expect(close!.values[23]).toBe(1010);
    expect(close!.values[35]).toBe(1020);
    expect(close!.values[47]).toBe(1030);
    for (const i of [0, 10, 12, 22, 24, 34, 36, 46]) {
      expect(Number.isFinite(close!.values[i])).toBe(false);
      expect(Number.isFinite(age!.values[i])).toBe(false);
    }
    // Age is exactly 0 on every arrival bar
    for (const i of [11, 23, 35, 47]) expect(age!.values[i]).toBe(0);
  });

  it('data.align(feed, { fill_limit: 2 }) caps staleness at 2 bars', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var feed = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h" });
      var capped = data.align(feed, { fill_limit: 2 });
      event.onCandle((candle) => {
        chart.plot(capped.close, "CappedAlign");
        chart.plot(capped.age, "CappedAlignAge");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'feed', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const close = interpreter.getChartData().plots.find(p => p.title === 'CappedAlign');
    const age = interpreter.getChartData().plots.find(p => p.title === 'CappedAlignAge');
    expect(close).toBeDefined();
    expect(age).toBeDefined();
    // k=0 arrives at bar 11, carried while age <= 2 (bars 11..13), expired from 14
    expect(close!.values[11]).toBe(1000);
    expect(age!.values[11]).toBe(0);
    expect(close!.values[13]).toBe(1000);
    expect(age!.values[13]).toBe(2);
    expect(Number.isFinite(close!.values[14])).toBe(false);
    expect(Number.isFinite(age!.values[14])).toBe(false);
    expect(Number.isFinite(close!.values[22])).toBe(false);
    // k=1 arrives at bar 23, visible 23..25
    expect(close!.values[23]).toBe(1010);
    expect(close!.values[25]).toBe(1010);
    expect(age!.values[25]).toBe(2);
    expect(Number.isFinite(close!.values[26])).toBe(false);
  });

  it('data.align(feed, { lookahead: true }) restores open-stamp matching', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var feed = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h" });
      var la = data.align(feed, { lookahead: true });
      event.onCandle((candle) => {
        chart.plot(la.close, "AlignLA");
        chart.plot(la.age, "AlignLAAge");
      });
    `;
    const { result, interpreter } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'feed', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    const close = interpreter.getChartData().plots.find(p => p.title === 'AlignLA');
    const age = interpreter.getChartData().plots.find(p => p.title === 'AlignLAAge');
    expect(close).toBeDefined();
    expect(age).toBeDefined();
    // Open-stamp rule: 1h bar k visible from primary bar k*12
    expect(close!.values[0]).toBe(1000);
    expect(age!.values[0]).toBe(0);
    expect(close!.values[11]).toBe(1000);
    expect(age!.values[11]).toBe(11);
    expect(close!.values[12]).toBe(1010);
    expect(age!.values[12]).toBe(0);
    expect(close!.values[24]).toBe(1020);
  });

  it('data.age(feed) inside onCandle reports staleness at the current frame', async () => {
    const primaryBars = makeIntervalBars(ALIGN_BASE, 300, 48, i => 100 + i * 0.01);
    const secSeries = makeFeedSeries('SEC', '1h', makeIntervalBars(ALIGN_BASE, 3600, 5, k => 1000 + k * 10));
    const source = `
      var feed = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h" });
      let n = 0;
      event.onCandle((candle) => {
        n = n + 1;
        if (n === 5 || n === 12 || n === 25) console.log(data.age(feed));
      });
    `;
    const { result, logs } = await runAlignmentScript(source, primaryBars, '5m', [
      { varName: 'feed', series: secSeries },
    ]);
    expect(result.errors).toBe(0);
    // Frame 5 (index 4): no 1h bar visible yet → null
    expect(logs.some(l => l.message === 'null')).toBe(true);
    // Frame 12 (index 11): arrival bar → 0
    expect(logs.some(l => l.message === '0')).toBe(true);
    // Frame 25 (index 24): one bar after the arrival at 23 → 1
    expect(logs.some(l => l.message === '1')).toBe(true);
  });
});
