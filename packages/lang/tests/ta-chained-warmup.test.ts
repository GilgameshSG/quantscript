// ── Chained TA indicators over warmup NaN (QS-039) ───────────────────────────
// Upstream indicators (ta.stoch, ta.rsi) return NaN during warmup. Chained
// ta.sma / ta.ema / ta.rma must skip those NaN values instead of poisoning
// their state, must match the streaming (@quantscript/ta) values used by .mjs
// ports, and must reuse cached indicator state across bars (O(N)).

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { createStreamingTA } from '@quantscript/ta';

function generateBars(count: number, base = 100): Candle[] {
  const bars: Candle[] = [];
  const baseTime = 1_700_000_000;
  for (let i = 0; i < count; i++) {
    const close = base + Math.sin(i * 0.3) * 5 + i * 0.1;
    bars.push({
      time: baseTime + i * 3600,
      open: close - 0.5,
      high: close + 1.5,
      low: close - 1.5,
      close,
      volume: 1000 + i * 10,
    });
  }
  return bars;
}

const CHAIN_SCRIPT = `
  event.onCandle((c) => {
    const k = ta.stoch(frame.close, frame.high, frame.low, 14);
    chart.plot(ta.sma(k, 3), "D_SMA");
    chart.plot(ta.ema(k, 3), "D_EMA");
    chart.plot(ta.rma(k, 3), "D_RMA");
    const r = ta.rsi(frame.close, 14);
    chart.plot(ta.ema(r, 9), "R_EMA");
  });
`;

describe('Chained indicators over warmup NaN', () => {
  it('recovers right after warmup and matches streaming values on every bar', async () => {
    const barCount = 400;
    const bars = generateBars(barCount);
    const { ast, errors } = parse(CHAIN_SCRIPT);
    expect(errors).toHaveLength(0);

    const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    const df = new DataFrame(bars);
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

    // Streaming reference (same engine the qsto-generated .mjs ports use).
    const streamed = createStreamingTA();
    const ref: Record<string, number[]> = { D_SMA: [], D_EMA: [], D_RMA: [], R_EMA: [] };
    for (let i = 0; i < barCount; i++) {
      const k = streamed.stoch(bars[i].close, bars[i].high, bars[i].low, 14, 'k');
      ref.D_SMA.push(streamed.sma(k, 3, 'd_sma'));
      ref.D_EMA.push(streamed.ema(k, 3, 'd_ema'));
      ref.D_RMA.push(streamed.rma(k, 3, 'd_rma'));
      const r = streamed.rsi(bars[i].close, 14, 'rsi');
      ref.R_EMA.push(streamed.ema(r, 9, 'r_ema'));
    }

    const plots = interpreter.getChartData().plots;
    const valuesOf = (title: string) => plots.find(p => p.title === title)!.values;

    // First valid bar: stoch warmup = bars 0..12 (13 invalid), 3-value chain
    // becomes valid at bar 15; RSI warmup = bars 0..13, EMA(9) valid at bar 22.
    const expectedFirstValid: Record<string, number> = { D_SMA: 15, D_EMA: 15, D_RMA: 15, R_EMA: 22 };
    for (const title of ['D_SMA', 'D_EMA', 'D_RMA', 'R_EMA']) {
      const values = valuesOf(title);
      expect(values).toHaveLength(barCount);
      const firstValid = values.findIndex(v => typeof v === 'number' && Number.isFinite(v));
      expect(firstValid, `${title} first valid bar`).toBe(expectedFirstValid[title]);
      for (let i = 0; i < barCount; i++) {
        const expected = ref[title][i];
        const actual = values[i];
        if (isNaN(expected)) {
          expect(actual === null || (typeof actual === 'number' && isNaN(actual)), `${title} bar ${i}`).toBe(true);
        } else {
          expect(actual, `${title} bar ${i}`).not.toBeNull();
          expect(actual as number).toBeCloseTo(expected, 10);
        }
      }
    }

    // Regression: RSI-chain used to flip from NaN to a value at bar 270.
    const rEma = valuesOf('R_EMA');
    expect(Number.isFinite(rEma[269] as number)).toBe(true);
    expect(Number.isFinite(rEma[270] as number)).toBe(true);
  });

  it('reuses cached indicator state for chained calls instead of leaking per bar', async () => {
    const barCount = 300;
    const bars = generateBars(barCount);
    const { ast, errors } = parse(CHAIN_SCRIPT);
    expect(errors).toHaveLength(0);

    const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    const df = new DataFrame(bars);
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

    // 6 indicators total (stoch, 3 chained MAs, rsi, r_ema). Before the fix the
    // chained series got a fresh identity every bar, creating O(N) states.
    const ctx = (interpreter as any).runtimeCtx;
    expect(ctx.indicatorStates.size).toBe(6);
  });
});
