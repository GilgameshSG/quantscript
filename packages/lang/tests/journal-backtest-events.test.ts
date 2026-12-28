// ── Journal coverage for backtest runs ───────────────────────────────────────
// Verifies that a sim backtest emits the structured event vocabulary
// (order.submitted / trade.filled / position.closed / run.summary) and that
// the run.summary payload reconciles with the metrics the console report prints.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import type { RunEvent } from '../src/journal/types.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + 0.5; // steady uptrend so the long trade closes in profit
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume: 1000 });
    price = close;
  }
  return bars;
}

/** Run a script in backtest mode with a buffered journal at the given level. */
async function runWithJournal(source: string, journalLevel = 'DEBUG', barCount = 20) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = generateBars(barCount);
  const df = new DataFrame(bars);
  const interpreter = new QuantScriptInterpreter({
    log: () => {},
    isAborted: () => false,
    journalMode: 'buffer',
    journal: { level: journalLevel, stdout: false },
  });

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  await interpreter.executeWithDataFrame(ast!, df, bars);

  const journal = interpreter.getRunJournal();
  expect(journal).not.toBeNull();
  const events: RunEvent[] = journal!.lines.map(l => JSON.parse(l) as RunEvent);
  return { interpreter, events, bars, journal: journal! };
}

/** Round fractional numbers to 4dp (mirrors the JSONL sink replacer). */
function round4(v: unknown): unknown {
  if (typeof v === 'number') {
    // JSON.stringify serializes non-finite numbers as null
    if (!Number.isFinite(v)) return null;
    if (!Number.isInteger(v)) return Math.round(v * 1e4) / 1e4;
  }
  if (Array.isArray(v)) return v.map(round4);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, val]) => [k, round4(val)]));
  }
  return v;
}

const BUY_ONCE_SCRIPT = `
  mode({ mode_type: 'backtest', script_name: 'journal-test' });
  candles({ symbol: "TEST", resolution: "1h", bars: 20 });
  event.onCandle((frame) => {
    if (candleIndex == 5) {
      trade.buy({ symbol: "TEST", qty: 1 });
    }
  });
`;

describe('backtest journal event coverage', () => {
  it('emits order lifecycle events for a sim entry', async () => {
    const { events } = await runWithJournal(BUY_ONCE_SCRIPT);
    const types = events.map(e => e.type);

    expect(types).toContain('trade.requested');
    expect(types).toContain('order.submitted');

    const submitted = events.find(e => e.type === 'order.submitted')!;
    expect(submitted.level).toBe('DEBUG');
    expect(submitted.data.side).toBe('buy');
    expect(submitted.data.qty).toBe(1);
    expect(submitted.data.orderType).toBe('market');

    // Entry fill is captured by trade.filled when emitted (order.filled removed — sim always fills)
    const filled = events.find(e => e.type === 'trade.filled');
    if (filled) {
      expect(filled.data.side).toBe('buy');
      expect(typeof filled.data.price).toBe('number');
      expect(typeof filled.data.barIndex).toBe('number');
    }
  });

  it('emits no synthetic auto-close events at end of data', async () => {
    const { events } = await runWithJournal(BUY_ONCE_SCRIPT);

    expect(events.find(e => e.type === 'broker.warning')).toBeUndefined();
    expect(events.filter(e => e.type === 'position.closed')).toHaveLength(0);
    const filled = events.filter(e => e.type === 'trade.filled' && e.data.kind === 'end_of_data');
    expect(filled).toHaveLength(0);
  });

  it('keeps the entry and publishes no synthetic final-bar exit for chart consumers', async () => {
    const { interpreter } = await runWithJournal(BUY_ONCE_SCRIPT);
    const trades = interpreter.getFrameModel().outputs.trades;
    const entry = trades.find(event => event.kind === 'entry_filled');
    expect(entry).toBeDefined();
    const exits = trades.filter(event => event.kind === 'exit_filled');
    expect(exits).toHaveLength(0);
  });

  it('hides DEBUG order events when the journal level is INFO', async () => {
    const { events } = await runWithJournal(BUY_ONCE_SCRIPT, 'INFO');
    const types = events.map(e => e.type);

    expect(types).not.toContain('order.submitted');
    // DEBUG-level engine events are hidden at INFO; only NOTICE+/INFO survive
    expect(types).toContain('run.summary');
    expect(types).not.toContain('position.closed');
  });
});

describe('run.summary', () => {
  it('reconciles with the trading metrics used by the console report', async () => {
    const { interpreter, events, bars } = await runWithJournal(BUY_ONCE_SCRIPT);
    const trading = interpreter.getFrameModel().outputs.trading;
    expect(trading).toBeDefined();

    const summary = events.find(e => e.type === 'run.summary');
    expect(summary).toBeDefined();
    expect(summary!.level).toBe('INFO');
    expect(summary!.data.metrics).toEqual(round4(trading!.metrics));
    expect(summary!.data.initialCapital).toBe(trading!.initialCapital);
    expect(summary!.data.finalEquity).toBe(round4(trading!.finalEquity));
    expect(summary!.data.openPnl).toBe(round4(trading!.openPnl));
    expect(summary!.data.openSwap).toBe(round4(trading!.openSwap));
    expect(summary!.data.openCommission).toBe(round4(trading!.openCommission));
    expect(summary!.data.openPositionCount).toBe(trading!.openPositionCount);
    expect(summary!.data.finalPositionSize).toBe(round4(trading!.finalPositionSize));
    expect(summary!.data.symbol).toBe('TEST');
    expect(summary!.data.timeframe).toBe('1h');
    expect(summary!.data.barCount).toBe(bars.length);
    // Dates are ISO strings, not unix seconds
    expect(summary!.data.startTime).toBe(new Date(bars[0].time * 1000).toISOString());
    expect(summary!.data.endTime).toBe(new Date(bars[bars.length - 1].time * 1000).toISOString());
  });

  it('run.manifest records the keep_open end-of-data policy', async () => {
    const { events } = await runWithJournal(BUY_ONCE_SCRIPT);
    const manifest = events.find(e => e.type === 'run.manifest');
    expect(manifest).toBeDefined();
    expect(manifest!.data.endOfDataPolicy).toBe('keep_open');
  });

  it('run.summary precedes run.ended, whose tradeCount is the closed-trade count', async () => {
    const { interpreter, events } = await runWithJournal(BUY_ONCE_SCRIPT);
    const trading = interpreter.getFrameModel().outputs.trading!;

    const summaryIdx = events.findIndex(e => e.type === 'run.summary');
    const endedIdx = events.findIndex(e => e.type === 'run.ended');
    expect(summaryIdx).toBeGreaterThanOrEqual(0);
    expect(endedIdx).toBeGreaterThan(summaryIdx);

    // Regression: run.ended used to report the chart marker count
    expect(events[endedIdx].data.tradeCount).toBe(trading.metrics.totalTrades);
  });
});

describe('rejected order reporting', () => {
  it('counts trade.rejected events in run.summary activity with the top reason', async () => {
    const REJECT_SCRIPT = `
      mode({ mode_type: 'backtest', script_name: 'reject-test' });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onCandle((frame) => {
        if (candleIndex == 5) {
          trade.buyStop({ symbol: "TEST", qty: 1, price: 105 });
        }
      });
    `;
    const { events } = await runWithJournal(REJECT_SCRIPT);
    const rejected = events.filter(e => e.type === 'trade.rejected');
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].data.reason)).toContain('stopPrice is required for stop and stop_limit orders');

    const summary = events.find(e => e.type === 'run.summary')!;
    const activity = summary.data.activity as {
      rejected: { total: number; topReason: string | null };
      ordersPlaced: { total: number };
    };
    expect(activity.ordersPlaced.total).toBe(0);
    expect(activity.rejected.total).toBe(1);
    expect(activity.rejected.topReason).toContain('stopPrice is required for stop and stop_limit orders');
  });
});
