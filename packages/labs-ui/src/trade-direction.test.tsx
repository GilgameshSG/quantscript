import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { DirectionBreakdown, summarizeDirection } from './trade-direction';

type Row = NonNullable<LabsReportModel['closedTrades']>[number];

function trade(overrides: Partial<Row> = {}): Row {
  return {
    ticket: 1, entryId: 'e1', direction: 'buy', entryPrice: 100, exitPrice: 110,
    qty: 1, closeQty: 1, entryBar: 0, exitBar: 2, pnl: 10, grossPnl: 10, commission: 0,
    swap: 0, status: 'closed', seqId: 1, symbol: 'TEST', ...overrides,
  };
}

const legs = [
  trade({ pnl: 10, seqId: 1 }),
  trade({ pnl: -4, seqId: 2 }),
  trade({ pnl: 6, seqId: 3, direction: 'sell' }),
  trade({ pnl: -5, seqId: 4, direction: 'sell' }),
  trade({ pnl: -2, seqId: 5, direction: 'sell' }),
  trade({ pnl: 99, seqId: 6, status: 'open', direction: 'sell' }),
];

describe('summarizeDirection', () => {
  it('splits closed trades into all, long and short', () => {
    expect(summarizeDirection(legs)).toMatchObject({ closed: 5, netPnl: 5, wins: 2, losses: 3, winRate: 40 });
    expect(summarizeDirection(legs, 'buy')).toMatchObject({ closed: 2, netPnl: 6, wins: 1, losses: 1 });
    expect(summarizeDirection(legs, 'sell')).toMatchObject({ closed: 3, netPnl: -1, wins: 1, losses: 2 });
  });

  it('computes profit factor and payoff side by side', () => {
    const long = summarizeDirection(legs, 'buy')!;
    expect(long.profitFactor).toBeCloseTo(10 / 4, 10);
    expect(long.averageWin).toBe(10);
    expect(long.averageLoss).toBe(-4);
    expect(long.largestWin).toBe(10);
    expect(long.largestLoss).toBe(-4);
    const short = summarizeDirection(legs, 'sell')!;
    expect(short.profitFactor).toBeCloseTo(6 / 7, 10);
    expect(short.largestLoss).toBe(-5);
  });

  it('returns null for a side with no closed trades', () => {
    expect(summarizeDirection([trade({ pnl: 1 })], 'sell')).toBeNull();
    expect(summarizeDirection(undefined)).toBeNull();
  });
});

describe('DirectionBreakdown', () => {
  it('renders the all / long / short table', () => {
    const html = renderToStaticMarkup(<DirectionBreakdown trades={legs} currency="USD" />);
    expect(html).toContain('Performance by direction');
    expect(html).toContain('<th>All</th><th>Long</th><th>Short</th>');
    expect(html).toContain('<td>Closed trades</td><td>5</td><td>2</td><td>3</td>');
    expect(html).toContain('<td>Net P&amp;L</td><td>5.00</td><td>6.00</td><td>-1.00</td>');
    expect(html).toContain('<td>Win rate</td><td>40.00%</td><td>50.00%</td><td>33.33%</td>');
  });

  it('shows a dash when one side is empty', () => {
    const html = renderToStaticMarkup(<DirectionBreakdown trades={[trade({ pnl: 10 })]} currency="USD" />);
    expect(html).toContain('<td>Closed trades</td><td>1</td><td>1</td><td>—</td>');
    expect(html).toContain('<td>Profit factor</td><td>—</td><td>—</td><td>—</td>');
  });

  it('separates missing trade data from an empty run', () => {
    expect(renderToStaticMarkup(<DirectionBreakdown trades={undefined} currency="USD" />)).toContain('Direction breakdown unavailable for this report.');
    expect(renderToStaticMarkup(<DirectionBreakdown trades={[]} currency="USD" />)).toContain('No closed trades by direction.');
  });
});
