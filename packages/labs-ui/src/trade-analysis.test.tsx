import { CumulativeRealized, cumulativeRealized } from './cumulative-realized';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Candle } from '@quantscript/data';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { summarizeDistribution, TradeDistribution } from './trade-distribution';
import { TradeExcursions, measureClosedLegs } from './trade-excursions';
import { TradePeriods } from './trade-periods';
import { TradeStreaks } from './trade-streaks';

type ClosedTrade = NonNullable<LabsReportModel['closedTrades']>[number];

const T0 = 1700000000;

function candle(index: number, high: number, low: number): Candle {
  return { time: T0 + index * 3600, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 10 };
}

function trade(overrides: Partial<ClosedTrade> = {}): ClosedTrade {
  return {
    ticket: 1, entryId: 'e1', direction: 'buy', entryPrice: 100, exitPrice: 110,
    qty: 1, closeQty: 1, entryBar: 0, exitBar: 2, pnl: 10, grossPnl: 10, commission: 0,
    status: 'closed', seqId: 1, ...overrides,
  };
}

function report(overrides: Partial<LabsReportModel> = {}): LabsReportModel {
  return {
    symbol: 'TEST', timeframe: '1h', barCount: 3, executionTimeMs: 1,
    startTime: '', endTime: '', initialCapital: 10000, finalEquity: 10010,
    netProfit: 10, netProfitPercent: 0.1, grossProfit: 10, grossLoss: 0, profitFactor: 1,
    totalTrades: 1, winningTrades: 1, losingTrades: 0, winRate: 100, avgWin: 10, avgLoss: 0,
    largestWin: 10, largestLoss: 0, maxDrawdownOpen: 0, maxDrawdownOpenPercent: 0,
    maxDrawdownClosed: 0, maxDrawdownClosedPercent: 0, sharpeRatio: null, sortinoRatio: null,
    calmarRatio: null, annualisationStatus: 'insufficient', annualisationDays: 0,
    expectancy: 10, minimumBalance: 10000, totalCommission: 0, totalSwap: 0, inputs: {},
    broker: {
      spread: 0, slippage: 0, candlePrice: 'bid', leverage: 1, currency: 'USD',
      feeModel: 'none', feeRate: null, fillTimeframe: null,
    },
    ...overrides,
  };
}

function excursions(candles: Candle[], rep: LabsReportModel, legs: ClosedTrade[]) {
  return measureClosedLegs({ ...rep, closedTrades: legs }, candles).closedTrades!;
}

describe('measureClosedLegs', () => {
  const candles = [candle(0, 105, 95), candle(1, 120, 90), candle(2, 112, 108)];
  const leg = trade({ symbol: 'TEST', entryTime: T0, exitTime: T0 + 7200 });

  it('measures fully held bars and the realized exit', () => {
    const [measured] = excursions(candles, report(), [leg]);
    expect(measured.barExcursion).toEqual({ mfe: 20, mae: -10 });
  });

  it('invalidates an extreme a boundary bar could beat', () => {
    const [measured] = excursions([candle(0, 130, 95), candles[1], candles[2]], report(), [leg]);
    expect(measured.barExcursion).toEqual({ mfe: null, mae: -10 });
  });

  it('measures legs that omit the optional trade symbol', () => {
    const [measured] = excursions(candles, report(), [trade({ entryTime: T0, exitTime: T0 + 7200 })]);
    expect(measured.barExcursion).toEqual({ mfe: 20, mae: -10 });
  });

  it('prices the exit side of a mid candle feed', () => {
    const [measured] = excursions(candles, report({ broker: { ...report().broker!, spread: 2, candlePrice: 'mid' } }), [
      trade({ symbol: 'TEST', entryTime: T0, exitTime: T0 + 7200, exitPrice: 109 }),
    ]);
    expect(measured.barExcursion).toEqual({ mfe: 19, mae: -11 });
  });

  it('refuses to measure against a series the run did not execute over', () => {
    const [measured] = excursions(candles.slice(0, 2), report(), [leg]);
    expect(measured.barExcursion).toEqual({ mfe: null, mae: null });
  });
});

describe('TradeExcursions', () => {
  it('counts legs with an unavailable extreme', () => {
    const html = renderToStaticMarkup(<TradeExcursions trades={[{ ...trade(), barExcursion: { mfe: null, mae: -2 } }]} currency="USD" />);
    expect(html).toContain('1 of 1 closed legs have an unavailable extreme.');
    expect(html).toContain('<td>Unavailable</td><td>-2.00</td>');
  });
});

describe('TradeStreaks', () => {
  const legs = (pnls: number[]) => pnls.map((pnl, i) => trade({ pnl, exitBar: i, seqId: i + 1 }));

  it('reports the longest runs in exit order', () => {
    const html = renderToStaticMarkup(<TradeStreaks trades={legs([1, 2, -1, -2, -3, 4])} currency="USD" />);
    expect(html).toContain('<dt>Longest winning streak</dt><dd>2</dd>');
    expect(html).toContain('<dt>Longest losing streak</dt><dd>3</dd>');
    expect(html).toContain('<dt>Latest streak</dt><dd>1 wins</dd>');
  });

  it('resets a streak on breakeven', () => {
    const html = renderToStaticMarkup(<TradeStreaks trades={legs([1, 0, 1])} currency="USD" />);
    expect(html).toContain('<dt>Longest winning streak</dt><dd>1</dd>');
    expect(html).toContain('<dt>Longest losing streak</dt><dd>0</dd>');
  });

  it('reports streak amounts and renders the timeline', () => {
    const html = renderToStaticMarkup(<TradeStreaks trades={legs([1, 2, -1, -2, -3, 4])} currency="USD" />);
    expect(html).toContain('<dt>Longest winning streak net P&amp;L</dt><dd>3.00 USD</dd>');
    expect(html).toContain('<dt>Longest losing streak net P&amp;L</dt><dd>-6.00 USD</dd>');
    expect(html).toContain('<dt>Largest winning streak by net P&amp;L</dt><dd>1 trade · 4.00 USD</dd>');
    expect(html).toContain('<dt>Largest losing streak by net P&amp;L</dt><dd>3 trades · -6.00 USD</dd>');
    expect(html.match(/qs-streak-seg/g)).toHaveLength(3);
    expect(html).toContain('3 streaks over 6 closed trades');
    expect(html).toContain('flex-grow:3');
  });

  it('separates missing trade data from an empty run', () => {
    expect(renderToStaticMarkup(<TradeStreaks trades={undefined} currency="USD" />)).toContain('Trade data unavailable.');
    expect(renderToStaticMarkup(<TradeStreaks trades={[]} currency="USD" />)).toContain('No closed trades.');
  });
});

describe('TradePeriods', () => {
  const at = (iso: string, pnl: number, seqId: number) =>
    trade({ pnl, seqId, exitTime: Math.floor(new Date(iso).getTime() / 1000) });

  it('groups closed trades by UTC month', () => {
    const html = renderToStaticMarkup(
      <TradePeriods trades={[at('2026-11-05T10:00:00Z', 10, 1), at('2026-11-20T10:00:00Z', -4, 2), at('2026-12-03T10:00:00Z', 5, 3)]} />,
    );
    expect(html).toContain('<td>2026-11</td><td>6.00</td><td>2</td><td>50.00%</td>');
    expect(html).toContain('<td>2026-12</td><td>5.00</td><td>1</td><td>100.00%</td>');
    expect(html).toContain('<th>Exit month (UTC)</th>');
  });

  it('reports closed trades it cannot date', () => {
    const html = renderToStaticMarkup(<TradePeriods trades={[trade({ pnl: 3 })]} />);
    expect(html).toContain('1 closed trades lack an exit timestamp and cannot be grouped.');
    expect(html).toContain('No dated closed trades.');
  });
});

describe('TradeDistribution', () => {
  const legs = (pnls: number[]) => pnls.map((pnl, i) => trade({ pnl, exitBar: i, seqId: i + 1 }));

  it('splits every closed trade into exactly one bucket', () => {
    const html = renderToStaticMarkup(<TradeDistribution trades={legs([-30, -10, -0.5, 0, 0.4, 5, 20])} currency="USD" />);
    expect(html).toContain('<dt>Wins / losses / breakeven</dt><dd>3 / 3 / 1</dd>');
    expect(html).toContain('<dt>Win rate</dt><dd>42.8571%</dd>');
    const counts = [...html.matchAll(/<span class="qs-dist-count">(\d+)<\/span>/g)].map(m => Number(m[1]));
    expect(counts).toEqual([1, 2, 1, 2, 1]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(7);
    const shares = [...html.matchAll(/<span class="qs-dist-share">([\d.]+)%<\/span>/g)].map(m => Number(m[1]));
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 3);
  });

  it('reports outlier statistics on closed trades only', () => {
    const series = [1, 1, -1, 1, 1, 50];
    const completed = series.map((pnl, i) => trade({ pnl, seqId: i + 1 }));
    const withOpen = summarizeDistribution([...completed, trade({ pnl: 999, seqId: 9, status: 'open' })])!;
    expect(withOpen.closed).toBe(6);
    expect(withOpen.largestWin).toBe(50);
    expect(withOpen.largestLoss).toBe(-1);
    expect(withOpen.median).toBe(1);
    expect(withOpen.outliers).toEqual([{ seqId: 6, pnl: 50 }]);
    expect(renderToStaticMarkup(<TradeDistribution trades={completed} currency="USD" />))
      .toContain('<dt>Outliers beyond 2σ</dt><dd>1 of 6</dd>');
    const concentrated = summarizeDistribution([10, 1, 1, 1, 1, -5].map((pnl, i) => trade({ pnl, seqId: i + 1 })))!;
    expect(concentrated.top3WinShare).toBeCloseTo(100 * 12 / 14, 6);
    expect(concentrated.top3LossShare).toBeCloseTo(100, 6);
  });

  it('separates missing trade data from a run with no closed trades', () => {
    expect(renderToStaticMarkup(<TradeDistribution trades={undefined} currency="USD" />))
      .toContain('Trade distribution unavailable for this report.');
    expect(renderToStaticMarkup(<TradeDistribution trades={[]} currency="USD" />))
      .toContain('No closed trades to plot.');
  });
});

describe('cumulative realized P&L', () => {
  it('accumulates individual closed legs in exit order and excludes open positions', () => {
    const trades = [
      trade({ exitBar: 9, pnl: -4 }),
      trade({ exitBar: 2, seqId: 3, pnl: 3 }),
      trade({ exitBar: 2, seqId: 2, pnl: 8 }),
      trade({ status: 'open', pnl: 999 }),
    ];
    expect(cumulativeRealized(trades).map(point => point.total)).toEqual([8, 11, 7]);
    expect(renderToStaticMarkup(<CumulativeRealized trades={trades} currency="USD" />)).toContain('7.00 USD');
  });

  it('shows the empty state', () => {
    expect(renderToStaticMarkup(<CumulativeRealized trades={[]} currency="USD" />)).toContain('No closed trades.');
  });
});
