// ── Chained lookback on data.loadCandles results (issue #96) ─────────────────
// A secondary-feed result aligned to the primary timeline must look back through
// the ALIGNED series, not the raw secondary one. h1[1][1] === h1[2], and a lazy
// pair = h1 + h1[1] read one bar back equals the previous bar's pair. Same wrong-
// bar pattern as #86, on the security/aligned path.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

const BASE_TIME = 1700000000;
const TF = 3600; // 1h primary AND secondary -> 1:1 alignment
const N = 30;

function bars(prefix: number): Candle[] {
  return Array.from({ length: N }, (_, i) => {
    const close = prefix + i * 10; // distinct ramp
    return { time: BASE_TIME + i * TF, open: close, high: close, low: close, close, volume: 1 };
  });
}
function series(symbol: string, source: string, candles: Candle[]): CandleSeries {
  return { instrument: { symbol, displayName: symbol, assetClass: 'STOCKS' }, timeframe: '1h', source, candles, fetchTime: Math.floor(Date.now() / 1000) };
}
async function run(source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);
  const primary = bars(100), secondary = bars(5000);
  const interp = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
  interp.getFrameModel().setCandles(series('TEST', 'test', primary));
  interp.registerFeed('h1', series('SEC', 'testfeed', secondary));
  const result = await interp.executeWithDataFrame(ast!, new DataFrame(primary), primary);
  expect(result.errors).toBe(0);
  return interp;
}
function plot(interp: QuantScriptInterpreter, title: string): (number | null)[] {
  const p = interp.getChartData().plots.find(x => x.title === title);
  expect(p, `plot ${title}`).toBeDefined();
  return p!.values;
}

const LOAD = 'var h1 = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", callback: (c) => c.close });';
const LOAD_OBJ = 'var h1 = data.loadCandles({ adapter: "testfeed", symbol: "SEC", resolution: "1h", callback: (c) => ({ v: c.close }) });';

describe('chained lookback on data.loadCandles results (issue #96)', () => {
  it('scalar: h1[1][1] === h1[2]', async () => {
    const interp = await run(`
      ${LOAD}
      event.onCandle((candle) => {
        chart.plot(h1[2], "h1_2");
        chart.plot(h1[1][1], "h1_1_1");
      });
    `);
    const h1_2 = plot(interp, 'h1_2');
    const h1_1_1 = plot(interp, 'h1_1_1');
    let checked = 0;
    for (let i = 0; i < N; i++) {
      if (h1_2[i] !== null && h1_1_1[i] !== null) {
        expect(h1_1_1[i], `bar ${i}`).toBe(h1_2[i]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('scalar: pair = h1 + h1[1], pair[1] equals the previous pair', async () => {
    const interp = await run(`
      ${LOAD}
      event.onCandle((candle) => {
        const pair = h1 + h1[1];
        chart.plot(pair, "pair");
        chart.plot(pair[1], "pairPrev");
      });
    `);
    const pair = plot(interp, 'pair');
    const pairPrev = plot(interp, 'pairPrev');
    let checked = 0;
    // Closed-bar alignment delays secondary visibility by one primary bar, so
    // the pair invariant holds once both lookback operands exist (bar >= 3).
    for (let i = 3; i < N; i++) {
      if (pair[i] !== null && pairPrev[i] !== null && pair[i - 1] !== null) {
        expect(pairPrev[i], `bar ${i}`).toBe(pair[i - 1]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('object: h1.v[1][1] === h1.v[2]', async () => {
    const interp = await run(`
      ${LOAD_OBJ}
      event.onCandle((candle) => {
        chart.plot(h1.v[2], "v2");
        chart.plot(h1.v[1][1], "v11");
      });
    `);
    const v2 = plot(interp, 'v2');
    const v11 = plot(interp, 'v11');
    let checked = 0;
    for (let i = 0; i < N; i++) {
      if (v2[i] !== null && v11[i] !== null) {
        expect(v11[i], `bar ${i}`).toBe(v2[i]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
});