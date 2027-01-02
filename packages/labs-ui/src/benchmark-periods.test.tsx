import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BenchmarkPeriods, monthlyBenchmarkComparison } from './benchmark-periods';

const at = (iso: string, equity: number, benchmarkEquity?: number) => ({
  time: Math.floor(Date.parse(iso) / 1000),
  equity,
  netProfit: equity - 100,
  benchmarkEquity,
});

describe('monthlyBenchmarkComparison', () => {
  const curve = [
    at('2026-09-10T00:00:00Z', 105, 102),
    at('2026-09-28T00:00:00Z', 110, 105),
    at('2026-10-15T00:00:00Z', 115, 110),
    at('2026-10-31T00:00:00Z', 121, 115.5),
    at('2026-11-20T00:00:00Z', 108.9, 103.95),
  ];

  it('chains month-end equity against month-end Buy & Hold', () => {
    const rows = monthlyBenchmarkComparison(curve, 100)!;
    expect(rows.map(row => row.month)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(rows[0].strategyReturn).toBeCloseTo(10, 6);
    expect(rows[0].benchmarkReturn).toBeCloseTo(5, 6);
    expect(rows[0].relative).toBeCloseTo(5, 6);
    expect(rows[1].strategyReturn).toBeCloseTo(10, 6);
    expect(rows[1].benchmarkReturn).toBeCloseTo(10, 6);
    expect(rows[1].relative).toBeCloseTo(0, 6);
    expect(rows[2].strategyReturn).toBeCloseTo(-10, 6);
    expect(rows[2].benchmarkReturn).toBeCloseTo(-10, 6);
    expect(rows[2].relative).toBeCloseTo(0, 6);
  });

  it('returns null without a complete benchmark series', () => {
    expect(monthlyBenchmarkComparison(undefined, 100)).toBeNull();
    expect(monthlyBenchmarkComparison([], 100)).toBeNull();
    expect(monthlyBenchmarkComparison([at('2026-09-10T00:00:00Z', 105), at('2026-10-10T00:00:00Z', 110, 104)], 100)).toBeNull();
    expect(monthlyBenchmarkComparison(curve, 0)).toBeNull();
  });

  it('returns null when a curve point lacks a finite timestamp', () => {
    expect(monthlyBenchmarkComparison([{ time: NaN, equity: 105, netProfit: 5, benchmarkEquity: 102 }], 100)).toBeNull();
    expect(monthlyBenchmarkComparison([...curve, { time: Infinity, equity: 110, netProfit: 10, benchmarkEquity: 104 }], 100)).toBeNull();
  });

  it('renders the relative table and the dividend boundary note', () => {
    const html = renderToStaticMarkup(<BenchmarkPeriods curve={curve} initialCapital={100} />);
    expect(html).toContain('<th>Month (UTC)</th><th>Strategy</th><th>Buy &amp; Hold</th><th>Difference</th>');
    expect(html).toContain('<td>2026-09</td><td class="qs-bs-positive">+10.00%</td><td>+5.00%</td><td class="qs-bs-positive">+5.00 pp</td>');
    expect(html).toContain('<td>2026-11</td><td class="qs-bs-negative">-10.00%</td><td>-10.00%</td><td class="qs-bs-positive">0.00 pp</td>');
    expect(html).toContain('dividend-adjusted comparison is unavailable');
  });

  it('renders the unavailable note without benchmark data', () => {
    expect(renderToStaticMarkup(<BenchmarkPeriods curve={undefined} initialCapital={100} />))
      .toContain('Buy &amp; Hold comparison unavailable for this run.');
  });
});
