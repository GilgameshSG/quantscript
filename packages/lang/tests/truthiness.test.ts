// ── Truthiness and `!` negation parity with JavaScript ────────────────────────
// `!`, `if`, `&&`, `||` and ternary all share strictBool(): null false, 0 and
// NaN false, empty string false, non-empty string/number/object/array/function
// true — the same truthiness table as JavaScript.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { LogLevel, type LogTag } from '../src/logger.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    bars.push({ time: baseTime + i * 3600, open: 100, high: 101, low: 99, close: 100 + i * 0.5, volume: 1000, isCurrent: true });
  }
  return bars;
}

async function runScript(source: string) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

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

  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, logs };
}

function firstLine(logs: { message: string }[], prefix: string): string {
  const hit = logs.find((l) => l.message.includes(prefix));
  if (!hit) throw new Error(`no log line with ${prefix}`);
  return hit.message.slice(hit.message.indexOf(prefix) + prefix.length);
}

describe('boolean negation and truthiness (JavaScript parity)', () => {
  it('! negates with the same truthiness rules as if / && / || / ternary', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        let empty = "";
        let arr = [1, 2];
        let obj = { a: 1 };
        let nan = 0 / 0;
        console.log("NOT:" + (!true) + "|" + (!false) + "|" + (!null)
          + "|" + (!0) + "|" + (!1) + "|" + (!-2)
          + "|" + (!empty) + "|" + (!"abc")
          + "|" + (!arr) + "|" + (!obj) + "|" + (!nan));
      });
    `);
    expect(result.errors).toBe(0);
    expect(firstLine(logs, 'NOT:')).toBe(
      'false|true|true|true|false|false|true|false|false|false|true',
    );
  });

  it('the classic empty-string guard `!name` now behaves like JavaScript', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        let set = "spot:BTCUSDT";
        let empty = "";
        console.log("GUARD:" + (!set ? "empty" : "set") + "|" + (!empty ? "empty" : "set"));
      });
    `);
    expect(result.errors).toBe(0);
    expect(firstLine(logs, 'GUARD:')).toBe('set|empty');
  });

  it('if / ternary / && / || share the same truthiness for arrays, objects and NaN', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        let arr = [1];
        let obj = { a: 1 };
        let nan = 0 / 0;
        let zero = 0;
        let str = "x";
        console.log("COND:"
          + (arr ? "T" : "F") + (obj ? "T" : "F") + (nan ? "T" : "F")
          + (zero ? "T" : "F") + (str ? "T" : "F")
          + ((arr && obj) ? "T" : "F") + ((nan || zero) ? "T" : "F"));
      });
    `);
    expect(result.errors).toBe(0);
    // arr=T obj=T nan=F zero=F str=T (arr&&obj)=T (nan||zero)=F
    expect(firstLine(logs, 'COND:')).toBe('TTFFTTF');
  });

  it('! works on a series-backed comparison inside a candle handler', async () => {
    const { result, logs } = await runScript(`
      event.onCandle((frame) => {
        let up = frame.close > 0;
        console.log("SER:" + (!up) + "|" + (!(up == true)));
      });
    `);
    expect(result.errors).toBe(0);
    expect(firstLine(logs, 'SER:')).toBe('false|false');
  });
});
