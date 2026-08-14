// ── Replay Seeding Tests ─────────────────────────────────────────────────────
// Verifies that ta.* indicators seeded mid-series (the CF-DO live deployment
// scenario: 300 bars loaded but execution begins at the last bar) produce
// converged, finite values that are bit-identical to a full bar-0 replay.
// The old single-bar "rolling seed" left recursive indicators (EMA/RSI/ATR/
// MACD/...) NaN or far off — these tests lock in the replay-seed invariant.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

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

/**
 * Parse + run a script over `barCount` bars, executing only bars from
 * `startBarIndex` onward (like the DO's per-cycle execution window).
 */
async function runScript(source: string, barCount: number, startBarIndex = 0) {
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
  const result = await interpreter.executeWithDataFrame(ast!, df, bars, startBarIndex);
  return { result, interpreter };
}

function lastPlot(interpreter: QuantScriptInterpreter, title: string): number {
  const plot = interpreter.getChartData().plots.find(p => p.title === title);
  expect(plot, `plot ${title}`).toBeDefined();
  const vals = plot!.values.filter(v => v !== null);
  expect(vals.length).toBeGreaterThan(0);
  return vals[vals.length - 1] as number;
}

/** Script plotting every recursive indicator whose seed we replay. */
const INDICATOR_SCRIPT = `
  event.onCandle((candle) => {
    chart.plot(ta.ema(frame.close, 50), "EMA50");
    chart.plot(ta.sma(frame.close, 20), "SMA20");
    chart.plot(ta.rma(frame.close, 14), "RMA14");
    chart.plot(ta.rsi(frame.close, 14), "RSI14");
    chart.plot(ta.atr(frame.high, frame.low, frame.close, 14), "ATR14");
    const macd = ta.macd(frame.close, 12, 26, 9);
    chart.plot(macd[0], "MACD");
    chart.plot(macd[1], "MACD_SIGNAL");
    chart.plot(macd[2], "MACD_HIST");
    const bb = ta.bbands(frame.close, 20, 2.0);
    chart.plot(bb[1], "BB_MID");
    chart.plot(ta.stoch(frame.close, frame.high, frame.low, 14), "STOCH_K");
    chart.plot(ta.supertrend(3.0, 10, frame.high, frame.low, frame.close)[0], "SUPERTREND");
    chart.plot(ta.adx(frame.high, frame.low, frame.close, 14)[0], "ADX14");
    chart.plot(ta.wma(frame.close, 10), "WMA10");
    chart.plot(ta.hma(frame.close, 9), "HMA9");
  });
`;

describe('Replay seeding (mid-series start)', () => {
  it('DO reproduction: executing only the last bar of 300 yields finite indicators', async () => {
    const { result, interpreter } = await runScript(INDICATOR_SCRIPT, 300, 299);
    expect(result.errors).toBe(0);

    for (const title of [
      'EMA50', 'SMA20', 'RMA14', 'RSI14', 'ATR14',
      'MACD', 'MACD_SIGNAL', 'MACD_HIST', 'BB_MID',
      'STOCH_K', 'SUPERTREND', 'ADX14', 'WMA10', 'HMA9',
    ]) {
      const v = lastPlot(interpreter, title);
      expect(Number.isFinite(v), `${title} should be finite, got ${v}`).toBe(true);
    }

    // RSI must be within its defined range — a single-bar seed produced garbage.
    const rsi = lastPlot(interpreter, 'RSI14');
    expect(rsi).toBeGreaterThanOrEqual(0);
    expect(rsi).toBeLessThanOrEqual(100);
  });

  it('replay-seeded value equals full bar-0 replay value (bit parity)', async () => {
    // Full run: seed at bar 0, step through all 300 bars.
    const full = await runScript(INDICATOR_SCRIPT, 300, 0);
    expect(full.result.errors).toBe(0);
    // Mid-series run: all 300 bars loaded, only the last bar executed — the
    // indicator must be seeded by replaying bars 0..299 into the streaming
    // instance, giving an identical result.
    const mid = await runScript(INDICATOR_SCRIPT, 300, 299);
    expect(mid.result.errors).toBe(0);

    for (const title of [
      'EMA50', 'SMA20', 'RMA14', 'RSI14', 'ATR14',
      'MACD', 'MACD_SIGNAL', 'MACD_HIST', 'BB_MID',
      'STOCH_K', 'SUPERTREND', 'ADX14', 'WMA10', 'HMA9',
    ]) {
      const fullVal = lastPlot(full.interpreter, title);
      const midVal = lastPlot(mid.interpreter, title);
      expect(midVal, `${title} parity`).toBe(fullVal);
    }
  });

  it('backtest regression: full-run values unchanged across bars', async () => {
    const { result, interpreter } = await runScript(`
      event.onCandle((candle) => {
        chart.plot(ta.sma(frame.close, 5), "SMA5");
        chart.plot(ta.ema(frame.close, 5), "EMA5");
      });
    `, 50);
    expect(result.errors).toBe(0);

    const sma5 = interpreter.getChartData().plots.find(p => p.title === 'SMA5')!;
    expect(sma5.values.length).toBe(50);

    // SMA(5) from bar 4 onwards: verify against a direct window average.
    const bars = generateBars(50);
    for (let i = 4; i < 50; i += 7) {
      const expected = bars.slice(i - 4, i + 1).reduce((s, b) => s + b.close, 0) / 5;
      expect(sma5.values[i]).toBeCloseTo(expected, 10);
    }

    // EMA(5): finite once warmed up (warmup bars may be NaN/null).
    const ema5 = interpreter.getChartData().plots.find(p => p.title === 'EMA5')!;
    for (let i = 4; i < 50; i++) {
      const v = ema5.values[i];
      expect(v === null || Number.isFinite(v as number), `EMA5 bar ${i}`).toBe(true);
    }
    expect(Number.isFinite(ema5.values[49] as number)).toBe(true);
  });
});
