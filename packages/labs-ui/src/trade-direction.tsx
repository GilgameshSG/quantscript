import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];

export interface DirectionSummary {
  closed: number;
  netPnl: number;
  wins: number;
  losses: number;
  winRate: number;
  /** Gross profit / gross loss; null when there is no gross loss. */
  profitFactor: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  largestWin: number | null;
  largestLoss: number | null;
}

/**
 * Closed-trade statistics for one side: `buy` = long entries, `sell` = short
 * entries, `undefined` = all closed trades. Open trades are excluded.
 */
export function summarizeDirection(
  trades: readonly Trade[] | undefined,
  direction?: 'buy' | 'sell',
): DirectionSummary | null {
  const closed = (trades ?? []).filter(trade =>
    trade.status === 'closed' && (direction === undefined || trade.direction === direction));
  if (!closed.length) return null;
  const pnls = closed.map(trade => trade.pnl);
  const wins = pnls.filter(pnl => pnl > 0);
  const losses = pnls.filter(pnl => pnl < 0);
  const grossWin = wins.reduce((sum, pnl) => sum + pnl, 0);
  const grossLoss = losses.reduce((sum, pnl) => sum - pnl, 0);
  return {
    closed: closed.length,
    netPnl: pnls.reduce((sum, pnl) => sum + pnl, 0),
    wins: wins.length,
    losses: losses.length,
    winRate: 100 * wins.length / closed.length,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    averageWin: wins.length ? grossWin / wins.length : null,
    averageLoss: losses.length ? -grossLoss / losses.length : null,
    largestWin: wins.length ? Math.max(...wins) : null,
    largestLoss: losses.length ? Math.min(...losses) : null,
  };
}

export function DirectionBreakdown({ trades, currency }: {
  trades: LabsReportModel['closedTrades'];
  currency: string;
}) {
  if (!trades) {
    return (
      <section aria-label="Performance by direction" className="qs-bs-section">
        <p>Direction breakdown unavailable for this report.</p>
      </section>
    );
  }
  const all = summarizeDirection(trades);
  const long = summarizeDirection(trades, 'buy');
  const short = summarizeDirection(trades, 'sell');
  if (!all) {
    return (
      <section aria-label="Performance by direction" className="qs-bs-section">
        <p>No closed trades by direction.</p>
      </section>
    );
  }
  const amount = (value: number | null) => value === null ? '—' : value.toFixed(2);
  const ratio = (value: number | null) => value === null ? '—' : value.toFixed(2);
  const rate = (value: number | null) => value === null ? '—' : `${value.toFixed(2)}%`;
  const rows: { label: string; all: string; long: string; short: string }[] = [
    { label: 'Closed trades', all: String(all.closed), long: long ? String(long.closed) : '—', short: short ? String(short.closed) : '—' },
    { label: 'Net P&L', all: amount(all.netPnl), long: amount(long?.netPnl ?? null), short: amount(short?.netPnl ?? null) },
    { label: 'Win rate', all: rate(all.winRate), long: rate(long?.winRate ?? null), short: rate(short?.winRate ?? null) },
    { label: 'Profit factor', all: ratio(all.profitFactor), long: ratio(long?.profitFactor ?? null), short: ratio(short?.profitFactor ?? null) },
    { label: 'Average win', all: amount(all.averageWin), long: amount(long?.averageWin ?? null), short: amount(short?.averageWin ?? null) },
    { label: 'Average loss', all: amount(all.averageLoss), long: amount(long?.averageLoss ?? null), short: amount(short?.averageLoss ?? null) },
    { label: 'Largest win', all: amount(all.largestWin), long: amount(long?.largestWin ?? null), short: amount(short?.largestWin ?? null) },
    { label: 'Largest loss', all: amount(all.largestLoss), long: amount(long?.largestLoss ?? null), short: amount(short?.largestLoss ?? null) },
  ];
  return (
    <section aria-label="Performance by direction" className="qs-bs-section">
      <div className="qs-bs-section-title">Performance by direction</div>
      <p className="qs-bs-note">Closed trades split into long (buy) and short (sell) entries. Net P&amp;L in {currency || 'account currency'}; open positions are excluded.</p>
      <table className="qs-dir-table">
        <thead>
          <tr><th>Metric</th><th>All</th><th>Long</th><th>Short</th></tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.label}>
              <td>{row.label}</td>
              <td>{row.all}</td>
              <td>{row.long}</td>
              <td>{row.short}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
