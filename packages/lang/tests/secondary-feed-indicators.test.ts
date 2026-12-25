// ── TA state inside data.loadCandles() callbacks ─────────────────────────────
// Recursive indicators in a secondary-feed callback must come from the
// streaming state seeded at secondary bar 0, not the stateless lookback
// fallback. QS-038: ta.adx() in a 1h callback diverged by ~0.5 from the .mjs
// streaming port because the callback's frame index never reached ta builtins.

import { describe, it, expect } from 'vitest';
import { ADX, EMA } from '@quantscript/ta';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

const BASE_TIME = 1700000000;
const PRIMARY_TF = 900;   // 15m
const SECONDARY_TF = 3600; // 1h
const PRIMARY_COUNT = 400;
const SECONDARY_COUNT = 100;

function makeSecondaryBars(): Candle[] {
  const bars: Candle[] = [];
  for (let i = 0; i < SECONDARY_COUNT; i++) {
    const close = 2400 + Math.sin(i * 0.23) * 15 + i * 0.15 + Math.sin(i * 0.71) * 4;
    const open = i === 0 ? close - 0.5 : bars[i - 1].close;
    const high = Math.max(open, close) + 2 + Math.abs(Math.sin(i * 0.37)) * 3;
    const low = Math.min(open, close) - 2 - Math.abs(Math.cos(i * 0.41)) * 3;
    bars.push({
      time: BASE_TIME + i * SECONDARY_TF,
      open, high, low, close,
      volume: 1000 + i,
    });
  }
  return bars;
}

function makePrimaryBars(): Candle[] {
  const bars: Candle[] = [];
  for (let i = 0; i < PRIMARY_COUNT; i++) {
    const close = 2400 + Math.sin(i * 0.07) * 10;
    bars.push({
      time: BASE_TIME + i * PRIMARY_TF,
      open: close - 0.5,
      high: close + 2,
      low: close - 2,
      close,
      volume: 500,
    });
  }
  return bars;
}

function makeSeries(symbol: string, timeframe: string, source: string, candles: Candle[]): CandleSeries {
  return {
    instrument: { symbol, displayName: symbol, assetClass: 'equity' },
    timeframe,
    source,
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

describe('QS-038: ta indicators inside data.loadCandles() callbacks', () => {
  it('ta.adx() in a 1h callback matches the streaming ADX class bar-for-bar', async () => {
    const source = `
      var h1 = data.loadCandles({
        adapter: "testfeed",
        symbol: "SEC",
        resolution: "1h",
        callback: (c) => ({
          adx: ta.adx(c.high, c.low, c.close, 14)[0],
          ema: ta.ema(c.close, 20),
        }),
      });
      event.onCandle((candle) => {
        chart.plot(h1.adx, "CB_ADX");
        chart.plot(h1.ema, "CB_EMA");
      });
    `;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();

    const primaryBars = makePrimaryBars();
    const secondaryBars = makeSecondaryBars();
    const df = new DataFrame(primaryBars);
    const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    interpreter.getFrameModel().setCandles(makeSeries('TEST', '15m', 'test', primaryBars));
    interpreter.registerFeed('h1', makeSeries('SEC', '1h', 'testfeed', secondaryBars));

    const result = await interpreter.executeWithDataFrame(ast!, df, primaryBars);
    expect(result.errors).toBe(0);

    const adxPlot = interpreter.getChartData().plots.find(p => p.title === 'CB_ADX');
    const emaPlot = interpreter.getChartData().plots.find(p => p.title === 'CB_EMA');
    expect(adxPlot).toBeDefined();
    expect(emaPlot).toBeDefined();

    // Streaming reference: feeds bars 0..j sequentially (what the .mjs port does).
    const adxInst = new ADX(14);
    const emaInst = new EMA(20);
    let checkedAdx = 0;
    let checkedEma = 0;
    for (let j = 0; j < SECONDARY_COUNT; j++) {
      const b = secondaryBars[j];
      const [adxVal] = adxInst.update(b.high, b.low, b.close);
      const emaVal = emaInst.update(b.close);
      // Closed-bar alignment: secondary bar j first becomes visible at
      // primary bar 4j + 3 for a 15m chart over a 1h feed.
      const primaryIdx = 4 * j + 3;
      if (primaryIdx >= PRIMARY_COUNT) break;
      if (!isNaN(adxVal)) {
        expect(adxPlot!.values[primaryIdx], `ADX secondary bar ${j}`).toBe(adxVal);
        checkedAdx++;
      }
      if (!isNaN(emaVal)) {
        expect(emaPlot!.values[primaryIdx], `EMA secondary bar ${j}`).toBe(emaVal);
        checkedEma++;
      }
    }
    expect(checkedAdx).toBeGreaterThan(50);
    expect(checkedEma).toBeGreaterThan(50);
  });
});
