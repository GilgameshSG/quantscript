import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import type { Candle } from '@quantscript/data';
import { HedgingPosition } from '../src/strategies/position-strategies.ts';
import { BarTouchFill, BarCloseFill } from '../src/strategies/fill-strategies.ts';
import { PerLotFee, NoFee } from '../src/strategies/fee-strategies.ts';
import { NoMargin, SimpleMargin } from '../src/strategies/margin-strategies.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const T0 = 1704067200; // 2024-01-01T00:00:00Z

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return {
    time: T0,
    open: 2000,
    high: 2010,
    low: 1990,
    close: 2000,
    volume: null,
    ...overrides,
  };
}

function createBroker(overrides: Partial<Parameters<typeof SimBroker.prototype['trade']>[0]> = {}) {
  return new SimBroker({
    initialCapital: 20000,
    spread: 0.30,
    symbol: 'XAUUSD',
    position: new HedgingPosition(),
    fill: new BarTouchFill(),
    fee: new PerLotFee({ perLot: 3 }), // XAUUSD contractSize resolved from the symbol registry
    margin: new NoMargin(),
  });
}

// ── Basic Construction ───────────────────────────────────────────────────────────

describe('SimBroker construction', () => {
  it('creates with default options', () => {
    const broker = createBroker();
    expect(broker).toBeDefined();
    expect(broker.trade).toBeDefined();
    expect(broker.config.initialCapital).toBe(20000);
    expect(broker.config.spread).toBe(0.30);
  });

  it('exposes trade namespace with all methods', () => {
    const broker = createBroker();
    const trade = broker.trade;
    expect(typeof trade.buy).toBe('function');
    expect(typeof trade.sell).toBe('function');
    expect(typeof trade.buyLimit).toBe('function');
    expect(typeof trade.sellLimit).toBe('function');
    expect(typeof trade.buyStop).toBe('function');
    expect(typeof trade.sellStop).toBe('function');
    expect(typeof trade.cancelOrder).toBe('function');
    expect(typeof trade.closePosition).toBe('function');
    expect(typeof trade.modifyPosition).toBe('function');
    expect(typeof trade.positions).toBe('function');
    expect(typeof trade.orders).toBe('function');
    expect(typeof trade.fills).toBe('function');
    expect(typeof trade.bid).toBe('function');
    expect(typeof trade.ask).toBe('function');
    expect(typeof trade.last).toBe('function');
    expect(typeof trade.account).toBe('function');
    expect(typeof trade.symbolInfo).toBe('function');
    expect(typeof trade.formingCandle).toBe('function');
  });
});

// ── Order Placement ──────────────────────────────────────────────────────────────

describe('SimBroker order placement', () => {
  it('places a market buy order with size.lots', () => {
    const broker = createBroker();
    const result = broker.trade.buy({
      symbol: 'XAUUSD',
      size: { lots: 0.02 },
      comment: 'test-buy',
    });
    expect(result.success).toBe(true);
    expect(result.orderId).toBeDefined();

    // Order should be pending
    const orders = broker.trade.orders();
    expect(orders.length).toBe(1);
    expect(orders[0].side).toBe('buy');
    expect(orders[0].qty).toBe(2); // 0.02 lots * 100 contractSize = 2 units
    expect(orders[0].comment).toBe('test-buy');
    expect(orders[0].symbol).toBe('XAUUSD');
  });

  it('places a market sell order', () => {
    const broker = createBroker();
    const result = broker.trade.sell({
      symbol: 'XAUUSD',
      size: { lots: 0.05 },
      comment: 'test-sell',
    });
    expect(result.success).toBe(true);
    const orders = broker.trade.orders();
    expect(orders.length).toBe(1);
    expect(orders[0].side).toBe('sell');
    expect(orders[0].qty).toBe(5); // 0.05 * 100
  });

  it('places a limit buy order', () => {
    const broker = createBroker();
    const result = broker.trade.buyLimit({
      symbol: 'XAUUSD',
      size: { lots: 0.01 },
      price: 1995,
      comment: 'limit-buy',
    });
    expect(result.success).toBe(true);
    const orders = broker.trade.orders();
    expect(orders[0].type).toBe('limit');
    expect(orders[0].price).toBe(1995);
  });

  it('passes stopLoss/takeProfit through to the engine as bracket exits', () => {
    const broker = createBroker();
    const result = broker.trade.buy({
      symbol: 'XAUUSD',
      size: { lots: 0.02 },
      stopLoss: 1990,
      takeProfit: 2010,
      comment: 'bracket',
    });
    expect(result.success).toBe(true);
    // After fill, SL/TP are attached at entry as bracket exits (canonical .qs behavior)
    const bar = makeBar({ close: 2000 });
    broker.beginBar(bar, 0);
    const positions = broker.trade.positions();
    expect(positions.length).toBe(1);
    expect(positions[0].stopLoss).toBe(1990);
    expect(positions[0].takeProfit).toBe(2010);
  });
});

// ── Size Resolution ──────────────────────────────────────────────────────────────

describe('SimBroker size resolution', () => {
  it('resolves lots to qty with lotStep rounding', () => {
    const broker = createBroker();
    // lotStep for XAUUSD is 0.01, so 0.023 → 0.02 lots → 2 units
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.023 } });
    const orders = broker.trade.orders();
    expect(orders[0].qty).toBe(2); // 0.02 * 100
  });

  it('resolves units directly', () => {
    const broker = createBroker();
    broker.trade.buy({ symbol: 'XAUUSD', size: { units: 5 } });
    const orders = broker.trade.orders();
    expect(orders[0].qty).toBe(5);
  });
});

// ── Quote Computation ────────────────────────────────────────────────────────────

describe('SimBroker quotes', () => {
  it('computes bid/ask from close ± halfSpread', () => {
    const broker = createBroker();
    const bar = makeBar({ close: 2000 });
    broker.beginBar(bar, 0);

    expect(broker.trade.bid()).toBe(1999.85); // 2000 - 0.15
    expect(broker.trade.ask()).toBe(2000.15); // 2000 + 0.15
    expect(broker.trade.last()).toBe(2000);
  });

  it('always uses configured spread (no cache dependency)', () => {
    const broker = createBroker();
    // Before any bar, quotes should be 0 (no lastBar)
    expect(broker.trade.bid()).toBe(0);
    expect(broker.trade.ask()).toBe(0);

    // After first bar, quotes work immediately
    broker.beginBar(makeBar({ close: 1900 }), 0);
    expect(broker.trade.bid()).toBe(1899.85);
    expect(broker.trade.ask()).toBe(1900.15);
  });
});

// ── Position Formatting ──────────────────────────────────────────────────────────

describe('SimBroker position formatting', () => {
  it('returns full SimPosition fields after fill', () => {
    const broker = createBroker();
    // Place order (takeProfit is attached at entry as a bracket exit)
    broker.trade.buy({
      symbol: 'XAUUSD',
      size: { lots: 0.02 },
      comment: 'Sword02c3|seed',
      takeProfit: 2010,
    });

    // Process bar to fill
    broker.beginBar(makeBar({ close: 2000 }), 0);

    const positions = broker.trade.positions();
    expect(positions.length).toBe(1);

    const pos = positions[0];
    expect(pos.id).toBeDefined();
    expect(pos.symbol).toBe('XAUUSD');
    expect(pos.side).toBe('buy');
    expect(pos.qty).toBe(2);
    expect(pos.avgEntryPrice).toBeGreaterThan(0);
    expect(pos.comment).toBe('Sword02c3|seed');
    expect(typeof pos.openPnl).toBe('number');
    // TP is attached at entry — resolved from the pending bracket exit
    expect(pos.takeProfit).toBe(2010);
  });

  it('sets TP/SL via modifyPosition (not order params)', () => {
    const broker = createBroker();
    broker.trade.buy({
      symbol: 'XAUUSD',
      size: { lots: 0.01 },
    });
    broker.beginBar(makeBar({ close: 2000 }), 0);

    // TP/SL are null after fill
    let positions = broker.trade.positions();
    expect(positions[0].stopLoss).toBeNull();
    expect(positions[0].takeProfit).toBeNull();

    // Set TP/SL via modifyPosition
    broker.trade.modifyPosition({
      positionId: positions[0].id,
      stopLoss: 1985,
      takeProfit: 2015,
    });

    // Now TP/SL are resolved from pending exits
    positions = broker.trade.positions();
    expect(positions[0].stopLoss).toBe(1985);
    expect(positions[0].takeProfit).toBe(2015);
  });
});

// ── Account Info ─────────────────────────────────────────────────────────────────

describe('SimBroker account', () => {
  it('returns initial capital before any trades', () => {
    const broker = createBroker();
    broker.beginBar(makeBar(), 0);
    const acc = broker.trade.account();
    expect(acc.balance).toBe(20000);
    expect(acc.equity).toBe(20000);
    expect(acc.cash).toBe(20000);
  });

  it('tracks equity after fill', () => {
    const broker = createBroker();
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.02 }, comment: 'test' });
    broker.beginBar(makeBar({ close: 2000 }), 0);

    const acc = broker.trade.account();
    // Cash-only profile (NoMargin): entry cost + fee leave free cash below balance
    expect(acc.cash).toBeLessThan(acc.balance);
    expect(acc.marginUsed).toBe(0);
    expect(acc.marginAvailable).toBe(acc.cash);
    expect(acc.leverage).toBe(1);
    // Open long marked at bid (spread cost) → equity below balance
    expect(acc.equity).toBeLessThan(acc.balance);
    expect(acc.openPnl).toBeLessThan(0);
    expect(acc.positions).toBe(1);
  });
});

// ── Close / Modify ───────────────────────────────────────────────────────────────

describe('SimBroker close and modify', () => {
  it('closes a position by positionId', () => {
    const broker = createBroker();
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.02 }, comment: 'test' });
    broker.beginBar(makeBar({ close: 2000 }), 0);

    const positions = broker.trade.positions();
    expect(positions.length).toBe(1);

    const result = broker.trade.closePosition({ positionId: positions[0].id, reason: 'test-close' });
    expect(result.success).toBe(true);

    // Close order is pending — process next bar
    broker.beginBar(makeBar({ close: 2005, time: T0 + 900 }), 1);

    const positionsAfter = broker.trade.positions();
    expect(positionsAfter.length).toBe(0);
  });

  it('modifies position TP/SL', () => {
    const broker = createBroker();
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.02 } });
    broker.beginBar(makeBar({ close: 2000 }), 0);

    const positions = broker.trade.positions();
    const result = broker.trade.modifyPosition({
      positionId: positions[0].id,
      takeProfit: 2020,
    });
    expect(result.success).toBe(true);

    // Check updated TP
    const updated = broker.trade.positions();
    expect(updated[0].takeProfit).toBe(2020);
  });

  it('returns error for invalid positionId', () => {
    const broker = createBroker();
    const result = broker.trade.closePosition({ positionId: '999' });
    // closeByTicket doesn't fail on missing ticket — it just logs
    // But modifyPosition should fail
    const modResult = broker.trade.modifyPosition({ positionId: '999', takeProfit: 2000 });
    expect(modResult.success).toBe(false);
    expect(modResult.error?.code).toBe('NOT_FOUND');
  });

  it.each([0, -1])('rejects explicit qty %i with INVALID_PARAM and leaves the position open', (qty) => {
    const broker = createBroker();
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.02 } });
    broker.beginBar(makeBar({ close: 2000 }), 0);

    const positions = broker.trade.positions();
    expect(positions.length).toBe(1);

    const result = broker.trade.closePosition({ positionId: positions[0].id, qty });
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_PARAM');

    broker.beginBar(makeBar({ close: 2005, time: T0 + 900 }), 1);
    expect(broker.trade.positions().length).toBe(1);
  });
});

// ── Bulk Operations (QS-033) ────────────────────────────────────────────────────

describe('SimBroker bulk operations', () => {
  it('cancelAll returns success with cancelled/cancelFailed counts', () => {
    const broker = createBroker();
    broker.trade.buyLimit({ symbol: 'XAUUSD', size: { lots: 0.01 }, price: 1995 });
    broker.trade.buyLimit({ symbol: 'XAUUSD', size: { lots: 0.01 }, price: 1990 });
    const orders = broker.trade.orders();
    expect(orders.length).toBe(2);

    const result = broker.trade.cancelAll(orders);
    expect(result.success).toBe(true);
    expect(result.cancelled).toBe(2);
    expect(result.cancelFailed).toBe(0);
    expect(broker.trade.orders().length).toBe(0);
  });

  it('closeAll returns success with closed/closeFailed counts', () => {
    const broker = createBroker();
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.02 }, comment: 'test' });
    broker.beginBar(makeBar({ close: 2000 }), 0);
    expect(broker.trade.positions().length).toBe(1);

    const result = broker.trade.closeAll(broker.trade.positions());
    expect(result.success).toBe(true);
    expect(result.closed).toBe(1);
    expect(result.closeFailed).toBe(0);
  });
});

describe('SimBroker cancelOrder validation', () => {
  it('rejects a bare string id the same way as the CLI', () => {
    const broker = createBroker();
    expect(() => (broker.trade.cancelOrder as any)('ord-1'))
      .toThrow('trade.cancelOrder() expects a single object argument, e.g. trade.cancelOrder({ orderId })');
  });

  it('returns INVALID_PARAM when orderId is missing', () => {
    const broker = createBroker();
    const result = (broker.trade.cancelOrder as any)({});
    expect(result).toEqual({
      success: false,
      error: { code: 'INVALID_PARAM', message: 'orderId is required' },
    });
  });
});

describe('SimBroker TE debug price precision', () => {
  it('formats EURUSD fill and bracket prices with 5 decimals', () => {
    const logs: string[] = [];
    const broker = new SimBroker({
      initialCapital: 20000,
      spread: 0.0002,
      symbol: 'EURUSD',
      position: new HedgingPosition(),
      fill: new BarTouchFill(),
      fee: new PerLotFee({ perLot: 3 }),
      margin: new NoMargin(),
      log: (message) => logs.push(message),
    });

    broker.trade.buy({
      symbol: 'EURUSD',
      size: { lots: 0.1 },
      stopLoss: 1.08,
      takeProfit: 1.11,
    });
    broker.beginBar(makeBar({ open: 1.086, high: 1.087, low: 1.085, close: 1.086 }), 0);

    const te = logs.filter(line => line.startsWith('[TE'));
    expect(te.find(line => line.includes('FILL entry'))).toMatch(/@ 1\.086[0-9]{2}$/);
    expect(te.find(line => line.includes('Bracket SL created'))).toMatch(/@ 1\.08000$/);
    expect(te.find(line => line.includes('Bracket TP created'))).toMatch(/@ 1\.11000$/);
  });
});

// ── Symbol Info ──────────────────────────────────────────────────────────────────

describe('SimBroker symbolInfo', () => {
  it('returns instrument metadata for XAUUSD', () => {
    const broker = createBroker();
    const info = broker.trade.symbolInfo('XAUUSD');
    expect(info.symbol).toBe('XAUUSD');
    expect(info.contractSize).toBe(100);
    expect(info.point).toBe(0.01);
    expect(info.digits).toBe(2);
    expect(info.lotStep).toBe(0.01);
    expect(info.minLot).toBe(0.01);
    expect(info.spread).toBe(30); // 0.30 / 0.01 = 30 points
  });
});

// ── Full Round-Trip ──────────────────────────────────────────────────────────────

describe('SimBroker full round-trip', () => {
  it('place → fill → check positions → close → check fills', () => {
    const broker = createBroker();

    // Bar 0: place buy order
    broker.trade.buy({
      symbol: 'XAUUSD',
      size: { lots: 0.02 },
      comment: 'roundtrip',
      takeProfit: 2020,
    });
    broker.beginBar(makeBar({ close: 2000, time: T0 }), 0);

    // Should have 1 position
    let positions = broker.trade.positions();
    expect(positions.length).toBe(1);
    expect(positions[0].comment).toBe('roundtrip');

    // Bar 1: close position
    broker.trade.closePosition({ positionId: positions[0].id, reason: 'take-profit' });
    broker.beginBar(makeBar({ close: 2010, time: T0 + 900 }), 1);

    // Position should be closed
    positions = broker.trade.positions();
    expect(positions.length).toBe(0);

    // Should have fills
    const fills = broker.trade.fills();
    expect(fills.length).toBeGreaterThanOrEqual(2); // entry + exit

    // Finalize and check metrics
    const result = broker.finalize();
    expect(result.closedTrades.length).toBe(1);
    expect(result.metrics.totalTrades).toBe(1);
  });
});

// ── modifyOrder bracket validation (QS-019) ─────────────────────────────────────

describe('SimBroker modifyOrder bracket validation', () => {
  it('rejects inverted SL/TP with INVALID_STOP and keeps the original order intact', () => {
    const broker = createBroker();
    const placed = broker.trade.buyLimit({ symbol: 'XAUUSD', qty: 4, price: 3800, stopLoss: 3750 });
    expect(placed.success).toBe(true);

    const mod = broker.trade.modifyOrder({ orderId: placed.orderId!, price: 3905, stopLoss: 3950, takeProfit: 3880 });
    expect(mod.success).toBe(false);
    expect(mod.error?.code).toBe('INVALID_STOP');

    const orders = broker.trade.orders();
    expect(orders.length).toBe(1);
    expect(orders[0].id).toBe(placed.orderId);
    expect(orders[0].price).toBe(3800);
  });

  it('rejects a price-only modify that makes the existing bracket inverted', () => {
    const broker = createBroker();
    const placed = broker.trade.buyLimit({ symbol: 'XAUUSD', qty: 4, price: 3800, stopLoss: 3750 });
    expect(placed.success).toBe(true);

    // SL 3750 was valid below 3800; moving the entry to 3700 puts SL above it.
    const mod = broker.trade.modifyOrder({ orderId: placed.orderId!, price: 3700 });
    expect(mod.success).toBe(false);
    expect(mod.error?.code).toBe('INVALID_STOP');
    expect(broker.trade.orders()[0].price).toBe(3800);
  });

  it('accepts a valid modify as cancel-and-replace with a new orderId', () => {
    const broker = createBroker();
    const placed = broker.trade.buyLimit({ symbol: 'XAUUSD', qty: 4, price: 3800, stopLoss: 3750 });
    expect(placed.success).toBe(true);

    const mod = broker.trade.modifyOrder({ orderId: placed.orderId!, price: 3850, stopLoss: 3800, takeProfit: 3950 });
    expect(mod.success).toBe(true);
    expect(mod.orderId).not.toBe(placed.orderId);

    const orders = broker.trade.orders();
    expect(orders.length).toBe(1);
    expect(orders[0].id).toBe(mod.orderId);
    expect(orders[0].price).toBe(3850);
  });

  it('validates stop orders against the merged stopPrice', () => {
    const broker = createBroker();
    const placed = broker.trade.buyStop({ symbol: 'XAUUSD', qty: 4, stopPrice: 4000, stopLoss: 3950 });
    expect(placed.success).toBe(true);

    const mod = broker.trade.modifyOrder({ orderId: placed.orderId!, stopPrice: 3900 });
    expect(mod.success).toBe(false);
    expect(mod.error?.code).toBe('INVALID_STOP');
    expect(broker.trade.orders()[0].stopPrice).toBe(4000);
  });
});

// ── Issue #109: order IDs after engine state restore ─────────────────────────────

describe('order IDs after engine state restore (issue #109)', () => {
  it('new orders never reuse IDs from restored state', () => {
    const create = () => new SimBroker({
      symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
      fill: new BarTouchFill(), fee: new NoFee(), margin: new SimpleMargin(),
      position: new HedgingPosition(),
    });
    const bar = (i: number, low = 100) =>
      ({ time: 1736150400 + 60 * i, open: 100, high: 100, low, close: 100, volume: 1 });

    let broker = create();
    broker.beginBar(bar(0), 0);
    const first = broker.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 90 });
    expect(first.success).toBe(true);

    const saved = JSON.parse(JSON.stringify(broker.engine_.exportState()));
    broker = create();
    broker.engine_.importState(saved);

    broker.beginBar(bar(1), 1);
    const second = broker.trade.buyLimit({ symbol: 'XAUUSD', qty: 1, price: 85 });
    expect(second.success).toBe(true);
    expect(second.orderId).not.toBe(first.orderId);
    expect(broker.trade.orders()).toHaveLength(2);

    const cancel = broker.trade.cancelOrder({ orderId: first.orderId! });
    expect(cancel.success).toBe(true);
    expect(broker.trade.orders()).toHaveLength(1);

    broker.beginBar(bar(2, 84), 2);
    expect(broker.trade.fills().map(f => f.price)).toEqual([85]);
  });
});

// ── Issue #107: bar-close exits act on the previous close ────────────────────────

describe('BarCloseFill exit timing (issue #107)', () => {
  const create = () => new SimBroker({
    symbol: 'XAUUSD', initialCapital: 10000, spread: 0,
    fill: new BarCloseFill(), fee: new NoFee(), margin: new SimpleMargin(),
    position: new HedgingPosition(), config: { leverage: 100 },
  });

  it('triggers the stop on the previous close and fills at the next open', () => {
    const broker = create();
    const bar = (i: number, open: number, close: number) => broker.beginBar(
      { time: 1736150400 + 60 * i, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 },
      i,
    );

    bar(0, 100, 100);
    broker.trade.buy({ symbol: 'XAUUSD', qty: 1, stopLoss: 95 });
    bar(1, 100, 100);

    // Current bar falls to 94, but the previous close (100) never touched 95.
    bar(2, 101, 94);
    expect(broker.trade.fills().map(f => f.price)).toEqual([100]);
    expect(broker.trade.positions()).toHaveLength(1);

    // Previous close 94 triggers the stop; fills at this bar's open (93).
    bar(3, 93, 93);
    expect(broker.trade.fills().map(f => f.price)).toEqual([100, 93]);
    expect(broker.trade.account().balance).toBe(9993);
  });

  it('takes profit on the previous close and fills at the next open', () => {
    const broker = create();
    const bar = (i: number, open: number, close: number) => broker.beginBar(
      { time: 1736150400 + 60 * i, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 },
      i,
    );

    bar(0, 100, 100);
    broker.trade.buy({ symbol: 'XAUUSD', qty: 1, takeProfit: 105 });
    bar(1, 100, 100);
    bar(2, 101, 106); // current close 106, previous close 100: no exit yet
    expect(broker.trade.positions()).toHaveLength(1);

    bar(3, 106, 106); // previous close 106 reached the target: fill at open 106
    expect(broker.trade.positions()).toHaveLength(0);
    expect(broker.trade.fills().map(f => f.price)).toEqual([100, 106]);
    expect(broker.trade.account().balance).toBe(10006);
  });
});
