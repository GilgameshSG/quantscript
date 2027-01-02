import type { LabsReportModel } from '@quantscript/sim-broker';
import { useState } from 'react';
import { groupClosedTrades } from './trade-periods';

type Granularity = 'Week' | 'Month';
type Trades = LabsReportModel['closedTrades'];

export function summarizePnlPeriods(trades: Trades, initialCapital: number, granularity: Granularity) {
  const { groups, withoutTimestamp } = groupClosedTrades(trades, granularity);
  let cumulative = initialCapital;
  const rows = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([period, group]) => {
    cumulative += group.pnl;
    return { period, closed: group.count, netPnl: group.pnl, cumulative, winRate: 100 * group.wins / group.count };
  });
  return { rows, withoutTimestamp };
}

export function PnlPeriods({ trades, initialCapital, currency }: {
  trades: Trades; initialCapital: number; currency: string;
}) {
  const [granularity, setGranularity] = useState<Granularity>('Month');
  const { rows, withoutTimestamp } = summarizePnlPeriods(trades, initialCapital, granularity);
  return <section aria-label="P&L by period" className="qs-bs-section">
    <div className="qs-bs-section-title">P&amp;L by period</div>
    {!trades ? <p>Period P&amp;L unavailable for this report.</p> : <>
      <label>Period <select value={granularity} onChange={event => setGranularity(event.currentTarget.value as Granularity)}>
        <option>Month</option><option>Week</option></select></label>
      {withoutTimestamp > 0 && <p>{withoutTimestamp} closed trades lack an exit timestamp.</p>}
      {!rows.length ? <p>No dated closed trades.</p> : <>
        <p>Amounts in {currency || 'account currency'}. Cumulative P&amp;L starts at {initialCapital.toFixed(2)}. Periods use UTC exit dates. Weeks start Monday.</p>
        <table className="qs-dir-table"><thead><tr><th>Period</th><th>Closed</th><th>Net P&amp;L</th><th>Cumulative P&amp;L</th><th>Win rate</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.period}><td>{row.period}</td><td>{row.closed}</td><td>{row.netPnl.toFixed(2)}</td>
            <td>{row.cumulative.toFixed(2)}</td><td>{row.winRate.toFixed(2)}%</td></tr>)}</tbody></table>
      </>}
    </>}
  </section>;
}
