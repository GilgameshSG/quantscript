import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];

export interface TradeStreak {
  kind: 'win' | 'loss';
  count: number;
  pnl: number;
}

export interface StreakSummary {
  streaks: TradeStreak[];
  longestWin: TradeStreak | null;
  longestLoss: TradeStreak | null;
  largestWinByPnl: TradeStreak | null;
  largestLossByPnl: TradeStreak | null;
  latest: TradeStreak | null;
}

/** Consecutive runs of closed trades in exit order; a breakeven trade ends the run. */
export function closedTradeStreaks(trades: readonly Trade[] | undefined): StreakSummary {
  const ordered = [...(trades ?? [])].filter(trade => trade.status === 'closed').sort((a, b) =>
    (a.exitBar ?? 0) - (b.exitBar ?? 0) || (a.exitTime ?? 0) - (b.exitTime ?? 0) || a.seqId - b.seqId);
  const streaks: TradeStreak[] = [];
  let current: TradeStreak | null = null;
  for (const trade of ordered) {
    const sign = Math.sign(trade.pnl);
    if (sign === 0) { current = null; continue; }
    const kind = sign > 0 ? 'win' : 'loss';
    if (current && current.kind === kind) {
      current.count++;
      current.pnl += trade.pnl;
    } else {
      current = { kind, count: 1, pnl: trade.pnl };
      streaks.push(current);
    }
  }
  const wins = streaks.filter(streak => streak.kind === 'win');
  const losses = streaks.filter(streak => streak.kind === 'loss');
  const longest = (list: TradeStreak[]) => list.reduce<TradeStreak | null>((best, streak) => !best || streak.count > best.count ? streak : best, null);
  return {
    streaks,
    longestWin: longest(wins),
    longestLoss: longest(losses),
    largestWinByPnl: wins.reduce<TradeStreak | null>((best, streak) => !best || streak.pnl > best.pnl ? streak : best, null),
    largestLossByPnl: losses.reduce<TradeStreak | null>((best, streak) => !best || streak.pnl < best.pnl ? streak : best, null),
    latest: streaks.at(-1) ?? null,
  };
}

const amount = (streak: TradeStreak | null, currency: string) => streak ? `${streak.pnl.toFixed(2)} ${currency}` : '—';
const length = (streak: TradeStreak | null) => streak ? `${streak.count} ${streak.kind === 'win' ? 'wins' : 'losses'}` : '—';
const tradesLabel = (streak: TradeStreak) => `${streak.count} ${streak.count === 1 ? 'trade' : 'trades'}`;

export function TradeStreaks({ trades, currency }: { trades: LabsReportModel['closedTrades']; currency: string }) {
  const summary = closedTradeStreaks(trades);
  const closed = trades?.filter(trade => trade.status === 'closed') ?? [];
  const latest = summary.latest;
  return <section aria-label="Closed trade streaks" className="qs-bs-section">
    <h3>Closed trade streaks</h3>
    <p>Closed net P&amp;L in exit order. Breakeven resets a streak. Open positions are excluded.</p>
    {!trades ? <p>Trade data unavailable.</p> : !closed.length ? <p>No closed trades.</p> : <>
      <dl>
        <dt>Longest winning streak</dt><dd>{summary.longestWin?.count ?? 0}</dd>
        <dt>Longest losing streak</dt><dd>{summary.longestLoss?.count ?? 0}</dd>
        <dt>Latest streak</dt><dd>{latest ? `${latest.count} ${latest.kind === 'win' ? 'wins' : 'losses'}` : 'None'}</dd>
        <dt>Longest winning streak net P&amp;L</dt><dd>{amount(summary.longestWin, currency)}</dd>
        <dt>Longest losing streak net P&amp;L</dt><dd>{amount(summary.longestLoss, currency)}</dd>
        <dt>Largest winning streak by net P&amp;L</dt><dd>{summary.largestWinByPnl ? `${tradesLabel(summary.largestWinByPnl)} · ${amount(summary.largestWinByPnl, currency)}` : '—'}</dd>
        <dt>Largest losing streak by net P&amp;L</dt><dd>{summary.largestLossByPnl ? `${tradesLabel(summary.largestLossByPnl)} · ${amount(summary.largestLossByPnl, currency)}` : '—'}</dd>
      </dl>
      <ol className="qs-streak-timeline" aria-label="Closed-trade streaks in exit order">
        {summary.streaks.map((streak, index) => (
          <li key={index} className={streak.kind === 'win' ? 'qs-streak-seg qs-streak-win' : 'qs-streak-seg qs-streak-loss'}
            style={{ flexGrow: streak.count }}
            title={`${streak.count} ${streak.kind === 'win' ? 'wins' : 'losses'} · ${streak.pnl.toFixed(2)} ${currency}`}>
            <span>{streak.count}</span>
          </li>
        ))}
      </ol>
      <p className="qs-bs-note">{summary.streaks.length} streaks over {closed.length} closed trades · segment width follows streak length · longest win {length(summary.longestWin)}, longest loss {length(summary.longestLoss)}.</p>
    </>}
  </section>;
}
