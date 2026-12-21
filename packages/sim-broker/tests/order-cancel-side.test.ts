import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { HedgingPosition } from '../src/strategies/position-strategies.ts';
import { BarTouchFill } from '../src/strategies/fill-strategies.ts';
import { NoFee } from '../src/strategies/fee-strategies.ts';
import { SimpleMargin } from '../src/strategies/margin-strategies.ts';

const T0 = 1704067200;

function createBroker(): SimBroker {
  return new SimBroker({
    symbol: 'XAUUSD',
    initialCapital: 10000,
    spread: 0,
    fill: new BarTouchFill(),
    fee: new NoFee(),
    margin: new SimpleMargin(),
    config: { leverage: 2 },
    position: new HedgingPosition(),
  });
}

function events(broker: SimBroker): Array<[string, string, string]> {
  return (broker as any).engine_.getEvents().map((e: any) => [e.kind, e.tradeId, e.direction]);
}

describe('order_cancelled reports the cancelled order side', () => {
  it('keeps sell on a cancelled sell limit (direct cancel)', () => {
    const broker = createBroker();
    broker.beginBar({ time: T0, open: 100, high: 101, low: 99, close: 100, volume: 1 }, 0);
    const { orderId } = broker.trade.sellLimit({ symbol: 'XAUUSD', size: { lots: 0.01 }, price: 105 });
    broker.trade.cancelOrder({ orderId });
    expect(events(broker)).toEqual([
      ['order_submitted', '1', 'sell'],
      ['order_cancelled', '1', 'sell'],
    ]);
  });

  it('keeps sell on a cancelled sell stop', () => {
    const broker = createBroker();
    broker.beginBar({ time: T0, open: 100, high: 101, low: 99, close: 100, volume: 1 }, 0);
    const { orderId } = broker.trade.sellStop({ symbol: 'XAUUSD', size: { lots: 0.01 }, stopPrice: 95 });
    broker.trade.cancelOrder({ orderId });
    expect(events(broker)).toEqual([
      ['order_submitted', '1', 'sell'],
      ['order_cancelled', '1', 'sell'],
    ]);
  });

  it('keeps buy on a cancelled buy limit (control)', () => {
    const broker = createBroker();
    broker.beginBar({ time: T0, open: 100, high: 101, low: 99, close: 100, volume: 1 }, 0);
    const { orderId } = broker.trade.buyLimit({ symbol: 'XAUUSD', size: { lots: 0.01 }, price: 95 });
    broker.trade.cancelOrder({ orderId });
    expect(events(broker)).toEqual([
      ['order_submitted', '1', 'buy'],
      ['order_cancelled', '1', 'buy'],
    ]);
  });

  it('keeps sell on an external cancel of a pending sell order', () => {
    const broker = createBroker();
    broker.beginBar({ time: T0, open: 100, high: 101, low: 99, close: 100, volume: 1 }, 0);
    const { orderId } = broker.trade.sellLimit({ symbol: 'XAUUSD', size: { lots: 0.01 }, price: 105 });
    (broker as any).engine_.recordExternalCancel(orderId);
    expect(events(broker)).toEqual([
      ['order_submitted', '1', 'sell'],
      ['order_cancelled', '1', 'sell'],
    ]);
  });
});
