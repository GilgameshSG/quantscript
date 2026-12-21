// ── Affordability parity at the exact balance (issue #80) ────────────────────
// An order whose required cash / margin equals available funds must fill even
// when the product is not representable exactly in binary floating point
// (e.g. 100 * 1.10 === 110.00000000000001). One cent below must still reject.

import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

const T0 = 1735689600;

function makeBar(i: number, price = 1.1): Candle {
  return { time: T0 + 3600 * i, open: price, high: price, low: price, close: price, volume: null };
}

function runAtBoundary(
  marginModel: 'none' | 'simple',
  initialCapital: number,
  price = 1.1,
  qty = 100 * (marginModel === 'none' ? 1 : 2),
) {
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
    engine.beginBar(makeBar(i, price), i);
    if (i === 0) engine.order('A', 'buy', qty, 'fixed');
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

  it('a shortfall beyond the money tolerance is still rejected', () => {
    // 109.9999 is ~1e-4 short of the 110 cost — above the 1e-5 tolerance, so it
    // must reject. (Shortfalls below 1e-5 are accepted by design: sub-cent dust.)
    const result = runAtBoundary('none', 109.9999);
    expect(result.closedTrades).toHaveLength(0);
    expect(result.activity.rejected.total).toBe(1);
    expect(result.activity.rejected.topReason).toBe('insufficient cash');
  });

  it('exact fit at large notional still fills (float dust grows with size)', () => {
    // 1000000.04 * 137 === 137000005.48000002 in binary floats, so an exactly
    // funded cash balance of 137000005.48 must still cover it. A 1e-9 tolerance
    // wrongly rejects this; 1e-5 absorbs the ~3e-8 dust. One cent short rejects.
    const price = 1000000.04, qty = 137, capital = 137000005.48;
    const exact = runAtBoundary('none', capital, price, qty);
    expect(exact.activity.rejected.total).toBe(0);
    expect(exact.closedTrades).toHaveLength(1);

    const short = runAtBoundary('none', capital - 0.01, price, qty);
    expect(short.closedTrades).toHaveLength(0);
    expect(short.activity.rejected.total).toBe(1);
  });
});
