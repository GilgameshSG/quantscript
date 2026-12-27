// ── QuantScript — Canonical Size Resolution Tests ──────────────────────────────
// Covers all four QSSizeSpec modes (units, lots, cash, equity_percent),
// lotStep rounding, min/max clamping, and error paths.

import { describe, it, expect } from 'vitest';
import { resolveQSOrderSize, type SizeResolutionContext } from '../src/canonical/resolve-size.ts';
import type { QSOrderRequest } from '../src/canonical/canonical-types.ts';

// ── Test Fixtures ──────────────────────────────────────────────────────────────

/** XAUUSD: contractSize=100, lotStep=0.01, minLot=0.01, maxLot=100 */
const XAU: SizeResolutionContext = {
  contractSize: 100,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 100,
  price: 3000,
  equity: 100_000,
};

/** EURUSD: contractSize=100000, lotStep=0.01, minLot=0.01, maxLot=100 */
const EUR: SizeResolutionContext = {
  contractSize: 100_000,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 100,
  price: 1.1,
  equity: 50_000,
};

/** BTCUSD: contractSize=1, lotStep=0.01, minLot=0.01, maxLot=1000 */
const BTC: SizeResolutionContext = {
  contractSize: 1,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 1000,
  price: 60_000,
  equity: 100_000,
};

/** AAPL (shares): contractSize=1, lotStep=1, minLot=1, maxLot=100000 */
const AAPL: SizeResolutionContext = {
  contractSize: 1,
  lotStep: 1,
  minLot: 1,
  maxLot: 100_000,
  price: 200,
  equity: 50_000,
};

function makeReq(overrides: Partial<QSOrderRequest> = {}): QSOrderRequest {
  return { symbol: 'XAUUSD', side: 'buy', type: 'market', ...overrides };
}

// ── No-op: qty already set ─────────────────────────────────────────────────────

describe('resolveQSOrderSize — qty pre-set (no size object)', () => {
  it('passes through when qty is already set and no size object', () => {
    const req = makeReq({ qty: 5 });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBe(5);
  });

  it('passes through when neither qty nor size is set', () => {
    const req = makeReq();
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeUndefined();
  });
});

// ── size.units ─────────────────────────────────────────────────────────────────

describe('resolveQSOrderSize — size.units', () => {
  it('sets qty directly to the base unit count', () => {
    const req = makeReq({ size: { units: 10 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // 10 base units → rounded to lotStep: 10/100 = 0.1 lots (on grid) → 0.1 * 100 = 10
    expect(req.qty).toBeCloseTo(10, 6);
  });

  it('rounds units to the lotStep grid', () => {
    const req = makeReq({ size: { units: 15 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // 15 base units → 15/100 = 0.15 lots → rounded to 0.01 step → 0.15 * 100 = 15
    expect(req.qty).toBeCloseTo(15, 6);
  });

  it('clamps sub-minimum units UP to minLot', () => {
    const req = makeReq({ size: { units: 0.5 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // 0.5 base units → 0.5/100 = 0.005 lots → below minLot 0.01 → clamped to 0.01 * 100 = 1
    expect(req.qty).toBeCloseTo(1, 6);
  });

  it('works for crypto (contractSize=1)', () => {
    const req = makeReq({ symbol: 'BTCUSD', size: { units: 0.5 } });
    const result = resolveQSOrderSize(req, BTC);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(0.5, 6);
  });
});

// ── size.lots ──────────────────────────────────────────────────────────────────

describe('resolveQSOrderSize — size.lots', () => {
  it('converts lots to base units via contractSize', () => {
    const req = makeReq({ size: { lots: 0.5 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(0.5 * 100, 6); // 50 base units
  });

  it('converts lots for FX (contractSize=100000)', () => {
    const req = makeReq({ symbol: 'EURUSD', size: { lots: 1 } });
    const result = resolveQSOrderSize(req, EUR);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(100_000, 6);
  });

  it('float-precision: 0.57 lots must not truncate to 0.56', () => {
    // Regression: 0.57 / 0.01 === 56.999999999999993 in raw floats
    const req = makeReq({ symbol: 'EURUSD', size: { lots: 0.57 } });
    const result = resolveQSOrderSize(req, EUR);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(0.57 * 100_000, 4);
  });

  it.each([0.03, 0.29, 0.57, 0.86, 0.93, 1.5])('on-grid lots %s must not truncate a step low', (lots) => {
    const req = makeReq({ symbol: 'EURUSD', size: { lots } });
    const result = resolveQSOrderSize(req, EUR);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(lots * 100_000, 4);
  });

  it('over-precise lots truncate DOWN to lotStep grid', () => {
    const req = makeReq({ symbol: 'EURUSD', size: { lots: 0.567 } });
    const result = resolveQSOrderSize(req, EUR);
    expect(result.resolved).toBe(true);
    // 0.567 → floor to 0.56 lots → 0.56 * 100000 = 56000
    expect(req.qty).toBeCloseTo(56_000, 4);
  });

  it('clamps sub-minimum lots UP to minLot', () => {
    const req = makeReq({ size: { lots: 0.001 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // 0.001 lots → below minLot 0.01 → clamped to 0.01 * 100 = 1
    expect(req.qty).toBeCloseTo(1, 6);
  });

  it('rejects lots exceeding maxLot', () => {
    const req = makeReq({ size: { lots: 200 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('exceeds broker maximum');
  });
});

// ── size.cash ──────────────────────────────────────────────────────────────────

describe('resolveQSOrderSize — size.cash', () => {
  it('resolves cash notional to base units via price', () => {
    const req = makeReq({ size: { cash: 3000 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // $3000 / $3000 per oz = 1 base unit → rounded to lotStep: 1/100 = 0.01 lots (on grid) → 1
    expect(req.qty).toBeCloseTo(1, 6);
  });

  it('resolves cash for FX', () => {
    const req = makeReq({ symbol: 'EURUSD', size: { cash: 11_000 } });
    const result = resolveQSOrderSize(req, EUR);
    expect(result.resolved).toBe(true);
    // $11,000 / 1.1 = 10000 base units → 10000/100000 = 0.1 lots → 0.1 * 100000 = 10000
    expect(req.qty).toBeCloseTo(10_000, 4);
  });

  it('resolves cash for crypto', () => {
    const req = makeReq({ symbol: 'BTCUSD', size: { cash: 6000 } });
    const result = resolveQSOrderSize(req, BTC);
    expect(result.resolved).toBe(true);
    // $6000 / $60000 = 0.1 BTC → rounded to 0.01 step → 0.1 * 1 = 0.1
    expect(req.qty).toBeCloseTo(0.1, 6);
  });

  it('fails when price is zero', () => {
    const req = makeReq({ size: { cash: 1000 } });
    const ctx = { ...XAU, price: 0 };
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('no price available');
  });

  it('fails when price is negative', () => {
    const req = makeReq({ size: { cash: 1000 } });
    const ctx = { ...XAU, price: -1 };
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('no price available');
  });

  it('clamps sub-minimum cash UP to minLot', () => {
    const req = makeReq({ size: { cash: 10 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // $10 / $3000 = 0.00333... base units → 0.00333/100 = 0.0000333 lots → below minLot → clamped to 0.01 * 100 = 1
    expect(req.qty).toBeCloseTo(1, 6);
  });
});

// ── size.equity_percent ────────────────────────────────────────────────────────

describe('resolveQSOrderSize — size.equity_percent', () => {
  it('resolves 2% of equity to base units', () => {
    const req = makeReq({ size: { equity_percent: 2 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // 2% of $100,000 = $2000 → $2000 / $3000 = 0.6667 base units
    // → 0.6667/100 = 0.006667 lots → rounded to 0.01 step → 0.01 * 100 = 1
    expect(req.qty).toBeCloseTo(1, 0); // approximate due to rounding
  });

  it('resolves 10% of equity for FX', () => {
    const req = makeReq({ symbol: 'EURUSD', size: { equity_percent: 10 } });
    const result = resolveQSOrderSize(req, EUR);
    expect(result.resolved).toBe(true);
    // 10% of $50,000 = $5000 → $5000 / 1.1 = 4545.45... base units
    // → 4545.45/100000 = 0.04545 lots → rounded to 0.01 step → 0.05 * 100000 = 5000
    // Actually: floor(0.04545/0.01 + 1e-9) * 0.01 = 0.04 lots → 4000
    // Wait, the final rounding is round-to-nearest, not floor. Let me recalculate:
    // round(0.04545 / 0.01) * 0.01 = round(4.545) * 0.01 = 5 * 0.01 = 0.05 → 5000
    expect(req.qty).toBeCloseTo(5000, -1);
  });

  it('resolves 50% of equity for shares', () => {
    const req = makeReq({ symbol: 'AAPL', size: { equity_percent: 50 } });
    const result = resolveQSOrderSize(req, AAPL);
    expect(result.resolved).toBe(true);
    // 50% of $50,000 = $25,000 → $25,000 / $200 = 125 shares
    // → 125/1 = 125 lots → rounded to step 1 → 125 * 1 = 125
    expect(req.qty).toBeCloseTo(125, 6);
  });

  it('fails when equity is zero', () => {
    const req = makeReq({ size: { equity_percent: 5 } });
    const ctx = { ...XAU, equity: 0 };
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('no account equity');
  });

  it('fails when price is zero', () => {
    const req = makeReq({ size: { equity_percent: 5 } });
    const ctx = { ...XAU, price: 0 };
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('no price available');
  });
});

// ── Validation: exactly one size field ─────────────────────────────────────────

describe('resolveQSOrderSize — validation', () => {
  it('rejects when no size fields are provided', () => {
    const req = makeReq({ size: {} });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('exactly one field');
  });

  it('rejects when multiple size fields are provided', () => {
    const req = makeReq({ size: { lots: 1, cash: 1000 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('exactly one field');
  });

  it('rejects when all four size fields are provided', () => {
    const req = makeReq({ size: { units: 1, lots: 1, cash: 1000, equity_percent: 5 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('exactly one field');
  });
});

// ── LotStep rounding edge cases ────────────────────────────────────────────────

describe('resolveQSOrderSize — lotStep rounding', () => {
  it('rounds cash-derived qty to nearest lotStep', () => {
    const req = makeReq({ size: { cash: 150 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // $150 / $3000 = 0.05 base units → 0.05/100 = 0.0005 lots → round to 0.01 step → 0.00 lots
    // But then clamped UP to minLot 0.01 → 0.01 * 100 = 1
    expect(req.qty).toBeCloseTo(1, 6);
  });

  it('handles lotStep=0 (no rounding)', () => {
    const ctx: SizeResolutionContext = { ...XAU, lotStep: 0 };
    const req = makeReq({ size: { units: 7 } });
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(7, 6);
  });

  it('handles lotStep=1 (integer shares)', () => {
    const req = makeReq({ symbol: 'AAPL', size: { units: 10.7 } });
    const result = resolveQSOrderSize(req, AAPL);
    expect(result.resolved).toBe(true);
    // 10.7 shares → 10.7/1 = 10.7 lots → round to step 1 → 11 * 1 = 11
    expect(req.qty).toBeCloseTo(11, 6);
  });
});

// ── Min/max clamping ───────────────────────────────────────────────────────────

describe('resolveQSOrderSize — min/max clamping', () => {
  it('clamps below-minimum UP to minLot (honour trade intent)', () => {
    const req = makeReq({ size: { units: 0.01 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(true);
    // 0.01 base units → 0.01/100 = 0.0001 lots → below minLot → clamped to 0.01 * 100 = 1
    expect(req.qty).toBeCloseTo(1, 6);
  });

  it('rejects above-maximum with descriptive error', () => {
    const req = makeReq({ size: { lots: 200 } });
    const result = resolveQSOrderSize(req, XAU);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('exceeds broker maximum 100 lots');
    expect(result.error).toContain('XAUUSD');
  });

  it('allows maxLot when maxLot=0 (unlimited)', () => {
    const ctx: SizeResolutionContext = { ...XAU, maxLot: 0 };
    const req = makeReq({ size: { lots: 500 } });
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(500 * 100, 6);
  });
});

// ── Exchange minimum notional (Binance NOTIONAL filter) ───────────────────────

describe('resolveQSOrderSize — minNotional', () => {
  /** BTCUSDT-shaped: contractSize 1, lotStep/minLot 0.00001, minNotional 5 USDT */
  const BTCUSDT: SizeResolutionContext = {
    contractSize: 1,
    lotStep: 0.00001,
    minLot: 0.00001,
    maxLot: 9000,
    minNotional: 5,
    price: 90_000,
    equity: 100_000,
  };

  it('rejects a size-resolved order below the exchange minimum notional', () => {
    const req = makeReq({ symbol: 'BTCUSDT', size: { cash: 1 } });
    const result = resolveQSOrderSize(req, BTCUSDT);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('below exchange minimum 5');
    expect(result.error).toContain('BTCUSDT');
  });

  it('accepts a size-resolved order at or above the minimum notional', () => {
    const req = makeReq({ symbol: 'BTCUSDT', size: { cash: 10 } });
    const result = resolveQSOrderSize(req, BTCUSDT);
    expect(result.resolved).toBe(true);
    expect(req.qty! * BTCUSDT.price).toBeGreaterThanOrEqual(5);
  });

  it('rejects after the minLot clamp-up when the clamped order is still below the minimum', () => {
    const req = makeReq({ symbol: 'BTCUSDT', size: { units: 0.000001 } });
    const result = resolveQSOrderSize(req, BTCUSDT);
    expect(result.resolved).toBe(false);
    expect(result.error).toContain('below exchange minimum');
  });

  it('accepts when the minLot clamp-up satisfies the minimum notional', () => {
    // minLot notional here is 0.001 * 90,000 = 90 ≥ 5
    const ctx: SizeResolutionContext = { ...BTCUSDT, lotStep: 0.001, minLot: 0.001 };
    const req = makeReq({ symbol: 'BTCUSDT', size: { units: 0.0001 } });
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(0.001, 12);
  });

  it('does not check when minNotional is 0 or absent', () => {
    const req1 = makeReq({ symbol: 'BTCUSDT', size: { cash: 1 } });
    expect(resolveQSOrderSize(req1, { ...BTCUSDT, minNotional: 0 }).resolved).toBe(true);
    const req2 = makeReq({ symbol: 'BTCUSDT', size: { cash: 1 } });
    expect(resolveQSOrderSize(req2, { ...BTCUSDT, minNotional: undefined }).resolved).toBe(true);
  });

  it('skips the check when no price is available', () => {
    const req = makeReq({ symbol: 'BTCUSDT', size: { units: 0.05 } });
    const result = resolveQSOrderSize(req, { ...BTCUSDT, price: 0 });
    expect(result.resolved).toBe(true);
  });

  it('passes an order exactly at the minimum notional', () => {
    const ctx: SizeResolutionContext = { ...BTCUSDT, lotStep: 0.01, minLot: 0.01, price: 100, minNotional: 5 };
    const req = makeReq({ symbol: 'BTCUSDT', size: { units: 0.05 } });
    const result = resolveQSOrderSize(req, ctx);
    expect(result.resolved).toBe(true);
    expect(req.qty).toBeCloseTo(0.05, 12);
  });
});
