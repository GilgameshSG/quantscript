// ── Spread Model Tests ─────────────────────────────────────────────────────────
// Verifies the first-class spread concept: with config.spread > 0 the candle
// series is treated as bid or mid (config.candlePrice) and every fill path is
// side-aware — buys execute against the ask series, sells against the bid
// series, exits on the opposite side of the position.

import { describe, it, expect } from 'vitest';
import { SimEngine } from '@quantscript/sim-broker';
import { parse } from '../src/parser.ts';
import { extractSimEngineConfigFromBrokerDecl } from '../src/strategy-config.ts';
import type { Candle } from '../src/types.ts';
import type { StrategyConfig } from '../src/trading/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/trading/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return {
    time: 1000000,
    open: 100,
    high: 110,
    low: 90,
    close: 100,
    volume: null,
    ...overrides,
  };
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  const config: Partial<StrategyConfig> = {
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100_000,
    slippage: 0,
    leverage: 100,
    ...overrides,
    executionStrategy: 'bar-match-hedging' as any,
  };
  const engine = new SimEngine(config);
  engine.setExecutionMode('backtest');
  return engine;
}

// ── Market Fills ─────────────────────────────────────────────────────────────────

describe('Spread — market fills', () => {
  it('mid convention: buy fills at open + s/2, sell at open − s/2', () => {
    const engine = createEngine({ spread: 0.5, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 1, 'fixed');
    engine.order('short-1', 'sell', 1, 'fixed');
    engine.beginBar(makeBar(), 1);

    const trades = engine.getOpenTrades();
    expect(trades).toHaveLength(2);
    const long = trades.find(t => t.direction === 'buy')!;
    const short = trades.find(t => t.direction === 'sell')!;
    expect(long.entryPrice).toBeCloseTo(100.25, 10);  // ask open
    expect(short.entryPrice).toBeCloseTo(99.75, 10);  // bid open
  });

  it('bid convention: buy fills at open + s, sell at open (candle is bid)', () => {
    const engine = createEngine({ spread: 0.5, candlePrice: 'bid' });
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 1, 'fixed');
    engine.order('short-1', 'sell', 1, 'fixed');
    engine.beginBar(makeBar(), 1);

    const trades = engine.getOpenTrades();
    const long = trades.find(t => t.direction === 'buy')!;
    const short = trades.find(t => t.direction === 'sell')!;
    expect(long.entryPrice).toBeCloseTo(100.5, 10);
    expect(short.entryPrice).toBeCloseTo(100, 10);
  });

  it('slippage stacks on top of the spread for market fills', () => {
    // slippage 10 ticks = 0.10 on top of ask
    const engine = createEngine({ spread: 0.5, candlePrice: 'mid', slippage: 10 });
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(), 1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(100.35, 10); // 100 + 0.25 + 0.10
  });
});

// ── Limit Fills ──────────────────────────────────────────────────────────────────

describe('Spread — limit fills', () => {
  it('buy limit does NOT fill when only the raw candle touches (ask stays above limit)', () => {
    // spread 1 mid → askOff 0.5. Limit 99: needs raw low ≤ 98.5.
    const engine = createEngine({ spread: 1, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('buy-lim', 'buy', 1, 'fixed', 99);

    // Raw low 98.8 touches 99, but ask low = 99.3 does not.
    engine.beginBar(makeBar({ open: 100, high: 101, low: 98.8, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);
    expect(engine.getPendingOrders()).toHaveLength(1);

    // Raw low 98.4 → ask low 98.9 ≤ 99 → fills at the limit.
    engine.beginBar(makeBar({ open: 100, high: 101, low: 98.4, close: 100 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(99, 10);
  });

  it('sell limit fills on the bid series (mid: raw high must exceed limit + s/2)', () => {
    const engine = createEngine({ spread: 1, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('sell-lim', 'sell', 1, 'fixed', 101);

    // Raw high 101.3 → bid high 100.8 < 101 → no fill.
    engine.beginBar(makeBar({ open: 100, high: 101.3, low: 99, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);

    // Raw high 101.6 → bid high 101.1 ≥ 101 → fills at the limit.
    engine.beginBar(makeBar({ open: 100, high: 101.6, low: 99, close: 100 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(101, 10);
  });
});

// ── Stop Fills ───────────────────────────────────────────────────────────────────

describe('Spread — stop fills', () => {
  it('buy stop triggers early via the ask series and fills at the stop price', () => {
    // spread 1 mid → askOff 0.5. Stop 105: triggers when raw high ≥ 104.5.
    const engine = createEngine({ spread: 1, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('buy-stop', 'buy', 1, 'fixed', undefined, 105);

    // Raw high 104.2 → ask high 104.7 < 105 → no trigger.
    engine.beginBar(makeBar({ open: 100, high: 104.2, low: 99, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(0);

    // Raw high 104.7 → ask high 105.2 ≥ 105 → fills at max(askOpen, 105) = 105.
    engine.beginBar(makeBar({ open: 100, high: 104.7, low: 99, close: 100 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(105, 10);
  });

  it('buy stop gap-through fills at the ask open (worse than the stop)', () => {
    const engine = createEngine({ spread: 1, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('buy-stop', 'buy', 1, 'fixed', undefined, 105);

    // Gap up: raw open 106 → ask open 106.5 > 105 → fill at 106.5.
    engine.beginBar(makeBar({ open: 106, high: 108, low: 105.5, close: 107 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(106.5, 10);
  });

  it('sell stop triggers on the bid series (mid: raw low must break stop + s/2)', () => {
    const engine = createEngine({ spread: 1, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('sell-stop', 'sell', 1, 'fixed', undefined, 95);

    // Raw low 95.3 → bid low 94.8 ≤ 95 → triggers, fills at min(bidOpen, 95) = 95.
    engine.beginBar(makeBar({ open: 100, high: 101, low: 95.3, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(95, 10);
  });
});

// ── Exits ────────────────────────────────────────────────────────────────────────

describe('Spread — exits execute on the opposite side', () => {
  it('long TP requires the bid to reach the target', () => {
    // spread 1 mid: long entry at ask, TP at absolute 110 needs raw high ≥ 110.5.
    const engine = createEngine({ spread: 1, candlePrice: 'mid' });
    engine.beginBar(makeBar({ open: 100, high: 100.5, low: 99.5, close: 100 }), 0);
    engine.order('long-1', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);

    engine.beginBar(makeBar({ open: 100, high: 100.5, low: 99.5, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBeCloseTo(100.5, 10); // ask open

    // Raw high 110.2 → bid high 109.7 < 110 → still open.
    engine.beginBar(makeBar({ open: 109, high: 110.2, low: 108, close: 109.5 }), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // Raw high 110.6 → bid high 110.1 ≥ 110 → TP fills at 110.
    engine.beginBar(makeBar({ open: 109, high: 110.6, low: 108, close: 110 }), 3);
    expect(engine.getOpenTrades()).toHaveLength(0);
    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].exitPrice).toBeCloseTo(110, 10);
  });

  it('short close via market order pays the ask', () => {
    const engine = createEngine({ spread: 0.4, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('short-1', 'sell', 1, 'fixed');
    engine.beginBar(makeBar(), 1);
    const short = engine.getOpenTrades()[0];
    expect(short.entryPrice).toBeCloseTo(99.8, 10); // bid open

    engine.closeByTicket(short.seqId);
    engine.beginBar(makeBar(), 2);
    expect(engine.getOpenTrades()).toHaveLength(0);
    const closed = engine.finalize().closedTrades;
    expect(closed[0].exitPrice).toBeCloseTo(100.2, 10); // ask open
  });

  it('round-trip market buy + close on flat bars loses exactly one spread', () => {
    const engine = createEngine({ spread: 0.4, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(), 1);
    const long = engine.getOpenTrades()[0];
    expect(long.entryPrice).toBeCloseTo(100.2, 10); // ask

    engine.closeByTicket(long.seqId);
    engine.beginBar(makeBar(), 2);
    const closed = engine.finalize().closedTrades[0];
    expect(closed.exitPrice).toBeCloseTo(99.8, 10); // bid
    expect(closed.exitPrice! - closed.entryPrice).toBeCloseTo(-0.4, 10); // −spread
  });

  it('floating PnL marks open positions at the exit-side price', () => {
    const engine = createEngine({ spread: 0.4, candlePrice: 'mid' });
    engine.beginBar(makeBar(), 0);
    engine.order('long-1', 'buy', 1, 'fixed');
    engine.beginBar(makeBar(), 1);
    // Entry 100.2 (ask); mark at bid close = 99.8 → floating −0.4.
    expect(engine.getOpenProfit(makeBar())).toBeCloseTo(-0.4, 10);
  });

  it('exact touch on a spread-shifted price still triggers (#119)', () => {
    // EURUSD bid convention: ask = candle + 0.00008. Raw low 1.06722 gives an
    // ask low of 1.0673000000000001, which must hit a 1.06730 short target.
    const engine = createEngine({ spread: 0.00008, candlePrice: 'bid' });
    const eur = (open: number, low = open) =>
      makeBar({ open, high: open, low, close: open });

    engine.beginBar(eur(1.06795), 0);
    engine.order('short-touch', 'sell', 1000, 'fixed', undefined, undefined, undefined, undefined, undefined, 'EURUSD', 1.06876, 1.06730);
    engine.beginBar(eur(1.06795), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);

    // One point short of the level (ask low 1.0673100000000001) stays open.
    engine.beginBar(eur(1.06795, 1.06723), 2);
    expect(engine.getOpenTrades()).toHaveLength(1);

    engine.beginBar(eur(1.06795, 1.06722), 3);
    expect(engine.getOpenTrades()).toHaveLength(0);
    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].exitPrice).toBeCloseTo(1.0673, 10);
  });
});

// ── Regression: spread = 0 keeps current behavior ────────────────────────────────

describe('Spread — zero-spread regression', () => {
  it('fills are identical to the raw candle series when spread is 0', () => {
    const engine = createEngine(); // spread defaults to 0
    engine.beginBar(makeBar(), 0);
    engine.order('long-mkt', 'buy', 1, 'fixed');
    engine.order('buy-lim', 'buy', 1, 'fixed', 99);
    engine.order('buy-stop', 'buy', 1, 'fixed', undefined, 105);

    engine.beginBar(makeBar({ open: 100, high: 105, low: 99, close: 100 }), 1);
    const trades = engine.getOpenTrades();
    expect(trades).toHaveLength(3);
    expect(trades.find(t => t.entryId === 'long-mkt')!.entryPrice).toBe(100);
    expect(trades.find(t => t.entryId === 'buy-lim')!.entryPrice).toBe(99);
    expect(trades.find(t => t.entryId === 'buy-stop')!.entryPrice).toBe(105);
  });
});

// ── Config Parsing ───────────────────────────────────────────────────────────────

describe('Spread — broker(sim) config parsing', () => {
  it('extracts spread and candle_price from the config object', () => {
    const source = `candles({ symbol: "XAUUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { spread: 0.35, candle_price: "bid" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.spread).toBe(0.35);
    expect(config.candlePrice).toBe('bid');
  });

  it('rejects negative spread and unknown candle_price values', () => {
    const source = `candles({ symbol: "XAUUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { spread: -1, candle_price: "ask" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.spread).toBeUndefined();
    expect(config.candlePrice).toBeUndefined();
  });

  it('defaults leave spread at 0 and candlePrice at mid', () => {
    expect(DEFAULT_STRATEGY_CONFIG.spread).toBe(0);
    expect(DEFAULT_STRATEGY_CONFIG.candlePrice).toBe('mid');
  });
});
