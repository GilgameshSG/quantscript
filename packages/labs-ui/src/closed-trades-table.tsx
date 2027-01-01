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
  onLocate?: (targets: { time: number; label: string }[], symbol: string) => boolean;
}) {
  const titleId = useId();
  const [direction, setDirection] = useState<DirectionFilter>('all');
  const [sort, setSort] = useState<TradeSort>('latest');
  const [locationStatus, setLocationStatus] = useState('');
  const [locatedSeqId, setLocatedSeqId] = useState<number | null>(null);
  const all = trades?.filter(trade => trade.status === 'closed') ?? [];
  const [outcome, setOutcome] = useState('all');
  const [limit, setLimit] = useState(25);
  const rows = selectClosedTrades(all, direction, sort).filter(trade =>
    outcome === 'all' || (outcome === 'win' && trade.pnl > 0) ||
    (outcome === 'loss' && trade.pnl < 0) || (outcome === 'even' && trade.pnl === 0));
  const visibleRows = rows.slice(0, limit);
  const matchingPnl = rows.reduce((sum, trade) => sum + trade.pnl, 0);
  const hasFilters = direction !== 'all' || outcome !== 'all';
  const showLocation = rows.some(trade => trade.seqId === locatedSeqId) || locatedSeqId === null;

  const locateCell = (
    time: number | undefined,
    bar: number | undefined,
    label: string,
    instrument: string,
    seqId: number,
  ) => {
    const display = tradeTime(time, bar);
    return time !== undefined && onLocate ? (
      <button type="button" className="qs-trade-locate" aria-label={`Locate ${label.toLowerCase()} candle: ${display} UTC`}
        onClick={event => {
          event.stopPropagation();
          const found = onLocate([{ time, label }], instrument);
          setLocatedSeqId(found ? seqId : null);
          setLocationStatus(found
            ? `${label} candle highlighted on the chart: ${display} UTC.`
            : `${label} candle is outside the loaded chart.`);
        }}>{display}</button>
    ) : display;
  };

  const locateTrade = (trade: Trade) => {
    if (!onLocate) return;
    const instrument = trade.symbol ?? symbol;
    const targets: { time: number; label: string }[] = [];
    if (trade.entryTime !== undefined) targets.push({ time: trade.entryTime, label: 'Entry' });
    if (trade.exitTime !== undefined && trade.exitTime !== trade.entryTime) {
      targets.push({ time: trade.exitTime, label: 'Exit' });
    }
    const displays = targets.map(target => {
      const bar = target.label === 'Entry' ? trade.entryBar : trade.exitBar;
      return `${target.label.toLowerCase()} ${tradeTime(target.time, bar)} UTC`;
    });
    const detail = displays.join(' → ');
    if (targets.length === 0) {
      setLocatedSeqId(null);
      setLocationStatus('Trade is outside the loaded chart: no entry or exit timestamp.');
      return;
    }
    const found = onLocate(targets, instrument);
    setLocatedSeqId(found ? trade.seqId : null);
    setLocationStatus(found
      ? `Trade located on the chart: ${detail}.`
      : `Trade is outside the loaded chart: ${detail}.`);
  };

  return (
    <section className="qs-closed-trades" aria-labelledby={titleId}>
      <h3 id={titleId}>Closed trades</h3>
      {onLocate && locationStatus && showLocation && <p role="status">{locationStatus}</p>}
      {!trades ? <p>Trade details are unavailable for this report.</p>
        : all.length === 0 ? <p>No trades closed in this run.</p> : (
          <>
            <div className="qs-closed-trades-controls">
              <label>Direction
                <select value={direction} onChange={event => { setDirection(event.currentTarget.value as DirectionFilter); setLimit(25); }}>
                  <option value="all">All directions</option>
                  <option value="buy">Long</option>
                  <option value="sell">Short</option>
                </select>
              </label>
              <label>Outcome
                <select value={outcome} onChange={event => { setOutcome(event.currentTarget.value); setLimit(25); }}>
                  <option value="all">All outcomes</option>
                  <option value="win">Wins</option>
                  <option value="loss">Losses</option>
                  <option value="even">Breakeven</option>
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
              {hasFilters && <button type="button" onClick={() => { setDirection('all'); setOutcome('all'); setLimit(25); }}>Clear filters</button>}
              <span className="qs-filtered-pnl">Matching net P&amp;L: {money.format(matchingPnl)} {currency}</span>
              <span role="status">Showing {visibleRows.length} of {rows.length} matching trades ({all.length} total)</span>
            </div>
            {rows.length === 0 ? <p>No closed trades match these filters.</p> : (
              <div className="qs-closed-trades-scroll" role="region" aria-label="Closed trade records" tabIndex={0}>
                <table>
                  <thead><tr>
                    <th scope="col">Symbol</th>
                    <th scope="col">Direction</th>
                    <th scope="col">Entry (UTC)</th>
                    <th scope="col" aria-sort={sort === 'latest' ? 'descending' : sort === 'earliest' ? 'ascending' : undefined}>
                      <button type="button" onClick={() => setSort(sort === 'latest' ? 'earliest' : 'latest')}>Exit (UTC)</button>
                    </th>
                    <th scope="col">Entry price</th>
                    <th scope="col">Exit price</th>
                    <th scope="col">Closed quantity</th>
                    <th scope="col" aria-sort={sort === 'highest-pnl' ? 'descending' : sort === 'lowest-pnl' ? 'ascending' : undefined}>
                      Net P&amp;L{currency && ` (${currency})`}
                    </th>
                  </tr></thead>
                  <tbody>{visibleRows.map(trade => {
                    const instrument = trade.symbol ?? symbol;
                    const rowClass = [
                      onLocate ? 'qs-trade-row-locatable' : '',
                      locatedSeqId === trade.seqId ? 'qs-trade-row-located' : '',
                    ].filter(Boolean).join(' ');
                    return (
                      <tr key={trade.seqId} className={rowClass || undefined}
                        tabIndex={onLocate ? 0 : undefined}
                        title={onLocate ? 'Show this trade on the chart' : undefined}
                        onClick={onLocate ? () => locateTrade(trade) : undefined}
                        onKeyDown={onLocate ? event => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            locateTrade(trade);
                          }
                        } : undefined}>
                        <td>{(trade.symbol ?? symbol) || '—'}</td>
                        <td>{trade.direction === 'buy' ? 'Long' : 'Short'}</td>
                        <td>{locateCell(trade.entryTime, trade.entryBar, 'Entry', instrument, trade.seqId)}</td>
                        <td>{locateCell(trade.exitTime, trade.exitBar, 'Exit', instrument, trade.seqId)}</td>
                        <td>{precise.format(trade.entryPrice)}</td>
                        <td>{trade.exitPrice === undefined ? '—' : precise.format(trade.exitPrice)}</td>
                        <td>{precise.format(trade.closeQty ?? trade.qty)}</td>
                        <td className={trade.pnl > 0 ? 'qs-bs-positive' : trade.pnl < 0 ? 'qs-bs-negative' : undefined}>
                          {money.format(trade.pnl)}
                        </td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
            {visibleRows.length < rows.length && <button type="button" onClick={() => setLimit(limit + 25)}>Show 25 more</button>}
          </>
        )}
    </section>
  );
}
