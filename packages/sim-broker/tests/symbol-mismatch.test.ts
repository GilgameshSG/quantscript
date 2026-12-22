// ── Single-symbol SimBroker rejects orders for another symbol ──────────────────
// The sim feed prices every fill from the one candle series bound to its default
// symbol. Before this guard, an order for a different symbol filled at that
// feed's price using the other symbol's contract specs (e.g. a BTCUSD feed with
// a hard-coded XAUUSD order → 100x XAU notional at BTC prices, silently).

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { HedgingPosition } from '../src/strategies/position-strategies.ts';
import { BarTouchFill } from '../src/strategies/fill-strategies.ts';
import { NoFee } from '../src/strategies/fee-strategies.ts';
import { SimpleMargin } from '../src/strategies/margin-strategies.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1700000000;

function bar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 101, low: 99, close: 100, volume: 1, ...overrides };
}

function createBroker(symbol?: string): SimBroker {
  return new SimBroker({
    ...(symbol !== undefined ? { symbol } : {}),
    initialCapital: 10000,
    spread: 0,
    fill: new BarTouchFill(),
    fee: new NoFee(),
    margin: new SimpleMargin(),
    config: { leverage: 100 },
    position: new HedgingPosition(),
  });
}

describe('SimBroker symbol guard', () => {
  it('rejects a market order for a symbol other than the default feed symbol', () => {
    const broker = createBroker('XAUUSD');
    broker.beginBar(bar({ time: T0 }), 0);

    const result = broker.trade.buy({ symbol: 'BTCUSD', size: { lots: 0.02 } });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('VALIDATION_ERROR');
    expect(result.error?.message).toContain('BTCUSD');
    expect(result.error?.message).toContain('XAUUSD');
    expect(broker.trade.positions()).toHaveLength(0);
    expect(broker.trade.fills()).toHaveLength(0);
  });

  it('rejects repeated mismatched orders and leaves no positions or orders', () => {
    const broker = createBroker('BTCUSD');
    broker.beginBar(bar({ time: T0 }), 0);

    const first = broker.trade.sell({ symbol: 'XAUUSD', size: { lots: 0.01 } });
    broker.beginBar(bar({ time: T0 + 3600 }), 1);
    const second = broker.trade.sell({ symbol: 'XAUUSD', size: { lots: 0.01 } });

    expect(first.success).toBe(false);
    expect(second.success).toBe(false);
    expect(second.error?.code).toBe('VALIDATION_ERROR');
    expect(broker.trade.positions()).toHaveLength(0);
    expect(broker.trade.orders()).toHaveLength(0);
  });

  it('still accepts orders for the default symbol', () => {
    const broker = createBroker('XAUUSD');
    broker.beginBar(bar({ time: T0 }), 0);

    const result = broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.01 } });

    expect(result.success).toBe(true);
    expect(result.symbol).toBe('XAUUSD');
  });

  it('keeps accepting explicit symbols when no default symbol is configured', () => {
    const broker = createBroker();
    broker.beginBar(bar({ time: T0 }), 0);

    const result = broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.01 } });

    expect(result.success).toBe(true);
  });

  it('covers pending orders too, not just market orders', () => {
    const broker = createBroker('XAUUSD');
    broker.beginBar(bar({ time: T0 }), 0);

    const result = broker.trade.buyLimit({ symbol: 'EURUSD', size: { lots: 0.01 }, price: 95 });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('VALIDATION_ERROR');
    expect(broker.trade.orders()).toHaveLength(0);
  });
});
