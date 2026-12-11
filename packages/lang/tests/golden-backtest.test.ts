// ── Golden backtest regression test ─────────────────────────────────────────
// Pins the output of simple-example.qs over a fixed window (XAUUSD 15m,
// 2020-05-01 → 2020-08-31) so that a change that silently alters P&L, trade
// count, or drawdown fails CI.
//
// Window rationale: multi-month gives the EMA(50/200) crossover enough bars to
// warm up (~200 bars) and trigger trades — a single month may yield zero.
//
// Expected values were captured by running the pinned window once and copying
// the journal-rounded (4 dp) metrics from the run.summary event. To regenerate
// after an intentional parameter change, re-run this test without the
// assertions, note the new values, and update the constants below.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import { fetchCandlesFromParquet } from '@quantscript/data';

// ── Resolve repo root ──────────────────────────────────────────────────────
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

const strategyPath = path.join(repoRoot, 'mybacktests/qs/simple-example.qs');
const ohlcDir = path.join(repoRoot, 'mybacktests/ohlc');

// ── Pinned window ──────────────────────────────────────────────────────────
const FROM = new Date('2020-05-01T00:00:00Z');
const TO = new Date('2020-08-31T23:59:59Z');

describe('golden backtest regression (simple-example.qs)', () => {
  it('produces the expected journal metrics over the pinned window', async () => {
    const source = readFileSync(strategyPath, 'utf8');
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();

    const fromUnix = Math.floor(FROM.getTime() / 1000);
    const toUnix = Math.floor(TO.getTime() / 1000);

    const series = await fetchCandlesFromParquet({
      filePath: ohlcDir,
      symbol: 'XAUUSD',
      timeframe: '15m',
      from: fromUnix,
      to: toUnix,
    });

    const bars = series.candles;
    const df = new DataFrame(bars);

    const interpreter = new QuantScriptInterpreter({
      log: () => {},
      isAborted: () => false,
      journalMode: 'buffer',
      journal: { stdout: false },
    });

    interpreter.getFrameModel().setCandles(series);
    await interpreter.executeWithDataFrame(ast!, df, bars);

    const journal = interpreter.getRunJournal();
    expect(journal).not.toBeNull();

    const events = journal!.lines.map((l: string) => JSON.parse(l));
    const summary = events.find((e: any) => e.type === 'run.summary');
    expect(summary).toBeDefined();

    const m = summary.data.metrics;

    // Golden assertions at journal 4 dp precision.
    // To regenerate: run this test without the assertions, note the new values,
    // and update the constants below with the reason for the change in the PR.
    expect(m.netProfit).toBe(242.4996);
    expect(m.totalTrades).toBe(44);
    expect(m.maxDrawdownOpen).toBe(308.7396);
    expect(m.maxDrawdownOpenPercent).toBe(3.0816);
  });
});
