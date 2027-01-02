import type { LabsReportModel } from '@quantscript/sim-broker';

type MeasuredTrade = NonNullable<LabsReportModel['closedTrades']>[number] & {
  barExcursion?: { mfe: number | null; mae: number | null };
};

const HEADER = [
  'Trade #', 'Ticket', 'Status', 'Type', 'Symbol',
  'Entry time (UTC)', 'Exit time (UTC)',
  'Entry price', 'Exit price', 'Quantity',
  'Net P&L', 'Open P&L', 'Gross P&L', 'Commission', 'Swap',
  'MFE', 'MAE', 'Bars in trade',
] as const;

function iso(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '';
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString().replace('.000Z', 'Z') : '';
}

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function num(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '' : value.toFixed(6).replace(/\.?0+$/, '');
}

/** Full per-trade export aligned with the TradingView Strategy Tester trade list,
 * plus Labs' conservative bar-level MFE/MAE. Open positions are included with
 * empty exit / realized-P&L fields and their floating P&L in Open P&L. */
export function serializeTradesCsv(trades: readonly MeasuredTrade[] | undefined): string {
  const rows = [...(trades ?? [])].sort((a, b) => a.seqId - b.seqId);
  const lines = [HEADER.join(',')];
  rows.forEach((trade, index) => {
    const closed = trade.status === 'closed';
    lines.push([
      index + 1,
      trade.ticket,
      trade.status,
      trade.direction === 'buy' ? 'Long' : 'Short',
      trade.symbol ?? '',
      iso(trade.entryTime),
      iso(trade.exitTime),
      num(trade.entryPrice),
      num(trade.exitPrice),
      num(trade.closeQty ?? trade.qty),
      closed ? num(trade.pnl) : '',
      closed ? '' : num(trade.openPnl),
      num(trade.grossPnl),
      num(trade.commission),
      num(trade.swap),
      num(trade.barExcursion?.mfe),
      num(trade.barExcursion?.mae),
      trade.entryBar !== undefined && trade.exitBar !== undefined && Number.isFinite(trade.entryBar) && Number.isFinite(trade.exitBar)
        ? trade.exitBar - trade.entryBar : '',
    ].map(cell).join(','));
  });
  return lines.join('\r\n') + '\r\n';
}

export function downloadTradesCsv(trades: readonly MeasuredTrade[] | undefined, symbol?: string): void {
  const blob = new Blob([serializeTradesCsv(trades)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const tag = symbol ? `-${symbol.replace(/[^A-Za-z0-9_-]/g, '')}` : '';
  a.href = url;
  a.download = `labs-trades${tag}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
