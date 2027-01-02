import { describe, expect, it } from 'vitest';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { serializeTradesCsv } from './trade-export';

type Row = NonNullable<LabsReportModel['closedTrades']>[number] & {
  barExcursion?: { mfe: number | null; mae: number | null };
};

const T0 = 1700000000;

function trade(overrides: Partial<Row> = {}): Row {
  return {
    ticket: 101, entryId: 'e1', direction: 'buy', entryPrice: 100, exitPrice: 110,
    qty: 1, closeQty: 1, entryBar: 0, exitBar: 2, pnl: 10, grossPnl: 10, commission: 0,
    swap: 0, status: 'closed', seqId: 1, symbol: 'TEST', entryTime: T0, exitTime: T0 + 7200,
    ...overrides,
  };
}

describe('serializeTradesCsv', () => {
  it('writes the full per-trade header and one line per trade', () => {
    const csv = serializeTradesCsv([trade()]);
    const [header, row, tail] = csv.split('\r\n');
    expect(header).toBe('Trade #,Ticket,Status,Type,Symbol,Entry time (UTC),Exit time (UTC),Entry price,Exit price,Quantity,Net P&L,Open P&L,Gross P&L,Commission,Swap,MFE,MAE,Bars in trade');
    expect(row).toBe('1,101,closed,Long,TEST,2023-11-14T22:13:20Z,2023-11-15T00:13:20Z,100,110,1,10,,10,0,0,,,2');
    expect(tail).toBe('');
  });

  it('keeps open positions with empty exit and realized fields', () => {
    const open = trade({
      seqId: 2, ticket: 102, status: 'open', direction: 'sell', exitPrice: undefined, exitBar: undefined,
      exitTime: undefined, closeQty: undefined, qty: 2, entryBar: 3, entryTime: T0 + 10800,
      entryPrice: 120, pnl: 0, grossPnl: 0, openPnl: 5,
    });
    const row = serializeTradesCsv([open]).split('\r\n')[1];
    expect(row).toBe('1,102,open,Short,TEST,2023-11-15T01:13:20Z,,120,,2,,5,0,0,0,,,');
  });

  it('orders by seqId and carries computed excursions', () => {
    const csv = serializeTradesCsv([
      trade({ seqId: 2, ticket: 2, pnl: -3 }),
      trade({ seqId: 1, ticket: 1, barExcursion: { mfe: 20, mae: -10 } }),
    ]);
    const rows = csv.split('\r\n').slice(1, 3);
    expect(rows[0].startsWith('1,1,closed,Long')).toBe(true);
    expect(rows[0]).toContain(',0,0,20,-10,2');
    expect(rows[1].startsWith('2,2,closed,Long')).toBe(true);
  });

  it('leaves excursion cells empty when the extreme is unavailable', () => {
    const csv = serializeTradesCsv([trade({ barExcursion: { mfe: null, mae: -4 } })]);
    expect(csv.split('\r\n')[1]).toContain(',0,0,,-4,2');
  });

  it('quotes fields containing commas', () => {
    const csv = serializeTradesCsv([trade({ symbol: 'XAU,USD' })]);
    expect(csv.split('\r\n')[1]).toContain(',"XAU,USD",');
  });

  it('returns only the header when there are no trades', () => {
    expect(serializeTradesCsv(undefined).split('\r\n')).toHaveLength(2);
    expect(serializeTradesCsv([]).split('\r\n')[0].startsWith('Trade #,Ticket')).toBe(true);
  });
});
