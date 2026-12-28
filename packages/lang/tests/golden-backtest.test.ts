// ── Golden Backtest Regression Test ───────────────────────────────────────
// Runs example-2-trend-follow.qs over a pinned XAUUSD 15m window (2020-05-01 →
// 2020-08-31) and asserts key journal-derived metrics against committed
// expected values. This catches silent regressions in broker math, cost
// models, or engine/metrics code.
//
// Expected values are inline constants pinned to the journal's 4 dp
// precision. To regenerate after an intentional change, update the
// constants below and state the reason in the PR.

import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import { fetchCandlesFromParquet } from '@quantscript/data';
import type { Candle } from '../src/types.ts';

// ── Paths (relative to this source file) ──────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '../../..');
const ohlcDir = resolve(repoRoot, 'mybacktests/ohlc');
const qsPath = resolve(repoRoot, 'mybacktests/qs/example-2-trend-follow.qs');

// ── Pinned window ─────────────────────────────────────────────────────────

// 2020-05-01T00:00:00Z → 2020-08-31T23:59:59Z (unix seconds)
const FROM = 1588291200;
const TO = 1598918399;

// ── Golden expected values (4 dp precision, from journal run.summary) ────

// 2026-12-29: SimEngine keeps positions open at end of data (TradingView-style
// open P&L); the final position is no longer force-closed, so netProfit loses
// one closed leg and totalTrades drops 50 → 49. Open P&L/count are pinned too.
const GOLDEN_NET_PROFIT = 130.48;
const GOLDEN_TOTAL_TRADES = 49;
const GOLDEN_MAX_DRAWDOWN_OPEN = 307.74;
const GOLDEN_MAX_DRAWDOWN_OPEN_PERCENT = 2.9502;
const GOLDEN_OPEN_PNL = 52.36;
const GOLDEN_OPEN_POSITION_COUNT = 1;

// ── Helpers ───────────────────────────────────────────────────────────────

/** Round a number (or nested structure) to 4 dp, matching JSONL sink precision. */
function round4(v: unknown): unknown {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    if (!Number.isInteger(v)) return Math.round(v * 1e4) / 1e4;
  }
  if (Array.isArray(v)) return v.map(round4);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, val]) => [k, round4(val)]),
    );
  }
  return v;
}

// ── Test Suite ────────────────────────────────────────────────────────────

describe('golden backtest — example-2-trend-follow.qs', () => {
  it('run.summary metrics match pinned expected values (XAUUSD 15m, 2020-05 → 2020-08)', async () => {
    // 1. Read and parse the strategy
    const source = readFileSync(qsPath, 'utf8');
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();

    // 2. Load parquet candle data
    const series = await fetchCandlesFromParquet({
      filePath: ohlcDir,
      symbol: 'XAUUSD',
      timeframe: '15m',
      from: FROM,
      to: TO,
    });
    expect(series.candles.length).toBeGreaterThan(0);
    const candles: Candle[] = series.candles;

    // 3. Create interpreter with buffered journal
    const interpreter = new QuantScriptInterpreter({
      log: () => {},
      isAborted: () => false,
      journalMode: 'buffer',
      journal: { stdout: false },
      sourceFile: qsPath,
    });

    // 4. Load candles into the interpreter
    interpreter.getFrameModel().setCandles(series);

    // 5. Execute the strategy
    const df = new DataFrame(candles);
    await interpreter.executeWithDataFrame(ast!, df, candles);

    // 6. Read the run.summary from the journal
    const journal = interpreter.getRunJournal();
    expect(journal).not.toBeNull();

    const lines = journal!.lines;
    expect(lines.length).toBeGreaterThan(0);

    let summaryEvent: Record<string, unknown> | null = null;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'run.summary') {
        summaryEvent = event;
        break;
      }
    }
    expect(summaryEvent).not.toBeNull();

    const metrics = (summaryEvent as any).data?.metrics;
    expect(metrics).toBeDefined();

    // 7. Assert golden values
    const roundedMetrics = round4(metrics) as Record<string, unknown>;

    expect(roundedMetrics.netProfit).toBe(GOLDEN_NET_PROFIT);
    expect(roundedMetrics.totalTrades).toBe(GOLDEN_TOTAL_TRADES);
    expect(roundedMetrics.maxDrawdownOpen).toBe(GOLDEN_MAX_DRAWDOWN_OPEN);
    expect(roundedMetrics.maxDrawdownOpenPercent).toBe(GOLDEN_MAX_DRAWDOWN_OPEN_PERCENT);

    const summaryData = (summaryEvent as any).data;
    expect(round4(summaryData.openPnl)).toBe(GOLDEN_OPEN_PNL);
    expect(summaryData.openPositionCount).toBe(GOLDEN_OPEN_POSITION_COUNT);
  });

  it('regression guard: changing a cost input alters the golden values', async () => {
    // This test doesn't change anything; it documents that the golden values
    // are sensitive to cost inputs. If someone changes spread or per_lot_fee
    // in the sim engine, the golden test above will fail, catching the
    // regression.
    const source = readFileSync(qsPath, 'utf8');

    // The strategy uses per_lot_fee: 1 and spread: 0.50 — these are
    // hardcoded in the .qs file. Changing them without updating the golden
    // constants will fail the test above.
    expect(source).toContain('per_lot_fee: 1,');
    expect(source).toContain('spread: 0.50,');
  });
});
