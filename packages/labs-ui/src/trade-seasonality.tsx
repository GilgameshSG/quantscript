import { useState } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];
type Mode = 'Hour' | 'Weekday';
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface SeasonalityBucket {
  key: string;
  pnl: number;
  count: number;
  wins: number;
}

/** Group closed trades by UTC entry hour (00–23) or weekday (Mon–Sun).
 * Only the recorded entry timestamp is used; trades without one are counted
 * as undated instead of being placed in a guessed bucket. */
export function seasonalityBuckets(
  trades: readonly Trade[] | undefined,
  mode: Mode,
): { buckets: SeasonalityBucket[]; withoutTimestamp: number } {
  const map = new Map<string, SeasonalityBucket>();
  let withoutTimestamp = 0;
  for (const trade of trades ?? []) {
    if (trade.status !== 'closed') continue;
    const date = new Date((trade.entryTime ?? NaN) * 1000);
    if (!Number.isFinite(date.getTime())) { withoutTimestamp++; continue; }
    const key = mode === 'Hour'
      ? String(date.getUTCHours()).padStart(2, '0') + ':00'
      : WEEKDAYS[(date.getUTCDay() + 6) % 7];
    const group = map.get(key) ?? { key, pnl: 0, count: 0, wins: 0 };
    group.pnl += trade.pnl;
    group.count++;
    if (trade.pnl > 0) group.wins++;
    map.set(key, group);
  }
  const order = mode === 'Hour'
    ? Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0') + ':00')
    : WEEKDAYS;
  const buckets = order.map(key => map.get(key)).filter((bucket): bucket is SeasonalityBucket => bucket !== undefined);
  return { buckets, withoutTimestamp };
}

export function TradeSeasonality({ trades, currency }: {
  trades: Trade[] | undefined;
  currency: string;
}) {
  const [mode, setMode] = useState<Mode>('Weekday');
  const { buckets, withoutTimestamp } = seasonalityBuckets(trades, mode);
  const maxAbs = Math.max(1e-9, ...buckets.map(bucket => Math.abs(bucket.pnl)));
  const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  return <section aria-label="Closed trades by entry time" className="qs-bs-section">
    <h3>Closed trades by entry time</h3>
    <p>UTC entry {mode === 'Hour' ? 'hour' : 'weekday'}; net P&amp;L and win rate of closed legs. Open positions are excluded.</p>
    <label>Group by <select value={mode} onChange={event => setMode(event.currentTarget.value as Mode)}>
      <option>Weekday</option>
      <option>Hour</option>
    </select></label>
    {withoutTimestamp > 0 && <p>{withoutTimestamp} closed trades lack an entry timestamp and cannot be grouped.</p>}
    {!trades ? <p>Trade data unavailable.</p> : !buckets.length ? <p>No dated closed trades.</p> : <>
      <table><thead><tr><th>{mode === 'Hour' ? 'Entry hour (UTC)' : 'Entry weekday (UTC)'}</th><th>Net P&amp;L</th><th>Closed trades</th><th>Win rate</th><th style={{ width: '28%' }}>Relative</th></tr></thead>
        <tbody>{buckets.map(bucket =>
          <tr key={bucket.key}>
            <td>{bucket.key}</td>
            <td>{bucket.pnl.toFixed(2)} {currency}</td>
            <td>{bucket.count}</td>
            <td>{(100 * bucket.wins / bucket.count).toFixed(2)}%</td>
            <td><span className={bucket.pnl >= 0 ? 'qs-seasonality-bar qs-seasonality-pos' : 'qs-seasonality-bar qs-seasonality-neg'}
              style={{ width: `${Math.max(2, Math.round(100 * Math.abs(bucket.pnl) / maxAbs))}%` }} /></td>
          </tr>)}</tbody>
      </table>
      <p className="qs-bs-note">{total} dated closed trades shown; bars are relative to the largest bucket.</p>
    </>}
  </section>;
}
