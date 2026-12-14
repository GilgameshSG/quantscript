// Activity counters (the "━━━ Activity ━━━" section of a run report).
//
// Regression cover for two defects in SimEngine's counters:
//   1. volume.lots was fed the same base-units quantity as volume.units, so the
//      report printed "X lots / X units" with both numbers identical and lots
//      understated by the contract multiplier on any symbol whose contractSize
//      is not 1.
//   2. the netting execution path (bar-match-netting / crypto-spot) recorded no
//      fills and no volume at all, so a netting run reported "Fills: 0" and
//      "Volume: 0" while genuinely trading.
import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import { SimBroker } from '../src/sim-broker.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

const T0 = 1704067200; // 2024-01-01T00:00:00Z

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 100, low: 100, close: 100, volume: null, ...overrides };
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100_000,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  });
  engine.setExecutionMode('backtest');
  return engine;
}

describe('activity volume counters', () => {
  it('derives lots from base units divided by contractSize (XAUUSD = 100)', () => {
    const eng = createEngine();
    eng.beginBar(makeBar(), 0);
    // qty is in BASE units: 100 oz of gold is exactly 1 lot at contractSize 100.
    eng.order('xau', 'buy', 100, 'fixed', undefined, undefined, undefined, undefined, undefined, 'XAUUSD');
    eng.beginBar(makeBar(), 1);
    const { activity } = eng.finalize();

    expect(activity.volume.units).toBeCloseTo(100, 8);
    expect(activity.volume.lots).toBeCloseTo(1, 8);
    expect(activity.volume.lots).not.toBe(activity.volume.units);
  });

  it('reports notional as cumulative turnover across every fill leg', () => {
    const eng = createEngine();
    eng.beginBar(makeBar(), 0);
    eng.order('btc', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'BTCUSD');
    eng.beginBar(makeBar(), 1);
    // Close-order ids carry the ticket: "close:{entryId}:{seqId}".
    const ticket = eng.getOpenTrades()[0].seqId;
    eng.order(`close:btc:${ticket}`, 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'BTCUSD');
    eng.beginBar(makeBar(), 2);
    const { activity } = eng.finalize();

    // entry @ 100 + exit @ 100 — both legs priced in.
    expect(activity.volume.notional).toBeCloseTo(200, 8);
    expect(activity.fills.market).toBe(2);
  });

  it('falls back to contractSize 1 for an unregistered symbol', () => {
    const eng = createEngine();
    eng.beginBar(makeBar(), 0);
    eng.order('unk', 'buy', 5, 'fixed', undefined, undefined, undefined, undefined, undefined, 'FOOBAR');
    eng.beginBar(makeBar(), 1);
    const { activity } = eng.finalize();

    expect(activity.volume.lots).toBeCloseTo(5, 8);
    expect(activity.volume.units).toBeCloseTo(5, 8);
  });
});

describe('activity counters in netting mode', () => {
  it('counts the fills and volume that the netting path previously dropped', () => {
    const eng = createEngine({ executionStrategy: 'bar-match-netting' });
    eng.beginBar(makeBar(), 0);
    eng.order('net', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'BTCUSD');
    eng.beginBar(makeBar(), 1);
    eng.order('flip', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'BTCUSD');
    eng.beginBar(makeBar(), 2);
    const { activity } = eng.finalize();

    // Before the fix this asserted 0/0 while two positions' worth of work happened.
    expect(activity.fills.total).toBe(2);
    expect(activity.volume.units).toBeCloseTo(2, 8);
    expect(activity.volume.lots).toBeCloseTo(2, 8);
  });
});

describe('activity rejection counters', () => {
  it('counts rejections and reports the most common reason', () => {
    const eng = createEngine();
    eng.recordRejectedOrder('missing stopPrice');
    eng.recordRejectedOrder('missing stopPrice');
    eng.recordRejectedOrder('invalid size');
    const { activity } = eng.finalize();

    expect(activity.rejected.total).toBe(3);
    expect(activity.rejected.topReason).toBe('missing stopPrice');
  });

  it('clears rejection counters on reset()', () => {
    const eng = createEngine();
    eng.recordRejectedOrder('missing stopPrice');
    eng.reset();
    const { activity } = eng.finalize();

    expect(activity.rejected.total).toBe(0);
    expect(activity.rejected.topReason).toBeNull();
  });

  it('SimBroker counts rejected buyStop orders and names the top reason', () => {
    const broker = new SimBroker({ initialCapital: 20000, symbol: 'XAUUSD' });
    broker.beginBar(makeBar({ open: 2000, high: 2010, low: 1990, close: 2000 }), 0);
    const result = broker.trade.buyStop({ symbol: 'XAUUSD', qty: 1, price: 2010 } as any);

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('VALIDATION_ERROR');
    const { activity } = broker.finalize();
    expect(activity.rejected.total).toBe(1);
    expect(activity.rejected.topReason).toContain('stopPrice is required for stop and stop_limit orders');
    expect(activity.ordersPlaced.total).toBe(0);
  });
});
