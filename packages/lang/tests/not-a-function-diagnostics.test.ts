// Diagnostics and severity for calls whose target is not a function.
//
// Two behaviours are covered:
//  1. The message names the receiver separately from the property, so a null
//     receiver never reads as a missing method.
//  2. Severity is mode-dependent — indicator/backtest warn and continue,
//     live/forwardtest halt (Fail-Closed Principle).

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import { QuantScriptFailClosedError } from '../src/errors.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { LogLevel, type LogTag } from '../src/logger.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + ((i % 3) - 1) * 0.5;
    bars.push({
      time: baseTime + i * 3600, open,
      high: Math.max(open, close) + 0.3, low: Math.min(open, close) - 0.3,
      close, volume: 1000,
    });
    price = close;
  }
  return bars;
}

type LogEntry = { message: string; level: LogLevel; tag?: LogTag };

function setup(source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);

  const bars = generateBars(10);
  const df = new DataFrame(bars);
  const logs: LogEntry[] = [];
  const interpreter = new QuantScriptInterpreter({
    log: (message, level, tag) => logs.push({ message, level, tag }),
    isAborted: () => false,
  });
  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h', source: 'test', candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);
  return { interpreter, ast: ast!, df, bars, logs };
}

async function run(source: string) {
  const { interpreter, ast, df, bars, logs } = setup(source);
  const result = await interpreter.executeWithDataFrame(ast, df, bars);
  return { logs, result, messages: logs.map(l => l.message) };
}

const LIVE_PREAMBLE = `
  mode({ mode_type: 'forwardtest', script_name: 'test' });
  candles({ symbol: "TEST", resolution: "1h", bars: 10 });
  broker({ adapter: "sim" });
`;

describe('not-a-function diagnostics', () => {
  it('names the null receiver instead of implying the method is missing', async () => {
    const { messages } = await run(`
      let vwap = null;
      console.log("value=" + vwap.toFixed(2));
    `);
    const diag = messages.find(m => m.includes('Cannot call .toFixed()'));
    expect(diag).toBeDefined();
    expect(diag).toContain("'vwap' is null");
    // The old wording read as though .toFixed did not exist.
    expect(messages.some(m => m.startsWith('Not a function'))).toBe(false);
  });

  it('reports a missing property on a non-null receiver as no such method', async () => {
    const { messages } = await run(`
      let pos = { qty: 1.0 };
      pos.nope();
    `);
    expect(messages.some(m => m.includes("Cannot call .nope() on object 'pos' — no such method"))).toBe(true);
  });

  it('reports an unregistered namespace call as an unknown function', async () => {
    const { messages } = await run(`
      ta.notARealIndicator(5);
    `);
    expect(messages.some(m => m === 'Unknown function: ta.notARealIndicator()')).toBe(true);
  });

  it('reports an undeclared bare identifier call as an unknown function', async () => {
    const { messages } = await run(`
      myHelper(1);
    `);
    expect(messages.some(m => m === 'Unknown function: myHelper()')).toBe(true);
  });

  it('halts top-level execution on an unknown call before mode()', async () => {
    const { result, messages } = await run(`
      strategy({ name: "Test" });
      mode({ type: "backtest", name: "Test" });
      broker({ adapter: "sim", config: { initial_capital: 10000 } });
      candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });
      console.log("reached");
    `);
    expect(result.errors).toBe(1);
    expect(messages).toContain('Unknown function: strategy()');
    expect(messages).not.toContain('reached');
    expect(messages.filter(m => m.startsWith('Unknown function:'))).toHaveLength(1);
    expect(messages.some(m => m === 'Unknown function: mode()')).toBe(false);
  });

  it('stays silent for optional-chained calls on null', async () => {
    const { messages } = await run(`
      let obj = null;
      obj?.toFixed(2);
    `);
    expect(messages.some(m => m.includes('Cannot call'))).toBe(false);
    expect(messages.some(m => m.includes('Unknown function'))).toBe(false);
  });

  it('does not re-run side effects while describing the failure', async () => {
    // calls() is invoked once by the failing expression; the diagnostic must not
    // evaluate the receiver a second time.
    const { messages } = await run(`
      var count = 0;
      function bump() {
        count = count + 1;
        return null;
      }
      bump().toFixed(2);
      console.log("count=" + count);
    `);
    expect(messages).toContain('count=1');
  });
});

describe('not-a-function severity is mode-dependent', () => {
  it('warns and continues in indicator mode', async () => {
    const { logs, result, messages } = await run(`
      let vwap = null;
      vwap.toFixed(2);
      console.log("reached");
    `);
    expect(messages).toContain('reached');
    expect(result.errors).toBe(0);
    const diag = logs.find(l => l.message.includes('Cannot call .toFixed()'));
    expect(diag?.level).toBe(LogLevel.WARN);
  });

  it('halts top-level execution in forwardtest mode', async () => {
    const { interpreter, ast, df, bars, logs } = setup(`${LIVE_PREAMBLE}
      let vwap = null;
      vwap.toFixed(2);
      console.log("reached");
    `);
    await expect(interpreter.executeWithDataFrame(ast, df, bars))
      .rejects.toThrow(QuantScriptFailClosedError);

    const messages = logs.map(l => l.message);
    expect(messages).not.toContain('reached');
    const diag = logs.find(l => l.message.includes('Cannot call .toFixed()'));
    expect(diag?.level).toBe(LogLevel.ERROR);
    // Reported once, at its origin — re-throwing must not duplicate it.
    expect(messages.filter(m => m.includes('Cannot call .toFixed()'))).toHaveLength(1);
  });

  it('aborts the run from inside a handler in forwardtest mode', async () => {
    const { interpreter, ast, df, bars, logs } = setup(`${LIVE_PREAMBLE}
      var placed = 0;
      event.onCandle((candle) => {
        let vwap = null;
        placed = placed + 1;
        console.log("vwap=" + vwap.toFixed(2));
      });
    `);
    await expect(interpreter.executeWithDataFrame(ast, df, bars))
      .rejects.toThrow(QuantScriptFailClosedError);

    // Halts on the first bad bar rather than repeating once per bar.
    const messages = logs.map(l => l.message);
    expect(messages.filter(m => m.includes('Cannot call .toFixed()'))).toHaveLength(1);
  });

  it('still honours optional chaining in forwardtest mode', async () => {
    // `?.` is an explicit opt-in to null tolerance, so it must not fail closed.
    const { messages } = await run(`${LIVE_PREAMBLE}
      event.onCandle((candle) => {
        let vwap = 0.0 / 0.0;
        let label = vwap?.toFixed(2);
        console.log("survived");
      });
    `);
    expect(messages).toContain('survived');
    expect(messages.some(m => m.includes('Cannot call'))).toBe(false);
  });
});
