import { describe, it, expect } from 'vitest';
import { computeDailyDealCounts } from '../src/daily-deals.ts';
import { computeTradeMetrics } from '../src/trade-metrics.ts';
import type { BrokerTrade } from '../src/broker-trade.ts';

const DAY = 86400;
// 2025-01-01T00:00:00Z — an exact UTC midnight, so day arithmetic is unambiguous.
const D0 = 1735689600;

function fill(overrides: Partial<BrokerTrade> = {}): BrokerTrade {
  return {
    id: '1',
    symbol: 'XAUUSD',
    side: 'buy',
    price: 2000,
    qty: 0.1,
    commission: 0,
    timestamp: D0,
    entryType: 'IN',
    ...overrides,
  };
}

describe('computeDailyDealCounts', () => {
  it('returns an empty series when no fill carries an IN or OUT entry type', () => {
    expect(computeDailyDealCounts([])).toEqual([]);
    expect(computeDailyDealCounts([fill({ entryType: 'INOUT' })])).toEqual([]);
    expect(computeDailyDealCounts([fill({ entryType: undefined })])).toEqual([]);
  });

  it('buckets a deal by the UTC day containing its timestamp', () => {
    const counts = computeDailyDealCounts([
      fill({ timestamp: D0 }),
      fill({ timestamp: D0 + DAY - 1 }),
      fill({ timestamp: D0 + DAY }),
    ]);

    expect(counts).toEqual([
      { time: D0, in: 2, out: 0 },
      { time: D0 + DAY, in: 1, out: 0 },
    ]);
  });

  it('counts IN and OUT separately within the same day', () => {
    const counts = computeDailyDealCounts([
      fill({ timestamp: D0, entryType: 'IN' }),
      fill({ timestamp: D0 + 3600, entryType: 'OUT', pnl: 12 }),
      fill({ timestamp: D0 + 7200, entryType: 'OUT', pnl: -5 }),
    ]);

    expect(counts).toEqual([{ time: D0, in: 1, out: 2 }]);
  });

  it('zero-fills days with no deals across the gap', () => {
    const counts = computeDailyDealCounts([
      fill({ timestamp: D0 }),
      fill({ timestamp: D0 + 3 * DAY }),
    ]);

    expect(counts.map(c => c.time)).toEqual([D0, D0 + DAY, D0 + 2 * DAY, D0 + 3 * DAY]);
    expect(counts[1]).toEqual({ time: D0 + DAY, in: 0, out: 0 });
    expect(counts[2]).toEqual({ time: D0 + 2 * DAY, in: 0, out: 0 });
  });

  it('pads leading and trailing quiet days from the supplied period range', () => {
    const counts = computeDailyDealCounts(
      [fill({ timestamp: D0 + 2 * DAY })],
      D0,
      D0 + 5 * DAY + 3600,
    );

    expect(counts.map(c => c.time)).toEqual([
      D0, D0 + DAY, D0 + 2 * DAY, D0 + 3 * DAY, D0 + 4 * DAY, D0 + 5 * DAY,
    ]);
    expect(counts[0]).toEqual({ time: D0, in: 0, out: 0 });
  });

  it('never drops a deal day that falls outside the supplied period range', () => {
    // Deals recorded just after the last candle (e.g. a session close stamped
    // ahead of the candle series end) must still be attributed, or the bars
    // would understate the trade count the report headlines.
    const counts = computeDailyDealCounts(
      [fill({ timestamp: D0 }), fill({ timestamp: D0 + 4 * DAY })],
      D0 + DAY,
      D0 + 2 * DAY,
    );

    expect(counts.map(c => c.time)).toEqual([D0, D0 + DAY, D0 + 2 * DAY, D0 + 3 * DAY, D0 + 4 * DAY]);
    expect(counts[4].in).toBe(1);
  });

  it('agrees with computeTradeMetrics on the total number of closing deals', () => {
    const fills = [
      fill({ timestamp: D0, entryType: 'IN' }),
      fill({ timestamp: D0 + 600, entryType: 'IN' }),
      fill({ timestamp: D0 + 1200, entryType: 'OUT', pnl: 3 }),
      fill({ timestamp: D0 + DAY, entryType: 'IN' }),
      fill({ timestamp: D0 + DAY + 60, entryType: 'OUT', pnl: -1 }),
      // Neither metric counts these.
      fill({ timestamp: D0 + 2 * DAY, entryType: 'INOUT' }),
      fill({ timestamp: D0 + 2 * DAY, entryType: undefined }),
    ];

    const totalOut = computeDailyDealCounts(fills).reduce((sum, c) => sum + c.out, 0);
    expect(totalOut).toBe(computeTradeMetrics(fills).totalTrades);
  });

  it('sorts ascending even when fills arrive out of order', () => {
    const counts = computeDailyDealCounts([
      fill({ timestamp: D0 + 2 * DAY }),
      fill({ timestamp: D0 }),
      fill({ timestamp: D0 + DAY }),
    ]);

    expect(counts.map(c => c.time)).toEqual([D0, D0 + DAY, D0 + 2 * DAY]);
  });
});
