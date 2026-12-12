import { describe, it, expect } from 'vitest';
import { computeRiskMetrics, MIN_ANNUALISATION_DAYS } from '../src/risk-metrics.ts';
import type { EquityCurvePoint } from '../src/types.ts';

const T0 = 1_700_000_000;
const HOUR = 3600;
const DAY = 86400;

/** Curve with one point per `stepSeconds`, drifting equity so returns vary. */
function curve(points: number, stepSeconds: number): EquityCurvePoint[] {
  return Array.from({ length: points }, (_, i) => ({
    time: T0 + i * stepSeconds,
    equity: 10000 + i * 10 + (i % 3) * 5,
  }));
}

describe('computeRiskMetrics annualisation span guard', () => {
  it('nulls annualised ratios on a short span (7 hourly bars)', () => {
    // QC-007 regression: annualising 6 hours of equity noise produced
    // Sharpe -51.31 / Calmar -1148.57 on a public analytics page.
    const r = computeRiskMetrics(curve(7, HOUR), 10000, '1h');
    expect(r).not.toBeNull();
    expect(r!.sharpeRatio).toBeNull();
    expect(r!.sortinoRatio).toBeNull();
    expect(r!.calmarRatio).toBeNull();
    expect(r!.volatility).toBeNull();
    // Non-annualised figures stay available.
    expect(r!.totalReturn).toBeGreaterThan(0);
    expect(r!.barsCount).toBe(7);
    expect(typeof r!.maxDrawdownPct).toBe('number');
  });

  it('reports annualised ratios once the span reaches the minimum covered days', () => {
    const r = computeRiskMetrics(curve(MIN_ANNUALISATION_DAYS + 1, DAY), 10000, '1D');
    expect(r).not.toBeNull();
    expect(typeof r!.sharpeRatio).toBe('number');
    expect(typeof r!.sortinoRatio).toBe('number');
    expect(typeof r!.calmarRatio).toBe('number');
    expect(typeof r!.volatility).toBe('number');
    expect(Number.isFinite(r!.sharpeRatio!)).toBe(true);
  });

  it('boundary: just under the minimum stays null, exactly at it computes', () => {
    const under = computeRiskMetrics(curve(2, DAY * MIN_ANNUALISATION_DAYS - 1), 10000, '1D');
    expect(under!.sharpeRatio).toBeNull();
    const at = computeRiskMetrics(curve(2, DAY * MIN_ANNUALISATION_DAYS), 10000, '1D');
    expect(typeof at!.sharpeRatio).toBe('number');
  });

  it('still returns null outright below 2 points', () => {
    expect(computeRiskMetrics([], 10000, '1h')).toBeNull();
    expect(computeRiskMetrics(curve(1, HOUR), 10000, '1h')).toBeNull();
  });

  it('keeps the existing CAGR guard (needs a full year)', () => {
    const r = computeRiskMetrics(curve(30, DAY), 10000, '1D');
    expect(r!.sharpeRatio).not.toBeNull();
    expect(r!.cagr).toBeNull();
  });
});