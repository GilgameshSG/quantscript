// ── Stateful Incremental Indicator Tests ─────────────────────────────────────
// Verifies that the stateful (seed+step) indicator computation produces
// correct results over a multi-bar backtest, and that the history buffer
// serves .get(offset) lookbacks correctly.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { EMA } from '@quantscript/ta';

/** Generate N bars with deterministic OHLCV for testing. */
function generateBars(count: number, base = 100): Candle[] {
  const bars: Candle[] = [];
  const baseTime = 1_700_000_000;
  for (let i = 0; i < count; i++) {
    const close = base + Math.sin(i * 0.3) * 5 + i * 0.1;
    bars.push({
      time: baseTime + i * 3600,
      open: close - 0.5,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1000 + i * 10,
    });
  }
  return bars;
}

async function runScript(source: string, barCount = 50) {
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
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);
  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, interpreter };
}

describe('Stateful Incremental Indicators', () => {
  it('ta.sma produces correct values and history lookback works', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        const sma5 = ta.sma(frame.close, 5);
        chart.plot(sma5, "SMA5");
        chart.plot(sma5.get(1), "SMA5_prev");
        chart.plot(sma5.get(2), "SMA5_prev2");
      });
    `);
    expect(result.errors).toBe(0);

    const sma5 = interpreter.getChartData().plots.find(p => p.title === 'SMA5');
    const sma5Prev = interpreter.getChartData().plots.find(p => p.title === 'SMA5_prev');
    const sma5Prev2 = interpreter.getChartData().plots.find(p => p.title === 'SMA5_prev2');

    expect(sma5).toBeDefined();
    expect(sma5!.values.length).toBe(50);

    // First 4 bars should be null/NaN (not enough history for SMA(5))
    for (let i = 0; i < 4; i++) {
      const v = sma5!.values[i];
      expect(v === null || !Number.isFinite(v)).toBe(true);
    }

    // Bar 4 onwards should have finite values
    for (let i = 4; i < 50; i++) {
      expect(Number.isFinite(sma5!.values[i])).toBe(true);
    }

    // sma5.get(1) at bar i should equal sma5 at bar i-1
    // (shift relationship)
    for (let i = 5; i < 50; i++) {
      const prev = sma5Prev!.values[i];
      const cur = sma5!.values[i - 1];
      if (!Number.isFinite(prev) || !Number.isFinite(cur)) continue;
      expect(Math.abs(prev - cur)).toBeLessThan(1e-10);
    }
  });

  it('ta.ema produces correct values', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        const ema10 = ta.ema(frame.close, 10);
        chart.plot(ema10, "EMA10");
      });
    `);
    expect(result.errors).toBe(0);

    const ema10 = interpreter.getChartData().plots.find(p => p.title === 'EMA10');
    expect(ema10).toBeDefined();

    // EMA should have finite values after enough bars for seeding
    let finiteCount = 0;
    for (const v of ema10!.values) {
      if (Number.isFinite(v)) finiteCount++;
    }
    expect(finiteCount).toBeGreaterThan(30);
  });

  it('ta.rsi produces values in [0, 100] range', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        const rsi14 = ta.rsi(frame.close, 14);
        chart.plot(rsi14, "RSI14");
      });
    `);
    expect(result.errors).toBe(0);

    const rsi14 = interpreter.getChartData().plots.find(p => p.title === 'RSI14');
    expect(rsi14).toBeDefined();

    for (const v of rsi14!.values) {
      if (v !== null && Number.isFinite(v)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(100);
      }
    }
  });

  it('ta.atr produces positive values', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        const atr14 = ta.atr(frame.high, frame.low, frame.close, 14);
        chart.plot(atr14, "ATR14");
      });
    `);
    expect(result.errors).toBe(0);

    const atr14 = interpreter.getChartData().plots.find(p => p.title === 'ATR14');
    expect(atr14).toBeDefined();

    for (const v of atr14!.values) {
      if (v !== null && Number.isFinite(v)) {
        expect(v).toBeGreaterThan(0);
      }
    }
  });

  it('multiple indicator instances with different params produce distinct results', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        const sma5 = ta.sma(frame.close, 5);
        const sma20 = ta.sma(frame.close, 20);
        chart.plot(sma5, "SMA5");
        chart.plot(sma20, "SMA20");
      });
    `);
    expect(result.errors).toBe(0);

    const sma5 = interpreter.getChartData().plots.find(p => p.title === 'SMA5');
    const sma20 = interpreter.getChartData().plots.find(p => p.title === 'SMA20');
    expect(sma5).toBeDefined();
    expect(sma20).toBeDefined();

    // Once both have values, they should generally differ
    let differCount = 0;
    for (let i = 20; i < 50; i++) {
      const v5 = sma5!.values[i];
      const v20 = sma20!.values[i];
      if (v5 !== null && v20 !== null && Math.abs(v5 - v20) > 0.001) {
        differCount++;
      }
    }
    expect(differCount).toBeGreaterThan(20);
  });

  it('ta.ema first called late (warmup skip) matches streaming rolling semantics', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        // Warmup skip: first ta.ema call happens at candleIndex 25.
        if (candleIndex < 25) { return; }
        const ema10 = ta.ema(frame.close, 10);
        chart.plot(ema10, "EMA10_LATE");
      });
    `, 60);
    expect(result.errors).toBe(0);

    const ema10 = interpreter.getChartData().plots.find(p => p.title === 'EMA10_LATE');
    expect(ema10).toBeDefined();

    // The seed must feed only the current bar (no history backfill), so the
    // EMA stays NaN until 10 bars have been fed from the first call onward —
    // matching the @quantscript/ta streaming classes used by .mjs ports.
    const bars = generateBars(60);
    const streaming = new EMA(10);
    for (let i = 25; i < 60; i++) {
      const val = streaming.update(bars[i].close);
      const plotted = ema10!.values[i];
      if (i < 25 + 9) {
        // Period not yet satisfied: bars 25..33 are NaN.
        expect(plotted === null || !Number.isFinite(plotted)).toBe(true);
      } else {
        // Bar 34+ must exactly equal the streaming EMA fed only from bar 25.
        expect(Number.isFinite(plotted)).toBe(true);
        expect(Math.abs(plotted - val)).toBeLessThan(1e-9);
      }
    }
  });

  it('indicator called multiple times per bar returns same value', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        const sma1 = ta.sma(frame.close, 5);
        const sma2 = ta.sma(frame.close, 5);
        chart.plot(sma1, "First");
        chart.plot(sma2, "Second");
      });
    `);
    expect(result.errors).toBe(0);

    const first = interpreter.getChartData().plots.find(p => p.title === 'First');
    const second = interpreter.getChartData().plots.find(p => p.title === 'Second');
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    // Both should be identical (same indicator instance, same state)
    for (let i = 0; i < 50; i++) {
      const v1 = first!.values[i];
      const v2 = second!.values[i];
      const v1Null = v1 === null || !Number.isFinite(v1);
      const v2Null = v2 === null || !Number.isFinite(v2);
      if (v1Null && v2Null) continue;
      if (!v1Null && !v2Null) {
        expect(Math.abs(v1 - v2)).toBeLessThan(1e-10);
      }
    }
  });
});
