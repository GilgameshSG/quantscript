// ── Binary-operator lookback gaps (issue #139) ───────────────────────────────
// A lazy binary expression (`close + 1`) carries a virtual series for further
// lookback. When an operand's series has no value at the requested offset the
// result must be a gap, not the current bar's value — otherwise a signal can
// fire before the bars it reads exist. Unary minus, direct lookback and the
// Math builtins already keep the gap; only the binary operator fell back.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

const CLOSES = [10, 20, 40, 80];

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

async function runScript(source: string) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = makeBars();
  const df = new DataFrame(bars);
  const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
  const series: CandleSeries = {
    instrument: { symbol: 'XAUUSD', displayName: 'XAUUSD', assetClass: 'COMMODITY' },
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

function plotValues(interpreter: QuantScriptInterpreter, title: string): number[] {
  const plot = interpreter.getChartData().plots.find(p => p.title === title);
  expect(plot, `plot ${title}`).toBeDefined();
  return plot!.values;
}

describe('binary lookback gaps (issue #139)', () => {
  it('(close + 1)[2] is a gap until two bars exist', async () => {
    const script = `
      event.onCandle((b) => {
        chart.plot(b.close[2], "base");
        chart.plot((b.close + 1)[2], "plus");
      });
    `;
    const interp = await runScript(script);

    expect(plotValues(interp, 'base')).toEqual([NaN, NaN, 10, 20]);
    expect(plotValues(interp, 'plus')).toEqual([NaN, NaN, 11, 21]);
  });

  it('a looked-back comparison cannot fire before the bars it reads exist', async () => {
    const script = `
      event.onCandle((b) => {
        chart.plot((b.close > b.close[1])[1] ? 1 : 0, "signal");
      });
    `;
    const interp = await runScript(script);

    // Bars 0 and 1 read a bar that does not exist yet: no signal. From bar 2 the
    // lookback resolves (close[1] > close[2]) and the uptrend fires.
    expect(plotValues(interp, 'signal')).toEqual([0, 0, 1, 1]);
  });

  it('a lazy difference matches its direct lookback form once the bars exist', async () => {
    const script = `
      event.onCandle((b) => {
        const diff = b.close - b.close[1];
        chart.plot(diff[1], "diffPrev");
        chart.plot(b.close[1] - b.close[2], "diffRef");
      });
    `;
    const interp = await runScript(script);
    const diffPrev = plotValues(interp, 'diffPrev');
    const diffRef = plotValues(interp, 'diffRef');

    expect(diffPrev.slice(0, 2).every(v => Number.isNaN(v))).toBe(true);
    expect(diffPrev.slice(2)).toEqual(diffRef.slice(2));
    expect(diffPrev.slice(2)).toEqual([10, 20]);
  });

  it('a constant operand still applies wherever the series operand has a value', async () => {
    const script = `
      event.onCandle((b) => {
        chart.plot((b.close * 2)[1], "doublePrev");
      });
    `;
    const interp = await runScript(script);

    expect(plotValues(interp, 'doublePrev')).toEqual([NaN, 20, 40, 80]);
  });
});
