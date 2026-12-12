import { describe, it, expect } from 'vitest';
import { computeTradeMetrics } from '../src/trade-metrics.ts';
import type { BrokerTrade } from '../src/broker-trade.ts';

let seq = 0;
function fill(overrides: Partial<BrokerTrade> = {}): BrokerTrade {
  return {
    id: `f${seq++}`,
    symbol: 'XAUUSD',
    side: 'buy',
    price: 2000,
    qty: 1,
    commission: 0,
    timestamp: 1_700_000_000 + seq * 60,
    ...overrides,
  };
}

describe('computeTradeMetrics trade counting', () => {
  it('counts closed (OUT) trades, not entries — open positions never inflate the headline', () => {
    // GoldShip regression: 5 entries, 1 winning exit, 4 positions still open.
    // totalTrades must agree with the win/loss population (1), not the entries (5).
    const fills = [
      fill({ entryType: 'IN', positionId: 'p1' }),
      fill({ entryType: 'IN', positionId: 'p2' }),
      fill({ entryType: 'IN', positionId: 'p3' }),
      fill({ entryType: 'IN', positionId: 'p4' }),
      fill({ entryType: 'IN', positionId: 'p5' }),
      fill({ entryType: 'OUT', positionId: 'p1', pnl: 10 }),
    ];

    const m = computeTradeMetrics(fills);
    expect(m.totalTrades).toBe(1);
    expect(m.winningTrades).toBe(1);
    expect(m.losingTrades).toBe(0);
    expect(m.breakevenTrades).toBe(0);
    expect(m.totalTrades).toBe(m.winningTrades + m.losingTrades + m.breakevenTrades);
    expect(m.winRate).toBe(1);
    expect(m.openPositions).toBe(4);
  });

  it('openPositions nets partial closes and grid adds per positionId', () => {
    const fills = [
      // p1: fully closed across two partial exits
      fill({ entryType: 'IN', positionId: 'p1', qty: 2 }),
      fill({ entryType: 'OUT', positionId: 'p1', qty: 1, pnl: 5 }),
      fill({ entryType: 'OUT', positionId: 'p1', qty: 1, pnl: -2 }),
      // p2: partially closed — still open
      fill({ entryType: 'IN', positionId: 'p2', qty: 1 }),
      fill({ entryType: 'OUT', positionId: 'p2', qty: 0.5, pnl: 1 }),
      // p3: grid adds, never closed
      fill({ entryType: 'IN', positionId: 'p3', qty: 0.1 }),
      fill({ entryType: 'IN', positionId: 'p3', qty: 0.2 }),
    ];

    const m = computeTradeMetrics(fills);
    expect(m.totalTrades).toBe(3);
    expect(m.openPositions).toBe(2);
  });

  it('float residue on a fully closed position does not count as open', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p1', qty: 0.1 }),
      fill({ entryType: 'IN', positionId: 'p1', qty: 0.2 }),
      fill({ entryType: 'OUT', positionId: 'p1', qty: 0.3, pnl: 0 }),
    ];
    expect(computeTradeMetrics(fills).openPositions).toBe(0);
  });

  it('excludes INOUT and untyped deals from both trade count and open positions', () => {
    const fills = [
      fill({ entryType: 'IN', positionId: 'p1' }),
      fill({ entryType: 'OUT', positionId: 'p1', pnl: 1 }),
      fill({ entryType: 'INOUT', positionId: 'p2' }),
      fill({ entryType: undefined, positionId: 'p3' }),
    ];
    const m = computeTradeMetrics(fills);
    expect(m.totalTrades).toBe(1);
    expect(m.openPositions).toBe(0);
  });

  it('reports zero trades and zero open positions on an empty fill list', () => {
    const m = computeTradeMetrics([]);
    expect(m.totalTrades).toBe(0);
    expect(m.openPositions).toBe(0);
    expect(m.winRate).toBe(0);
  });
});