import { useState } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';

const intervals = ['Day', 'Week', 'Month'] as const;
type Interval = typeof intervals[number];

export function groupClosedTrades(trades: LabsReportModel['closedTrades'], interval: Interval) {
  const groups = new Map<string, { pnl: number; count: number; wins: number }>();
  let withoutTimestamp = 0;
  for (const trade of trades ?? []) {
    if (trade.status !== 'closed') continue;
    const date = new Date((trade.exitTime ?? NaN) * 1000);
    if (!Number.isFinite(date.getTime())) { withoutTimestamp++; continue; }
    if (interval === 'Week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const period = date.toISOString().slice(0, interval === 'Month' ? 7 : 10);
    const group = groups.get(period) ?? { pnl: 0, count: 0, wins: 0 };
    group.pnl += trade.pnl;
    group.count++;
    if (trade.pnl > 0) group.wins++;
    groups.set(period, group);
  }
  return { groups, withoutTimestamp };
}

export function TradePeriods({ trades }: { trades: LabsReportModel['closedTrades'] }) {
  const [interval, setInterval] = useState<Interval>('Month');
  const { groups, withoutTimestamp } = groupClosedTrades(trades, interval);
  return <section aria-label="Closed trades by period" className="qs-bs-section">
    <h3>Closed trades by period</h3>
    <p>Grouped by UTC exit date. Weeks start Monday. Open positions are excluded.</p>
    <label>Group by <select value={interval} onChange={event => setInterval(event.currentTarget.value as Interval)}>
      {intervals.map(value => <option key={value}>{value}</option>)}
    </select></label>
    {withoutTimestamp > 0 && <p>{withoutTimestamp} closed trades lack an exit timestamp and cannot be grouped.</p>}
    {!trades ? <p>Trade data unavailable.</p> : !groups.size ? <p>No dated closed trades.</p> :
      <table><thead><tr><th>{interval === 'Week' ? 'Week of (UTC)' : interval === 'Day' ? 'Exit date (UTC)' : 'Exit month (UTC)'}</th><th>Net P&amp;L</th><th>Closed trades</th><th>Win rate</th></tr></thead>
        <tbody>{[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, group]) =>
          <tr key={key}><td>{key}</td><td>{group.pnl.toFixed(2)}</td><td>{group.count}</td><td>{(100 * group.wins / group.count).toFixed(2)}%</td></tr>)}</tbody>
      </table>}
  </section>;
}
