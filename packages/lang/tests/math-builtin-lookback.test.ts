// ── Historical lookback on Math builtins ─────────────────────────────────────
// Math.* builtins returned plain scalars with no lazy `.series`, so every
// `Math.abs(close)[1]` / `Math.sum(close, n)[1]` silently returned null (NaN on
// the chart) while `close + 1` and `ta.sma(...)[1]` worked. The fix wraps every
// Math builtin so a series-bearing call carries a lazy series that recomputes
// the builtin at any historical offset.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

const CLOSES = [10, 20, 40, 80, 160];

function makeBars(): Candle[] {
  const baseTime = 1735689600;
  return CLOSES.map((c, i) => ({
    time: baseTime + i * 3600,
    open: c,
    high: c,
    low: c,
    close: c,
    volume: 1,
  }));
}

async function runScript(source: string): Promise<QuantScriptInterpreter> {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = makeBars();
  const df = new DataFrame(bars);
  const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
  const series: CandleSeries = {
    instrument: { symbol: 'BTCUSDT', displayName: 'BTCUSDT', assetClass: 'CRYPTO' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);
  const result = await interpreter.executeWithDataFrame(ast!, df, bars, 0);
  expect(result.errors).toBe(0);
  return interpreter;
}

function plotValues(interpreter: QuantScriptInterpreter, title: string): (number | null)[] {
  const plot = interpreter.getChartData().plots.find(p => p.title === title);
  expect(plot, `plot ${title}`).toBeDefined();
  return plot!.values;
}

/** Chart plots store missing values as null or NaN depending on the source. */
function missing(v: number | null | undefined): boolean {
  return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));
}

describe('Math builtin historical lookback', () => {
  it('pass-through builtin: Math.abs(close)[1] equals the previous bar abs(close)', async () => {
    // Use a signed source so abs is observable: -close.
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.abs(-bar.close), "abs");
        chart.plot(Math.abs(-bar.close)[1], "absPrev");
      });
    `);
    const abs = plotValues(interp, 'abs');
    const prev = plotValues(interp, 'absPrev');
    expect(abs).toEqual([10, 20, 40, 80, 160]);
    expect(missing(prev[0])).toBe(true);
    for (let i = 1; i < abs.length; i++) expect(prev[i]).toBe(abs[i - 1]);
  });

  it('custom builtin with precision: Math.round(close)[1]', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.round(bar.close / 3), "r");
        chart.plot(Math.round(bar.close / 3)[1], "rPrev");
      });
    `);
    const r = plotValues(interp, 'r');
    const prev = plotValues(interp, 'rPrev');
    for (let i = 1; i < r.length; i++) expect(prev[i]).toBe(r[i - 1]);
  });

  it('variadic builtin: Math.max(close, 50)[1] shifts only the series argument', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.max(bar.close, 50), "m");
        chart.plot(Math.max(bar.close, 50)[1], "mPrev");
      });
    `);
    const m = plotValues(interp, 'm');
    const prev = plotValues(interp, 'mPrev');
    expect(m).toEqual([50, 50, 50, 80, 160]);
    for (let i = 1; i < m.length; i++) expect(prev[i]).toBe(m[i - 1]);
  });

  it('Math.avg(close, 2)[1] shifts series inputs and keeps the scalar', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.avg(bar.close, 2), "a");
        chart.plot(Math.avg(bar.close, 2)[1], "aPrev");
      });
    `);
    const a = plotValues(interp, 'a');
    const prev = plotValues(interp, 'aPrev');
    expect(a[0]).toBe(6);
    for (let i = 1; i < a.length; i++) expect(prev[i]).toBe(a[i - 1]);
  });

  it('Math.sum(close, 3)[1] recomputes the rolling window one bar earlier', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.sum(bar.close, 3), "s");
        chart.plot(Math.sum(bar.close, 3)[1], "sPrev");
      });
    `);
    const s = plotValues(interp, 's');
    const prev = plotValues(interp, 'sPrev');
    // close = [10,20,40,80,160] -> sum3 = [10,30,70,140,280]
    expect(s).toEqual([10, 30, 70, 140, 280]);
    for (let i = 1; i < s.length; i++) expect(prev[i]).toBe(s[i - 1]);
  });

  it('chained lookback: Math.sum(close, 3)[1][1] equals [2]', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.sum(bar.close, 3)[1][1], "chain");
        chart.plot(Math.sum(bar.close, 3)[2], "two");
      });
    `);
    const chain = plotValues(interp, 'chain');
    const two = plotValues(interp, 'two');
    expect(chain.slice(2)).toEqual(two.slice(2));
  });

  it('negative offset on a Math result stays null (no future leak, #115)', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.abs(-bar.close)[-1], "future");
      });
    `);
    expect(plotValues(interp, 'future').every(missing)).toBe(true);
  });

  it('constant-only Math calls are unchanged (no series attached)', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(Math.max(3, 7), "c");
        chart.plot(Math.max(3, 7)[1], "cPrev");
      });
    `);
    // A scalar with no series has no history: [1] stays missing (unchanged).
    expect(plotValues(interp, 'c')).toEqual([7, 7, 7, 7, 7]);
    expect(plotValues(interp, 'cPrev').every(missing)).toBe(true);
  });
});
