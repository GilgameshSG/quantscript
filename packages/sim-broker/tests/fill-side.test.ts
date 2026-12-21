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

describe('SimBroker fills report the execution side', () => {
  it('reports sell when a long closes at take profit', () => {
    const broker = createBroker();
    broker.beginBar(bar({ time: T0 }), 0);
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.01 }, takeProfit: 102 });
    broker.beginBar(bar({ time: T0 + 3600, high: 101 }), 1);
    broker.beginBar(bar({ time: T0 + 7200, high: 103 }), 2);

    expect(broker.trade.fills().map(f => [f.side, f.price])).toEqual([
      ['buy', 100],
      ['sell', 102],
    ]);
    expect(broker.trade.positions()).toHaveLength(0);
  });

  it('reports sell when a long closes at stop loss', () => {
    const broker = createBroker();
    broker.beginBar(bar({ time: T0 }), 0);
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.01 }, stopLoss: 98 });
    broker.beginBar(bar({ time: T0 + 3600, high: 101 }), 1);
    broker.beginBar(bar({ time: T0 + 7200, low: 97 }), 2);

    expect(broker.trade.fills().map(f => [f.side, f.price])).toEqual([
      ['buy', 100],
      ['sell', 98],
    ]);
  });

  it('reports sell when a long is closed manually', () => {
    const broker = createBroker();
    broker.beginBar(bar({ time: T0 }), 0);
    broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.01 } });
    broker.beginBar(bar({ time: T0 + 3600, high: 101 }), 1);
    const position = broker.trade.positions()[0];
    broker.trade.closePosition({ positionId: position.id });
    broker.beginBar(bar({ time: T0 + 7200, high: 101 }), 2);

    expect(broker.trade.positions()).toHaveLength(0);
    expect(broker.trade.fills().map(f => f.side)).toEqual(['buy', 'sell']);
  });

  it('reports buy when a short closes', () => {
    const broker = createBroker();
    broker.beginBar(bar({ time: T0 }), 0);
    broker.trade.sell({ symbol: 'XAUUSD', size: { lots: 0.01 }, takeProfit: 98 });
    broker.beginBar(bar({ time: T0 + 3600, low: 99 }), 1);
    broker.beginBar(bar({ time: T0 + 7200, low: 97 }), 2);

    expect(broker.trade.fills().map(f => [f.side, f.price])).toEqual([
      ['sell', 100],
      ['buy', 98],
    ]);
    expect(broker.trade.positions()).toHaveLength(0);
  });
});
