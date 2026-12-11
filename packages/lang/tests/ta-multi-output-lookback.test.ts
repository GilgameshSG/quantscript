// ── Multi-output TA lookback regression (QS-021) ─────────────────────────────
// kc/bbands/macd/supertrend/adx/dmi kept ONE history buffer holding only the
// primary line, so [1] on every secondary output returned the primary line's
// history. Each output now has its own channel. These tests pin the invariant:
// lookback[k] at bar N === the output's own current value at bar N-k.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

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

async function runScript(source: string, barCount: number) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = generateBars(barCount);
  const df = new DataFrame(bars);
  const interpreter = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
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

/** Every finite lookback value must equal the same output's value one bar earlier. */
function expectShifted(interpreter: QuantScriptInterpreter, curTitle: string, lbTitle: string) {
  const cur = plotValues(interpreter, curTitle);
  const lb = plotValues(interpreter, lbTitle);
  let checked = 0;
  for (let i = 1; i < cur.length; i++) {
    const a = lb[i], b = cur[i - 1];
    if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) {
      expect(a, `${lbTitle}[${i}] should equal ${curTitle}[${i - 1}]`).toBe(b);
      checked++;
    }
  }
  expect(checked, `${lbTitle} compared bars`).toBeGreaterThan(50);
}

/** Plots current outputs and their [1] lookbacks (elements saved previous bar). */
function lookbackScript(call: string, outputs: string[]): string {
  const names = outputs.map((_, i) => `p${i}`);
  return `
    let ${names.map(n => `${n} = null`).join(', ')};
    event.onCandle((candle) => {
      const v = ${call};
      ${outputs.map((t, i) => `chart.plot(v[${i}], "${t}");`).join('\n      ')}
      if (${names[0]} != null) {
        ${outputs.map((t, i) => `chart.plot(${names[i]}[1], "${t}_1");`).join('\n        ')}
      }
      ${names.map((n, i) => `${n} = v[${i}];`).join('\n      ')}
    });
  `;
}

describe('QS-021: multi-output TA lookback reads each output\'s own history', () => {
  it('macd: signal and histogram [1] return their own prior values', async () => {
    const interp = await runScript(
      lookbackScript('ta.macd(frame.close, 12, 26, 9)', ['MACD', 'SIG', 'HIST']), 150);
    expectShifted(interp, 'MACD', 'MACD_1');
    expectShifted(interp, 'SIG', 'SIG_1');
    expectShifted(interp, 'HIST', 'HIST_1');
  });

  it('bbands: lower and upper [1] return their own prior values', async () => {
    const interp = await runScript(
      lookbackScript('ta.bbands(frame.close, 20, 2)', ['BB_L', 'BB_M', 'BB_U']), 150);
    expectShifted(interp, 'BB_L', 'BB_L_1');
    expectShifted(interp, 'BB_M', 'BB_M_1');
    expectShifted(interp, 'BB_U', 'BB_U_1');
  });

  it('kc: lower and upper [1] return their own prior values', async () => {
    const interp = await runScript(
      lookbackScript('ta.kc(frame.high, frame.low, frame.close, 20, 2)', ['KC_L', 'KC_M', 'KC_U']), 150);
    expectShifted(interp, 'KC_L', 'KC_L_1');
    expectShifted(interp, 'KC_M', 'KC_M_1');
    expectShifted(interp, 'KC_U', 'KC_U_1');
  });

  it('supertrend: direction [1] returns the prior direction, not the line value', async () => {
    const interp = await runScript(
      lookbackScript('ta.supertrend(3, 10, frame.high, frame.low, frame.close)', ['ST_V', 'ST_D']), 150);
    expectShifted(interp, 'ST_V', 'ST_V_1');
    expectShifted(interp, 'ST_D', 'ST_D_1');
    for (const v of plotValues(interp, 'ST_D_1')) {
      if (typeof v === 'number' && Number.isFinite(v)) expect(Math.abs(v)).toBe(1);
    }
  });

  it('adx: +DI and -DI [1] return their own prior values', async () => {
    const interp = await runScript(
      lookbackScript('ta.adx(frame.high, frame.low, frame.close, 14)', ['ADX', 'PLUS', 'MINUS']), 150);
    expectShifted(interp, 'ADX', 'ADX_1');
    expectShifted(interp, 'PLUS', 'PLUS_1');
    expectShifted(interp, 'MINUS', 'MINUS_1');
  });

  it('dmi: -DI [1] returns its own prior value, not +DI', async () => {
    const interp = await runScript(
      lookbackScript('ta.dmi(frame.high, frame.low, frame.close, 14)', ['DMI_P', 'DMI_M']), 150);
    expectShifted(interp, 'DMI_P', 'DMI_P_1');
    expectShifted(interp, 'DMI_M', 'DMI_M_1');
  });

  it('lookback stays correct at the 256-bar buffer edge and beyond (fallback)', async () => {
    const interp = await runScript(`
      let pM = null;
      event.onCandle((candle) => {
        const bb = ta.bbands(frame.close, 20, 2);
        chart.plot(bb[1], "M");
        if (candleIndex == 299) {
          chart.plot(pM[255], "M255");
          chart.plot(pM[256], "M256");
        }
        pM = bb[1];
      });
    `, 300);
    const cur = plotValues(interp, 'M');
    // offset 255: last in-buffer slot — bit-identical to the buffered value
    expect(plotValues(interp, 'M255')[299]).toBe(cur[44]);
    // offset 256: stateless recompute fallback — same math, allow float noise
    expect(plotValues(interp, 'M256')[299] as number).toBeCloseTo(cur[43] as number, 6);
  });

  it('adx state key includes the high series (no collision across different highs)', async () => {
    const interp = await runScript(`
      event.onCandle((candle) => {
        const a1 = ta.adx(frame.high, frame.low, frame.close, 14);
        const a2 = ta.adx(frame.open, frame.low, frame.close, 14);
        chart.plot(a1[0], "A1");
        chart.plot(a2[0], "A2");
      });
    `, 150);
    const a1 = plotValues(interp, 'A1').filter(v => typeof v === 'number' && Number.isFinite(v)) as number[];
    const a2 = plotValues(interp, 'A2').filter(v => typeof v === 'number' && Number.isFinite(v)) as number[];
    expect(a1.length).toBeGreaterThan(50);
    expect(a2.length).toBeGreaterThan(50);
    expect(a1[a1.length - 1]).not.toBe(a2[a2.length - 1]);
  });
});