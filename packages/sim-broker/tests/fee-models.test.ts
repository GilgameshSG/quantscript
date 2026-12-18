import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';
import { PercentFee, PerLotFee } from '../src/strategies/fee-strategies.ts';
import { BUILTIN_STRATEGIES } from '../src/strategies/presets.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const T0 = 1704067200; // 2024-01-01T00:00:00Z

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return {
    time: T0,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    volume: null,
    ...overrides,
  };
}

function createEngine(overrides?: Partial<StrategyConfig>): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100_000,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  });
  engine.setExecutionMode('backtest');
  return engine;
}

// ── Fee model units ──────────────────────────────────────────────────────────────

describe('PercentFee', () => {
  it('charges percent of fill notional', () => {
    const fee = new PercentFee({ percent: 0.05 });
    // $100 * 200 units = $20,000 notional * 0.0005 = $10
    expect(fee.calculateFee(undefined, 100, 200, false, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(10, 10);
  });
});

describe('PerLotFee', () => {
  it('converts units to lots via the symbol contract size', () => {
    const fee = new PerLotFee({ perLot: 3 });
    // XAUUSD contractSize = 100 → 100 units = 1 lot → $3
    expect(fee.calculateFee('XAUUSD', 2600, 100, false, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(3, 10);
    // No symbol → contractSize falls back to 1 → 100 "lots" → $300
    expect(fee.calculateFee(undefined, 2600, 100, false, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(300, 10);
  });
});

describe('built-in presets are fee-neutral by default', () => {
  it('every preset fee axis returns 0 without a fee_model override', () => {
    for (const [name, preset] of Object.entries(BUILTIN_STRATEGIES)) {
      expect(preset.fee.model, name).toBe('none');
      expect(preset.fee.calculateFee('BTCUSD', 50_000, 10, false, DEFAULT_STRATEGY_CONFIG), name).toBe(0);
    }
  });
});

// ── Engine fee resolution ────────────────────────────────────────────────────────

describe('SimEngine fee_model resolution', () => {
  it('fee_model "percent" requires fee_percent', () => {
    expect(() => createEngine({ executionOverrides: { fee_model: 'percent' } }))
      .toThrow(/fee_percent/);
  });

  it('fee_model "percent" builds a PercentFee from fee_percent', () => {
    const engine = createEngine({ executionOverrides: { fee_model: 'percent', fee_percent: 0.05 } });
    expect(engine.strategy.fee.model).toBe('percent');
  });

  it('fee_model "maker-taker" accepts maker_fee/taker_fee overrides', () => {
    const engine = createEngine({ executionOverrides: { fee_model: 'maker-taker', maker_fee: 0.002, taker_fee: 0.004 } });
    expect(engine.strategy.fee.model).toBe('maker-taker');
    expect(engine.strategy.fee.calculateFee(undefined, 100, 10, true, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(1000 * 0.002, 10);
    expect(engine.strategy.fee.calculateFee(undefined, 100, 10, false, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(1000 * 0.004, 10);
  });

  it('charges no commission on a round turn without fee_model', () => {
    const engine = createEngine();
    engine.beginBar(makeBar(), 0);
    engine.order('entry', 'buy', 2, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);
    engine.beginBar(makeBar(), 1); // market entry fills
    engine.beginBar(makeBar({ high: 112, close: 111 }), 2); // bracket TP fires
    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].commission).toBe(0);
  });
});

// ── Two-sided charging ─────────────────────────────────────────────────────────

describe('SimEngine two-sided fee charging', () => {
  it('per-lot fee is charged on BOTH the entry and the exit fill', () => {
    const engine = createEngine({ executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 } });
    engine.beginBar(makeBar(), 0);
    engine.order('entry', 'buy', 2, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);
    engine.beginBar(makeBar(), 1); // market entry fills @ 100 → $20 entry fee
    engine.beginBar(makeBar({ high: 112, close: 111 }), 2); // bracket TP fires → $20 exit fee

    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    // Round turn = 2 sides x perLot x lots = 2 x $10 x 2 = $40
    expect(closed[0].commission).toBe(40);
    // Net PnL = gross minus the round-turn fee
    expect(closed[0].pnl).toBeCloseTo((closed[0].grossPnl ?? 0) - 40, 10);
    expect(engine.getNetProfit()).toBeCloseTo((closed[0].grossPnl ?? 0) - 40, 10);
  });

  it('percent fee is charged on BOTH the entry and the exit fill', () => {
    const engine = createEngine({ executionOverrides: { fee_model: 'percent', fee_percent: 0.1 } });
    engine.beginBar(makeBar(), 0);
    engine.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);
    engine.beginBar(makeBar(), 1); // entry @ 100: 0.1% of $100 = $0.10
    engine.beginBar(makeBar({ high: 112, close: 111 }), 2); // TP @ 110: 0.1% of $110 = $0.11

    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].commission).toBeCloseTo(0.10 + 0.11, 10);
  });

  it('end-of-data auto-close charges the exit leg too (QP-002)', () => {
    const engine = createEngine({ executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10 } });
    engine.beginBar(makeBar(), 0);
    engine.order('entry', 'buy', 2, 'fixed'); // no bracket → still open at end of data
    engine.beginBar(makeBar(), 1); // entry @ 100 → $20 entry fee (no symbol → 2 lots)

    const result = engine.finalize(); // auto-close @ 100 → $20 exit fee
    const closed = result.closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].commission).toBe(40);
    expect(closed[0].pnl).toBeCloseTo(-40, 10);
    expect(engine.getNetProfit()).toBeCloseTo(-40, 10);
    expect(result.metrics.totalCommission).toBe(40);
  });

  it('margin liquidation charges the exit leg too', () => {
    const engine = createEngine({
      initialCapital: 10_000,
      leverage: 2,
      executionOverrides: { fee_model: 'per-lot', per_lot_fee: 0.01 },
    });
    engine.beginBar(makeBar(), 0);
    // 150 units @ 100 → notional 15k, margin 7.5k fits capital 10k at entry;
    // the crash to 30 drives equity negative → stop-out.
    // SL sits below the crash bar's low so liquidation (not the bracket) closes.
    engine.order('liq', 'buy', 150, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 10, 140);
    engine.beginBar(makeBar(), 1); // entry @ 100 → $1.50 entry fee (no symbol → 150 lots)
    engine.beginBar(makeBar({ open: 80, high: 82, low: 20, close: 30 }), 2); // crash → liquidation

    const result = engine.finalize();
    expect(result.stopOutCount).toBe(1);
    const closed = result.closedTrades;
    expect(closed).toHaveLength(1);
    // Per-lot fee is price-independent: $1.50 entry + $1.50 liquidation exit
    expect(closed[0].commission).toBeCloseTo(3, 10);
    expect(closed[0].pnl).toBeCloseTo((closed[0].grossPnl ?? 0) - 3, 10);
    expect(result.metrics.totalCommission).toBeCloseTo(3, 10);
  });
});
