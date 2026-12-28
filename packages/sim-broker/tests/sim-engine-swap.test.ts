import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

// UTC timestamp helper. Swap rollovers key on the bar's UTC calendar day.
const day = (y: number, m: number, d: number, h = 10) => Date.UTC(y, m - 1, d, h) / 1000;

// 2025-01-01 is a Wednesday.
const WED = day(2025, 1, 1);
const THU = day(2025, 1, 2);
const FRI = day(2025, 1, 3);
const MON = day(2025, 1, 6);

const PX = 2600; // XAUUSD price; registry: point=0.01, contractSize=100 → $1 per point per lot

function makeBar(time: number): Candle {
  return { time, open: PX, high: PX, low: PX, close: PX, volume: null };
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
  const engine = new SimEngine(config);
  engine.setExecutionMode('backtest');
  return engine;
}

/** Open a 1-lot XAUUSD position (qty 100 base units) on the bar after entryDay. */
function openPosition(engine: SimEngine, side: 'buy' | 'sell', entryTime: number, fillTime: number): void {
  engine.beginBar(makeBar(entryTime), 0);
  // order(id, direction, qty, qtyType, limit, stop, comment, symbol, stopLoss, takeProfit)
  engine.order('entry', side, 100, 'fixed', undefined, undefined, undefined, 'XAUUSD');
  engine.beginBar(makeBar(fillTime), 1);
  expect(engine.getOpenTrades()).toHaveLength(1);
}

// ── MT5-style swap charging ──────────────────────────────────────────────────────

describe('SimEngine MT5 swap charging', () => {
  it('charges lots * swapLong * pointValue on a carried long position', () => {
    // XAUUSD: 1 lot * -9.19 pts * ($1/pt/lot) * 1x = -$9.19 on a normal rollover
    const engine = createEngine({ swapLong: -9.19, swapShort: 4.9 });
    openPosition(engine, 'buy', FRI, FRI + 3600); // both bars Friday
    const cashBefore = engine.getCash();

    engine.beginBar(makeBar(MON), 2); // Friday→Monday rollover: multiplier 1

    expect(engine.getCash()).toBeCloseTo(cashBefore - 9.19, 10);
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(-9.19, 10);

    // Position stays open: accrued swap is reported as openSwap and already in equity.
    const result = engine.finalize();
    expect(result.openTrades).toHaveLength(1);
    expect(result.openSwap).toBeCloseTo(-9.19, 10);
    expect(result.metrics.totalSwap).toBe(0);
    expect(result.metrics.netProfit).toBeCloseTo(0, 10);
    expect(result.finalEquity).toBeCloseTo(100_000 - 9.19, 10);
  });

  it('charges 3x on the swap3Day rollover (Wed→Thu) and 1x on Friday→Monday', () => {
    const triple = createEngine({ swapLong: -9.19 });
    openPosition(triple, 'buy', WED, WED + 3600);
    triple.beginBar(makeBar(THU), 2); // outgoing day = Wednesday → 3x
    expect(triple.getOpenTrades()[0].swap).toBeCloseTo(-27.57, 10);

    const single = createEngine({ swapLong: -9.19 });
    openPosition(single, 'buy', FRI, FRI + 3600);
    single.beginBar(makeBar(MON), 2); // outgoing day = Friday → 1x (weekend already covered Wed)
    expect(single.getOpenTrades()[0].swap).toBeCloseTo(-9.19, 10);
  });

  it('honors a custom swap3Day (e.g. Friday for some metal brokers)', () => {
    const engine = createEngine({ swapLong: -9.19, swap3Day: 5 });
    openPosition(engine, 'buy', FRI, FRI + 3600);
    engine.beginBar(makeBar(MON), 2); // outgoing day = Friday = swap3Day → 3x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(-27.57, 10);
  });

  it('credits cash for a short position with positive swapShort', () => {
    const engine = createEngine({ swapLong: -9.19, swapShort: 4.9 });
    openPosition(engine, 'sell', FRI, FRI + 3600);
    const cashBefore = engine.getCash();

    engine.beginBar(makeBar(MON), 2);

    expect(engine.getCash()).toBeCloseTo(cashBefore + 4.9, 10);
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(4.9, 10);

    const result = engine.finalize();
    expect(result.openTrades).toHaveLength(1);
    expect(result.openSwap).toBeCloseTo(4.9, 10);
    expect(result.metrics.totalSwap).toBe(0);
    expect(result.finalEquity).toBeCloseTo(100_000 + 4.9, 10);
  });

  it('charges once per calendar day and accumulates across multiple rollovers', () => {
    const engine = createEngine({ swapLong: -9.19 });
    openPosition(engine, 'buy', FRI, FRI + 3600);

    engine.beginBar(makeBar(MON), 2);          // Fri→Mon: -9.19
    engine.beginBar(makeBar(MON + 4 * 3600), 3); // same day: no extra charge
    engine.beginBar(makeBar(day(2025, 1, 7)), 4); // Mon→Tue: -9.19

    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(-18.38, 10);
    expect(engine.getCash()).toBeCloseTo(100_000 - 260_000 - 18.38, 10);
  });

  it('charges nothing with default config (no swap keys)', () => {
    const engine = createEngine();
    openPosition(engine, 'buy', FRI, FRI + 3600);
    const cashBefore = engine.getCash();

    engine.beginBar(makeBar(MON), 2);
    engine.beginBar(makeBar(day(2025, 1, 7)), 3);

    expect(engine.getCash()).toBe(cashBefore);
    expect(engine.getOpenTrades()[0].swap ?? 0).toBe(0);

    const result = engine.finalize();
    expect(result.metrics.totalSwap).toBe(0);
    expect(result.openTrades[0].swap ?? 0).toBe(0);
  });

  // ── MT5 EnSwapMode parity ──────────────────────────────────────────────────────

  it('money mode: rate is deposit currency per 1.0 lot per day (negative debits)', () => {
    const engine = createEngine({ swapMode: 'money', swapLong: -25 });
    openPosition(engine, 'buy', FRI, FRI + 3600);
    engine.beginBar(makeBar(MON), 2); // Fri→Mon: 1x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(-25, 10);

    engine.beginBar(makeBar(day(2025, 1, 7)), 3); // Mon→Tue: 1x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(-50, 10);
  });

  it('money mode: positive rate credits (trader earns), 3x on swap3Day', () => {
    const engine = createEngine({ swapMode: 'money', swapShort: 10 });
    openPosition(engine, 'sell', WED, WED + 3600);
    engine.beginBar(makeBar(THU), 2); // outgoing Wednesday → 3x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(30, 10);
  });

  it('interest mode: annual % on notional prorated by swapYearDays (365)', () => {
    // XAUUSD 1 lot @ 2600 → notional 260,000; 5% / 365 ≈ 35.62 per day.
    const engine = createEngine({ swapMode: 'interest', swapLong: 5, swapYearDays: 365 });
    openPosition(engine, 'buy', FRI, FRI + 3600);
    engine.beginBar(makeBar(MON), 2); // 1x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo((0.05 * 260_000) / 365, 10);

    engine.beginBar(makeBar(day(2025, 1, 7)), 3); // Mon→Tue: 1x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo((0.05 * 260_000 * 2) / 365, 10);
  });

  it('interest mode honors swapYearDays 360', () => {
    const engine = createEngine({ swapMode: 'interest', swapLong: 5, swapYearDays: 360 });
    openPosition(engine, 'buy', FRI, FRI + 3600);
    engine.beginBar(makeBar(MON), 2);
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo((0.05 * 260_000) / 360, 10);
  });

  it('custom SwapRate weekday table overrides the swap3Day default', () => {
    // SwapRate index 1 = Monday 2x: the Mon→Tue rollover charges double.
    const engine = createEngine({ swapLong: -9.19, swapWeekdayMultipliers: [1, 2, 1, 1, 1, 1, 1] });
    openPosition(engine, 'buy', MON, MON + 3600);
    engine.beginBar(makeBar(day(2025, 1, 7)), 2); // outgoing Monday → 2x
    expect(engine.getOpenTrades()[0].swap).toBeCloseTo(-18.38, 10);
  });

  it('interest mode uses the last close before the rollover, not the new bar close (#106)', () => {
    const run = (rolloverClose: number): number => {
      const engine = createEngine({ swapMode: 'interest', swapLong: -3.65, swapYearDays: 365 });
      const b0 = Date.UTC(2025, 0, 6, 23, 30) / 1000; // Monday 23:30 UTC
      engine.beginBar({ time: b0, open: 2000, high: 2100, low: 1990, close: 2000, volume: null }, 0);
      engine.order('entry', 'buy', 100, 'fixed', undefined, undefined, undefined, 'XAUUSD');
      engine.beginBar({ time: b0 + 900, open: 2000, high: 2100, low: 1990, close: 2000, volume: null }, 1);
      engine.closeByTicket(engine.getOpenTrades()[0].ticket);
      engine.beginBar({ time: b0 + 1800, open: 2000, high: 2100, low: 1990, close: rolloverClose, volume: null }, 2);
      return engine.getCash();
    };
    // Notional 100 * 2000 = 200,000; 3.65% / 365 = 20. The new bar's close
    // (2100) must not leak into the charge after the position is already flat.
    expect(run(2000)).toBeCloseTo(99_980, 6);
    expect(run(2100)).toBeCloseTo(99_980, 6);
  });

  it('disabled mode charges nothing even with rates set', () => {
    const engine = createEngine({ swapMode: 'disabled', swapLong: -9.19, swapShort: 4.9 });
    openPosition(engine, 'buy', WED, WED + 3600);
    const cashBefore = engine.getCash();
    engine.beginBar(makeBar(THU), 2);
    expect(engine.getOpenTrades()[0].swap ?? 0).toBe(0);
    expect(engine.getCash()).toBe(cashBefore);
  });
});
