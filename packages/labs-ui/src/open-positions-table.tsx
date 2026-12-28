import { useId } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';

const utc = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});
const precise = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const money = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
});

export function OpenPositionsTable({ trades, symbol, currency }: {
  trades: LabsReportModel['openTrades'];
  symbol: string;
  currency: string;
}) {
  const titleId = useId();
  const rows = trades ?? [];
  if (rows.length === 0) return null;
  return (
    <section className="qs-closed-trades qs-open-positions" aria-labelledby={titleId}>
      <h3 id={titleId}>Open positions</h3>
      <p>Positions still open at the end of the data are marked at the last bar&apos;s exit-side price and excluded from closed-trade metrics.</p>
      <div className="qs-closed-trades-scroll" role="region" aria-label="Open position records" tabIndex={0}>
        <table>
          <thead><tr>
            <th scope="col">Symbol</th>
            <th scope="col">Entry</th>
            <th scope="col">Direction</th>
            <th scope="col">Entry (UTC)</th>
            <th scope="col">Quantity</th>
            <th scope="col">Entry price</th>
            <th scope="col">Mark price</th>
            <th scope="col">Open P&amp;L{currency && ` (${currency})`}</th>
            <th scope="col">Swap</th>
            <th scope="col">Entry fee</th>
          </tr></thead>
          <tbody>{rows.map(trade => (
            <tr key={`${trade.ticket}-${trade.entryId}`}>
              <td>{(trade.symbol ?? symbol) || '—'}</td>
              <td>{trade.entryId || '—'}</td>
              <td>{trade.direction === 'buy' ? 'Long' : 'Short'}</td>
              <td>{trade.entryTime !== undefined ? utc.format(trade.entryTime * 1000) : `Bar ${trade.entryBar}`}</td>
              <td>{precise.format(trade.qty)}</td>
              <td>{precise.format(trade.entryPrice)}</td>
              <td>{precise.format(trade.markPrice ?? trade.entryPrice)}</td>
              <td className={(trade.openPnl ?? 0) > 0 ? 'qs-bs-positive' : (trade.openPnl ?? 0) < 0 ? 'qs-bs-negative' : undefined}>
                {money.format(trade.openPnl ?? 0)}
              </td>
              <td>{money.format(trade.swap ?? 0)}</td>
              <td>{money.format(trade.commission ?? 0)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
