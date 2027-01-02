import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { PnlPeriods, summarizePnlPeriods } from './trade-pnl-periods';

type Trades = LabsReportModel['closedTrades'];
function trade(date: string, pnl: number): NonNullable<Trades>[number] {
  return { ticket: 1, entryId: 'e1', direction: 'buy', entryPrice: 100, exitPrice: 100 + pnl,
    qty: 1, closeQty: 1, entryBar: 0, exitBar: 2, pnl, grossPnl: pnl, commission: 0,
    swap: 0, status: 'closed', seqId: 1, symbol: 'TEST', exitTime: Date.parse(date) / 1000 };
}
const render = (trades: Trades) => renderToStaticMarkup(<PnlPeriods trades={trades} initialCapital={100} currency="USD" />);
const trades = [trade('2025-01-01', -2), trade('2024-12-30', 5), trade('2025-01-01', 4)];

describe('period P&L', () => {
  it('orders months and combines same-day closes', () => {
    expect(render(trades)).toContain('<td>2025-01</td><td>2</td><td>2.00</td><td>107.00</td><td>50.00%</td>');
  });
  it('groups by Monday across calendar years and separates the preceding Sunday', () => {
    expect(summarizePnlPeriods([...trades, trade('2024-12-29', -1)], 100, 'Week').rows).toMatchObject([
      { period: '2024-12-23', closed: 1, cumulative: 99 }, { period: '2024-12-30', closed: 3, netPnl: 7, cumulative: 106 },
    ]);
  });
  it('handles empty and undated trades', () => {
    expect(render([])).toContain('No dated closed trades.');
    expect(render([{ ...trades[0], exitTime: undefined }])).toContain('1 closed trades lack an exit timestamp.');
  });
  it('identifies missing trade data', () => {
    expect(render(undefined)).toContain('Period P&amp;L unavailable for this report.');
  });
});
