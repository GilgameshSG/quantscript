// ── ta.barssince / ta.valuewhen / ta.cum over lazy series expressions ───────
// Regression (QS-027): a condition like `close > open` yields a virtual series
// with `length: Infinity`, and scans bounded by that length hung forever.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

/** Bars where `close > open` is true exactly when i % 3 === 2. */
function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  const baseTime = 1_700_000_000;
  for (let i = 0; i < count; i++) {
    const open = 100 + i;
    const close = open + (i % 3 === 2 ? 1 : -1);
    bars.push({
      time: baseTime + i * 3600,
      open,
      close,
      high: Math.max(open, close) + 0.3,
      low: Math.min(open, close) - 0.3,
      volume: 1000 + i * 10,
    });
  }
  return bars;
}

async function runScript(source: string, barCount = 10) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = generateBars(barCount);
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
  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  expect(result.errors).toBe(0);
  return interpreter;
}

function plotValues(interpreter: QuantScriptInterpreter, title: string): number[] {
  const plot = interpreter.getChartData().plots.find(p => p.title === title);
  expect(plot).toBeDefined();
  return plot!.values.map(v => (v === null || v === undefined ? NaN : v));
}

describe('ta.barssince / ta.valuewhen / ta.cum with series-expression conditions', () => {
  it('barssince terminates and counts bars since the lazy condition was true', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        let cond = candle.close > candle.open;
        chart.plot(ta.barssince(cond), "BS");
      });
    `);

    const bs = plotValues(interpreter, 'BS');
    // i % 3 === 2 is true; the others are false.
    expect(Number.isNaN(bs[0])).toBe(true);
    expect(Number.isNaN(bs[1])).toBe(true);
    expect(bs[2]).toBe(0);
    expect(bs[3]).toBe(1);
    expect(bs[4]).toBe(2);
    expect(bs[5]).toBe(0);
  });

  it('barssince accepts an inline series expression', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.barssince(candle.close > candle.open), "BS_INLINE");
      });
    `);

    const bs = plotValues(interpreter, 'BS_INLINE');
    expect(Number.isNaN(bs[1])).toBe(true);
    expect(bs[2]).toBe(0);
    expect(bs[4]).toBe(2);
    expect(bs[5]).toBe(0);
  });

  it('valuewhen terminates, walks occurrences, and clamps occurrence 0 to 1', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        let cond = candle.close > candle.open;
        chart.plot(ta.valuewhen(cond, candle.close, 1), "VW1");
        chart.plot(ta.valuewhen(cond, candle.close, 2), "VW2");
        chart.plot(ta.valuewhen(cond, candle.close, 0), "VW0");
      });
    `);

    const vw1 = plotValues(interpreter, 'VW1');
    const vw2 = plotValues(interpreter, 'VW2');
    const vw0 = plotValues(interpreter, 'VW0');

    // True-bar closes are 103 at bar 2 and 106 at bar 5.
    expect(Number.isNaN(vw1[1])).toBe(true);
    expect(vw1[2]).toBe(103);
    expect(vw1[4]).toBe(103);
    expect(vw1[5]).toBe(106);
    expect(Number.isNaN(vw2[2])).toBe(true);
    expect(vw2[5]).toBe(103);
    // occurrence 0 must behave exactly like occurrence 1.
    expect(vw0).toEqual(vw1);
  });

  it('cum terminates over a lazy condition series and sums real volume', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.cum(candle.close > candle.open), "CUM_TRUE");
        chart.plot(ta.cum(candle.volume), "CUM_VOL");
      });
    `);

    // True when i % 3 === 2, so the running count is 0,0,1,1,1,2,2,2,3,3.
    const cumTrue = plotValues(interpreter, 'CUM_TRUE');
    expect(cumTrue.slice(0, 10)).toEqual([0, 0, 1, 1, 1, 2, 2, 2, 3, 3]);

    // Real series path must keep summing every bar: volume = 1000 + i * 10.
    const cumVol = plotValues(interpreter, 'CUM_VOL');
    const expected: number[] = [];
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      sum += 1000 + i * 10;
      expected.push(sum);
    }
    expect(cumVol).toEqual(expected);
  });
});
