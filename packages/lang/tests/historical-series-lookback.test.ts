// ── Nested historical lookback (issue #86) ───────────────────────────────────
// A historical access (`close[1]`) yields a past value that still carries a
// series. When it feeds a lazy expression (`pair = close + close[1]`), the
// resulting value's own lookback must shift every operand by the same offset:
// pair[1] === close[1] + close[2], i.e. the pair printed one bar earlier.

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

describe('nested historical lookback (issue #86)', () => {
  it('pair = close + close[1]: pair[1] reads the prior pair (close[1] + close[2])', async () => {
    const script = `
      event.onCandle((bar) => {
        const pair = bar.close + bar.close[1];
        chart.plot(pair, "pair");
        chart.plot(pair[1], "pairPrev");
        chart.plot(bar.close[1] + bar.close[2], "ref");
      });
    `;
    const interp = await runScript(script);
    const pair = plotValues(interp, 'pair');
    const pairPrev = plotValues(interp, 'pairPrev');
    const ref = plotValues(interp, 'ref');

    // bar 2: 40 + 20 = 60; bar 3: 80 + 40 = 120
    expect(pair.slice(2)).toEqual([60, 120]);
    // pair[1] at bars 2/3: 20 + 10 = 30, 40 + 20 = 60
    expect(pairPrev.slice(2)).toEqual([30, 60]);
    // direct close[1] + close[2] agrees
    expect(ref.slice(2)).toEqual([30, 60]);

    // invariant: from the third bar on, pair[1] === pair of the previous bar
    for (let i = 2; i < pair.length; i++) {
      expect(pairPrev[i]).toBe(pair[i - 1]);
    }
  });

  it('chained historical access stays shifted (close[1][1] === close[2])', async () => {
    const script = `
      event.onCandle((bar) => {
        const prev = bar.close[1];
        chart.plot(prev[1], "prev1");
        chart.plot(bar.close[2], "c2");
      });
    `;
    const interp = await runScript(script);
    const prev1 = plotValues(interp, 'prev1');
    const c2 = plotValues(interp, 'c2');
    for (let i = 2; i < CLOSES.length; i++) {
      expect(prev1[i]).toBe(c2[i]);
      expect(prev1[i]).toBe(CLOSES[i - 2]);
    }
  });

  it('a TA builtin consuming a shifted source reads the shifted window', async () => {
    const script = `
      event.onCandle((bar) => {
        chart.plot(Math.sum(bar.close[1], 2), "sumPrev2");
        chart.plot(bar.close[1] + bar.close[2], "ref");
      });
    `;
    const interp = await runScript(script);
    const sum = plotValues(interp, 'sumPrev2');
    const ref = plotValues(interp, 'ref');
    for (let i = 2; i < CLOSES.length; i++) {
      expect(sum[i]).toBe(ref[i]);
    }
  });
});
