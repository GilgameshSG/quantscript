import { describe, it, expect, beforeEach } from 'vitest';
import { EventDispatcher, getEventBuiltins } from '../src/trading/event-dispatcher.ts';
import { createSelectionState } from '../src/builtins/trade.ts';
import type { QSFill } from '../src/trading/canonical-types.ts';
import type { QSValue, QSCallable } from '../src/environment.ts';
import { qsNull } from '../src/environment.ts';
import type { Candle } from '../src/types.ts';
import type { ExecutionContext } from '../src/environment.ts';
import type { TickEvent } from '../src/tick-engine/types.ts';

function makeTickEvent(overrides?: Partial<TickEvent>): TickEvent {
  return {
    symbol: 'EURUSD',
    quote: {
      symbol: 'EURUSD',
      timestamp: 1_700_000_000,
      bid: 1.1000,
      ask: 1.1002,
      last: 1.1001,
      volume: 100,
    },
    formingBar: {
      time: 1_700_000_000,
      open: 1.0990,
      high: 1.1010,
      low: 1.0985,
      close: 1.1001,
      volume: 500,
      tickCount: 10,
      incomplete: true,
    },
    ...overrides,
  };
}

describe('EventDispatcher', async () => {
  let dispatcher: EventDispatcher;

  beforeEach(() => {
    const selection = createSelectionState();
    dispatcher = new EventDispatcher(selection);
  });

  it('should register event handlers', async () => {
    const handler: QSCallable = (args, ctx) => {
      return qsNull();
    };

    dispatcher.registerHandler('onTick', handler);
    
    expect(dispatcher).toBeDefined();
  });

  it('hasHandler returns true for registered handlers', async () => {
    const handler: QSCallable = () => qsNull();
    dispatcher.registerHandler('onTick', handler);
    dispatcher.registerHandler('onNewCandle', handler);

    expect(dispatcher.hasHandler('onTick')).toBe(true);
    expect(dispatcher.hasHandler('onNewCandle')).toBe(true);
  });

  it('hasHandler returns false for unregistered handlers', async () => {
    expect(dispatcher.hasHandler('onTick')).toBe(false);
    expect(dispatcher.hasHandler('onNonExistent')).toBe(false);
  });

  it('dispatchReactiveTick invokes onTick handler with converted QSValue', async () => {
    let received: any = null;
    const handler: QSCallable = (args) => {
      received = args[0];
      return qsNull();
    };

    dispatcher.registerHandler('onTick', handler);

    const tick = makeTickEvent();
    const ctx: ExecutionContext = {} as any;
    await dispatcher.dispatchReactiveTick(tick, {} as any, () => {}, ctx);

    expect(received).not.toBeNull();
    expect(received.kind).toBe('object');
    expect(received.fields.get('symbol')?.value).toBe('EURUSD');
    expect(received.fields.get('bid')?.value).toBe(1.1000);
    expect(received.fields.get('ask')?.value).toBe(1.1002);
    expect(received.fields.get('last')?.value).toBe(1.1001);
    expect(received.fields.get('volume')?.value).toBe(100);
    expect(received.fields.get('time')?.value).toBe(1_700_000_000);
    // formingBar should be included as a nested object
    expect(received.fields.get('formingBar')).toBeDefined();
    expect(received.fields.get('formingBar')?.kind).toBe('object');
    expect(received.fields.get('formingBar')?.fields.get('open')?.value).toBe(1.0990);
    expect(received.fields.get('formingBar')?.fields.get('tickCount')?.value).toBe(10);
  });

  it('dispatchReactiveTick no-ops when no onTick handler registered', async () => {
    const tick = makeTickEvent();
    const ctx: ExecutionContext = {} as any;
    // Should not throw
    await expect(
      dispatcher.dispatchReactiveTick(tick, {} as any, () => {}, ctx)
    ).resolves.not.toThrow();
  });

  it('should enqueue custom events', async () => {
    let dealData: any = null;
    const handler: QSCallable = (args, ctx) => {
      dealData = args[0];
      return qsNull();
    };

    dispatcher.registerHandler('onFill', handler);
    
    const mockFill: QSFill = {
      id: 'fill-123',
      brokerFillId: 'bf-123',
      orderId: 'order-456',
      brokerOrderId: 'bo-456',
      positionId: 'pos-789',
      symbol: 'EURUSD',
      side: 'buy',
      qty: 0.1,
      price: 1.1000,
      fee: 10,
      feeCurrency: 'USD',
      comment: null,
      liquidityRole: 'unknown',
      timestamp: Date.now(),
      deploymentId: null,
      strategyId: null,
      rawBrokerPayload: null,
    };

    dispatcher.enqueueEvent('onFill', mockFill as any);
    
    const env = {} as any;
    const logFn = () => {};
    const ctx = {} as ExecutionContext;
    await dispatcher.flushEvents(env, logFn, ctx);
    
    expect(dealData).toBeDefined();
  });

  it('should handle multiple events in queue', async () => {
    const events: string[] = [];
    
    const dealHandler: QSCallable = () => {
      events.push('deal');
      return qsNull();
    };

    const positionHandler: QSCallable = () => {
      events.push('position');
      return qsNull();
    };

    dispatcher.registerHandler('onFill', dealHandler);
    dispatcher.registerHandler('onPositionChanged', positionHandler);
    
    dispatcher.enqueueEvent('onFill', {} as any);
    dispatcher.enqueueEvent('onPositionChanged', {} as any);
    
    const env = {} as any;
    const logFn = () => {};
    const ctx = {} as ExecutionContext;
    await dispatcher.flushEvents(env, logFn, ctx);
    
    expect(events).toEqual(['deal', 'position']);
  });

  it('should reset state', async () => {
    let called = false;
    const handler: QSCallable = () => {
      called = true;
      return qsNull();
    };
    dispatcher.registerHandler('onNewCandle', handler);
    dispatcher.enqueueCandle({ time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 });
    
    dispatcher.reset();
    
    // After reset, queue should be empty, so flush does nothing
    called = false;
    await dispatcher.flushEvents({} as any, () => {}, {} as ExecutionContext);
    
    // Handler was registered before reset, but queue was cleared
    expect(called).toBe(false);
  });

  it('should enqueue and flush candle events', async () => {
    let candleData: any = null;
    const handler: QSCallable = (args) => {
      candleData = args[0];
      return qsNull();
    };

    dispatcher.registerHandler('onNewCandle', handler);

    const candle: Candle = {
      time: 1700000000,
      open: 1.1000,
      high: 1.1050,
      low: 1.0950,
      close: 1.1030,
      volume: 1000,
    };

    dispatcher.enqueueCandle(candle);
    await dispatcher.flushEvents({} as any, () => {}, {} as ExecutionContext);

    expect(candleData).toBeDefined();
    expect(candleData.fields.get('open')?.value).toBe(1.1000);
    expect(candleData.fields.get('close')?.value).toBe(1.1030);
    expect(candleData.fields.get('high')?.value).toBe(1.1050);
    expect(candleData.fields.get('low')?.value).toBe(1.0950);
    expect(candleData.fields.get('volume')?.value).toBe(1000);
  });

  it('should dispatch events in order: lifecycle, then candle, then timer', async () => {
    const events: string[] = [];

    const candleHandler: QSCallable = () => { events.push('candle'); return qsNull(); };
    const dealHandler: QSCallable = () => { events.push('deal'); return qsNull(); };
    const timerHandler: QSCallable = () => { events.push('timer'); return qsNull(); };

    dispatcher.registerHandler('onNewCandle', candleHandler);
    dispatcher.registerHandler('onFill', dealHandler);
    dispatcher.registerHandler('onTimer', timerHandler);

    dispatcher.enqueueCandle({ time: 1700000000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 });
    dispatcher.enqueueEvent('onFill', {} as any);
    dispatcher.enqueueEvent('onTimer', {} as any);

    await dispatcher.flushEvents({} as any, () => {}, {} as ExecutionContext);

    expect(events).toEqual(['deal', 'candle', 'timer']);
  });
});

describe('dispatchReactiveCandles', async () => {
  let dispatcher: EventDispatcher;

  beforeEach(() => {
    const selection = createSelectionState();
    dispatcher = new EventDispatcher(selection);
  });

  it('fires onCandle with isCurrent=true for completed candles', async () => {
    const received: any[] = [];
    const handler: QSCallable = (args) => {
      received.push(args[0]);
      return qsNull();
    };
    dispatcher.registerHandler('onNewCandle', handler);

    const candles: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100, isCurrent: true },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 200, isCurrent: true },
    ];

    const ctx = {} as ExecutionContext;
    await dispatcher.dispatchReactiveCandles(candles, {} as any, () => {}, ctx);

    expect(received.length).toBe(2);
    expect(received[0].fields.get('isCurrent')?.value).toBe(true);
    expect(received[0].fields.get('close')?.value).toBe(1.5);
    expect(received[1].fields.get('isCurrent')?.value).toBe(true);
  });

  it('skips incomplete candles', async () => {
    const received: any[] = [];
    const handler: QSCallable = (args) => {
      received.push(args[0]);
      return qsNull();
    };
    dispatcher.registerHandler('onNewCandle', handler);

    const candles: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100, isCurrent: true },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 200, isCurrent: true, incomplete: true },
    ];

    const ctx = {} as ExecutionContext;
    await dispatcher.dispatchReactiveCandles(candles, {} as any, () => {}, ctx);

    expect(received.length).toBe(1);
    expect(received[0].fields.get('time')?.value).toBe(1000);
  });

  it('no-ops when no handler registered', async () => {
    const candles: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100, isCurrent: true },
    ];

    // Should not throw
    const ctx = {} as ExecutionContext;
    await expect(
      dispatcher.dispatchReactiveCandles(candles, {} as any, () => {}, ctx)
    ).resolves.not.toThrow();
  });
});

describe('getEventBuiltins', async () => {
  it('should return event builtin definitions', async () => {
    const selection = createSelectionState();
    const dispatcher = new EventDispatcher(selection);
    const builtins = getEventBuiltins(dispatcher);
    
    expect(builtins).toBeDefined();
    expect(Array.isArray(builtins)).toBe(true);
    expect(builtins.length).toBeGreaterThan(0);
    
    // Should have onTick, onFill, etc.
    const names = builtins.map(b => b.name);
    expect(names).toContain('onTick');
    expect(names).toContain('onCandle');
    expect(names).toContain('onNewCandle');
    expect(names).toContain('onFill');
    expect(names).toContain('onPositionOpened');
  });
});
