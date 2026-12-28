import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

// 2025-01-01 10:00 UTC = Wednesday; each bar is one calendar day apart.
const T0 = Date.UTC(2025, 0, 1, 10) / 1000;
const bar = (i: number, price: number) => ({
  time: T0 + i * 86400, open: price, high: price, low: price, close: price, volume: 100,
});

function makeBroker(overrides: Record<string, unknown> = {}): SimBroker {
  const b = new SimBroker({
    symbol: 'XAUUSD', spread: 0, initialCapital: 100_000,
    config: {
      leverage: 100, slippage: 0,
      executionStrategy: 'bar-match-hedging',
      executionOverrides: { fee_model: 'none' },
    },
    ...overrides,
  });
  b.setExecutionMode('backtest');
  return b;
}

function captureEvents(b: SimBroker) {
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  b.setRunLogger({ config: {}, emit: (type, _lvl, _src, data) => { events.push({ type, data }); } } as never);
  return events;
}

describe('end-of-data keeps positions open', () => {
  it('reports floating P&L and open positions separately with no synthetic exit events', () => {
    const b = makeBroker();
    const events = captureEvents(b);
    b.beginBar(bar(0, 100), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 10 });
    b.beginBar(bar(1, 100), 1); // entry fills @100
    b.beginBar(bar(2, 110), 2); // mark @110

    const r = b.finalize();

    expect(r.closedTrades).toHaveLength(0);
    expect(r.metrics.totalTrades).toBe(0);
    expect(r.metrics.netProfit).toBeCloseTo(0, 10);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0]).toMatchObject({ direction: 'buy', qty: 10, entryPrice: 100, markPrice: 110 });
    expect(r.openTrades[0].openPnl).toBeCloseTo(100, 10);
    expect(r.openPnl).toBeCloseTo(100, 10);
    expect(r.openSwap).toBe(0);
    expect(r.openCommission).toBe(0);
    expect(r.openPositionCount).toBe(1);
    expect(r.finalPositionSize).toBe(10);
    expect(r.endOfDataAutoCloseCount).toBe(0);
    expect(r.finalEquity).toBeCloseTo(100_100, 10);
    expect(r.equityCurve.at(-1)!.openProfit).toBeCloseTo(r.openPnl, 10);

    expect(events.filter(e => e.type === 'trade.filled' && e.data.kind === 'end_of_data')).toHaveLength(0);
    expect(events.filter(e => e.type === 'position.closed' && e.data.reason === 'end_of_data_auto_close')).toHaveLength(0);
    expect(events.filter(e => e.type === 'broker.warning')).toHaveLength(0);
  });

  it('reconciles final equity with net profit, open P&L, open swap and open entry fees after a partial close', () => {
    const b = makeBroker({
      swapLong: -10,
      swapMode: 'points',
      config: {
        leverage: 100, slippage: 0,
        executionStrategy: 'bar-match-hedging',
        executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 },
      },
    });
    b.beginBar(bar(0, 100), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 10 }); // 0.1 lot → $1 entry fee
    b.beginBar(bar(1, 100), 1); // entry fills @100; swap accrues on day rollovers
    b.beginBar(bar(2, 104), 2);
    const positionId = b.trade.positions()[0].id;
    b.trade.closePosition({ positionId, qty: 4 });
    b.beginBar(bar(3, 108), 3); // close 4 @108 (0.04 lot → $0.40 exit fee)

    const r = b.finalize();

    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0]).toMatchObject({ qty: 4, exitPrice: 108 });
    expect(r.metrics.netProfit).toBeCloseTo(30.4, 8); // 4*8 − entry fee share 0.4 − exit fee 0.4 − realized swap 0.8

    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0]).toMatchObject({ qty: 6, entryPrice: 100, markPrice: 108 });
    expect(r.openTrades[0].openPnl).toBeCloseTo(48, 8);
    expect(r.openTrades[0].swap).toBeCloseTo(-1.2, 8);
    expect(r.openTrades[0].commission).toBeCloseTo(0.6, 8);
    expect(r.openPnl).toBeCloseTo(48, 8);
    expect(r.openSwap).toBeCloseTo(-1.2, 8);
    expect(r.openCommission).toBeCloseTo(0.6, 8);
    expect(r.openPositionCount).toBe(1);
    expect(r.finalPositionSize).toBe(6);
    expect(r.finalEquity).toBeCloseTo(100_076.6, 8);

    const identity = r.initialCapital + r.metrics.netProfit + r.openPnl + r.openSwap - r.openCommission;
    expect(r.finalEquity).toBeCloseTo(identity, 8);
    expect(r.equityCurve.at(-1)!.openProfit).toBeCloseTo(r.openPnl, 8);
  });

  it('leaves a flat-at-end run unchanged', () => {
    const b = makeBroker();
    b.beginBar(bar(0, 100), 0);
    b.trade.buy({ symbol: 'XAUUSD', qty: 10 });
    b.beginBar(bar(1, 100), 1);
    const positionId = b.trade.positions()[0].id;
    b.trade.closePosition({ positionId, qty: 10 });
    b.beginBar(bar(2, 105), 2);

    const r = b.finalize();

    expect(r.closedTrades).toHaveLength(1);
    expect(r.openTrades).toHaveLength(0);
    expect(r.openPnl).toBe(0);
    expect(r.openSwap).toBe(0);
    expect(r.openCommission).toBe(0);
    expect(r.openPositionCount).toBe(0);
    expect(r.finalPositionSize).toBe(0);
    expect(r.endOfDataAutoCloseCount).toBe(0);
    expect(r.metrics.netProfit).toBeCloseTo(50, 10);
    expect(r.finalEquity).toBeCloseTo(100_050, 10);
  });
});
