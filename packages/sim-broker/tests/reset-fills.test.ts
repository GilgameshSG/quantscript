// ── Fills after an engine reset (issue #156) ─────────────────────────────────
// reset() truncates the event log, and the next run can regrow it past the old
// read cursor before the next read — so the cursor-length check in getFills()
// cannot see the swap and the previous run's fills survive. Reading fills
// between the reset and the new run hides the defect, so these tests do not.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';

const SYMBOL = 'XAUUSD';
const RUN_ONE_TIME = 1_735_689_600;
const RUN_TWO_TIME = 1_735_776_000;

function createBroker(): SimBroker {
  return new SimBroker({ symbol: SYMBOL, initialCapital: 10_000, spread: 0 });
}

function bar(time: number, index: number, price: number) {
  return { time: time + 60 * index, open: price, high: price, low: price, close: price, volume: 1 };
}

/** One bar, one market order, one more bar. Returns the reported fills. */
function trade(broker: SimBroker, time: number, price: number, side: 'buy' | 'sell') {
  broker.beginBar(bar(time, 0, price), 0);
  broker.trade[side]({ symbol: SYMBOL, qty: 1 });
  broker.beginBar(bar(time, 1, price), 1);
  return broker.trade.fills();
}

describe('fills after engine reset', () => {
  it('reports only the new run after reset()', () => {
    const broker = createBroker();
    const first = trade(broker, RUN_ONE_TIME, 100, 'buy');
    expect(first.map(f => [f.side, f.price, f.timestamp])).toEqual([['buy', 100, RUN_ONE_TIME + 60]]);

    broker.engine_.reset();
    const second = trade(broker, RUN_TWO_TIME, 200, 'sell');

    expect(second.map(f => [f.side, f.price, f.timestamp])).toEqual([['sell', 200, RUN_TWO_TIME + 60]]);
    expect(broker.trade.positions()[0].side).toBe('sell');
  });

  it('reports only the new run after reconfigure()', () => {
    const broker = createBroker();
    trade(broker, RUN_ONE_TIME, 100, 'buy');

    broker.engine_.reconfigure({ initialCapital: 20_000 });
    const second = trade(broker, RUN_TWO_TIME, 200, 'sell');

    expect(second.map(f => [f.side, f.price, f.timestamp])).toEqual([['sell', 200, RUN_TWO_TIME + 60]]);
  });

  it('lists only the second run when it trades twice', () => {
    const broker = createBroker();
    trade(broker, RUN_ONE_TIME, 100, 'buy');

    broker.engine_.reset();
    broker.beginBar(bar(RUN_TWO_TIME, 0, 200), 0);
    broker.trade.sell({ symbol: SYMBOL, qty: 1 });
    broker.trade.sell({ symbol: SYMBOL, qty: 1 });
    broker.beginBar(bar(RUN_TWO_TIME, 1, 200), 1);

    const fills = broker.trade.fills();
    expect(fills.some(f => f.price === 100)).toBe(false);
    expect(fills.every(f => f.side === 'sell')).toBe(true);
  });

  it('reports no fills at all when read before the new run places anything', () => {
    const broker = createBroker();
    trade(broker, RUN_ONE_TIME, 100, 'buy');

    broker.engine_.reset();

    expect(broker.trade.fills()).toEqual([]);
  });
});
