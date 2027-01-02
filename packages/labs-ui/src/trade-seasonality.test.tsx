import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { seasonalityBuckets, TradeSeasonality } from './trade-seasonality';

type Row = NonNullable<LabsReportModel['closedTrades']>[number];

function trade(overrides: Partial<Row> = {}): Row {
  return {
    ticket: 1, entryId: 'e1', direction: 'buy', entryPrice: 100, exitPrice: 110,
    qty: 1, closeQty: 1, entryBar: 0, exitBar: 2, pnl: 10, grossPnl: 10, commission: 0,
    swap: 0, status: 'closed', seqId: 1, symbol: 'TEST', ...overrides,
  };
}

const at = (iso: string, pnl: number, seqId: number, extra: Partial<Row> = {}) =>
  trade({ pnl, seqId, entryTime: Math.floor(Date.parse(iso) / 1000), ...extra });

describe('seasonalityBuckets', () => {
  const trades = [
    at('2026-11-02T09:15:00Z', 10, 1),   // Monday
    at('2026-11-02T09:45:00Z', -4, 2),   // Monday
    at('2026-11-03T22:40:00Z', 6, 3),    // Tuesday
    at('2026-11-07T00:05:00Z', 1, 4),    // Saturday
  ];

  it('groups closed trades by UTC weekday in market order', () => {
    const { buckets, withoutTimestamp } = seasonalityBuckets(trades, 'Weekday');
    expect(withoutTimestamp).toBe(0);
    expect(buckets).toEqual([
      { key: 'Mon', pnl: 6, count: 2, wins: 1 },
      { key: 'Tue', pnl: 6, count: 1, wins: 1 },
      { key: 'Sat', pnl: 1, count: 1, wins: 1 },
    ]);
  });

  it('groups closed trades by UTC entry hour', () => {
    const { buckets } = seasonalityBuckets(trades, 'Hour');
    expect(buckets.map(bucket => `${bucket.key} ${bucket.count} ${bucket.pnl}`)).toEqual([
      '00:00 1 1', '09:00 2 6', '22:00 1 6',
    ]);
  });

  it('excludes open trades and counts undated closed trades', () => {
    const { buckets, withoutTimestamp } = seasonalityBuckets([
      ...trades,
      trade({ seqId: 5, pnl: 99, status: 'open', entryTime: Math.floor(Date.parse('2026-11-02T09:00:00Z') / 1000) }),
      trade({ seqId: 6, pnl: 5 }),
    ], 'Weekday');
    expect(withoutTimestamp).toBe(1);
    expect(buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(4);
    expect(buckets.reduce((sum, bucket) => sum + bucket.pnl, 0)).toBe(13);
  });

  it('renders the weekday table with undated note', () => {
    const html = renderToStaticMarkup(<TradeSeasonality trades={[...trades, trade({ seqId: 9 })]} currency="USD" />);
    expect(html).toContain('<th>Entry weekday (UTC)</th>');
    expect(html).toContain('<td>Mon</td><td>6.00 USD</td><td>2</td><td>50.00%</td>');
    expect(html).toContain('1 closed trades lack an entry timestamp and cannot be grouped.');
    expect(html).toContain('4 dated closed trades shown; bars are relative to the largest bucket.');
  });

  it('separates missing trade data from an empty run', () => {
    expect(renderToStaticMarkup(<TradeSeasonality trades={undefined} currency="USD" />)).toContain('Trade data unavailable.');
    expect(renderToStaticMarkup(<TradeSeasonality trades={[]} currency="USD" />)).toContain('No dated closed trades.');
  });
});
