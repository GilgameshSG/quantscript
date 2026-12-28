// Daily/monthly drawdown duration counts period ends strictly below the
// high-water mark; a flat curve at the peak is zero duration (#127).

import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';

const T0 = Date.UTC(2025, 0, 1) / 1000;

function flatBar(i: number, price: number) {
  return { time: T0 + 86400 * i, open: price, high: price, low: price, close: price, volume: null };
}

describe('aggregated drawdown duration on a flat equity curve (issue #127)', () => {
  it('reports zero duration for bars, days and months when equity never drops', () => {
    const e = new SimEngine({ initialCapital: 10_000 });
    for (let i = 0; i < 90; i++) {
      e.beginBar(flatBar(i, 2000), i);
      if (i === 0) e.order('one', 'buy', 1, 'fixed');
    }

    const { metrics: m, equityCurve: c, openTrades } = e.finalize();
    expect(openTrades).toHaveLength(1);
    expect(c).toHaveLength(90);
    expect(Math.min(...c.map(s => s.equity))).toBe(10_000);
    expect(Math.max(...c.map(s => s.equity))).toBe(10_000);
    expect(m.maxDrawdownOpen).toBe(0);
    expect(m.maxDrawdownDurationBars).toBe(0);
    expect(m.daily?.maxDrawdown).toBe(0);
    expect(m.daily?.maxDrawdownDurationPeriods).toBe(0);
    expect(m.monthly?.maxDrawdown).toBe(0);
    expect(m.monthly?.maxDrawdownDurationPeriods).toBe(0);
  });

  it('still counts daily periods while equity stays below the peak', () => {
    const e = new SimEngine({ initialCapital: 10_000 });
    for (let i = 0; i < 90; i++) {
      const price = i < 10 ? 2000 : 1900;
      e.beginBar(flatBar(i, price), i);
      if (i === 0) e.order('one', 'buy', 1, 'fixed');
    }

    const { metrics: m } = e.finalize();
    expect(m.daily?.maxDrawdown).toBeCloseTo(100, 10);
    expect(m.daily?.maxDrawdownDurationPeriods).toBeGreaterThan(0);
  });
});
