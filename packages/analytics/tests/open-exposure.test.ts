import { describe, it, expect } from 'vitest';
import { computeOpenExposure, computePerformanceReport } from '../src/index.ts';
import type { BrokerTrade } from '../src/broker-trade.ts';

let seq = 0;
function fill(overrides: Partial<BrokerTrade> = {}): BrokerTrade {
  return {
    id: `f${seq++}`,
    symbol: 'XAUUSD',
    side: 'buy',
    price: 100,
    qty: 1,
    commission: 0,
    timestamp: 1_700_000_000 + seq * 60,
    ...overrides,
  };
}

describe('computeOpenExposure', () => {
  it('marks a partially closed long at the last close', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p1', qty: 2, price: 100 }),
      fill({ entryType: 'OUT', positionId: 'p1', side: 'sell', qty: 0.5, price: 105 }),
    ];
    expect(computeOpenExposure(fills, 110)).toEqual({ openPnl: 15, openPositionCount: 1, openQty: 1.5 });
  });

  it('marks a short position with inverted sign', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p2', side: 'sell', qty: 2, price: 200 }),
    ];
    expect(computeOpenExposure(fills, 190)).toEqual({ openPnl: 20, openPositionCount: 1, openQty: -2 });
  });

  it('uses the quantity-weighted average of IN fills across grid adds', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p3', qty: 1, price: 100 }),
      fill({ entryType: 'IN', positionId: 'p3', qty: 1, price: 120 }),
    ];
    expect(computeOpenExposure(fills, 115)).toEqual({ openPnl: 10, openPositionCount: 1, openQty: 2 });
  });

  it('reports flat positions as zero exposure', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p4', qty: 1, price: 100 }),
      fill({ entryType: 'OUT', positionId: 'p4', side: 'sell', qty: 1, price: 110 }),
    ];
    expect(computeOpenExposure(fills, 120)).toEqual({ openPnl: 0, openPositionCount: 0, openQty: 0 });
  });

  it('handles no candles and unpaired/OUT-only fills without NaN', () => {
    const fills = [
      fill({ entryType: 'OUT', positionId: 'p5', side: 'sell', qty: 1, price: 120 }),
      fill({ side: 'buy', qty: 1, price: 100 }),
    ];
    expect(computeOpenExposure(fills, null)).toEqual({ openPnl: 0, openPositionCount: 1, openQty: -1 });
    expect(computeOpenExposure([], 100)).toEqual({ openPnl: 0, openPositionCount: 0, openQty: 0 });
  });
});

describe('computePerformanceReport open metadata', () => {
  it('adds openPnl, openPositionCount and the keep_open policy marker', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p1', qty: 1, price: 100, timestamp: 1_700_000_000 }),
    ];
    const candles = [
      { time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { time: 1_700_000_060, open: 101, high: 112, low: 100, close: 110, volume: 10 },
    ];
    const report = computePerformanceReport({
      fills, candles, initialCapital: 1000, symbol: 'XAUUSD', timeframe: '1m',
    });
    expect(report.metadata.finalEquity).toBeCloseTo(1010, 10);
    expect(report.metadata.openPnl).toBeCloseTo(10, 10);
    expect(report.metadata.openPositionCount).toBe(1);
    expect(report.metadata.endOfDataPolicy).toBe('keep_open');
  });
});
