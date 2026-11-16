import { describe, it, expect } from 'vitest';
import { SimEngine } from '@quantscript/sim-broker';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import type { StrategyConfig } from '../src/trading/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/trading/types.ts';
import { LogLevel } from '../src/logger.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const T0 = 1000000; // main bars are 15m (900s) apart; sub-bars 60s apart

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return {
    time: T0,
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
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  };
  return new SimEngine(config);
}

// ── Intrabar fill simulation (SimEngine.beginBar with sub-bars) ──────────────────

describe('SimEngine intrabar fill simulation', () => {
  it('limit order fills on the exact sub-bar that touches the price', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    engine.beginBar(makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
    engine.order('lim', 'buy', 1, 'fixed', 95);

    const main1 = makeBar({ time: T0 + 900, open: 100, high: 101, low: 94, close: 96 });
    const subs1 = [
      makeBar({ time: T0 + 900, open: 100, high: 101, low: 99.5, close: 100 }),
      makeBar({ time: T0 + 960, open: 94.5, high: 96, low: 94, close: 95.5 }),   // touches 95 here
      makeBar({ time: T0 + 1020, open: 95.5, high: 96, low: 95, close: 96 }),
    ];
    engine.beginBar(main1, 1, subs1);

    const open = engine.getOpenTrades();
    expect(open).toHaveLength(1);
    // Sub-bar opened below the limit → fill at the sub-bar open, not the limit
    expect(open[0].entryPrice).toBe(94.5);
    expect(open[0].entryBar).toBe(1);

    // Coarse engine on the same main bar fills at min(main open 100, limit 95) = 95
    const coarse = createEngine();
    coarse.setExecutionMode('backtest');
    coarse.beginBar(makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
    coarse.order('lim', 'buy', 1, 'fixed', 95);
    coarse.beginBar(main1, 1);
    expect(coarse.getOpenTrades()[0].entryPrice).toBe(95);
  });

  it('SL and TP inside one main bar resolve by the actual sub-bar sequence', () => {
    // Entry at 100 with SL 95 / TP 110. Main bar 2 touches both levels
    // (h 110.5, l 94.5) but the 1m path hits TP minutes before the SL level.
    const scenario = (withIntrabars: boolean) => {
      const engine = createEngine();
      engine.setExecutionMode('backtest');
      engine.beginBar(makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      engine.order('both', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

      const main1 = makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 99.5, close: 100 });
      engine.beginBar(main1, 1, withIntrabars ? [main1] : undefined); // market entry fills at 100 either way
      expect(engine.getOpenTrades()[0].entryPrice).toBe(100);

      const main2 = makeBar({ time: T0 + 1800, open: 100, high: 110.5, low: 94.5, close: 95 });
      const subs2 = [
        makeBar({ time: T0 + 1800, open: 100, high: 110.5, low: 100, close: 110 }),   // TP hit first
        makeBar({ time: T0 + 1860, open: 109.5, high: 109.5, low: 94.5, close: 95 }), // SL level only later
      ];
      engine.beginBar(main2, 2, withIntrabars ? subs2 : undefined);
      return engine;
    };

    const intrabar = scenario(true);
    const exits = intrabar.getEvents().filter(e => e.kind === 'exit_filled');
    expect(exits).toHaveLength(1);
    expect(exits[0].price).toBe(110); // TP won by sequence
    expect(intrabar.getOpenTrades()).toHaveLength(0);
    const closed = intrabar.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].exitPrice).toBe(110);
    expect(closed[0].grossPnl).toBe(10);

    // Coarse single-bar processing resolves the same bar to the SL first
    const coarse = scenario(false);
    const coarseExits = coarse.getEvents().filter(e => e.kind === 'exit_filled');
    expect(coarseExits[0].price).toBe(95);
  });

  it('bracket SL created by a mid-bar entry can trigger later in the same main bar', () => {
    const main1 = makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 94.5, close: 95 });
    const subs1 = [
      makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 99.5, close: 100 }),
      makeBar({ time: T0 + 960, open: 99, high: 99.5, low: 97.5, close: 98 }),   // limit 98 fills here
      makeBar({ time: T0 + 1020, open: 98, high: 98.2, low: 94.5, close: 95 }),  // its SL 95 triggers here
    ];

    const engine = createEngine();
    engine.setExecutionMode('backtest');
    engine.beginBar(makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
    engine.order('entry', 'buy', 1, 'fixed', 98, undefined, undefined, undefined, undefined, undefined, 95);
    engine.beginBar(main1, 1, subs1);

    expect(engine.getOpenTrades()).toHaveLength(0);
    const exits = engine.getEvents().filter(e => e.kind === 'exit_filled');
    expect(exits).toHaveLength(1);
    expect(exits[0].price).toBe(95);
    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].entryPrice).toBe(98);
    expect(closed[0].entryBar).toBe(1);
    expect(closed[0].exitBar).toBe(1); // entry and exit within the same main bar

    // Coarse: entry fills on the main bar, but the bracket cannot trigger until the next bar
    const coarse = createEngine();
    coarse.setExecutionMode('backtest');
    coarse.beginBar(makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
    coarse.order('entry', 'buy', 1, 'fixed', 98, undefined, undefined, undefined, undefined, undefined, 95);
    coarse.beginBar(main1, 1);
    expect(coarse.getOpenTrades()).toHaveLength(1);
  });

  it('trailing stop ratchets per sub-bar and triggers intra-bar', () => {
    const run = (withIntrabars: boolean) => {
      const engine = createEngine();
      engine.setExecutionMode('backtest');
      engine.beginBar(makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      engine.order('trail', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90);
      engine.beginBar(makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 99.5, close: 100 }), 1);

      // Convert the bracket SL into a trailing stop: 100 points * TICK_SIZE 0.01 = 1.0
      const exit = engine.getPendingExits()[0];
      expect(exit).toBeDefined();
      exit.trailPoints = 100;

      const main2 = makeBar({ time: T0 + 1800, open: 104, high: 105, low: 103.5, close: 104 });
      const subs2 = [
        makeBar({ time: T0 + 1800, open: 104, high: 105, low: 103.5, close: 104.5 }),   // ratchets stop to 105-1=104
        makeBar({ time: T0 + 1860, open: 104.5, high: 104.6, low: 103.8, close: 104 }), // low 103.8 ≤ 104 → exit
      ];
      engine.beginBar(main2, 2, withIntrabars ? subs2 : undefined);
      return engine;
    };

    const intrabar = run(true);
    const exits = intrabar.getEvents().filter(e => e.kind === 'exit_filled');
    expect(exits).toHaveLength(1);
    expect(exits[0].price).toBe(104);
    expect(intrabar.getOpenTrades()).toHaveLength(0);

    // Coarse: the trailing level is only established at the END of bar 2 → still open
    const coarse = run(false);
    expect(coarse.getOpenTrades()).toHaveLength(1);
  });

  it('beginBar without intrabars (or with an empty array) matches baseline behavior', () => {
    const bars = [
      makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }),
      makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 94.5, close: 96 }),
      makeBar({ time: T0 + 1800, open: 96, high: 111, low: 95.5, close: 110 }),
      makeBar({ time: T0 + 2700, open: 110, high: 110.5, low: 109, close: 110 }),
    ];
    const run = (empty: boolean) => {
      const engine = createEngine();
      engine.setExecutionMode('backtest');
      engine.beginBar(bars[0], 0, empty ? [] : undefined);
      engine.order('lim', 'buy', 1, 'fixed', 95, undefined, undefined, undefined, undefined, undefined, 90, 110);
      for (let i = 1; i < bars.length; i++) engine.beginBar(bars[i], i, empty ? [] : undefined);
      return engine.finalize();
    };

    const baseline = run(false);
    const withEmpty = run(true);
    expect(baseline.closedTrades).toHaveLength(1);
    expect(withEmpty.closedTrades).toEqual(baseline.closedTrades);
    expect(withEmpty.equityCurve).toEqual(baseline.equityCurve);
    expect(withEmpty.finalEquity).toBe(baseline.finalEquity);
  });

  it('non-bar-touch fill model ignores intrabars with a single WARN', () => {
    const warns: string[] = [];
    const engine = new SimEngine(
      {
        ...DEFAULT_STRATEGY_CONFIG,
        slippage: 0,
        executionStrategy: 'bar-match-hedging',
        executionOverrides: { fill_model: 'bar-close' },
      },
      (msg, level) => { if (level === LogLevel.WARN) warns.push(msg); },
    );
    engine.setExecutionMode('backtest');

    engine.beginBar(
      makeBar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0,
      [makeBar({ time: T0, open: 100, high: 100.5, low: 99.5, close: 100 })],
    );
    engine.order('mkt', 'buy', 1, 'fixed');
    engine.beginBar(
      makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 99.5, close: 100.2 }), 1,
      [makeBar({ time: T0 + 900, open: 100, high: 100.5, low: 99.5, close: 100.2 })],
    );
    engine.beginBar(
      makeBar({ time: T0 + 1800, open: 100.2, high: 100.5, low: 99.5, close: 100.1 }), 2,
      [makeBar({ time: T0 + 1800, open: 100.2, high: 100.5, low: 99.5, close: 100.1 })],
    );

    const intrabarWarns = warns.filter(w => w.includes('fill_timeframe ignored'));
    expect(intrabarWarns).toHaveLength(1); // warned once, not per bar
    expect(engine.getOpenTrades()).toHaveLength(1); // coarse main-bar processing still fills the order
  });

  it('produces exactly one equity snapshot per main bar with intrabars', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');
    for (let i = 0; i < 4; i++) {
      const t = T0 + i * 900;
      const subs = [0, 60, 120].map(off =>
        makeBar({ time: t + off, open: 100, high: 100.5, low: 99.5, close: 100 }));
      engine.beginBar(makeBar({ time: t, open: 100, high: 100.5, low: 99.5, close: 100 }), i, subs);
    }
    const result = engine.finalize();
    expect(result.equityCurve).toHaveLength(4);
    expect(result.equityCurve.map(s => s.barIndex)).toEqual([0, 1, 2, 3]);
  });
});

// ── Interpreter integration (fill_timeframe + setFillCandles) ────────────────────

const P0 = 1700000000;

function makeSeries(candles: Candle[], timeframe: string): CandleSeries {
  return {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe,
    source: 'test',
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

const primaryBars: Candle[] = [
  { time: P0, open: 100, high: 101, low: 99, close: 100, volume: 1000 },
  { time: P0 + 900, open: 100, high: 100.5, low: 94, close: 96, volume: 1000 },
  { time: P0 + 1800, open: 96, high: 97, low: 93.5, close: 96, volume: 1000 },
  { time: P0 + 2700, open: 96, high: 97, low: 95.5, close: 96.5, volume: 1000 },
];

// 1m coverage for main bars 0, 1 and 3 — main bar 2 is a deliberate data gap.
const fillBars: Candle[] = [
  { time: P0, open: 100, high: 100.6, low: 99.4, close: 100, volume: 250 },
  { time: P0 + 900, open: 100, high: 100.5, low: 99.5, close: 100, volume: 250 },
  { time: P0 + 960, open: 94.5, high: 96, low: 94, close: 95.5, volume: 250 },
  { time: P0 + 1020, open: 95.5, high: 96, low: 95, close: 96, volume: 250 },
  { time: P0 + 2700, open: 96, high: 97, low: 95.5, close: 96.5, volume: 250 },
];

const INTRABAR_SCRIPT = `
  mode({ mode_type: 'backtest', script_name: 'intrabar-test' });
  candles({ symbol: "TEST", resolution: "15m", bars: 4 });
  broker({ adapter: "sim", config: { fill_timeframe: "1m" } });
  var placed = 0;
  event.onCandle((frame) => {
    if (placed < 1) {
      placed = 1;
      trade.buyLimit({ symbol: "TEST", qty: 1, price: 95 });
      trade.buyLimit({ symbol: "TEST", qty: 1, price: 93.8 });
    }
  });
`;

async function runIntrabarScript(source: string, primary: Candle[], fill?: Candle[]) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);
  const logs: { message: string; level: LogLevel }[] = [];
  const interpreter = new QuantScriptInterpreter({
    log: (message, level) => logs.push({ message, level }),
    isAborted: () => false,
  });
  interpreter.getFrameModel().setCandles(makeSeries(primary, '15m'));
  if (fill) interpreter.setFillCandles(makeSeries(fill, '1m'));
  const result = await interpreter.executeWithDataFrame(ast!, new DataFrame(primary), primary);
  return { result, logs, interpreter };
}

describe('Interpreter integration — fill_timeframe intrabar simulation', () => {
  it('fills limit orders on the 1m path and falls back per-bar on coverage gaps', async () => {
    const { result, logs, interpreter } = await runIntrabarScript(INTRABAR_SCRIPT, primaryBars, fillBars);
    expect(result.errors).toBe(0);

    // Execution finalizes the engine (auto-close at end of data), so assert on
    // the recorded entry fills rather than open trades.
    const engine = interpreter.getTradingEngine()!;
    const fills = engine.getEvents().filter(e => e.kind === 'entry_filled');
    expect(fills).toHaveLength(2);

    // Limit 95: filled intrabar on main bar 1's second sub-bar (open 94.5 < limit)
    expect(fills[0].price).toBe(94.5);
    expect(fills[0].barIndex).toBe(1);

    // Limit 93.8: main bar 2 has no 1m coverage → coarse fallback fills at the limit
    expect(fills[1].price).toBe(93.8);
    expect(fills[1].barIndex).toBe(2);

    // One summary WARN about the coverage gap
    const gapWarns = logs.filter(l => l.level === LogLevel.WARN && l.message.includes('no 1m coverage'));
    expect(gapWarns).toHaveLength(1);
    expect(gapWarns[0].message).toContain('1/4');
  });

  it('warns and runs with coarse fills when fill_timeframe is declared but no fill series loaded', async () => {
    const { result, logs, interpreter } = await runIntrabarScript(INTRABAR_SCRIPT, primaryBars);
    expect(result.errors).toBe(0);

    expect(logs.some(l => l.level === LogLevel.WARN && l.message.includes('no fill series loaded'))).toBe(true);

    // Coarse behavior: limit 95 fills at min(main open 100, 95) = 95 on bar 1
    const engine = interpreter.getTradingEngine()!;
    const fills = engine.getEvents().filter(e => e.kind === 'entry_filled');
    expect(fills).toHaveLength(2);
    expect(fills[0].price).toBe(95);
    expect(fills[0].barIndex).toBe(1);
    expect(fills[1].price).toBe(93.8);
    expect(fills[1].barIndex).toBe(2);
  });

  it('rejects a fill_timeframe that is not finer than the primary timeframe', async () => {
    const badScript = INTRABAR_SCRIPT.replace('fill_timeframe: "1m"', 'fill_timeframe: "1h"');
    let thrown: unknown = null;
    let outcome: Awaited<ReturnType<typeof runIntrabarScript>> | null = null;
    try {
      outcome = await runIntrabarScript(badScript, primaryBars, fillBars);
    } catch (err) {
      thrown = err;
    }
    if (thrown) {
      expect(String(thrown)).toContain('fill_timeframe');
    } else {
      expect(outcome!.result.errors).toBeGreaterThan(0);
    }
  });
});
