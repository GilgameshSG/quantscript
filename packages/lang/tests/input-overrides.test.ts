// ── CLI --input overrides ──────────────────────────────────────────────────────
// InputRegistry resolves raw name=value overrides (by title or id) at register
// time, coerces them to the declared type, and rejects unknown/mistyped values.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { LogLevel, type LogTag } from '../src/logger.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume: 1000 + i * 10 });
    price = close;
  }
  return bars;
}

async function runScript(source: string, overrides?: Record<string, string>) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = generateBars(10);
  const df = new DataFrame(bars);
  const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];

  const interpreter = new QuantScriptInterpreter({
    log: (message, level, tag) => logs.push({ message, level, tag }),
    isAborted: () => false,
  });
  if (overrides) interpreter.getInputRegistry().setStringOverrides(overrides);

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, logs, interpreter };
}

const INPUTS_SCRIPT = `
  let period = input.int(14, "Period", 1, 100);
  let mult = input.float(2.5, "Multiplier");
  let show = input.bool(false, "Show");
  let mode = input.string("fast", "Mode", ["fast", "slow"]);
  console.log(period);
  console.log(mult);
  console.log(show);
  console.log(mode);
`;

describe('input overrides by title', () => {
  it('resolves every declared type from string values', async () => {
    const { result, logs, interpreter } = await runScript(INPUTS_SCRIPT, {
      Period: '42',
      Multiplier: '1.25',
      Show: 'true',
      Mode: 'slow',
    });
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '42')).toBe(true);
    expect(logs.some(l => l.message === '1.25')).toBe(true);
    expect(logs.some(l => l.message === 'true')).toBe(true);
    expect(logs.some(l => l.message === 'slow')).toBe(true);

    expect(interpreter.getInputRegistry().getResolvedInputs()).toEqual({
      Period: 42,
      Multiplier: 1.25,
      Show: true,
      Mode: 'slow',
    });
  });

  it('accepts 0/1 for booleans', async () => {
    const { result, logs } = await runScript(INPUTS_SCRIPT, { Show: '1' });
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === 'true')).toBe(true);
  });

  it('keeps min/max clamping after an override', async () => {
    const { result, logs, interpreter } = await runScript(INPUTS_SCRIPT, { Period: '999' });
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '100')).toBe(true);
    // The reported value is the effective one, not the raw override.
    expect(interpreter.getInputRegistry().getResolvedInputs().Period).toBe(100);
  });

  it('resolves by registered id as well as title', async () => {
    const { result, logs } = await runScript(INPUTS_SCRIPT, { input_int_1: '7' });
    expect(result.errors).toBe(0);
    expect(logs.some(l => l.message === '7')).toBe(true);
  });
});

describe('input override validation', () => {
  it('errors on a non-integer int value', async () => {
    const { result, logs } = await runScript(INPUTS_SCRIPT, { Period: 'abc' });
    expect(result.errors).toBeGreaterThan(0);
    expect(logs.some(l => l.message.includes('Invalid --input value "abc" for "Period": expected an integer'))).toBe(true);
  });

  it('errors on a non-numeric float value', async () => {
    const { result, logs } = await runScript(INPUTS_SCRIPT, { Multiplier: 'x2' });
    expect(result.errors).toBeGreaterThan(0);
    expect(logs.some(l => l.message.includes('expected a number'))).toBe(true);
  });

  it('errors on a boolean value that is not true/false', async () => {
    const { result, logs } = await runScript(INPUTS_SCRIPT, { Show: 'yes' });
    expect(result.errors).toBeGreaterThan(0);
    expect(logs.some(l => l.message.includes('expected true or false'))).toBe(true);
  });

  it('errors on a string value outside the declared options', async () => {
    const { result, logs } = await runScript(INPUTS_SCRIPT, { Mode: 'medium' });
    expect(result.errors).toBeGreaterThan(0);
    expect(logs.some(l => l.message.includes('expected one of "fast", "slow"'))).toBe(true);
  });

  it('reports override keys that matched no input', async () => {
    const { result, interpreter } = await runScript(INPUTS_SCRIPT, { Period: '20', Typo: '1' });
    expect(result.errors).toBe(0);
    expect(interpreter.getInputRegistry().getUnconsumedStringOverrides()).toEqual(['Typo']);
  });
});
