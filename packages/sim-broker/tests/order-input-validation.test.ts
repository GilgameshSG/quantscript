// Raw request validation must run BEFORE structured size resolution (#105).
// Size resolution rewrites req.qty and clears req.size, so validating only the
// resolved request let zero/negative sizes, equity_percent > 100, and a
// qty+size combo through to fill at the minimum lot.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { BarTouchFill } from '../src/strategies/fill-strategies.ts';
import { NoFee } from '../src/strategies/fee-strategies.ts';
import { NoMargin } from '../src/strategies/margin-strategies.ts';
import { HedgingPosition } from '../src/strategies/position-strategies.ts';
import { validateQSOrderRequest } from '../src/canonical/canonical-types.ts';
import type { Candle } from '@quantscript/data';

const SYMBOL = 'XAUUSD';
const bar = (time: number): Candle => ({ time, open: 100, high: 101, low: 99, close: 100, volume: 1 });

function makeBroker(): SimBroker {
  return new SimBroker({
    symbol: SYMBOL, initialCapital: 10_000, spread: 0,
    fill: new BarTouchFill(), fee: new NoFee(), margin: new NoMargin(),
    position: new HedgingPosition(),
  });
}

describe('SimBroker validates the raw request before size resolution (issue #105)', () => {
  it('rejects zero lots without opening a position or fill', () => {
    const b = makeBroker();
    b.beginBar(bar(1_700_000_000), 0);

    const request = { symbol: SYMBOL, side: 'buy' as const, type: 'market' as const, size: { lots: 0 } };
    expect(validateQSOrderRequest(request).valid).toBe(false);

    const order = b.trade.buy({ symbol: SYMBOL, size: { lots: 0 } } as any);
    b.beginBar(bar(1_700_000_060), 1);

    expect(order.success).toBe(false);
    expect(order.error?.code).toBe('VALIDATION_ERROR');
    expect(b.trade.positions()).toHaveLength(0);
    expect(b.trade.fills()).toHaveLength(0);
  });

  const invalidSizes: Array<[string, Record<string, number>]> = [
    ['lots 0', { lots: 0 }],
    ['lots negative', { lots: -1 }],
    ['units 0', { units: 0 }],
    ['units negative', { units: -1 }],
    ['cash 0', { cash: 0 }],
    ['cash negative', { cash: -1 }],
    ['equity_percent 0', { equity_percent: 0 }],
    ['equity_percent negative', { equity_percent: -1 }],
    ['equity_percent above 100', { equity_percent: 101 }],
  ];

  for (const [label, size] of invalidSizes) {
    for (const side of ['buy', 'sell'] as const) {
      it(`rejects ${label} on ${side}`, () => {
        const b = makeBroker();
        b.beginBar(bar(1_700_000_000), 0);
        const order = side === 'buy'
          ? b.trade.buy({ symbol: SYMBOL, size } as any)
          : b.trade.sell({ symbol: SYMBOL, size } as any);
        b.beginBar(bar(1_700_000_060), 1);

        expect(order.success).toBe(false);
        expect(order.error?.code).toBe('VALIDATION_ERROR');
        expect(b.trade.positions()).toHaveLength(0);
        expect(b.trade.fills()).toHaveLength(0);
      });
    }
  }

  it('rejects a request carrying both qty and size', () => {
    const b = makeBroker();
    b.beginBar(bar(1_700_000_000), 0);
    const order = b.trade.buy({ symbol: SYMBOL, qty: 1, size: { lots: 0.1 } } as any);
    expect(order.success).toBe(false);
    expect(order.error?.code).toBe('VALIDATION_ERROR');
    expect(order.error?.message).toContain('mutually exclusive');
  });

  it('still clamps a valid positive size below the minimum to minLot', () => {
    const b = makeBroker();
    b.beginBar(bar(1_700_000_000), 0);
    const order = b.trade.buy({ symbol: SYMBOL, size: { lots: 0.001 } } as any);
    b.beginBar(bar(1_700_000_060), 1);

    expect(order.success).toBe(true);
    expect(b.trade.positions().map(p => p.qty)).toEqual([1]);
  });
});
