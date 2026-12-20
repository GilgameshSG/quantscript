// ── Affordability parity at the exact balance (issue #80) ────────────────────
// An order whose required cash / margin equals available funds must fill even
// when the product is not representable exactly in binary floating point
// (e.g. 100 * 1.10 === 110.00000000000001). One cent below must still reject.

import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

const T0 = 1735689600;

function makeBar(i: number): Candle {
  return { time: T0 + 3600 * i, open: 1.1, high: 1.1, low: 1.1, close: 1.1, volume: null };
}

function runAtBoundary(marginModel: 'none' | 'simple', initialCapital: number) {
  const leverage = marginModel === 'none' ? 1 : 2;
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital,
    leverage,
    executionStrategy: 'bar-match-hedging',
    executionOverrides: { margin_model: marginModel, fee_model: 'none', fill_model: 'bar-touch' },
  });
  engine.setExecutionMode('backtest');
  for (let i = 0; i < 3; i++) {
    engine.beginBar(makeBar(i), i);
    if (i === 0) engine.order('A', 'buy', 100 * leverage, 'fixed');
  }
  return engine.finalize();
}

describe('affordability at the exact balance (issue #80)', () => {
  for (const marginModel of ['none', 'simple'] as const) {
    it(`${marginModel}: 109.99 rejects, 110.00 fills, 110.01 fills`, () => {
      const below = runAtBoundary(marginModel, 109.99);
      expect(below.closedTrades).toHaveLength(0);
      expect(below.activity.rejected.total).toBe(1);

      const exact = runAtBoundary(marginModel, 110);
      expect(exact.activity.rejected.total).toBe(0);
      expect(exact.closedTrades).toHaveLength(1);
      expect(exact.finalEquity).toBeCloseTo(110, 10);

      const above = runAtBoundary(marginModel, 110.01);
      expect(above.activity.rejected.total).toBe(0);
      expect(above.closedTrades).toHaveLength(1);
    });
  }

  it('cash-only fill at parity leaves zero cash, not a negative float residue', () => {
    const result = runAtBoundary('none', 110);
    for (const snap of result.equityCurve) {
      expect(snap.cash).toBeGreaterThanOrEqual(0);
    }
    expect(result.finalEquity).toBeCloseTo(110, 10);
  });

  it('a shortfall larger than float noise is still rejected', () => {
    const result = runAtBoundary('none', 109.999999);
    expect(result.closedTrades).toHaveLength(0);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient cash');
  });
});
