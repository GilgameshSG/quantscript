import type { LabsReportModel } from '@quantscript/sim-broker';

export function TradeStreaks({ trades }: { trades: LabsReportModel['closedTrades'] }) {
  const ordered = trades?.filter(t => t.status === 'closed').sort((a, b) =>
    (a.exitBar ?? 0) - (b.exitBar ?? 0) || (a.exitTime ?? 0) - (b.exitTime ?? 0) || a.seqId - b.seqId);
  let latest = 0;
  let win = 0;
  let loss = 0;
  for (const trade of ordered ?? []) {
    const sign = Math.sign(trade.pnl);
    latest = sign === Math.sign(latest) ? latest + sign : sign;
    win = Math.max(win, latest);
    loss = Math.max(loss, -latest);
  }
  return <section aria-label="Closed trade streaks" className="qs-bs-section">
    <h3>Closed trade streaks</h3>
    <p>Closed net P&amp;L in exit order. Breakeven resets a streak. Open positions are excluded.</p>
    {!trades ? <p>Trade data unavailable.</p> : !ordered?.length ? <p>No closed trades.</p> :
      <dl><dt>Longest winning streak</dt><dd>{win}</dd><dt>Longest losing streak</dt><dd>{loss}</dd><dt>Latest streak</dt><dd>{latest > 0 ? latest + ' wins' : latest < 0 ? -latest + ' losses' : 'None'}</dd></dl>}
  </section>;
}
