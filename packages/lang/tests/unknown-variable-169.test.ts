// Reading a name that was never declared behaves like JavaScript's
// ReferenceError (#169), while null remains an ordinary value whose
// comparison rules stay JavaScript-compatible.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import { LogLevel } from '../src/logger.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 2000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + ((i % 3) - 1);
    bars.push({
      time: 1700000000 + i * 900, open,
      high: Math.max(open, close) + 0.5, low: Math.min(open, close) - 0.5,
      close, volume: 10,
    });
    price = close;
  }
  return bars;
}

async function run(source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);

  const bars = generateBars(20);
  const logs: { message: string; level: LogLevel }[] = [];
  const interpreter = new QuantScriptInterpreter({
    log: (message, level) => logs.push({ message, level }),
    isAborted: () => false,
  });
  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'commodity' },
    timeframe: '15m', source: 'test', candles: bars, fetchTime: 1700000000,
  };
  interpreter.getFrameModel().setCandles(series);
  const result = await interpreter.executeWithDataFrame(ast!, new DataFrame(bars), bars);
  return { logs, messages: logs.map(l => l.message), result };
}

describe('unknown variables (#169)', () => {
  it('reports a misspelled variable as a ReferenceError and halts the run', async () => {
    const { logs, messages, result } = await run(`
      const exitAbove = 99999;
      event.onCandle((candle) => {
        console.log("checking");
        if (candle.close > exitAbov) { console.log("typo branch taken"); }
        if (candle.close > exitAbove) { console.log("correct branch taken"); }
      });
    `);
    expect(result.errors).toBe(1);
    expect(messages).toContain('ReferenceError: exitAbov is not defined');
    expect(logs.find(l => l.message === 'ReferenceError: exitAbov is not defined')?.level).toBe(LogLevel.ERROR);
    expect(messages).not.toContain('typo branch taken');
    // The handler halts on the first bar instead of repeating per bar.
    expect(messages.filter(m => m === 'checking')).toHaveLength(1);
    const errors = messages.filter(m => m.startsWith('ReferenceError:'));
    expect(errors).toHaveLength(1);
  });

  it('halts top-level execution on an undeclared variable read', async () => {
    const { messages, result } = await run(`
      console.log("before");
      console.log(neverDeclared);
      console.log("after");
    `);
    expect(result.errors).toBe(1);
    expect(messages).toContain('before');
    expect(messages).toContain('ReferenceError: neverDeclared is not defined');
    expect(messages).not.toContain('after');
  });

  it('rejects compound assignment and increment on an undeclared name', async () => {
    const { messages, result } = await run(`
      undeclaredCount += 1;
    `);
    expect(result.errors).toBe(1);
    expect(messages).toContain('ReferenceError: undeclaredCount is not defined');

    const inc = await run(`
      undeclaredCount++;
    `);
    expect(inc.result.errors).toBe(1);
    expect(inc.messages).toContain('ReferenceError: undeclaredCount is not defined');
  });

  it('keeps declared null values valid and comparisons JavaScript-compatible', async () => {
    const { messages, result } = await run(`
      let missing = null;
      console.log("gt=" + (5 > null));
      console.log("lt=" + (5 < null));
      console.log("ge=" + (null >= 0));
      console.log("nul=" + (null > 5));
      console.log("var=" + (5 > missing));
      console.log("val=" + missing);
    `);
    expect(result.errors).toBe(0);
    expect(messages).toContain('gt=true');
    expect(messages).toContain('lt=false');
    expect(messages).toContain('ge=true');
    expect(messages).toContain('nul=false');
    expect(messages).toContain('var=true');
    expect(messages).toContain('val=null');
  });
});
