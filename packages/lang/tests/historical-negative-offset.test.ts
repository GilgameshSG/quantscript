// ── Negative lookback indices must not read future bars (issue #115) ─────────
// Column series are pre-filled for every bar on cold start, so a negative
// offset used to resolve past the current frame and return a future value.
// A negative lookback is out of range and must return null, while positive
// lookbacks (literal, computed and chained) keep working.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import { Series, shiftedSeries } from '../src/series.ts';
import type { CandleSeries } from '../src/types.ts';
import type { Candle } from '../src/types.ts';

const CLOSES = [10, 20, 40, 80, 160];

function makeBars(): Candle[] {
  const baseTime = 1735689600;
  return CLOSES.map((c, i) => ({
    time: baseTime + i * 3600,
    open: c + 1,
    high: c + 2,
    low: c - 1,
    close: c,
    volume: 1,
  }));
}

async function runScript(source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = makeBars();
  const df = new DataFrame(bars);
  const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
  interpreter.getFrameModel().setCandles({
    instrument: { symbol: 'BTCUSDT', displayName: 'BTCUSDT', assetClass: 'CRYPTO' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: 0,
  });
  const result = await interpreter.executeWithDataFrame(ast!, df, bars, 0);
  expect(result.errors).toBe(0);
  return interpreter;
}

function plot(interpreter: QuantScriptInterpreter, title: string): (number | null)[] {
  const p = interpreter.getChartData().plots.find(x => x.title === title);
  expect(p, `plot ${title}`).toBeDefined();
  return p!.values;
}

/** Chart plots store missing values as null or NaN depending on the source. */
function missing(v: number | null | undefined): boolean {
  return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));
}

describe('negative lookback indices (issue #115)', () => {
  it('Series.get returns undefined for negative offsets', () => {
    const s = new Series<number>();
    s.advanceFrame(0);
    s.set(10);
    s.advanceFrame(1);
    s.set(20);
    // Simulate a pre-filled future slot, as column series have on cold start.
    s.setAtFrame(2, 40);
    expect(s.get(0)).toBe(20);
    expect(s.get(1)).toBe(10);
    expect(s.get(-1)).toBeUndefined();
    expect(shiftedSeries(s as any, 1).get(-1)).toBe(s.get(0));
    expect(shiftedSeries(s as any, 1).get(-2)).toBeUndefined();
  });

  it('negative literal and computed offsets return null on every bar', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(bar.close, "close");
        chart.plot(bar.close[-1], "neg1");
        chart.plot(bar.close[-2], "neg2");
        const back = -1;
        chart.plot(bar.close[back], "negVar");
        chart.plot(bar.close[1 - 2], "negExpr");
      });
    `);
    const n = CLOSES.length;
    expect(plot(interp, 'close')).toEqual(CLOSES);
    for (const t of ['neg1', 'neg2', 'negVar', 'negExpr']) {
      expect(plot(interp, t).every(missing), t).toBe(true);
    }
  });

  it('every OHLCV field rejects a negative lookback', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot(bar.open[-1], "o");
        chart.plot(bar.high[-1], "h");
        chart.plot(bar.low[-1], "l");
        chart.plot(bar.volume[-1], "v");
      });
    `);
    for (const t of ['o', 'h', 'l', 'v']) {
      expect(plot(interp, t).every(missing), t).toBe(true);
    }
  });

  it('a binary series and a chained lookback reject negative steps', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        chart.plot((bar.close + 1)[-1], "sumNext");
        chart.plot(bar.close[1][-2], "chainedFuture");
        chart.plot(bar.close[1][-1], "chainedBack");
      });
    `);
    for (const t of ['sumNext', 'chainedFuture', 'chainedBack']) {
      expect(plot(interp, t).every(missing), t).toBe(true);
    }
  });

  it('positive and computed lookbacks keep their existing values', async () => {
    const interp = await runScript(`
      event.onCandle((bar) => {
        const two = 2;
        chart.plot(bar.close[1], "c1");
        chart.plot(bar.close[2], "c2");
        chart.plot(bar.close[two], "c2dyn");
        chart.plot(ta.sma(bar.close, 2), "sma");
        chart.plot(ta.sma(bar.close, 2)[1], "sma1");
      });
    `);
    const c1 = plot(interp, 'c1');
    const c2 = plot(interp, 'c2');
    const c2dyn = plot(interp, 'c2dyn');
    const sma = plot(interp, 'sma');
    const sma1 = plot(interp, 'sma1');
    for (let i = 0; i < CLOSES.length; i++) {
      expect(missing(c1[i]) ? null : c1[i]).toBe(i >= 1 ? CLOSES[i - 1] : null);
      expect(missing(c2[i]) ? null : c2[i]).toBe(i >= 2 ? CLOSES[i - 2] : null);
      expect(missing(c2dyn[i]) ? null : c2dyn[i]).toBe(i >= 2 ? CLOSES[i - 2] : null);
      expect(missing(sma[i]) ? null : sma[i]).toBe(i >= 1 ? (CLOSES[i] + CLOSES[i - 1]) / 2 : null);
      expect(missing(sma1[i]) ? null : sma1[i]).toBe(i >= 2 ? (CLOSES[i - 1] + CLOSES[i - 2]) / 2 : null);
    }
  });

  it('a secondary-feed callback cannot look forward with a negative offset', async () => {
    const T0 = 1700000000;
    const N = 10;
    const ramp = (base: number): Candle[] =>
      Array.from({ length: N }, (_, i) => {
        const c = base + i * 10;
        return { time: T0 + i * 3600, open: c, high: c, low: c, close: c, volume: 1 };
      });
    const series = (symbol: string, source: string, candles: Candle[]): CandleSeries => ({
      instrument: { symbol, displayName: symbol, assetClass: 'STOCKS' },
      timeframe: '1h',
      source,
      candles,
      fetchTime: 0,
    });
    const primary = ramp(100);
    const secondary = ramp(5000);
    const source = `
      var n1 = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", callback: (c) => c.close[-1] });
      event.onCandle((candle) => { chart.plot(n1, "n1"); });
    `;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const interp = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    interp.getFrameModel().setCandles(series('TEST', 'test', primary));
    interp.registerFeed('h1', series('SEC', 'testfeed', secondary));
    const result = await interp.executeWithDataFrame(ast!, new DataFrame(primary), primary);
    expect(result.errors).toBe(0);
    expect(plot(interp, 'n1').every(missing)).toBe(true);
  });
});
