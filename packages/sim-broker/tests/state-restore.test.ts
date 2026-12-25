// ── Engine state replacement (importState) ──────────────────────────────────────
// importState() swaps the whole run, not just the balances: the broker's cached
// views and the engine's per-bar counters must describe the restored run too.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';
import type { StrategyConfig } from '../src/types.ts';
import { HedgingPosition } from '../src/strategies/position-strategies.ts';
import { BarTouchFill } from '../src/strategies/fill-strategies.ts';
import { NoFee } from '../src/strategies/fee-strategies.ts';
import { SimpleMargin } from '../src/strategies/margin-strategies.ts';

const T0 = 1_736_150_400;

function bar(i: number, close: number, low = close, high = close): Candle {
  return { time: T0 + 60 * i, open: close, high, low, close, volume: 1 };
}

function createBroker(): SimBroker {
  return new SimBroker({
    symbol: 'XAUUSD', initialCapital: 10_000, spread: 0,
    fill: new BarTouchFill(), fee: new NoFee(), margin: new SimpleMargin(),
    position: new HedgingPosition(), config: { leverage: 100 },
  });
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 10_000,
    leverage: 100,
    slippage: 0,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  });
  engine.setExecutionMode('backtest');
  return engine;
}

/** A run whose single market entry filled at 200 on bar 1. */
function runAt200(): SimBroker {
  const broker = createBroker();
  broker.beginBar(bar(0, 200), 0);
  broker.trade.buy({ symbol: 'XAUUSD', qty: 1 });
  broker.beginBar(bar(1, 200), 1);
  return broker;
}

function snapshotOf(broker: SimBroker): ReturnType<SimEngine['exportState']> {
  return JSON.parse(JSON.stringify(broker.engine_.exportState()));
}

describe('fills cache after state replacement', () => {
  it('reports the restored fills, not a mix of both runs', () => {
    const broker = createBroker();
    broker.beginBar(bar(0, 100), 0);
    broker.trade.buy({ symbol: 'XAUUSD', qty: 1 });
    broker.beginBar(bar(1, 100), 1);
    expect(broker.trade.fills().map(f => f.price)).toEqual([100]);

    broker.engine_.importState(snapshotOf(runAt200()));

    const fills = broker.trade.fills();
    expect(fills.map(f => f.price)).toEqual([200]);
    expect(fills.map(f => f.id)).toEqual(['trade-1-1']);
  });
});

describe('quotes after state replacement', () => {
  it('drops the replaced forming bar and quotes the restored lastBar', () => {
    const broker = createBroker();
    broker.beginBar(bar(0, 100), 0);
    broker.trade.buy({ symbol: 'XAUUSD', qty: 1 });
    broker.beginBar(bar(1, 100), 1);
    expect(broker.trade.bid()).toBeCloseTo(100, 10);

    broker.engine_.importState(snapshotOf(runAt200()));

    expect(broker.trade.formingCandle()).toBeNull();
    expect(broker.trade.bid()).toBeCloseTo(200, 10);
    expect(broker.trade.ask()).toBeCloseTo(200, 10);
    expect(broker.trade.account().equity).toBeCloseTo(10_000, 10);
  });
});

describe('bar processing counter after state replacement', () => {
  it('restores lastProcessedBarIndex so the next bar is not skipped as a duplicate', () => {
    const engine = createEngine();
    engine.beginBar(bar(0, 100), 0);
    engine.order('stp', 'buy', 1, 'fixed', undefined, 101);
    for (let i = 1; i <= 3; i++) engine.beginBar(bar(i, 100), i);

    const saved = JSON.parse(JSON.stringify(engine.exportState()));
    expect(saved.lastProcessedBarIndex).toBe(3);

    // The run continues past the snapshot, then rolls back to it.
    engine.beginBar(bar(4, 100), 4);
    engine.beginBar(bar(5, 100), 5);
    engine.importState(saved);

    engine.beginBar(bar(5, 102, 100, 103), 5);
    expect(engine.getOpenTradeCount()).toBe(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(102, 10);
  });

  it('falls back to currentBarIndex for snapshots written before the field existed', () => {
    const engine = createEngine();
    engine.beginBar(bar(0, 100), 0);
    engine.order('stp', 'buy', 1, 'fixed', undefined, 101);
    for (let i = 1; i <= 3; i++) engine.beginBar(bar(i, 100), i);

    const saved = JSON.parse(JSON.stringify(engine.exportState()));
    delete saved.lastProcessedBarIndex;
    engine.beginBar(bar(4, 100), 4);
    engine.importState(saved);

    engine.beginBar(bar(4, 102, 100, 103), 4);
    expect(engine.getOpenTradeCount()).toBe(1);
  });
});

describe('stop-out counter after state replacement', () => {
  const overrides: Partial<StrategyConfig> = {
    initialCapital: 100,
    leverage: 2,
    executionOverrides: { fee_model: 'none', fill_model: 'bar-touch', margin_model: 'simple', stop_out_level: 80 },
  };

  it('keeps the stop-outs already fired by the restored run', () => {
    const engine = createEngine(overrides);
    engine.beginBar(bar(0, 100), 0);
    engine.order('entry', 'buy', 2, 'fixed');
    engine.beginBar(bar(1, 100), 1);
    engine.beginBar(bar(2, 75, 75), 2); // equity 50 vs margin 75 → stop-out

    const saved = JSON.parse(JSON.stringify(engine.exportState()));
    expect(saved.stopOutCount).toBe(1);

    const restored = createEngine(overrides);
    restored.importState(saved);
    expect(restored.finalize().stopOutCount).toBe(1);
  });
});

describe('activity counters after state replacement', () => {
  /** 30 of cash and a 0.01-lot gold order that needs 30.01 once the price moves. */
  function createTightBroker(): SimBroker {
    return new SimBroker({
      symbol: 'XAUUSD', initialCapital: 30, spread: 0, config: { leverage: 100 },
      position: new HedgingPosition(), margin: new SimpleMargin(), fee: new NoFee(), fill: new BarTouchFill(),
    });
  }

  it('keeps the orders the restored run already placed', () => {
    for (const resume of [false, true]) {
      let broker = createTightBroker();
      broker.setExecutionMode('forwardtest');
      broker.beginBar(bar(0, 3000), 0);
      broker.trade.buy({ symbol: 'XAUUSD', size: { lots: 0.01 } });
      if (resume) {
        const saved = JSON.parse(JSON.stringify(broker.engine_.exportState()));
        broker = createTightBroker();
        broker.engine_.importState(saved);
      }
      broker.beginBar(bar(1, 3001), 1);

      const { activity } = broker.engine_.finalize();
      expect(
        [activity.ordersPlaced.total, activity.rejected.total, activity.fills.total],
        `resume=${resume}`,
      ).toEqual([1, 1, 0]);
    }
  });

  it('falls back to zero for snapshots written before the field existed', () => {
    const broker = createBroker();
    broker.beginBar(bar(0, 100), 0);
    broker.trade.buy({ symbol: 'XAUUSD', qty: 1 });
    const saved = snapshotOf(broker);
    delete saved.activity;

    const restored = createBroker();
    restored.engine_.importState(saved);
    expect(restored.engine_.finalize().activity.ordersPlaced.total).toBe(0);
  });
});