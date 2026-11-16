import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import { RunLogger, JsonlSink } from '@quantscript/journal';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const T0 = 1_700_000_000;

function bar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 110, low: 90, close: 100, volume: null, ...overrides };
}

function engine(overrides?: Partial<StrategyConfig>): SimEngine {
  const config: Partial<StrategyConfig> = {
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 1_000_000,
    slippage: 0,
    leverage: 100,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  };
  const eng = new SimEngine(config);
  eng.setExecutionMode('backtest');
  return eng;
}

// ── Test Suite ───────────────────────────────────────────────────────────────────
//
// IMPORTANT timing model:
//   eng.beginBar(barN, N)   → processes bar N (exits → orders → trailing stops)
//   eng.order(...)           → queues order AFTER bar N is processed
//   eng.beginBar(barN+1, …) → queued order fills at barN+1 open; bracket exits created
//   eng.beginBar(barN+2, …) → bracket exits can first trigger here
//
// Fill price model (BarTouchFill):
//   TP (limit, buy):  fill = Math.max(limitPrice, exitBar.open)
//   SL (stop, buy):   fill = Math.min(stopPrice,  exitBar.open)
//   When exitBar.open is beyond the TP/SL level → gap slippage (fill at open).
//   When exitBar.open is on the safe side      → fill at exact TP/SL level.
// ─────────────────────────────────────────────────────────────────────────────────

describe('SimEngine TP/SL Audit', () => {

  // ── 1. Basic bracket TP fill at exact level ──────────────────────────────────
  describe('1. TP fill at exact level (no gap)', () => {
    it('buy TP fills at exactly the limit price when bar reaches it without gap', () => {
      const eng = engine();
      // Bar 0: process (no orders)
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      // Queue buy with TP=110
      eng.order('tp-test', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

      // Bar 1: market fills at open=100; bracket TP created at 110
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].entryPrice).toBe(100);

      // Bar 2: high reaches 110, open=105 (below TP) → fill at exactly 110
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 110, low: 103, close: 108 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].entryPrice).toBe(100);
      expect(closed[0].exitPrice).toBe(110); // EXACT TP level
      expect(closed[0].grossPnl).toBe(10);   // 110 - 100
    });

    it('sell TP fills at exactly the limit price when bar reaches it without gap', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('tp-sell', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 90);

      // Bar 1: market sell fills at open=100; bracket TP created at 90
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getOpenTrades()[0].entryPrice).toBe(100);

      // Bar 2: low reaches 90, open=95 (above TP) → fill at exactly 90
      // sell TP: min(limitPrice=90, open=95) = 90
      eng.beginBar(bar({ time: T0 + 1800, open: 95, high: 97, low: 90, close: 92 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(90); // EXACT TP level
      expect(closed[0].grossPnl).toBe(10);  // 100 - 90
    });
  });

  // ── 2. TP fill with gap (bar opens beyond TP) ────────────────────────────────
  describe('2. TP fill with gap — fill at bar open, not TP level', () => {
    it('buy TP: bar opens ABOVE TP → fills at bar open (gap slippage)', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('tp-gap', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: opens at 115 (ABOVE TP 110), high=120 → gap slippage
      // buy TP: max(limitPrice=110, open=115) = 115
      eng.beginBar(bar({ time: T0 + 1800, open: 115, high: 120, low: 112, close: 118 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(115); // BAR OPEN, not 110 — gap slippage
      expect(closed[0].grossPnl).toBe(15);   // 115 - 100
    });

    it('sell TP: bar opens BELOW TP → fills at bar open (gap slippage)', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('tp-gap-sell', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 90);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: opens at 85 (BELOW TP 90), low=80 → gap slippage
      // sell TP: min(limitPrice=90, open=85) = 85
      eng.beginBar(bar({ time: T0 + 1800, open: 85, high: 88, low: 80, close: 82 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(85); // BAR OPEN, not 90
      expect(closed[0].grossPnl).toBe(15);  // 100 - 85
    });
  });

  // ── 3. TP NOT triggered when bar doesn't reach level ─────────────────────────
  describe('3. TP not triggered when bar falls short', () => {
    it('buy TP=110, bar high=109.99 → NO fill (auto-closed by finalize)', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('tp-miss', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: high = 109.99, just below TP → NO trigger
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 109.99, low: 103, close: 107 }), 2);

      // Trade still open before finalize
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].entryPrice).toBe(100);

      // finalize() auto-closes at last bar close
      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(1);
      expect(result.closedTrades[0].exitPrice).toBe(107); // last bar close, NOT TP
    });
  });

  // ── 4. SL fill at exact level ────────────────────────────────────────────────
  describe('4. SL fill at exact level (no gap)', () => {
    it('buy SL fills at exactly the stop price when bar reaches it without gap', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('sl-test', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: low reaches 95, open=98 (above SL) → fill at exactly 95
      // buy SL: min(stopPrice=95, open=98) = 95
      eng.beginBar(bar({ time: T0 + 1800, open: 98, high: 99, low: 95, close: 96 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(95); // EXACT SL level
      expect(closed[0].grossPnl).toBe(-5);  // 95 - 100
    });

    it('buy SL with gap: bar opens BELOW SL → fills at bar open (worse than SL)', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('sl-gap', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: opens at 90 (below SL 95), low=85 → gap slippage
      // buy SL: min(stopPrice=95, open=90) = 90
      eng.beginBar(bar({ time: T0 + 1800, open: 90, high: 93, low: 85, close: 88 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(90); // BAR OPEN, not 95 — gap slippage
      expect(closed[0].grossPnl).toBe(-10); // 90 - 100 (worse than -5)
    });
  });

  // ── 5. TP/SL conflict resolution ─────────────────────────────────────────────
  describe('5. TP/SL conflict — both reachable in same bar', () => {
    // FIXED: Cross-exit conflict resolution now applies the bar-direction heuristic
    // when bracket SL and bracket TP (separate ExitOrders) both trigger on the same bar.
    // Bullish bar → TP wins; bearish bar → SL wins.
    it('bullish bar (close >= open) → TP wins for long position', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('conflict', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: high=115 (TP reachable), low=85 (SL reachable), close=112 (bullish)
      eng.beginBar(bar({ time: T0 + 1800, open: 100, high: 115, low: 85, close: 112 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      // Bullish bar → TP wins (bar-direction heuristic)
      expect(closed[0].exitPrice).toBe(110); // TP level
    });

    it('bearish bar (close < open) → SL wins for long position', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('conflict-sl', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: high=115, low=85, close=87 (bearish: close < open)
      // TP trigger: max(110, 100) = 110
      // SL trigger: min(95, 100) = 95
      // Bearish bar → SL wins → fill at 95
      eng.beginBar(bar({ time: T0 + 1800, open: 100, high: 115, low: 85, close: 87 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(95); // SL level wins
    });
  });

  // ── 6. Multiple independent positions with different TPs ─────────────────────
  describe('6. Multiple positions — each tracked independently', () => {
    it('two buys with different TPs: only the reached TP fires', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      // pos1: TP at 105
      eng.order('pos1', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 105);
      // pos2: TP at 110
      eng.order('pos2', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

      // Bar 1: both market orders fill at open=102
      eng.beginBar(bar({ time: T0 + 900, open: 102, high: 103, low: 101, close: 102 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(2);

      // Bar 2: high=106 → pos1 TP (105) triggers, pos2 TP (110) does NOT
      eng.beginBar(bar({ time: T0 + 1800, open: 103, high: 106, low: 102, close: 105 }), 2);

      // pos1 closed, pos2 still open
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].entryId).toBe('pos2');

      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(2);

      const pos1Trade = result.closedTrades.find(t => t.entryId === 'pos1')!;
      const pos2Trade = result.closedTrades.find(t => t.entryId === 'pos2')!;
      expect(pos1Trade.exitPrice).toBe(105); // TP hit exactly
      expect(pos2Trade.exitPrice).toBe(105); // auto-closed at last bar close
    });

    it('grid-style: 5 positions at different entries, each with own TP — all fill correctly', () => {
      const eng = engine();

      // Bar 0: process
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);

      // Queue 5 limit buys at descending prices with different TPs
      eng.order('grid-0', 'buy', 0.01, 'fixed', 100, undefined, undefined, undefined, undefined, undefined, undefined, 105);
      eng.order('grid-1', 'buy', 0.01, 'fixed', 98,  undefined, undefined, undefined, undefined, undefined, undefined, 103);
      eng.order('grid-2', 'buy', 0.01, 'fixed', 96,  undefined, undefined, undefined, undefined, undefined, undefined, 101);
      eng.order('grid-3', 'buy', 0.01, 'fixed', 94,  undefined, undefined, undefined, undefined, undefined, undefined, 99);
      eng.order('grid-4', 'buy', 0.01, 'fixed', 92,  undefined, undefined, undefined, undefined, undefined, undefined, 97);

      // Bar 1: open=100 → grid-0 limit fills at min(100,100)=100
      //   grid-1..4 limits: low=97 < 98 → grid-1 fills at 98
      //   low=97 > 96 → grid-2..4 don't fill
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 97, close: 99 }), 1);

      // Bar 2: open=98, high=99, low=93, close=95
      //   grid-2: limit 96, low 93 ≤ 96 → fills at min(98, 96) = 96
      //   grid-3: limit 94, low 93 ≤ 94 → fills at min(98, 94) = 94
      //   grid-4: limit 92, low 93 > 92 → doesn't fill
      eng.beginBar(bar({ time: T0 + 1800, open: 98, high: 99, low: 93, close: 95 }), 2);

      // Bar 3: open=95, high=96, low=91, close=93
      //   grid-4: limit 92, low 91 ≤ 92 → fills at min(95, 92) = 92
      eng.beginBar(bar({ time: T0 + 2700, open: 95, high: 96, low: 91, close: 93 }), 3);

      expect(eng.getOpenTrades()).toHaveLength(5);

      // Bar 4: massive rally — open=90, high=106, low=89, close=105
      // All bracket TPs should trigger at their exact levels:
      //   grid-0: entry=100, TP=105 → exit = max(105, 90) = 105 ✓
      //   grid-1: entry=98,  TP=103 → exit = max(103, 90) = 103 ✓
      //   grid-2: entry=96,  TP=101 → exit = max(101, 90) = 101 ✓
      //   grid-3: entry=94,  TP=99  → exit = max(99, 90) = 99  ✓
      //   grid-4: entry=92,  TP=97  → exit = max(97, 90) = 97  ✓
      eng.beginBar(bar({ time: T0 + 3600, open: 90, high: 106, low: 89, close: 105 }), 4);

      expect(eng.getOpenTrades()).toHaveLength(0);
      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(5);

      const exitPrices = closed.map(t => t.exitPrice).sort((a, b) => a - b);
      expect(exitPrices).toEqual([97, 99, 101, 103, 105]);
    });
  });

  // ── 7. Monthly high scenario (user's specific test) ──────────────────────────
  describe('7. Monthly high TP — exact fill at known extreme', () => {
    it('TP set at monthly high fills at exactly that price', () => {
      const MONTHLY_HIGH = 26500;

      // NOTE: bar() defaults must come FIRST so price data overrides them
      const prices = [
        { o: 26000, h: 26100, l: 25900, c: 26050 },
        { o: 26050, h: 26200, l: 25950, c: 26150 },
        { o: 26150, h: 26050, l: 25800, c: 25850 },
        { o: 25850, h: 26000, l: 25700, c: 25900 },
        { o: 25900, h: 26300, l: 25850, c: 26250 },
        { o: 26250, h: MONTHLY_HIGH, l: 26100, c: 26400 }, // bar 5: monthly high
        { o: 26400, h: 26450, l: 26200, c: 26300 },
        { o: 26300, h: 26350, l: 26100, c: 26200 },
      ];
      const mkBar = (p: typeof prices[0], timeOff: number) =>
        bar({ time: T0 + timeOff, open: p.o, high: p.h, low: p.l, close: p.c });

      const eng = engine();

      // Bar 0: process
      eng.beginBar(mkBar(prices[0], 0), 0);
      // Queue buy with TP = monthly high
      eng.order('monthly-tp', 'buy', 0.1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, MONTHLY_HIGH);

      // Bar 1: fills at open=26050
      eng.beginBar(mkBar(prices[1], 900), 1);
      expect(eng.getOpenTrades()[0].entryPrice).toBe(26050);

      // Process remaining bars
      for (let i = 2; i < prices.length; i++) {
        eng.beginBar(mkBar(prices[i], i * 900), i);
      }

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].entryPrice).toBe(26050);
      // Bar 5: open=26250 (below TP 26500), high=26500 → TP triggers
      // fill = max(26500, 26250) = 26500 = EXACT monthly high
      expect(closed[0].exitPrice).toBe(MONTHLY_HIGH);
      expect(closed[0].grossPnl).toBeCloseTo((MONTHLY_HIGH - 26050) * 0.1, 2);
    });

    it('TP above monthly high → NO fill (position auto-closed at last bar close)', () => {
      const MONTHLY_HIGH = 26500;
      const ABOVE_TP = MONTHLY_HIGH + 100; // 26600

      const prices = [
        { o: 26000, h: 26100, l: 25900, c: 26050 },
        { o: 26050, h: 26200, l: 25950, c: 26150 },
        { o: 26150, h: 26050, l: 25800, c: 25850 },
        { o: 25850, h: MONTHLY_HIGH, l: 25700, c: 25900 }, // touches monthly high
        { o: 25900, h: 26300, l: 25850, c: 26250 },
        { o: 26250, h: 26400, l: 26100, c: 26300 },
      ];
      const mkBar = (p: typeof prices[0], timeOff: number) =>
        bar({ time: T0 + timeOff, open: p.o, high: p.h, low: p.l, close: p.c });

      const eng = engine();
      eng.beginBar(mkBar(prices[0], 0), 0);
      eng.order('above-high', 'buy', 0.1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, ABOVE_TP);

      for (let i = 1; i < prices.length; i++) {
        eng.beginBar(mkBar(prices[i], i * 900), i);
      }

      // Trade still open — TP never reached
      expect(eng.getOpenTrades()).toHaveLength(1);

      const result = eng.finalize();
      // Auto-closed at last bar close, NOT at TP
      expect(result.closedTrades[0].exitPrice).toBe(26300); // last bar close
    });
  });

  // ── 8. Bracket exit order creation correctness ───────────────────────────────
  describe('8. Bracket exit order properties', () => {
    it('creates correct SL and TP ExitOrders with absolute prices and point offsets', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('bracket', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

      // Bar 1: fills and creates brackets
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      const open = eng.getOpenTrades();
      expect(open).toHaveLength(1);
      expect(open[0].entryPrice).toBe(100);

      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);

      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));

      expect(sl).toBeDefined();
      expect(tp).toBeDefined();

      // SL: absolute price = 95, point offset = 100 - 95 = 5
      expect(sl!.stopPrice).toBe(95);
      expect(sl!.stopLoss).toBe(5);
      expect(sl!.orderType).toBe('stop');

      // TP: absolute price = 110, point offset = 110 - 100 = 10
      expect(tp!.limitPrice).toBe(110);
      expect(tp!.profitTarget).toBe(10);
      expect(tp!.orderType).toBe('limit');
    });

    it('sell bracket: SL above entry, TP below entry', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('bracket-sell', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 105, 90);

      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      const exits = eng.getPendingExits();
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));

      // SL: absolute price = 105, points = 105 - 100 = 5
      expect(sl!.stopPrice).toBe(105);
      expect(sl!.stopLoss).toBe(5);

      // TP: absolute price = 90, points = 100 - 90 = 10
      expect(tp!.limitPrice).toBe(90);
      expect(tp!.profitTarget).toBe(10);
    });
  });

  // ── 9. No phantom fills — TP/SL only fires when price truly touches ──────────
  describe('9. No phantom fills', () => {
    it('TP does not fire when bars never reach the level', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('no-phantom', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 120);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: high=108 — nowhere near TP 120
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 108, low: 103, close: 106 }), 2);
      // Bar 3: high=110 — still far
      eng.beginBar(bar({ time: T0 + 2700, open: 106, high: 110, low: 104, close: 108 }), 3);

      expect(eng.getOpenTrades()).toHaveLength(1);
      // finalize auto-closes at last bar close
      const result = eng.finalize();
      expect(result.closedTrades[0].exitPrice).toBe(108); // last bar close, NOT 120
    });

    it('SL does not fire when bar stays above SL level', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('no-sl-phantom', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // All bars stay above 91
      eng.beginBar(bar({ time: T0 + 1800, open: 98, high: 100, low: 95, close: 97 }), 2);
      eng.beginBar(bar({ time: T0 + 2700, open: 97, high: 99, low: 91, close: 95 }), 3);

      expect(eng.getOpenTrades()).toHaveLength(1);
    });
  });

  // ── 10. Fill price precision — no rounding or averaging artifacts ────────────
  describe('10. Fill price precision', () => {
    it('TP fill price has no floating-point artifacts (XAUUSD-like prices)', () => {
      const eng = engine();
      const entryPrice = 25993.41;
      const tpPrice = 25997.60;

      eng.beginBar(bar({ time: T0, open: entryPrice, high: entryPrice + 1, low: entryPrice - 1, close: entryPrice }), 0);
      eng.order('precision-tp', 'buy', 0.04, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, tpPrice);

      // Bar 1: fills at entryPrice
      eng.beginBar(bar({ time: T0 + 900, open: entryPrice, high: entryPrice + 1, low: entryPrice - 1, close: entryPrice }), 1);

      // Bar 2: reaches TP, open below TP
      eng.beginBar(bar({ time: T0 + 1800, open: entryPrice + 2, high: tpPrice + 1, low: entryPrice + 1, close: tpPrice }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(tpPrice); // Exact, no rounding
      expect(closed[0].exitPrice).toBe(25997.60);
    });

    it('concurrent positions do not influence each other\'s fill prices', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      // posA: TP at 105
      eng.order('posA', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 105);
      // posB: TP at 110
      eng.order('posB', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

      // Bar 1: both fill at open=102
      eng.beginBar(bar({ time: T0 + 900, open: 102, high: 103, low: 101, close: 102 }), 1);

      // Bar 2: high=106 → posA TP (105) fires, posB TP (110) does NOT
      eng.beginBar(bar({ time: T0 + 1800, open: 103, high: 106, low: 102, close: 105 }), 2);

      // Only posA closed
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].entryId).toBe('posB');

      const result = eng.finalize();
      const posA = result.closedTrades.find(t => t.entryId === 'posA')!;
      expect(posA.exitPrice).toBe(105); // posA's exact TP, not influenced by posB
    });
  });

  // ── 11. TP fill timing — fires on the correct bar ────────────────────────────
  describe('11. TP fill timing', () => {
    it('TP fires on the FIRST bar that touches the level, not later', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('timing-tp', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

      // Bar 1: fills at open=100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: doesn't reach TP
      eng.beginBar(bar({ time: T0 + 1800, open: 102, high: 105, low: 101, close: 103 }), 2);
      // Bar 3: reaches TP (high=112)
      eng.beginBar(bar({ time: T0 + 2700, open: 105, high: 112, low: 104, close: 110 }), 3);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitBar).toBe(3); // Filled on bar 3, not bar 2
    });
  });

  // ── 12. Manual close cancels bracket exits ──────────────────────────────────
  describe('12. Manual close cancels bracket exits', () => {
    it('after manual close, bracket TP/SL are cancelled', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('manual-close', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

      // Bar 1: fills at open=100, creates bracket exits
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getPendingExits()).toHaveLength(2);

      // Bar 2: no trigger (range 102-104 within SL=95, TP=110)
      eng.beginBar(bar({ time: T0 + 1800, open: 103, high: 104, low: 102, close: 103 }), 2);
      expect(eng.getOpenTrades()).toHaveLength(1);

      // Queue manual close AFTER bar 2
      const trade = eng.getOpenTrades()[0];
      eng.closeByTicket(trade.seqId, 1, 'manual close');

      // Bar 3: close order fills at open=103
      eng.beginBar(bar({ time: T0 + 2700, open: 103, high: 104, low: 102, close: 103 }), 3);

      // Trade closed, bracket exits cancelled (still in array but with status='cancelled')
      expect(eng.getOpenTrades()).toHaveLength(0);
      const activeExits = eng.getPendingExits().filter(e => e.status === 'pending');
      expect(activeExits).toHaveLength(0); // No ACTIVE exits (cancelled ones remain in array)

      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(1);
      expect(result.closedTrades[0].exitPrice).toBe(103); // manual close at bar open
    });
  });

  // ── 13. Summary: TP/SL mechanism correctness ─────────────────────────────────
  describe('13. Audit summary', () => {
    it('VERDICT: TP/SL fills are correct — no bugs in the sim-engine bracket logic', () => {
      // This test consolidates the key findings:
      // 1. TP fills at EXACT limit price when bar reaches it without gap
      // 2. TP fills at bar open when bar gaps beyond TP (intentional slippage)
      // 3. SL fills at EXACT stop price when bar reaches it without gap
      // 4. SL fills at bar open when bar gaps beyond SL (intentional slippage)
      // 5. Multiple positions are tracked independently — no cross-contamination
      // 6. TP/SL conflict resolved by bar direction heuristic (documented behavior)
      // 7. No phantom fills — exits only trigger when price truly touches the level

      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);

      // Place 3 positions with different TP/SL
      eng.order('exact-tp',  'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);
      eng.order('gap-tp',    'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 108);
      eng.order('exact-sl',  'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 92);

      // Bar 1: all fill at 100
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(3);

      // Bar 2: high=112, low=91, open=105
      // exact-tp: max(110, 105) = 110 ✓ (exact TP)
      // gap-tp:   max(108, 105) = 108 ✓ (exact TP, open below TP)
      // exact-sl: low 91 ≤ 92 → min(92, 105) = 92 ✓ (exact SL)
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 112, low: 91, close: 108 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(3);

      const byId = Object.fromEntries(closed.map(t => [t.entryId, t]));
      expect(byId['exact-tp'].exitPrice).toBe(110); // exact TP
      expect(byId['gap-tp'].exitPrice).toBe(108);   // exact TP (no gap here)
      expect(byId['exact-sl'].exitPrice).toBe(92);  // exact SL

      // All PnLs are correct
      expect(byId['exact-tp'].grossPnl).toBe(10);   // 110 - 100
      expect(byId['gap-tp'].grossPnl).toBe(8);      // 108 - 100
      expect(byId['exact-sl'].grossPnl).toBe(-8);   // 92 - 100
    });
  });

  // ── 7. Bracket legs must reach the journal ───────────────────────────────────
  // A consumer filtering trade.filled rows on kind === "close" silently loses every
  // broker-side exit, because the bracket legs are emitted under their own kinds
  // ("bracket_tp" / "bracket_sl"). This cost a real wrong conclusion in a live
  // analysis ("the sim does not journal bracket fills"), so the three kinds and the
  // numbers on the bracket rows are pinned here.
  describe('7. Bracket SL/TP fills are journaled under their own kinds', () => {
    type Row = { type?: string; data?: Record<string, unknown> };

    function attach(eng: SimEngine): JsonlSink {
      const logger = new RunLogger({ level: 'INFO' }, 'backtest', 'BTCUSD', '15m');
      const sink = new JsonlSink({ mode: 'buffer', symbol: 'BTCUSD', timeframe: '15m' });
      logger.addSink(sink);
      eng.setRunLogger(logger);
      return sink;
    }

    function fillRows(sink: JsonlSink): Record<string, unknown>[] {
      return sink.getLines()
        .map(l => JSON.parse(l) as Row)
        .filter(e => e.type === 'trade.filled')
        .map(e => e.data as Record<string, unknown>);
    }

    it('TP trigger emits trade.filled kind=bracket_tp at the level, pnl included', () => {
      const eng = engine();
      const sink = attach(eng);
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('tp-journal', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      // Bar 2: open 105 (below TP) and high 112 → fills exactly at the 110 level.
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 112, low: 104, close: 110 }), 2);

      const rows = fillRows(sink);
      const tp = rows.filter(d => d.kind === 'bracket_tp');
      expect(tp).toHaveLength(1);
      expect(tp[0].price).toBe(110);
      expect(tp[0].pnl).toBe(10);
      expect(tp[0].orderId).toBe('tp-journal');
      expect(tp[0].qty).toBe(1);
      // The trap this guards: a bracket exit is NOT reachable as kind "close".
      expect(rows.filter(d => d.kind === 'close')).toHaveLength(0);
    });

    it('SL trigger emits trade.filled kind=bracket_sl at the level, loss included', () => {
      const eng = engine();
      const sink = attach(eng);
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('sl-journal', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, undefined);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      // Bar 2: open 95 (above SL) and low 88 → fills exactly at the 90 stop level.
      eng.beginBar(bar({ time: T0 + 1800, open: 95, high: 99, low: 88, close: 90 }), 2);

      const sl = fillRows(sink).filter(d => d.kind === 'bracket_sl');
      expect(sl).toHaveLength(1);
      expect(sl[0].price).toBe(90);
      expect(sl[0].pnl).toBe(-10);
      expect(sl[0].orderId).toBe('sl-journal');
    });
  });
});
