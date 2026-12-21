// ── Bar-wake spread awareness ───────────────────────────────────────────────────
// The bar-wake model prices everything off the bar close, so the close it uses
// must be the side the order executes against: buys on ask, sells on bid — the
// same quotes trade.ask()/trade.bid() give a live strategy at the wake.

import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

const T0 = 1_735_689_600;

function bar(i: number, close: number, low = close, high = close): Candle {
  return { time: T0 + 900 * i, open: close, high, low, close, volume: null };
}

function wakeEngine(overrides?: Partial<StrategyConfig>, log?: (m: string) => void): SimEngine {
  const engine = new SimEngine(
    {
      ...DEFAULT_STRATEGY_CONFIG,
      initialCapital: 10_000,
      leverage: 100,
      slippage: 0,
      executionStrategy: 'bar-wake-hedging',
      ...overrides,
    },
    log ? (m) => log(m) : undefined,
  );
  engine.setExecutionMode('backtest');
  return engine;
}

describe('bar-wake market orders pay the spread', () => {
  it('round trip at an unchanged close costs the full spread, not zero', () => {
    const engine = wakeEngine({ spread: 0.5 });
    engine.beginBar(bar(0, 100), 0);
    engine.order('entry', 'buy', 1, 'fixed');
    engine.beginBar(bar(1, 100), 1);

    const trade = engine.getOpenTrades()[0];
    expect(trade.entryPrice).toBeCloseTo(100.25, 10); // ask = mid + spread/2
    // Marked at the bid side, so an unchanged close already shows the cost.
    expect(engine.getOpenProfit(bar(1, 100))).toBeCloseTo(-0.5, 10);

    engine.closeByTicket(trade.seqId);
    engine.beginBar(bar(2, 100), 2);

    expect(engine.getClosedTradeCount()).toBe(1);
    expect(engine.getClosedTradeExitPrice(0)).toBeCloseTo(99.75, 10); // bid = mid - spread/2
    expect(engine.getClosedTradeProfit(0)).toBeCloseTo(-0.5, 10);
  });

  it('bid candles: buys pay the whole spread, sells close at the candle', () => {
    const engine = wakeEngine({ spread: 0.5, candlePrice: 'bid' });
    engine.beginBar(bar(0, 100), 0);
    engine.order('entry', 'buy', 1, 'fixed');
    engine.beginBar(bar(1, 100), 1);
    const trade = engine.getOpenTrades()[0];
    expect(trade.entryPrice).toBeCloseTo(100.5, 10);

    engine.closeByTicket(trade.seqId);
    engine.beginBar(bar(2, 100), 2);
    expect(engine.getClosedTradeExitPrice(0)).toBeCloseTo(100, 10);
    expect(engine.getClosedTradeProfit(0)).toBeCloseTo(-0.5, 10);
  });

  it('bracket take-profit is measured from the ask entry and hit at the bid', () => {
    const engine = wakeEngine({ spread: 0.5 });
    engine.beginBar(bar(0, 100), 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110.25);
    engine.beginBar(bar(1, 100), 1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(100.25, 10);

    // bid 110.25 reaches the target exactly; the raw close 110.5 overshoots it.
    engine.beginBar(bar(2, 110.5, 100, 110.6), 2);
    expect(engine.getClosedTradeCount()).toBe(1);
    expect(engine.getClosedTradeExitPrice(0)).toBeCloseTo(110.25, 10);
    expect(engine.getClosedTradeProfit(0)).toBeCloseTo(10, 10);
  });
});

describe('bar-wake pending orders trigger on the execution side', () => {
  it('buy limit does not fill when only the raw close is below the limit', () => {
    const engine = wakeEngine({ spread: 0.5 });
    engine.beginBar(bar(0, 100), 0);
    engine.order('lim', 'buy', 1, 'fixed', 99.5);
    // close 99.4 → ask 99.65, still above the 99.5 limit.
    engine.beginBar(bar(1, 99.4, 99.3, 99.5), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);
    expect(engine.getPendingOrders()).toHaveLength(1);

    // close 99.2 → ask 99.45 crosses the limit and fills at the ask.
    engine.beginBar(bar(2, 99.2, 99.1, 99.3), 2);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(99.45, 10);
  });

  it('buy stop fills when the ask crosses even though the raw close is below', () => {
    const engine = wakeEngine({ spread: 0.5 });
    engine.beginBar(bar(0, 100), 0);
    engine.order('stp', 'buy', 1, 'fixed', undefined, 100.5);
    // close 100.4 → ask 100.65 crosses the stop.
    engine.beginBar(bar(1, 100.4, 100.3, 100.5), 1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(100.65, 10);
  });

  it('sell limit needs the bid, not the raw close', () => {
    const engine = wakeEngine({ spread: 0.5 });
    engine.beginBar(bar(0, 100), 0);
    engine.order('lim', 'sell', 1, 'fixed', 99.5);
    // close 99.4 → bid 99.15, below the 99.5 sell limit.
    engine.beginBar(bar(1, 99.4, 99.3, 99.5), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);

    // close 99.8 → bid 99.55 crosses and fills at the bid.
    engine.beginBar(bar(2, 99.8, 99.7, 99.9), 2);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(99.55, 10);
  });

  it('sell stop needs the bid, not the raw close', () => {
    const engine = wakeEngine({ spread: 0.5 });
    engine.beginBar(bar(0, 100), 0);
    engine.order('stp', 'sell', 1, 'fixed', undefined, 99);
    // close 99.4 → bid 99.15, still above the 99 stop.
    engine.beginBar(bar(1, 99.4, 99.3, 99.5), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);

    // close 98.9 → bid 98.65 crosses and fills at the bid.
    engine.beginBar(bar(2, 98.9, 98.8, 99), 2);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(98.65, 10);
  });
});

describe('bar-wake exact touches survive spread float dust', () => {
  it('take-profit at 1.1866 fires when the bid lands 1 ULP below it', () => {
    const engine = wakeEngine({ spread: 0.00008 });
    engine.beginBar(bar(0, 1.18), 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'EURUSD', 0.5);
    engine.beginBar(bar(1, 1.1805), 1);

    const exit = engine.getPendingExits()[0];
    expect(exit).toBeDefined();
    exit.limitPrice = 1.1866;

    // bid = 1.18664 - 0.00004 = 1.1865999999999999
    engine.beginBar(bar(2, 1.18664, 1.18, 1.1867), 2);
    expect(engine.getClosedTradeCount()).toBe(1);
    expect(engine.getClosedTradeExitPrice(0)).toBeCloseTo(1.1866, 10);
  });

  it('trailing stop arms from the bid close and fires through 1 ULP of dust', () => {
    const engine = wakeEngine({ spread: 0.00002 });
    engine.beginBar(bar(0, 1.18), 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, 'EURUSD', 0.5);
    engine.beginBar(bar(1, 1.1805), 1);

    const exit = engine.getPendingExits()[0];
    exit.trailPoints = 100; // 100 points on EURUSD = 0.001

    // bid 1.1809899999999998 - 0.001 = 1.1799899999999999 (not the raw 1.18)
    engine.beginBar(bar(2, 1.181, 1.18, 1.1811), 2);
    expect(exit.trailingStopPrice).toBeCloseTo(1.17999, 10);
    expect(engine.getClosedTradeCount()).toBe(0);

    // bid = 1.18 - 0.00001 = 1.17999, a hair above the armed stop.
    engine.beginBar(bar(3, 1.18, 1.1799, 1.1801), 3);
    expect(engine.getClosedTradeCount()).toBe(1);
    expect(engine.getClosedTradeExitPrice(0)).toBeCloseTo(1.17999, 10);
  });
});

describe('spread warning names the models that honor it', () => {
  it('bar-wake no longer warns that spread is ignored', () => {
    const warnings: string[] = [];
    const engine = wakeEngine({ spread: 0.5 }, (m) => warnings.push(m));
    engine.beginBar(bar(0, 100), 0);
    engine.order('entry', 'buy', 1, 'fixed');
    engine.beginBar(bar(1, 100), 1);
    expect(warnings.filter(w => w.includes('spread ignored'))).toHaveLength(0);
  });

  it('bar-close still warns because it prices off the raw candle', () => {
    const warnings: string[] = [];
    const engine = new SimEngine(
      { ...DEFAULT_STRATEGY_CONFIG, initialCapital: 10_000, leverage: 100, spread: 0.5, executionStrategy: 'bar-match-hedging', executionOverrides: { fill_model: 'bar-close' } },
      (m) => warnings.push(m),
    );
    engine.setExecutionMode('backtest');
    engine.beginBar(bar(0, 100), 0);
    engine.beginBar(bar(1, 100), 1);
    expect(warnings.some(w => w.includes('spread ignored'))).toBe(true);
  });
});