import { describe, it, expect } from 'vitest';
import { computeRiskMetrics } from '../src/risk-metrics.ts';
import { MIN_ANNUALISATION_DAYS, FULL_YEAR_ANNUALISATION_DAYS } from '../src/annualisation.ts';
import type { EquityCurvePoint } from '../src/types.ts';

const HOUR = 3600;
const DAY = 86400;

function utc(y: number, m: number, d: number, h = 0): number {
  return Math.floor(Date.UTC(y, m - 1, d, h) / 1000);
}

/** Curve with one point per `stepSeconds`, drifting equity so returns vary. */
function curve(points: number, stepSeconds: number, start = utc(2025, 1, 1)): EquityCurvePoint[] {
  return Array.from({ length: points }, (_, i) => ({
    time: start + i * stepSeconds,
    equity: 10000 + i * 10 + (i % 3) * 5,
  }));
}

describe('computeRiskMetrics annualisation convention', () => {
  it('nulls annualised ratios on a short span (7 hourly bars)', () => {
    // QC-007 regression: annualising 6 hours of equity noise produced
    // Sharpe -51.31 / Calmar -1148.57 on a public analytics page.
    const r = computeRiskMetrics(curve(7, HOUR), 10000, '1h');
    expect(r).not.toBeNull();
    expect(r!.sharpeRatio).toBeNull();
    expect(r!.sortinoRatio).toBeNull();
    expect(r!.calmarRatio).toBeNull();
    expect(r!.volatility).toBeNull();
    expect(r!.annualisationStatus).toBe('insufficient');
    expect(r!.annualisationDays).toBe(1);
    // Non-annualised figures stay available.
    expect(r!.totalReturn).toBeGreaterThan(0);
    expect(r!.barsCount).toBe(7);
    expect(typeof r!.maxDrawdownPct).toBe('number');
  });

  it('reports annualised ratios from 30 covered UTC calendar dates onward', () => {
    const r = computeRiskMetrics(curve(MIN_ANNUALISATION_DAYS, DAY), 10000, '1D');
    expect(r).not.toBeNull();
    expect(r!.annualisationStatus).toBe('extrapolated');
    expect(r!.annualisationDays).toBe(30);
    expect(typeof r!.sharpeRatio).toBe('number');
    expect(typeof r!.sortinoRatio).toBe('number');
    expect(typeof r!.calmarRatio).toBe('number');
    expect(typeof r!.volatility).toBe('number');
    expect(Number.isFinite(r!.sharpeRatio!)).toBe(true);
  });

  it('boundary: 29 dates stay null, 30 compute, 364 stay extrapolated, 365 are full', () => {
    const under = computeRiskMetrics(
      [{ time: utc(2025, 1, 1), equity: 10000 }, { time: utc(2025, 1, 29, 23), equity: 10100 }],
      10000,
      '1D',
    );
    expect(under!.sharpeRatio).toBeNull();
    expect(under!.annualisationStatus).toBe('insufficient');
    expect(under!.annualisationDays).toBe(29);

    const atThirty = computeRiskMetrics(
      [{ time: utc(2025, 1, 1), equity: 10000 }, { time: utc(2025, 1, 30), equity: 10100 }],
      10000,
      '1D',
    );
    expect(typeof atThirty!.sharpeRatio).toBe('number');
    expect(atThirty!.annualisationStatus).toBe('extrapolated');
    expect(atThirty!.annualisationDays).toBe(30);

    const nearYear = computeRiskMetrics(curve(FULL_YEAR_ANNUALISATION_DAYS - 1, DAY), 10000, '1D');
    expect(nearYear!.annualisationStatus).toBe('extrapolated');
    expect(nearYear!.annualisationDays).toBe(364);

    const fullYear = computeRiskMetrics(curve(FULL_YEAR_ANNUALISATION_DAYS, DAY), 10000, '1D');
    expect(fullYear!.annualisationStatus).toBe('full');
    expect(fullYear!.annualisationDays).toBe(365);
  });

  it('still returns null outright below 2 points', () => {
    expect(computeRiskMetrics([], 10000, '1h')).toBeNull();
    expect(computeRiskMetrics(curve(1, HOUR), 10000, '1h')).toBeNull();
  });

  it('exposes CAGR only once the span covers 365 UTC calendar dates', () => {
    const short = computeRiskMetrics(curve(30, DAY), 10000, '1D');
    expect(short!.sharpeRatio).not.toBeNull();
    expect(short!.cagr).toBeNull();

    const full = computeRiskMetrics(curve(365, DAY), 10000, '1D');
    expect(full!.annualisationStatus).toBe('full');
    expect(full!.cagr).not.toBeNull();
    expect(full!.cagr!).toBeGreaterThan(0);
  });
});
