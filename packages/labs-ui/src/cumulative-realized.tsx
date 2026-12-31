import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];

export function cumulativeRealized(trades: readonly Trade[]) {
  let total = 0;
  return trades.filter(trade => trade.status === 'closed').sort((a, b) =>
    (a.exitBar ?? Infinity) - (b.exitBar ?? Infinity) ||
    (a.exitTime ?? Infinity) - (b.exitTime ?? Infinity) || a.seqId - b.seqId
  ).map(trade => ({ pnl: trade.pnl, total: total += trade.pnl }));
}

export function CumulativeRealized({ trades, currency }: {
  trades: LabsReportModel['closedTrades']; currency: string;
}) {
  const series = cumulativeRealized(trades ?? []);
  return <section aria-label="Cumulative Realized P&L" className="qs-bs-section">
    <h3>Cumulative Realized P&amp;L</h3>
    <p>Closed trade net P&amp;L in exit order. Open positions are excluded.</p>
    {!trades ? <p>Trade data unavailable.</p> : !series.length ? <p>No closed trades.</p> :
      <details>
        <summary>{series.length} closed legs · {series.at(-1)!.total.toFixed(2)} {currency}</summary>
        <table>
          <thead><tr><th>Close order</th><th>Net P&amp;L</th><th>Cumulative ({currency})</th></tr></thead>
          <tbody>{series.map(({ pnl, total }, index) =>
            <tr key={index}><td>{index + 1}</td><td>{pnl.toFixed(2)}</td><td>{total.toFixed(2)}</td></tr>
          )}</tbody>
        </table>
      </details>}
  </section>;
}
