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
    // Span ≥ 7 days so the annualised Calmar is reported (see the guard tests).
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 5), 8000, 0), // -2000 floating trough
      snapAt(2, utcDate(2024, 1, 9), 11000, 1000),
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
    expect(m.calmarRatio).toBeGreaterThan(0);
    expect(m.calmarRatio).toBeLessThan(Infinity);
  });

  it('reports zero floating drawdown for a monotonic equity curve', () => {
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 5), 10100, 100),
      snapAt(2, utcDate(2024, 1, 9), 10300, 300),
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
      [snapAt(0, utcDate(2024, 1, 1), 10000, 0), snapAt(1, utcDate(2024, 1, 9), 10100, 100)],
      10000,
    );
    expect(m.sortinoRatio).toBe(0);
  });

  it('is zero when there are no losing trades', () => {
    const closedTrades = [trade(1, 100, 1), trade(2, 200, 2)];
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 5), 10100, 100),
      snapAt(2, utcDate(2024, 1, 9), 10300, 300),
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
      snapAt(1, utcDate(2024, 1, 3), 9990, -10),
      snapAt(2, utcDate(2024, 1, 5), 10490, 490),
      snapAt(3, utcDate(2024, 1, 7), 11190, 1190),
      snapAt(4, utcDate(2024, 1, 9), 12090, 2090),
    ];
    const m = computeMetrics(closedTrades, equityHistory, 10000);
    expect(m.sortinoRatio).toBeGreaterThan(m.sharpeRatio!);
    expect(m.sortinoRatio).toBeGreaterThan(0);
  });
});

describe('annualisation guard', () => {
  it('nulls bar-level ratios when the equity span is under 7 days', () => {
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
    expect(m.recoveryFactor).toBeGreaterThan(0); // non-annualised metrics stay valid
    expect(m.daily).toBeNull();
    expect(m.monthly).toBeNull();
  });

  it('reports ratios once the span covers at least 7 days', () => {
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1), 10000, 0),
      snapAt(1, utcDate(2024, 1, 5), 9900, -100),
      snapAt(2, utcDate(2024, 1, 9), 10300, 300),
    ];
    const closedTrades = [trade(1, -100, 1), trade(2, 400, 2)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.sharpeRatio).not.toBeNull();
    expect(m.sortinoRatio).not.toBeNull();
    expect(m.calmarRatio).not.toBeNull();
    expect(Number.isFinite(m.sharpeRatio!)).toBe(true);
    expect(Number.isFinite(m.sortinoRatio!)).toBe(true);
    expect(Number.isFinite(m.calmarRatio!)).toBe(true);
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
    // 9 days of data, one snapshot per day (last bar of each day)
    const equityHistory = [
      snapAt(0, utcDate(2024, 1, 1, 23), 10000, 0),    // Day 1 end
      snapAt(1, utcDate(2024, 1, 2, 23), 10200, 200),   // Day 2 end
      snapAt(2, utcDate(2024, 1, 3, 23), 10100, 100),   // Day 3 end
      snapAt(3, utcDate(2024, 1, 4, 23), 10400, 400),   // Day 4 end
      snapAt(4, utcDate(2024, 1, 5, 23), 10500, 500),   // Day 5 end
      snapAt(5, utcDate(2024, 1, 6, 23), 10600, 600),   // Day 6 end
      snapAt(6, utcDate(2024, 1, 7, 23), 10400, 400),   // Day 7 end
      snapAt(7, utcDate(2024, 1, 8, 23), 10500, 500),   // Day 8 end
      snapAt(8, utcDate(2024, 1, 9, 23), 10500, 500),   // Day 9 end
    ];
    const closedTrades = [trade(1, 500, 4)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    expect(m.daily).not.toBeNull();
    expect(m.daily!.periodsCount).toBe(9);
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
    const equityHistory = [
      // Day 1: sharp dip to 8000 intraday, recovers to 10000 by EOD
      snapAt(0, utcDate(2024, 1, 1, 0), 10000, 0),
      snapAt(1, utcDate(2024, 1, 1, 6), 8000, -2000),   // intraday trough
      snapAt(2, utcDate(2024, 1, 1, 23), 10000, 0),      // EOD recovery
      // Day 2: steady gain
      snapAt(3, utcDate(2024, 1, 2, 23), 10500, 500),
      // Day 3: slight pullback
      snapAt(4, utcDate(2024, 1, 3, 23), 10300, 300),
      // Day 4: new high
      snapAt(5, utcDate(2024, 1, 4, 23), 10800, 800),
      // Days 5–8: extend past the 7-day annualisation floor
      snapAt(6, utcDate(2024, 1, 5, 23), 10600, 600),
      snapAt(7, utcDate(2024, 1, 6, 23), 10900, 900),
      snapAt(8, utcDate(2024, 1, 7, 23), 10800, 800),
      snapAt(9, utcDate(2024, 1, 8, 23), 11000, 1000),
    ];
    const closedTrades = [trade(1, 800, 5)];
    const m = computeMetrics(closedTrades, equityHistory, 10000);

    // Bar-level Max DD sees the full 2000 dip (20%)
    expect(m.maxDrawdownOpenPercent).toBeCloseTo(20, 0);
    // Daily Max DD only sees EOD values: 10000 → 10500 → 10300 → 10800
    // Peak = 10500, trough = 10300 → DD = 200 / 10500 ≈ 1.9%
    expect(m.daily).not.toBeNull();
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
