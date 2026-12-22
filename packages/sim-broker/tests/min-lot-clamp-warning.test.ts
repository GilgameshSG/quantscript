// ── Sub-minimum order sizes are clamped up to minLot WITH a warning ──────────
// resolveQSOrderSize documents the clamp-up as intentional, but on BTCUSD
// (contractSize 1, minLot 0.01) a risk-sized 0.0007 lots order fills as 0.01
// lots — 14.3x the intended size — and used to do so with no trace at all.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { resolveQSOrderSize, type SizeResolutionContext } from '../src/canonical/resolve-size.ts';
import type { QSOrderRequest } from '../src/canonical/canonical-types.ts';
import { HedgingPosition } from '../src/strategies/position-strategies.ts';
import { BarTouchFill } from '../src/strategies/fill-strategies.ts';
import { NoFee } from '../src/strategies/fee-strategies.ts';
import { SimpleMargin } from '../src/strategies/margin-strategies.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1700000000;

const BTC: SizeResolutionContext = {
  contractSize: 1,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 1000,
  price: 60_000,
  equity: 100_000,
};

function bar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 101, low: 99, close: 100, volume: 1, ...overrides };
}

function createBroker(): SimBroker {
  return new SimBroker({
    symbol: 'BTCUSD',
    initialCapital: 10000,
    spread: 0,
    fill: new BarTouchFill(),
    fee: new NoFee(),
    margin: new SimpleMargin(),
    config: { leverage: 100 },
    position: new HedgingPosition(),
  });
}

describe('resolveQSOrderSize reports a minLot clamp-up', () => {
  it('flags lots below minLot with requested vs applied lots', () => {
    const req: QSOrderRequest = { symbol: 'BTCUSD', side: 'buy', type: 'market', size: { lots: 0.0007 } };
    const result = resolveQSOrderSize(req, BTC);

    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(0.01, 10);
    expect(result.clampedToMinLot).toEqual({ requestedLots: 0.0007, appliedLots: 0.01 });
  });

  it('flags cash/equity_percent sizes that resolve below minLot', () => {
    const req: QSOrderRequest = { symbol: 'BTCUSD', side: 'buy', type: 'market', size: { cash: 20 } };
    const result = resolveQSOrderSize(req, BTC);

    expect(result.resolved).toBe(true);
    expect(result.clampedToMinLot?.appliedLots).toBe(0.01);
    expect(result.clampedToMinLot?.requestedLots).toBeCloseTo(20 / 60_000, 10);
  });

  it('leaves orders at or above minLot unflagged', () => {
    const req: QSOrderRequest = { symbol: 'BTCUSD', side: 'buy', type: 'market', size: { lots: 0.5 } };
    const result = resolveQSOrderSize(req, BTC);

    expect(result.resolved).toBe(true);
    expect(result.clampedToMinLot).toBeUndefined();
  });
});

describe('SimBroker journals a broker.warning when an order is upsized to minLot', () => {
  it('emits SIZE_CLAMPED_TO_MIN_LOT and fills the minLot size', () => {
    const broker = createBroker();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    broker.setRunLogger({
      emit: (type: string, _lvl: string, _src: string, data: Record<string, unknown>) => {
        events.push({ type, data });
      },
    } as never);
    broker.beginBar(bar(), 0);

    const result = broker.trade.buy({ symbol: 'BTCUSD', size: { lots: 0.0007 } });
    broker.beginBar(bar({ time: T0 + 3600 }), 1);

    expect(result.success).toBe(true);
    expect(broker.trade.positions().map((p) => p.qty)).toEqual([0.01]);

    const warning = events.find((e) => e.type === 'broker.warning' && e.data.code === 'SIZE_CLAMPED_TO_MIN_LOT');
    expect(warning).toBeDefined();
    expect(warning!.data.symbol).toBe('BTCUSD');
    expect(warning!.data.requestedLots).toBeCloseTo(0.0007, 10);
    expect(warning!.data.appliedLots).toBe(0.01);
    expect(String(warning!.data.message)).toContain('0.0007');
    expect(String(warning!.data.message)).toContain('0.01');
    expect(String(warning!.data.message)).toContain('14.3x');
  });

  it('does not warn when the order is already at or above minLot', () => {
    const broker = createBroker();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    broker.setRunLogger({
      emit: (type: string, _lvl: string, _src: string, data: Record<string, unknown>) => {
        events.push({ type, data });
      },
    } as never);
    broker.beginBar(bar(), 0);

    const result = broker.trade.buy({ symbol: 'BTCUSD', size: { lots: 0.5 } });
    broker.beginBar(bar({ time: T0 + 3600 }), 1);

    expect(result.success).toBe(true);
    expect(broker.trade.positions().map((p) => p.qty)).toEqual([0.5]);
    expect(events.some((e) => e.data.code === 'SIZE_CLAMPED_TO_MIN_LOT')).toBe(false);
  });
});
