// ── ta.pivothigh / ta.pivotlow warmup and null-volume parity (QS-031) ──────
// Pivots must wait for the full left + right + 1 bar window instead of
// confirming on a partial window, and a missing candle volume (null) must
// produce NaN for cum/obv/mfi — the DataFrame maps it to NaN, so the whole
// arithmetic chain is poisoned rather than treated as 0 volume.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

const BASE_TIME = 1_700_000_000;

function flatBars(count: number, volume: (i: number) => number | null): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    time: BASE_TIME + i * 3600,
    open: 100,
    close: 100,
    high: 101,
    low: 99,
    volume: volume(i),
  }));
}

function trendBars(count: number, volume: (i: number) => number | null): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + i;
    return {
      time: BASE_TIME + i * 3600,
      open: close - 1,
      close,
      high: close + 1,
      low: close - 2,
      volume: volume(i),
    };
  });
}

/** Peaks at bars 1 (110/90) and 8 (120/80); everything else is flat. */
function pivotBars(): Candle[] {
  return flatBars(12, () => 1000).map((bar, i) => ({
    ...bar,
    high: i === 1 ? 110 : i === 8 ? 120 : 101,
    low: i === 1 ? 90 : i === 8 ? 80 : 99,
  }));
}

async function runScript(source: string, bars: Candle[]) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const df = new DataFrame(bars);
  const interpreter = new QuantScriptInterpreter({
    log: () => {},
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
  expect(result.errors).toBe(0);
  return interpreter;
}

function plotValues(interpreter: QuantScriptInterpreter, title: string): number[] {
  const plot = interpreter.getChartData().plots.find(p => p.title === title);
  expect(plot).toBeDefined();
  return plot!.values.map(v => (v === null || v === undefined ? NaN : v));
}

describe('ta.pivothigh / ta.pivotlow window (QS-031)', () => {
  it('does not confirm a pivot before left + right + 1 bars exist', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.pivothigh(candle.high, 3, 3), "PH");
        chart.plot(ta.pivotlow(candle.low, 3, 3), "PL");
      });
    `, pivotBars());

    const ph = plotValues(interpreter, 'PH');
    const pl = plotValues(interpreter, 'PL');

    // Bar 1 holds the early spike, but with only three bars of history it can
    // never be a 3/3 pivot. Previously bar 4 confirmed it by ignoring the two
    // still-missing window bars.
    expect(Number.isNaN(ph[4])).toBe(true);
    expect(Number.isNaN(pl[4])).toBe(true);
    for (let i = 0; i < 11; i++) {
      expect(Number.isNaN(ph[i])).toBe(true);
      expect(Number.isNaN(pl[i])).toBe(true);
    }

    // 7-bar window first closes at bar 6; the bar-8 peaks confirm at bar 11.
    expect(ph[11]).toBe(120);
    expect(pl[11]).toBe(80);
  });
});

describe('null-volume ta.cum / obv / mfi (QS-031)', () => {
  it('cum is NaN from the first bar when volume is null', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.cum(candle.volume), "CUM");
      });
    `, flatBars(6, () => null));

    expect(plotValues(interpreter, 'CUM').every(Number.isNaN)).toBe(true);
  });

  it('obv turns NaN once closes move, and stays NaN', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.obv(candle.close, candle.volume), "OBV");
      });
    `, trendBars(6, () => null));

    const o = plotValues(interpreter, 'OBV');
    expect(o[0]).toBe(0); // seed bar: no previous close yet
    expect(Number.isNaN(o[1])).toBe(true);
    expect(Number.isNaN(o[5])).toBe(true);
  });

  it('mfi is NaN, never 100, when volume is null', async () => {
    const interpreter = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.mfi(candle.high, candle.low, candle.close, candle.volume, 3), "MFI");
      });
    `, trendBars(6, () => null));

    const m = plotValues(interpreter, 'MFI');
    expect(Number.isNaN(m[2])).toBe(true); // warmup
    expect(Number.isNaN(m[3])).toBe(true);
    expect(Number.isNaN(m[5])).toBe(true);
  });
});
