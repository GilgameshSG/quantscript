type Point = { time: number; equity: number };

export function summarizeDrawdowns(curve: readonly Point[] = []) {
  const periods: { start: number; end: number; bars: number; seconds: number; depth: number | null;
    troughEquity: number; endEquity: number; ongoing: boolean }[] = [];
  let peak = 0;
  let trough = 0;
  for (let i = 1; i < curve.length; i++) {
    const point = curve[i];
    const high = curve[peak];
    const ongoing = point.equity < high.equity;
    if (point.equity < curve[trough].equity) trough = i;
    if (ongoing && i < curve.length - 1) continue;
    if (trough !== peak) {
      const troughEquity = curve[trough].equity;
      periods.push({ start: high.time, end: point.time, bars: i - peak, seconds: point.time - high.time,
        depth: high.equity > 0 ? 100 * (high.equity - troughEquity) / high.equity : null,
        troughEquity, endEquity: point.equity, ongoing });
    }
    peak = trough = i;
  }
  return periods;
}

function duration(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [days && days + 'd', hours && hours + 'h', minutes && minutes + 'm',
    seconds % 60 && seconds % 60 + 's'].filter(Boolean).join(' ') || '0s';
}

const utc = (time: number) => new Date(time * 1000).toISOString().replace('T', ' ').replace('.000Z', '');
const pct = (value: number | null) => value === null ? '—' : value.toFixed(2) + '%';

export function DrawdownDuration({ curve }: { curve?: readonly Point[] }) {
  const periods = summarizeDrawdowns(curve);
  const longest = periods.reduce<typeof periods[number] | undefined>((best, row) =>
    !best || row.bars > best.bars ? row : best, undefined);
  const deepest = periods.reduce<number | null>((best, row) =>
    row.depth === null ? best : Math.max(best ?? 0, row.depth), null);
  return <section aria-label="Drawdown duration" className="qs-bs-section">
    <div className="qs-bs-section-title">Drawdown duration</div>
    {!curve ? <p>Drawdown duration unavailable for this report.</p> : !longest ? <p>No drawdown periods.</p> : <>
      <p>{periods.length} drawdown periods · Longest: {longest.bars} bars ({duration(longest.seconds)}), {utc(longest.start)} – {utc(longest.end)} UTC · Deepest: {pct(deepest)} · Current: {periods[periods.length - 1].ongoing ? 'ongoing' : 'recovered'}</p>
      <table className="qs-dir-table"><thead><tr><th>#</th><th>Start</th><th>End</th><th>Bars</th><th>Depth %</th><th>Equity at trough</th></tr></thead>
        <tbody>{periods.slice(0, 10).map((row, index) => <tr key={index}><td>{index + 1}</td><td>{utc(row.start)}</td>
          <td>{utc(row.end)}{row.ongoing && ' (ongoing)'}</td><td>{row.bars} ({duration(row.seconds)})</td>
          <td>{pct(row.depth)}</td><td>{row.troughEquity.toFixed(2)}</td></tr>)}</tbody></table>
      {periods.length > 10 && <p>…{periods.length - 10} more</p>}
    </>}
  </section>;
}
