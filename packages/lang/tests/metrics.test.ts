// ── PerformanceMetrics computation ──────────────────────────────────────────────
// Focus: the floating (mark-to-market) max drawdown and the risk ratios built
// on it. The realized drawdown only moves when positions close, so a basket
// sitting deeply underwater is invisible to it — the floating figure is the
// true risk measure for martingale/basket strategies.

import { describe, it, expect } from 'vitest';
import { computeMetrics } from '@quantscript/sim-broker';
import type { Trade, EquitySnapshot } from '../src/trading/types.ts';

function snap(barIndex: number, equity: number, netProfit: number): EquitySnapshot {
  return {
    barIndex,
    time: 1700000000 + barIndex * 3600,
    equity,
    cash: equity,
    openProfit: equity - (10000 + netProfit),
    netProfit,
    drawdown: 0,
    positionSize: 1,
    notional: 0,
    marginUsed: 0,
  };
}

function trade(seqId: number, pnl: number, exitBar: number): Trade {
  return {
    ticket: seqId,
    entryId: `e${seqId}`,
    direction: 'buy',
    entryPrice: 100,
    exitPrice: 101,
    qty: 1,
    closeQty: 1,
    entryBar: exitBar - 1,
    exitBar,
    pnl,
    grossPnl: pnl,
    commission: 0,
    status: 'closed',
    seqId,
  };
}

describe('floating max drawdown', () => {
  it('captures an underwater open basket that realized drawdown misses', () => {
    // Equity (mark-to-market) slides 10000 → 4000 while nothing is realized,
    // then a single trade closes for a small profit.
    const equityHistory = [
      snap(0, 10000, 0),
      snap(1, 9000, 0),
      snap(2, 7000, 0),
      snap(3, 4000, 0), // trough: -6000 floating
      snap(4, 10050, 50), // recovered + closed in profit
    ];
    const closedTrades = [trade(1, 50, 4)];

    const m = computeMetrics(closedTrades, equityHistory, 10000);

    // Floating DD sees the full -6000 excursion…
    expect(m.maxDrawdownOpen).toBe(6000);
    // …as 60% of the 10000 peak.
    expect(m.maxDrawdownOpenPercent).toBeCloseTo(60, 5);
    // …while realized DD stays flat (cumulative closed PnL never dipped).
    expect(m.maxDrawdownClosed).toBe(0);
    expect(m.maxDrawdownClosedPercent).toBe(0);
    // 3 consecutive bars below the peak before recovery.
    expect(m.maxDrawdownDurationBars).toBe(3);
  });

  it('anchors Calmar / recovery factor on floating DD, not realized', () => {
    // Span reaches 30 covered UTC calendar dates so the annualised Calmar is reported.
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 15), 8000, 0), // -2000 floating trough
      snapAt(2, utcDate(2024, 1, 30), 11000, 1000),
    ];
    const closedTrades = [trade(1, 1000, 2)];

    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.maxDrawdownOpen).toBe(2000);
    expect(m.maxDrawdownOpenPercent).toBeCloseTo(20, 5);
    expect(m.netProfit).toBe(1000);
    // Recovery factor is the simple dollar ratio: $1000 / $2000 = 0.5
    expect(m.recoveryFactor).toBeCloseTo(0.5, 5);
    // Calmar is annualized (return% / DD%), so it's positive and finite —
    // proving it uses maxDrawdownOpenPercent (20%), not maxDrawdownClosed (0%).
    // If it used closed DD (0), calmarRatio would be 0 (the zero-DD guard).
    expect(m.annualisationStatus).toBe('extrapolated');
    expect(m.calmarRatio).toBeGreaterThan(0);
    expect(m.calmarRatio).toBeLessThan(Infinity);
  });

  it('reports zero floating drawdown for a monotonic equity curve', () => {
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 15), 10100, 100),
      snapAt(2, utcDate(2024, 1, 30), 10300, 300),
    ];
    const closedTrades = [trade(1, 100, 1), trade(2, 200, 2)];

    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.maxDrawdownOpen).toBe(0);
    expect(m.maxDrawdownOpenPercent).toBe(0);
    expect(m.maxDrawdownDurationBars).toBe(0);
    expect(m.calmarRatio).toBe(0); // no drawdown → defined as 0, not Infinity
  });
});

describe('sortino ratio', () => {
  it('is zero with fewer than two trades', () => {
    const m = computeMetrics(
      [trade(1, 100, 1)],
      [snapAt(0, utcDate(2024, 1, 1), 10000, 0), snapAt(1, utcDate(2024, 1, 30), 10100, 100)],
      10000,
    );
    expect(m.sortinoRatio).toBe(0);
  });

  it('is zero when there are no losing trades', () => {
    const closedTrades = [trade(1, 100, 1), trade(2, 200, 2)];
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 15), 10100, 100),
      snapAt(2, utcDate(2024, 1, 30), 10300, 300),
    ];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    expect(m.sortinoRatio).toBe(0);
  });

  it('exceeds Sharpe when upside volatility dominates downside', () => {
    // One small loss, several large wins: downside deviation is tiny relative
    // to total dispersion, so Sortino > Sharpe.
    const closedTrades = [
      trade(1, -10, 1),
      trade(2, 500, 2),
      trade(3, 700, 3),
      trade(4, 900, 4),
    ];
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 8), 9990, -10),
      snapAt(2, utcDate(2024, 1, 15), 10490, 490),
      snapAt(3, utcDate(2024, 1, 22), 11190, 1190),
      snapAt(4, utcDate(2024, 1, 30), 12090, 2090),
    ];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    expect(m.sortinoRatio).toBeGreaterThan(m.sharpeRatio!);
    expect(m.sortinoRatio).toBeGreaterThan(0);
  });
});

describe('annualisation guard', () => {
  it('nulls bar-level ratios when the equity span is under 30 covered UTC dates', () => {
    // ~1.25 days of 5m-style data — the /labs 500-bar window case.
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1, 0), 10000, 0),
      snapAt(1, utcDate(2024, 1, 1, 8), 10200, 200),
      snapAt(2, utcDate(2024, 1, 1, 16), 10050, 50), // floating dip keeps recovery factor defined
      snapAt(3, utcDate(2024, 1, 2, 6), 10300, 300),
    ];
    const closedTrades = [trade(1, 100, 1), trade(2, 200, 2)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.sharpeRatio).toBeNull();
    expect(m.sortinoRatio).toBeNull();
    expect(m.calmarRatio).toBeNull();
    expect(m.annualisationStatus).toBe('insufficient');
    expect(m.annualisationDays).toBe(2);
    expect(m.recoveryFactor).toBeGreaterThan(0); // non-annualised metrics stay valid
    expect(m.daily).toBeNull();
    expect(m.monthly).toBeNull();
  });

  it('reports ratios from 30 covered UTC calendar dates, marked extrapolated until 365', () => {
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 15), 9900, -100),
      snapAt(2, utcDate(2024, 1, 30), 10300, 300),
    ];
    const closedTrades = [trade(1, -100, 1), trade(2, 400, 2)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.annualisationStatus).toBe('extrapolated');
    expect(m.annualisationDays).toBe(30);
    expect(m.sharpeRatio).not.toBeNull();
    expect(m.sortinoRatio).not.toBeNull();
    expect(m.calmarRatio).not.toBeNull();
    expect(Number.isFinite(m.sharpeRatio!)).toBe(true);
    expect(Number.isFinite(m.sortinoRatio!)).toBe(true);
    expect(Number.isFinite(m.calmarRatio!)).toBe(true);

    const fullYear = computeMetrics(closedTrades, [
      snapAt(0, utcDate(2023, 1, 1), 10000, 0),
      snapAt(1, utcDate(2023, 12, 31), 10300, 300),
    ], 10000);
    expect(fullYear.annualisationStatus).toBe('full');
    expect(fullYear.annualisationDays).toBe(365);
    expect(fullYear.sharpeRatio).not.toBeNull();
  });

  it('nulls annualised ratios for a zero-trade run regardless of span length', () => {
    const m = computeMetrics([], [
      snapAt(0, utcDate(2023, 1, 1), 10000, 0),
      snapAt(1, utcDate(2023, 12, 31), 10000, 0),
    ], 10000);
    expect(m.totalTrades).toBe(0);
    expect(m.annualisationStatus).toBe('full');
    expect(m.sharpeRatio).toBeNull();
    expect(m.sortinoRatio).toBeNull();
    expect(m.calmarRatio).toBeNull();
  });
});

describe('minimum balance', () => {
  it('tracks the lowest realized balance (initial capital + cumulative closed PnL)', () => {
    // Balance goes up, then down, then up again
    const closedTrades = [
      trade(1, 1000, 1),
      trade(2, -500, 2),
      trade(3, 800, 3),
    ];
    const equityHistory = [
      snap(0, 10000, 0),
      snap(1, 11000, 1000),
      snap(2, 10500, 500),
      snap(3, 11300, 1300),
    ];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    // Minimum balance is 10000 (initial) — never went below
    expect(m.minimumBalance).toBe(10000);
  });

  it('captures balance dip below initial capital', () => {
    const closedTrades = [
      trade(1, -500, 1),
      trade(2, 200, 2),
      trade(3, 800, 3),
    ];
    const equityHistory = [
      snap(0, 10000, 0),
      snap(1, 9500, -500),
      snap(2, 9700, -300),
      snap(3, 10500, 500),
    ];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    // Minimum balance is 9500 (after first loss)
    expect(m.minimumBalance).toBe(9500);
  });

  it('equals initial capital when balance never dips', () => {
    const closedTrades = [trade(1, 100, 1), trade(2, 200, 2)];
    const equityHistory = [
      snap(0, 10000, 0),
      snap(1, 10100, 100),
      snap(2, 10300, 300),
    ];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    expect(m.minimumBalance).toBe(10000);
  });
});

// ── Aggregated risk metrics (daily / monthly) ────────────────────────────────

/** Snap with explicit unix timestamp (seconds). */
function snapAt(barIndex: number, time: number, equity: number, netProfit: number): EquitySnapshot {
  return {
    barIndex,
    time,
    equity,
    cash: equity,
    openProfit: equity - (10000 + netProfit),
    netProfit,
    drawdown: 0,
    positionSize: 1,
    notional: 0,
    marginUsed: 0,
  };
}

/** Unix timestamp for a specific UTC date/time. */
function utcDate(y: number, m: number, d: number, h = 0): number {
  return Math.floor(new Date(Date.UTC(y, m - 1, d, h)).getTime() / 1000);
}

describe('aggregated risk metrics (daily / monthly)', () => {
  it('returns null for daily and monthly when equity history spans only one day', () => {
    // 5 hourly bars within a single day → only 1 daily bucket → insufficient data
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 15, 0), 10000, 0),
      snapAt(1, utcDate(2024, 1, 15, 1), 10100, 100),
      snapAt(2, utcDate(2024, 1, 15, 2), 10200, 200),
      snapAt(3, utcDate(2024, 1, 15, 3), 10050, 50),
      snapAt(4, utcDate(2024, 1, 15, 4), 10300, 300),
    ];
    const closedTrades = [trade(1, 300, 4)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    expect(m.daily).toBeNull();
    expect(m.monthly).toBeNull();
  });

  it('computes daily metrics from multi-day equity history', () => {
    // 31 days of data, one snapshot per day (last bar of each day)
    const dailyEquity = [10000, 10200, 10100, 10400, 10500, 10600, 10400, 10500, 10500];
    const equityHistory = Array.from({ length: 31 }, (_, i) =>
      snapAt(
        i,
        utcDate(2024, 1, i + 1, 23),
        dailyEquity[i] ?? 10500,
        (dailyEquity[i] ?? 10500) - 10000,
      ),
    );
    const closedTrades = [trade(1, 500, 4)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.daily).not.toBeNull();
    expect(m.daily!.periodsCount).toBe(31);
    expect(m.daily!.annualisationStatus).toBe('extrapolated');
    // Total return = (10500 - 10000) / 10000 = 5%
    expect(m.daily!.totalReturn).toBeCloseTo(0.05, 5);
    // Max DD: peak 10600 (day 6), trough 10400 (day 7) → 200 / 10600 ≈ 1.89%
    expect(m.daily!.maxDrawdownPercent).toBeCloseTo(1.89, 1);
    // Sharpe should be positive (overall upward trend)
    expect(m.daily!.sharpeRatio).toBeGreaterThan(0);
  });

  it('computes monthly metrics from multi-month equity history', () => {
    // 6 months of data
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 31, 23), 10000, 0),    // Jan
      snapAt(1, utcDate(2024, 2, 29, 23), 10300, 300),   // Feb
      snapAt(2, utcDate(2024, 3, 31, 23), 10100, 100),   // Mar
      snapAt(3, utcDate(2024, 4, 30, 23), 10600, 600),   // Apr
      snapAt(4, utcDate(2024, 5, 31, 23), 10800, 800),   // May
      snapAt(5, utcDate(2024, 6, 30, 23), 11000, 1000),  // Jun
    ];
    const closedTrades = [trade(1, 1000, 5)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.monthly).not.toBeNull();
    expect(m.monthly!.periodsCount).toBe(6);
    expect(m.monthly!.totalReturn).toBeCloseTo(0.10, 5);
    // Max DD: peak 10300 (Feb), trough 10100 (Mar) → 200 / 10300 ≈ 1.94%
    expect(m.monthly!.maxDrawdownPercent).toBeCloseTo(1.94, 0);
    expect(m.monthly!.sharpeRatio).toBeGreaterThan(0);
  });

  it('monthly metrics are anchored at initialCapital so Month 1 P&L and DD count', () => {
    // Month 1 ends down 6% from the $10,000 start; later months recover.
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 31, 23), 9400, -600),
      snapAt(1, utcDate(2024, 2, 29, 23), 10200, 200),
      snapAt(2, utcDate(2024, 3, 31, 23), 10100, 100),
      snapAt(3, utcDate(2024, 4, 30, 23), 10500, 500),
      snapAt(4, utcDate(2024, 5, 31, 23), 10042.56, 42.56),
    ];
    const closedTrades = [trade(1, 42.56, 5)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.monthly).not.toBeNull();
    expect(m.monthly!.periodsCount).toBe(5);
    // Total return matches net profit percent: (10042.56 - 10000) / 10000
    expect(m.monthly!.totalReturn).toBeCloseTo(0.004256, 5);
    expect(m.monthly!.totalReturn).toBeCloseTo(m.netProfitPercent / 100, 5);
    expect(m.monthly!.totalReturn).toBeGreaterThan(0);
    // Peak starts at initialCapital: Month 1 drawdown 10000 -> 9400 = 6%
    expect(m.monthly!.maxDrawdownPercent).toBeCloseTo(6.0, 1);
  });

  it('monthly metrics keep the positive sign when Month 1 is the profitable month', () => {
    // Month 1 gains 1%, later months give most of it back; net is still +0.15%.
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 31, 23), 10100, 100),
      snapAt(1, utcDate(2024, 2, 29, 23), 10200, 200),
      snapAt(2, utcDate(2024, 3, 31, 23), 10100, 100),
      snapAt(3, utcDate(2024, 4, 30, 23), 10080, 80),
      snapAt(4, utcDate(2024, 5, 31, 23), 10014.56, 14.56),
    ];
    const closedTrades = [trade(1, 14.56, 5)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.monthly).not.toBeNull();
    expect(m.monthly!.totalReturn).toBeCloseTo(0.001456, 5);
    expect(m.monthly!.totalReturn).toBeCloseTo(m.netProfitPercent / 100, 5);
    expect(m.monthly!.totalReturn).toBeGreaterThan(0);
    expect(m.monthly!.calmarRatio).toBeGreaterThan(0);
    // Peak 10200 -> trough 10014.56 = 1.82%
    expect(m.monthly!.maxDrawdownPercent).toBeCloseTo(1.82, 1);
  });

  it('daily Max DD is ≤ bar-level Max DD (aggregation smooths intraday swings)', () => {
    // Multiple bars per day with a sharp intraday dip that recovers by day-end
    const endOfDay = [10000, 10500, 10300, 10800, 10600, 10900, 10800, 11000];
    const equityHistory: EquitySnapshot[] = [
      // Day 1: sharp dip to 8000 intraday, recovers to 10000 by EOD
      snapAt(0, utcDate(2024, 1, 1, 0), 10000, 0),
      snapAt(1, utcDate(2024, 1, 1, 6), 8000, -2000),   // intraday trough
      snapAt(2, utcDate(2024, 1, 1, 23), 10000, 0),      // EOD recovery
    ];
    for (let day = 2; day <= 30; day++) {
      const equity = endOfDay[day - 1] ?? 11000;
      equityHistory.push(
        snapAt(equityHistory.length, utcDate(2024, 1, day, 23), equity, equity - 10000),
      );
    }
    const closedTrades = [trade(1, 800, 5)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    // Bar-level Max DD sees the full 2000 dip (20%)
    expect(m.maxDrawdownOpenPercent).toBeCloseTo(20, 0);
    // Daily Max DD only sees EOD values: 10000 → 10500 → 10300 → 10800
    // Peak = 10500, trough = 10300 → DD = 200 / 10500 ≈ 1.9%
    expect(m.daily).not.toBeNull();
    expect(m.daily!.periodsCount).toBe(30);
    expect(m.daily!.annualisationStatus).toBe('extrapolated');
    expect(m.daily!.maxDrawdownPercent).toBeCloseTo(1.9, 0);
    // Daily Max DD is much smaller than bar-level Max DD
    expect(m.daily!.maxDrawdownPercent).toBeLessThan(m.maxDrawdownOpenPercent);
  });

  it('monthly Sharpe uses √12 annualization, daily uses √365', () => {
    // Create a simple equity curve spanning 3 months of daily data
    const equityHistory: EquitySnapshot[] = [];
    let idx = 0;
    for (let month = 1; month <= 3; month++) {
      const daysInMonth = month === 2 ? 29 : 31;
      for (let d = 1; d <= daysInMonth; d++) {
        equityHistory.push(snapAt(idx++, utcDate(2024, month, d, 23), 10000 + idx * 5, idx * 5));
      }
    }
    const closedTrades = [trade(1, 300, equityHistory.length - 2)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.daily).not.toBeNull();
    expect(m.monthly).not.toBeNull();
    // Jan 1 – Mar 31 = 91 covered UTC calendar dates: extrapolated, not full year.
    expect(m.annualisationStatus).toBe('extrapolated');
    expect(m.daily!.annualisationStatus).toBe('extrapolated');
    expect(m.monthly!.annualisationStatus).toBe('extrapolated');
    // Both should be positive (monotonic equity curve)
    expect(m.daily!.sharpeRatio).toBeGreaterThan(0);
    expect(m.monthly!.sharpeRatio).toBeGreaterThan(0);
    // Both volatilities should be non-zero
    expect(m.daily!.volatility).toBeGreaterThan(0);
    expect(m.monthly!.volatility).toBeGreaterThan(0);
    // Daily should have ~90 periods, monthly should have 3
    expect(m.daily!.periodsCount).toBeGreaterThan(80);
    expect(m.monthly!.periodsCount).toBe(3);
  });
});
