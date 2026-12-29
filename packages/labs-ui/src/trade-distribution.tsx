import type { LabsReportModel } from '@quantscript/sim-broker';

export function TradeDistribution({ trades, currency }: {
  trades: LabsReportModel['closedTrades'];
  currency: string;
}) {
  if (!trades) return <section aria-label="Closed-trade distribution"><p>Trade distribution unavailable for this report.</p></section>;
  const outcomes = trades.filter(trade => trade.status === 'closed').map(trade => trade.pnl);
  if (!outcomes.length) return <section aria-label="Closed-trade distribution"><p>No closed trades to plot.</p></section>;
  const wins = outcomes.filter(pnl => pnl > 0);
  const losses = outcomes.filter(pnl => pnl < 0);
  const breakeven = outcomes.length - wins.length - losses.length;
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const averageWin = wins.length ? mean(wins) : null;
  const averageLoss = losses.length ? mean(losses) : null;
  const maxMagnitude = outcomes.reduce((max, pnl) => Math.max(max, Math.abs(pnl)), 0);
  const step = maxMagnitude / 2;
  const buckets = [
    outcomes.filter(pnl => pnl < -step).length,
    outcomes.filter(pnl => pnl < 0 && pnl >= -step).length,
    breakeven,
    outcomes.filter(pnl => pnl > 0 && pnl <= step).length,
    outcomes.filter(pnl => pnl > step).length,
  ];
  const format = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  const labels = ['Below −' + format(step), '−' + format(step) + ' to below 0', '0', 'Above 0 to ' + format(step), 'Above ' + format(step)];
  return (
    <section aria-label="Closed-trade distribution" className="qs-bs-section">
      <div className="qs-bs-section-title">Closed-trade distribution</div>
      <p className="qs-bs-note">Net P&amp;L per closed trade ({currency || 'account currency'}), including booked trade costs. Open positions are excluded.</p>
      <dl className="qs-bs-grid">
        <dt>Wins / losses / breakeven</dt><dd>{wins.length} / {losses.length} / {breakeven}</dd>
        <dt>Win rate</dt><dd>{format(100 * wins.length / outcomes.length)}%</dd>
        <dt>Average win</dt><dd>{averageWin == null ? '—' : format(averageWin)}</dd>
        <dt>Average loss</dt><dd>{averageLoss == null ? '—' : format(averageLoss)}</dd>
        <dt>Average win / absolute average loss</dt><dd>{averageWin == null || averageLoss == null ? '—' : format(averageWin / -averageLoss)}</dd>
      </dl>
      <ul>
        {(maxMagnitude === 0 ? [2] : [0, 1, 2, 3, 4]).map(index => (
          <li key={index}>{labels[index]}: <meter aria-label={labels[index]} min={0} max={outcomes.length} value={buckets[index]} /> {buckets[index]}</li>
        ))}
      </ul>
    </section>
  );
}
