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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');

// ── Pinned window ───────────────────────────────────────────────────────────
const FROM = Date.UTC(2020, 4, 1) / 1000;           // 2020-05-01 00:00:00 UTC
const TO = Date.UTC(2020, 7, 31, 23, 59, 59) / 1000; // 2020-08-31 23:59:59 UTC

// ── Golden expected values (journal-rounded to 4 dp) ────────────────────────
const EXPECTED_NET_PROFIT = 242.4996;
const EXPECTED_TOTAL_TRADES = 44;
const EXPECTED_MAX_DRAWDOWN_OPEN = 308.7396;
const EXPECTED_MAX_DRAWDOWN_OPEN_PERCENT = 3.0816;

async function runBacktest() {
  const qsPath = path.resolve(repoRoot, 'mybacktests/qs/simple-example.qs');
  const ohlcDir = path.resolve(repoRoot, 'mybacktests/ohlc');

  const source = readFileSync(qsPath, 'utf-8');
  const { ast, errors } = parse(source);
  if (errors.length > 0) {
    throw new Error(`Parse errors in simple-example.qs: ${errors.join('; ')}`);
  }

  const series = await fetchCandlesFromParquet({
    filePath: ohlcDir,
    symbol: 'XAUUSD',
    timeframe: '15m',
    from: FROM,
    to: TO,
  });

  const df = new DataFrame(series.candles);

  const interpreter = new QuantScriptInterpreter({
    log: () => {},
    isAborted: () => false,
    journalMode: 'buffer',
    journal: { stdout: false },
  });

  interpreter.getFrameModel().setCandles(series);

  await interpreter.executeWithDataFrame(ast!, df, series.candles);

  const journal = interpreter.getRunJournal();
  if (!journal) throw new Error('No journal output from backtest run');

  return { journal, interpreter };
}

describe('golden backtest (simple-example.qs, XAUUSD 15m, 2020-05 → 2020-08)', () => {
  it('run.summary metrics match pinned expected values', async () => {
    const { journal } = await runBacktest();

    const summaryLine = journal.lines.find(
      l => JSON.parse(l).type === 'run.summary',
    );
    expect(summaryLine, 'run.summary event not found in journal').toBeDefined();

    const summary = JSON.parse(summaryLine!);
    const m = summary.data.metrics;

    expect(m.netProfit).toBe(EXPECTED_NET_PROFIT);
    expect(m.totalTrades).toBe(EXPECTED_TOTAL_TRADES);
    expect(m.maxDrawdownOpen).toBe(EXPECTED_MAX_DRAWDOWN_OPEN);
    expect(m.maxDrawdownOpenPercent).toBe(EXPECTED_MAX_DRAWDOWN_OPEN_PERCENT);
  });

  it('run.summary metadata matches the pinned window', async () => {
    const { journal } = await runBacktest();

    const summaryLine = journal.lines.find(
      l => JSON.parse(l).type === 'run.summary',
    );
    expect(summaryLine).toBeDefined();

    const summary = JSON.parse(summaryLine!);

    expect(summary.data.symbol).toBe('XAUUSD');
    expect(summary.data.timeframe).toBe('15m');
    expect(summary.data.initialCapital).toBe(10000);
    expect(summary.data.barCount).toBeGreaterThan(0);

    // Verify the date range matches our pinned window
    const startTime = new Date(summary.data.startTime);
    const endTime = new Date(summary.data.endTime);
    expect(startTime.getTime()).toBe(FROM * 1000);
    // The last bar time should be <= TO (filtered)
    expect(endTime.getTime()).toBeLessThanOrEqual(TO * 1000);
  });

  it('run.summary precedes run.ended and trade counts agree', async () => {
    const { journal } = await runBacktest();

    const summaryIdx = journal.lines.findIndex(
      l => JSON.parse(l).type === 'run.summary',
    );
    const endedIdx = journal.lines.findIndex(
      l => JSON.parse(l).type === 'run.ended',
    );

    expect(summaryIdx).toBeGreaterThanOrEqual(0);
    expect(endedIdx).toBeGreaterThan(summaryIdx);

    const ended = JSON.parse(journal.lines[endedIdx]);
    expect(ended.data.tradeCount).toBe(EXPECTED_TOTAL_TRADES);
  });
});
