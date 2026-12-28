// Regressions for #166: MT5-style netting — a same-direction order on the same
// symbol adds volume to the single net position (VWAP entry) instead of being
// rejected at fill, with brackets re-armed at the merged qty (per-leg SL/TP
// replacement).

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/index.ts';

const T0 = 1735689600;

function flatBar(i: number, price: number) {
  return { time: T0 + 900 * i, open: price, high: price, low: price, close: price, volume: 100 };
}
function rangeBar(i: number, o: number, h: number, l: number, c: number) {
  return { time: T0 + 900 * i, open: o, high: h, low: l, close: c, volume: 100 };
}

function nettingBroker(opts: {
  capital?: number;
  leverage?: number;
  strategy?: string;
  overrides?: Record<string, unknown>;
} = {}) {
  const b = new SimBroker({
    symbol: 'BTCUSD',
    initialCapital: opts.capital ?? 10000,
    spread: 0,
    config: {
      slippage: 0,
      leverage: opts.leverage ?? 100,
      executionStrategy: opts.strategy ?? 'bar-match-netting',
      executionOverrides: opts.overrides ?? { fee_model: 'none' },
    },
  });
  b.setExecutionMode('backtest');
  return b;
}

describe('#166 same-direction netting order adds to the position at VWAP', () => {
  it('reporter repro: buy 1@100 then buy 1@110 -> one position qty 2 avg 105', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1); // fills @100
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 110), 2); // fills @110 -> merged

    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ side: 'buy', qty: 2, avgEntryPrice: 105 }]);
    expect(b.getOrderOutcomes().map(o => ({ status: o.status, filledQty: o.filledQty })))
      .toEqual([{ status: 'filled', filledQty: 1 }, { status: 'filled', filledQty: 1 }]);
    expect(b.trade.fills().map(f => ({ side: f.side, qty: f.qty, price: f.price })))
      .toEqual([{ side: 'buy', qty: 1, price: 100 }, { side: 'buy', qty: 1, price: 110 }]);

    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(0);
    expect(r.closedTrades).toHaveLength(0);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].qty).toBe(2);
    expect(r.openTrades[0].entryPrice).toBe(105);
  });

  it('sell side merges symmetrically (sell 1@100 + sell 1@90 -> qty 2 avg 95)', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.sell({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.sell({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 90), 2);

    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ side: 'sell', qty: 2, avgEntryPrice: 95 }]);
    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(0);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].qty).toBe(2);
    expect(r.openTrades[0].entryPrice).toBe(95);
  });

  it('unequal quantities weight the average (buy 1@100 + buy 3@110 -> qty 4 avg 107.5)', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 3 });
    b.beginBar(flatBar(2, 110), 2);

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 4, avgEntryPrice: 107.5 }]);
  });

  it('keeps the original ticket/entry identity and timestamp across the merge', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    const before = b.trade.positions()[0];
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 110), 2);
    const after = b.trade.positions()[0];
    expect(after.id).toBe(before.id);
    expect(after.openedAt).toBe(before.openedAt);
    expect(after.qty).toBe(2);
  });
});

describe('#166 per-deal commission on adds', () => {
  it('per-lot 10: merged 2 units pay 40 total (20 entry + 20 exit)', () => {
    const b = nettingBroker({ overrides: { fee_model: 'per-lot', per_lot_fee: 10 } });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2);
    b.trade.sell({ symbol: 'BTCUSD', qty: 2 });
    b.beginBar(flatBar(3, 100), 3);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0].qty).toBe(2);
    expect(r.closedTrades[0].commission).toBeCloseTo(40, 10);
    expect(r.metrics.totalCommission).toBeCloseTo(40, 10);
    expect(r.finalEquity).toBeCloseTo(9960, 10);
  });

  it('partial close of a merged position prorates the accumulated entry commission', () => {
    const b = nettingBroker({ overrides: { fee_model: 'per-lot', per_lot_fee: 10 } });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2);
    b.trade.closePosition({ positionId: b.trade.positions()[0].id, qty: 1 });
    b.beginBar(flatBar(3, 100), 3);
    const r = b.finalize();
    expect(r.closedTrades.map(t => t.qty)).toEqual([1]);
    expect(r.closedTrades.map(t => Number(t.commission.toFixed(6)))).toEqual([20]);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].commission).toBeCloseTo(10, 10);
    expect(r.openCommission).toBeCloseTo(10, 10);
    expect(r.metrics.totalCommission).toBeCloseTo(20, 10);
  });

  it('a resting-limit add-on pays the maker fee on the add-on qty only', () => {
    const b = nettingBroker({ overrides: { fee_model: 'maker-taker', maker_fee: 0.001, taker_fee: 0.004 } });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 }); // market: taker at 100
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buyLimit({ symbol: 'BTCUSD', qty: 1, price: 99 }); // rests through bar 1
    b.beginBar(flatBar(2, 99), 2); // add fills @99 as maker
    const r = b.finalize(); // position stays open
    // entry 0.4 (taker) + 0.099 (maker) — no exit leg charged while open
    expect(r.closedTrades).toHaveLength(0);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].qty).toBe(2);
    expect(r.openTrades[0].entryPrice).toBe(99.5);
    expect(r.openCommission).toBeCloseTo(0.499, 6);
    expect(r.metrics.totalCommission).toBe(0);
  });
});

describe('#166 brackets re-arm at the merged qty (per-leg replacement)', () => {
  it('existing brackets grow to the merged qty so the SL closes the whole position', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 90, takeProfit: 120 });
    b.beginBar(flatBar(1, 100), 1); // entry fills, brackets armed qty 1
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 }); // add without brackets
    b.beginBar(flatBar(2, 100), 2); // merged qty 2

    const p = b.trade.positions()[0];
    expect(p.qty).toBe(2);
    expect(p.stopLoss).toBe(90);
    expect(p.takeProfit).toBe(120);

    b.beginBar(rangeBar(3, 100, 100, 89, 89), 3); // SL 90 touched -> closes full qty 2
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0].qty).toBe(2);
    expect(r.closedTrades[0].exitPrice).toBe(90);
  });

  it('add-on SL replaces the stop and keeps the existing take-profit', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 90, takeProfit: 120 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 95 });
    b.beginBar(flatBar(2, 100), 2);
    const p = b.trade.positions()[0];
    expect(p.qty).toBe(2);
    expect(p.stopLoss).toBe(95);
    expect(p.takeProfit).toBe(120);
  });

  it('add-on take-profit replaces the target and keeps the existing stop-loss', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 90, takeProfit: 120 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, takeProfit: 110 });
    b.beginBar(flatBar(2, 100), 2);
    const p = b.trade.positions()[0];
    expect(p.qty).toBe(2);
    expect(p.stopLoss).toBe(90);
    expect(p.takeProfit).toBe(110);
  });

  it('add-on brackets onto an unbracketed position arm at the merged qty', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 95 });
    b.beginBar(flatBar(2, 100), 2);
    expect(b.trade.positions().map(p => ({ qty: p.qty, stopLoss: p.stopLoss })))
      .toEqual([{ qty: 2, stopLoss: 95 }]);

    b.beginBar(rangeBar(3, 100, 100, 94, 94), 3); // closes both units at 95
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0].qty).toBe(2);
    expect(r.closedTrades[0].exitPrice).toBe(95);
  });

  it('a preserved SL stays armed through a merge at a better price and closes the merged qty', () => {
    // A preserved SL crossing the new VWAP is not reachable in the bar-touch /
    // bar-close models: exits are processed before orders on the same bar, and
    // any add price at or above the stop keeps the weighted average above it.
    // The refPrice-null re-arm mirrors modifyPosition and remains defensive.
    const b = nettingBroker();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    b.setRunLogger({ emit: (type, _lvl, _src, data) => { events.push({ type, data }); } } as never);
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 90 });
    b.beginBar(flatBar(1, 100), 1); // entry @100, SL 90
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 98), 2); // add @98 -> VWAP 99, SL preserved at 90

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice, stopLoss: p.stopLoss })))
      .toEqual([{ qty: 2, avgEntryPrice: 99, stopLoss: 90 }]);
    expect(events.filter(e => e.type === 'broker.warning')).toEqual([]);

    b.beginBar(flatBar(3, 89), 3); // SL 90 triggers; fill = min(open 89, 90) = 89
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0].qty).toBe(2);
    expect(r.closedTrades[0].exitPrice).toBe(89);
  });
});

describe('#166 add-on levels are validated against the merged VWAP', () => {
  it('rejects an add-on SL that gap fills above the merged average entry', () => {
    const b = nettingBroker();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    b.setRunLogger({ emit: (type, _lvl, _src, data) => { events.push({ type, data }); } } as never);
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 }); // fills @100
    b.beginBar(flatBar(1, 100), 1);
    b.beginBar(flatBar(2, 90), 2);
    // SL 89 is valid against the limit price 90 at placement.
    const res = b.trade.buyLimit({ symbol: 'BTCUSD', qty: 10, price: 90, stopLoss: 89 });
    expect(res.success).toBe(true);
    // Gap down: fills at min(open 87, limit 90) = 87 -> VWAP 88.18, SL 89 above it.
    b.beginBar(rangeBar(3, 87, 90, 87, 88), 3);

    expect(b.trade.positions().map(p => ({ qty: p.qty, stopLoss: p.stopLoss })))
      .toEqual([{ qty: 11, stopLoss: null }]);
    expect(b.trade.positions()[0].avgEntryPrice).toBeCloseTo(970 / 11, 10);
    const warnings = events.filter(e => e.type === 'broker.warning');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].data).toMatchObject({ leg: 'SL', level: 89, orderId: res.orderId });
    expect(warnings[0].data.message).toContain('rejected on netting add');
    expect(warnings[0].data.message).toContain('stopLoss must be below the merged average entry price');

    // The rejected SL was not armed: the position survives a bar below 89.
    b.beginBar(flatBar(4, 88), 4);
    expect(b.trade.positions().map(p => ({ qty: p.qty }))).toEqual([{ qty: 11 }]);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(0);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0].qty).toBe(11);
  });

  it('rejects an add-on TP that falls below the merged average entry', () => {
    const b = nettingBroker();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    b.setRunLogger({ emit: (type, _lvl, _src, data) => { events.push({ type, data }); } } as never);
    b.beginBar(flatBar(0, 200), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 }); // fills @200
    b.beginBar(flatBar(1, 200), 1);
    b.beginBar(flatBar(2, 90), 2);
    // TP 95 is valid against the limit price 90 at placement.
    const res = b.trade.buyLimit({ symbol: 'BTCUSD', qty: 10, price: 90, takeProfit: 95 });
    expect(res.success).toBe(true);
    b.beginBar(flatBar(3, 90), 3); // fills @90 -> VWAP 100, TP 95 below it

    expect(b.trade.positions().map(p => ({ qty: p.qty, takeProfit: p.takeProfit })))
      .toEqual([{ qty: 11, takeProfit: null }]);
    const warnings = events.filter(e => e.type === 'broker.warning');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].data).toMatchObject({ leg: 'TP', level: 95, orderId: res.orderId });
    expect(warnings[0].data.message).toContain('takeProfit must be above the merged average entry price');

    // The rejected TP was not armed: a bar through 95 must not close the position.
    b.beginBar(flatBar(4, 95), 4);
    expect(b.trade.positions().map(p => ({ qty: p.qty }))).toEqual([{ qty: 11 }]);
  });

  it('keeps the existing brackets when an add-on level is rejected', () => {
    const b = nettingBroker();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    b.setRunLogger({ emit: (type, _lvl, _src, data) => { events.push({ type, data }); } } as never);
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 80, takeProfit: 120 });
    b.beginBar(flatBar(1, 100), 1);
    b.beginBar(flatBar(2, 90), 2);
    b.trade.buyLimit({ symbol: 'BTCUSD', qty: 10, price: 90, stopLoss: 89 });
    b.beginBar(rangeBar(3, 87, 90, 87, 88), 3); // add @87 -> VWAP 88.18, SL 89 rejected

    expect(b.trade.positions().map(p => ({ qty: p.qty, stopLoss: p.stopLoss, takeProfit: p.takeProfit })))
      .toEqual([{ qty: 11, stopLoss: 80, takeProfit: 120 }]);
    expect(events.filter(e => e.type === 'broker.warning')).toHaveLength(1);

    b.beginBar(rangeBar(4, 88, 88, 79, 79), 4); // preserved SL 80 closes the full qty 11
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0].qty).toBe(11);
    expect(r.closedTrades[0].exitPrice).toBe(80);
  });
});

describe('#166 trailing-stop fields survive a netting add re-arm', () => {
  it('carries trailPoints and trailingStopPrice onto the re-armed SL', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1, stopLoss: 90 });
    b.beginBar(flatBar(1, 100), 1);
    const slExit = b.engine_.getPendingExits().find(e => e.id.startsWith('bracket-sl:'));
    expect(slExit).toBeDefined();
    // Above high - trailAmount (100 - 100 * 0.01 = 99) so the scheduler keeps it.
    slExit!.trailPoints = 100;
    slExit!.trailingStopPrice = 99.5;

    b.beginBar(flatBar(2, 100), 2);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 }); // add without brackets
    b.beginBar(flatBar(3, 100), 3); // merged qty 2

    const exits = b.engine_.getPendingExits().filter(e => e.id.startsWith('bracket-sl:'));
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({ stopPrice: 90, qty: 2, trailPoints: 100, trailingStopPrice: 99.5 });

    // The trailing stop is still live: a bar through 99.5 closes the merged qty.
    b.beginBar(flatBar(4, 99), 4);
    expect(b.trade.positions()).toEqual([]);
    const r = b.finalize();
    expect(r.closedTrades).toHaveLength(1);
    expect(r.closedTrades[0].qty).toBe(2);
    expect(r.closedTrades[0].exitPrice).toBe(99.5);
  });
});

describe('#166 affordability, reversal and model controls', () => {
  it('an unaffordable add-on is rejected atomically and leaves the position untouched', () => {
    const b = nettingBroker({ capital: 1000, leverage: 10 });
    b.beginBar(flatBar(0, 1000), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 8 });
    b.beginBar(flatBar(1, 1000), 1); // margin 800 <= equity 1000
    b.trade.buy({ symbol: 'BTCUSD', qty: 4 });
    b.beginBar(flatBar(2, 1000), 2); // +400 margin: 1200 > 1000 -> rejected

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 8, avgEntryPrice: 1000 }]);
    const outcomes = b.getOrderOutcomes();
    expect({ status: outcomes[1].status, filledQty: outcomes[1].filledQty })
      .toEqual({ status: 'rejected_by_broker', filledQty: 0 });
    expect(b.trade.fills()).toHaveLength(1);
    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(1);
    expect(r.activity.rejected.topReason).toBe('insufficient margin');
  });

  it('cash-only spot: third same-direction buy is rejected for insufficient cash', () => {
    const b = nettingBroker({ capital: 200, strategy: 'crypto-spot' });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1); // cash 100, position 1
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2); // cash 0, merged qty 2
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(3, 100), 3); // needs 100 with cash 0 -> rejected

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 2, avgEntryPrice: 100 }]);
    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(1);
    expect(r.activity.rejected.topReason).toBe('insufficient cash');
  });

  it('a reversal after a merge closes the combined qty and opens the residual short', () => {
    const b = nettingBroker({ overrides: { fee_model: 'per-lot', per_lot_fee: 10 } });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2);
    b.trade.sell({ symbol: 'BTCUSD', qty: 3 });
    b.beginBar(flatBar(3, 100), 3);

    expect(b.trade.positions().map(p => ({ side: p.side, qty: p.qty }))).toEqual([{ side: 'sell', qty: 1 }]);
    const r = b.finalize();
    expect(r.activity.rejected.total).toBe(0);
    expect(r.closedTrades.map(t => t.qty)).toEqual([2]);
    expect(r.closedTrades.map(t => Number(t.commission.toFixed(6)))).toEqual([40]);
    expect(r.openTrades).toHaveLength(1);
    expect(r.openTrades[0]).toMatchObject({ direction: 'sell', qty: 1 });
    expect(r.openCommission).toBeCloseTo(10, 10);
    expect(r.metrics.totalCommission).toBeCloseTo(40, 10);
  });

  it('hedging control: the same two buys open two separate positions', () => {
    const b = nettingBroker({ strategy: 'bar-match-hedging' });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2);

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 1, avgEntryPrice: 100 }, { qty: 1, avgEntryPrice: 100 }]);
    expect(b.finalize().activity.rejected.total).toBe(0);
  });

  it('merges under the bar-close fill model override', () => {
    const b = nettingBroker({ overrides: { fee_model: 'none', fill_model: 'bar-close' } });
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1); // bar-close fills at the next open (100)
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 110), 2); // fills at 110

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 2, avgEntryPrice: 105 }]);
  });
});

describe('#166 fills journal and counters', () => {
  it('two orders submitted on the same bar fill and merge with distinct fill records', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 2, avgEntryPrice: 100 }]);
    const fills = b.trade.fills();
    expect(fills).toHaveLength(2);
    expect(new Set(fills.map(f => f.id)).size).toBe(2);
    expect(fills.map(f => f.qty)).toEqual([1, 1]);
  });

  it('counts each add-on deal as a fill and adds its volume', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 100), 2);
    expect(b.trade.fills()).toHaveLength(2);

    const r = b.finalize(); // end-of-data auto-close is not counted in activity fills
    expect(r.activity.ordersPlaced.total).toBe(2);
    expect(r.activity.rejected.total).toBe(0);
    expect(r.activity.fills.total).toBe(2);
    expect(r.activity.volume.units).toBe(2);
  });

  it('legacy imported book with two same-direction trades merges into the oldest seqId', () => {
    const b = nettingBroker();
    b.beginBar(flatBar(0, 100), 0);
    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(1, 100), 1);

    // Fabricate the pre-#166 state: a second same-direction ticket on the book.
    const snapshot = JSON.parse(JSON.stringify(b.engine_.exportState()));
    const twin = {
      ...snapshot.openTrades[0],
      ticket: snapshot.nextSeqId,
      seqId: snapshot.nextSeqId,
      entryId: 'legacy-2',
    };
    snapshot.openTrades.push(twin);
    snapshot.nextSeqId += 1;
    b.engine_.importState(snapshot);

    b.trade.buy({ symbol: 'BTCUSD', qty: 1 });
    b.beginBar(flatBar(2, 110), 2);

    expect(b.trade.positions().map(p => ({ qty: p.qty, avgEntryPrice: p.avgEntryPrice })))
      .toEqual([{ qty: 2, avgEntryPrice: 105 }, { qty: 1, avgEntryPrice: 100 }]);
    expect(b.finalize().activity.rejected.total).toBe(0);
  });
});
