import { useId, useState } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];
type DirectionFilter = 'all' | Trade['direction'];
type TradeSort = 'latest' | 'earliest' | 'highest-pnl' | 'lowest-pnl';

export function selectClosedTrades(trades: Trade[], direction: DirectionFilter, sort: TradeSort) {
  const rows = trades.filter(trade => trade.status === 'closed' && (direction === 'all' || trade.direction === direction));
  return rows.sort((left, right) => {
    const latestFirst = (right.exitBar ?? -1) - (left.exitBar ?? -1) || right.seqId - left.seqId;
    switch (sort) {
      case 'earliest': return -latestFirst;
      case 'highest-pnl': return right.pnl - left.pnl || latestFirst;
      case 'lowest-pnl': return left.pnl - right.pnl || latestFirst;
      default: return latestFirst;
    }
  });
}

const utc = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});
const precise = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const money = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
});

function tradeTime(time: number | undefined, bar: number | undefined) {
  if (time !== undefined) return utc.format(time * 1000);
  return bar === undefined ? '—' : `Bar ${bar}`;
}

export function ClosedTradesTable({ trades, symbol, currency, onLocate }: {
  trades: LabsReportModel['closedTrades'];
  symbol: string;
  currency: string;
  onLocate?: (time: number, label: string, symbol: string) => boolean;
}) {
  const titleId = useId();
  const [direction, setDirection] = useState<DirectionFilter>('all');
  const [sort, setSort] = useState<TradeSort>('latest');
  const [locationStatus, setLocationStatus] = useState('');
  const all = trades?.filter(trade => trade.status === 'closed') ?? [];
  const rows = selectClosedTrades(all, direction, sort);

  const locateCell = (time: number | undefined, bar: number | undefined, label: string, instrument: string) => {
    const display = tradeTime(time, bar);
    return time !== undefined && onLocate ? (
      <button type="button" className="qs-trade-locate" aria-label={`Locate ${label.toLowerCase()} candle: ${display} UTC`}
        onClick={() => setLocationStatus(onLocate(time, label, instrument)
          ? `${label} candle highlighted on the chart: ${display} UTC.`
          : `${label} candle is outside the loaded chart.`)}>{display}</button>
    ) : display;
  };

  return (
    <section className="qs-closed-trades" aria-labelledby={titleId}>
      <h3 id={titleId}>Closed trades</h3>
      {onLocate && locationStatus && <p role="status">{locationStatus}</p>}
      {!trades ? <p>Trade details are unavailable for this report.</p>
        : all.length === 0 ? <p>No trades closed in this run.</p> : (
          <>
            <div className="qs-closed-trades-controls">
              <label>Direction
                <select value={direction} onChange={event => setDirection(event.currentTarget.value as DirectionFilter)}>
                  <option value="all">All directions</option>
                  <option value="buy">Long</option>
                  <option value="sell">Short</option>
                </select>
              </label>
              <label>Sort by
                <select value={sort} onChange={event => setSort(event.currentTarget.value as TradeSort)}>
                  <option value="latest">Exit (newest first)</option>
                  <option value="earliest">Exit (oldest first)</option>
                  <option value="highest-pnl">Net P&amp;L (highest first)</option>
                  <option value="lowest-pnl">Net P&amp;L (lowest first)</option>
                </select>
              </label>
              <span role="status">{rows.length} of {all.length} trades</span>
            </div>
            {rows.length === 0 ? <p>No closed trades match this direction.</p> : (
              <div className="qs-closed-trades-scroll" role="region" aria-label="Closed trade records" tabIndex={0}>
                <table>
                  <thead><tr>
                    <th scope="col">Symbol</th>
                    <th scope="col">Direction</th>
                    <th scope="col">Entry (UTC)</th>
                    <th scope="col" aria-sort={sort === 'latest' ? 'descending' : sort === 'earliest' ? 'ascending' : undefined}>Exit (UTC)</th>
                    <th scope="col">Entry price</th>
                    <th scope="col">Exit price</th>
                    <th scope="col">Closed quantity</th>
                    <th scope="col" aria-sort={sort === 'highest-pnl' ? 'descending' : sort === 'lowest-pnl' ? 'ascending' : undefined}>
                      Net P&amp;L{currency && ` (${currency})`}
                    </th>
                  </tr></thead>
                  <tbody>{rows.map(trade => (
                    <tr key={trade.seqId}>
                      <td>{(trade.symbol ?? symbol) || '—'}</td>
                      <td>{trade.direction === 'buy' ? 'Long' : 'Short'}</td>
                      <td>{locateCell(trade.entryTime, trade.entryBar, 'Entry', trade.symbol ?? symbol)}</td>
                      <td>{locateCell(trade.exitTime, trade.exitBar, 'Exit', trade.symbol ?? symbol)}</td>
                      <td>{precise.format(trade.entryPrice)}</td>
                      <td>{trade.exitPrice === undefined ? '—' : precise.format(trade.exitPrice)}</td>
                      <td>{precise.format(trade.closeQty ?? trade.qty)}</td>
                      <td className={trade.pnl > 0 ? 'qs-bs-positive' : trade.pnl < 0 ? 'qs-bs-negative' : undefined}>
                        {money.format(trade.pnl)}
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </>
        )}
    </section>
  );
}
