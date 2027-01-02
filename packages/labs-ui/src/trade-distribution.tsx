import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];

export interface DistributionBin {
  label: string;
  count: number;
  /** Share of closed trades in this bucket, in percent. */
  share: number;
}

export interface DistributionSummary {
  closed: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  averageWin: number | null;
  averageLoss: number | null;
  payoff: number | null;
  largestWin: number | null;
  largestLoss: number | null;
  median: number;
  /** Population standard deviation of closed net P&L per trade. */
  stdDev: number;
  /** Closed trades further than two standard deviations from the mean. */
  outliers: { seqId: number; pnl: number }[];
  /** Gross profit contributed by the three largest winners, in percent. */
  top3WinShare: number | null;
  /** Gross loss contributed by the three largest losers, in percent. */
  top3LossShare: number | null;
  bins: DistributionBin[];
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Outlier-aware histogram of closed-trade net P&L. Buckets sit at half the
 * largest absolute result on either side of zero so the tails stay visible. */
export function summarizeDistribution(trades: readonly Trade[] | undefined): DistributionSummary | null {
  const closed = (trades ?? []).filter(trade => trade.status === 'closed');
  if (!closed.length) return null;
  const outcomes = closed.map(trade => trade.pnl);
  const wins = outcomes.filter(pnl => pnl > 0);
  const losses = outcomes.filter(pnl => pnl < 0);
  const breakeven = outcomes.length - wins.length - losses.length;
  const averageWin = wins.length ? mean(wins) : null;
  const averageLoss = losses.length ? mean(losses) : null;
  const sorted = [...outcomes].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const average = mean(outcomes);
  const stdDev = Math.sqrt(mean(outcomes.map(pnl => (pnl - average) ** 2)));
  const outliers = stdDev > 0
    ? closed.filter(trade => Math.abs(trade.pnl - average) > 2 * stdDev)
      .map(trade => ({ seqId: trade.seqId, pnl: trade.pnl }))
      .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
    : [];
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = losses.reduce((sum, value) => sum - value, 0);
  const top3WinShare = grossWin > 0
    ? 100 * [...wins].sort((a, b) => b - a).slice(0, 3).reduce((sum, value) => sum + value, 0) / grossWin
    : null;
  const top3LossShare = grossLoss > 0
    ? 100 * [...losses].sort((a, b) => a - b).slice(0, 3).reduce((sum, value) => sum - value, 0) / grossLoss
    : null;
  const maxMagnitude = outcomes.reduce((max, pnl) => Math.max(max, Math.abs(pnl)), 0);
  const step = maxMagnitude / 2;
  const format = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  const bucket = (label: string, count: number): DistributionBin => ({ label, count, share: 100 * count / outcomes.length });
  const bins = maxMagnitude === 0
    ? [bucket('0', outcomes.length)]
    : [
      bucket('Below −' + format(step), outcomes.filter(pnl => pnl < -step).length),
      bucket('−' + format(step) + ' to below 0', outcomes.filter(pnl => pnl < 0 && pnl >= -step).length),
      bucket('0', breakeven),
      bucket('Above 0 to ' + format(step), outcomes.filter(pnl => pnl > 0 && pnl <= step).length),
      bucket('Above ' + format(step), outcomes.filter(pnl => pnl > step).length),
    ];
  return {
    closed: outcomes.length,
    wins: wins.length,
    losses: losses.length,
    breakeven,
    winRate: 100 * wins.length / outcomes.length,
    averageWin,
    averageLoss,
    payoff: averageWin !== null && averageLoss !== null ? averageWin / -averageLoss : null,
    largestWin: wins.length ? Math.max(...wins) : null,
    largestLoss: losses.length ? Math.min(...losses) : null,
    median,
    stdDev,
    outliers,
    top3WinShare,
    top3LossShare,
    bins,
  };
}

export function TradeDistribution({ trades, currency }: {
  trades: LabsReportModel['closedTrades'];
  currency: string;
}) {
  const summary = summarizeDistribution(trades);
  if (!trades) return <section aria-label="Closed-trade distribution" className="qs-bs-section"><p>Trade distribution unavailable for this report.</p></section>;
  if (!summary) return <section aria-label="Closed-trade distribution" className="qs-bs-section"><p>No closed trades to plot.</p></section>;
  const format = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  const optional = (value: number | null) => value === null ? '—' : format(value);
  const pct = (value: number | null) => value === null ? '—' : format(value) + '%';
  const maxCount = Math.max(1, ...summary.bins.map(bin => bin.count));
  return (
    <section aria-label="Closed-trade distribution" className="qs-bs-section">
      <div className="qs-bs-section-title">Closed-trade distribution</div>
      <p className="qs-bs-note">Net P&amp;L per closed trade ({currency || 'account currency'}), including booked trade costs. Open positions are excluded.</p>
      <dl className="qs-bs-grid">
        <dt>Wins / losses / breakeven</dt><dd>{summary.wins} / {summary.losses} / {summary.breakeven}</dd>
        <dt>Win rate</dt><dd>{format(summary.winRate)}%</dd>
        <dt>Average win</dt><dd>{optional(summary.averageWin)}</dd>
        <dt>Average loss</dt><dd>{optional(summary.averageLoss)}</dd>
        <dt>Average win / absolute average loss</dt><dd>{optional(summary.payoff)}</dd>
        <dt>Largest win</dt><dd>{optional(summary.largestWin)}</dd>
        <dt>Largest loss</dt><dd>{optional(summary.largestLoss)}</dd>
        <dt>Median trade</dt><dd>{format(summary.median)}</dd>
        <dt>Std. deviation per trade</dt><dd>{format(summary.stdDev)}</dd>
        <dt>Outliers beyond 2σ</dt><dd>{summary.outliers.length} of {summary.closed}</dd>
        <dt>Top 3 winners&apos; share of gross profit</dt><dd>{pct(summary.top3WinShare)}</dd>
        <dt>Top 3 losers&apos; share of gross loss</dt><dd>{pct(summary.top3LossShare)}</dd>
      </dl>
      <ol className="qs-dist-hist" aria-label="Closed-trade net P&L histogram">
        {summary.bins.map((bin, index) => (
          <li key={index} className="qs-dist-row">
            <span className="qs-dist-label">{bin.label}</span>
            <span className="qs-dist-track" aria-hidden="true">
              <span className="qs-dist-bar" style={{ width: `${100 * bin.count / maxCount}%` }} />
            </span>
            <span className="qs-dist-count">{bin.count}</span>
            <span className="qs-dist-share">{format(bin.share)}%</span>
          </li>
        ))}
      </ol>
      {summary.outliers.length > 0 && (
        <p className="qs-bs-note">Outliers (&gt; 2σ from the mean, largest first): {summary.outliers.slice(0, 5).map(trade => `#${trade.seqId} ${format(trade.pnl)}`).join(', ')}{summary.outliers.length > 5 ? `, +${summary.outliers.length - 5} more` : ''}.</p>
      )}
    </section>
  );
}
