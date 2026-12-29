import type { Candle } from '@quantscript/data';
import type { LabsReportModel } from '@quantscript/sim-broker';

type Trade = NonNullable<LabsReportModel['closedTrades']>[number];
type Excursion = { mfe: number | null; mae: number | null };
type MeasuredTrade = Trade & { barExcursion?: Excursion };

export function measureClosedLegs(report: LabsReportModel, candles: readonly Candle[]): LabsReportModel {
  const broker = report.broker;
  const byTime = new Map(candles.map((bar, index) => [bar.time, index]));
  // Only measure against the series the run executed over; a reload that landed
  // mid-run would otherwise price legs off bars this run never saw.
  const aligned = candles.length === report.barCount;
  const closedTrades = report.closedTrades?.map((trade): MeasuredTrade => {
    const entry = byTime.get(trade.entryTime ?? NaN);
    const exit = byTime.get(trade.exitTime ?? NaN);
    const quantity = trade.closeQty ?? trade.qty;
    const unavailable = { ...trade, barExcursion: { mfe: null, mae: null } };
    if (!broker || !aligned || (trade.symbol !== undefined && trade.symbol !== report.symbol)
      || entry === undefined || exit === undefined || exit < entry
      || trade.exitPrice === undefined || ![trade.entryPrice, trade.exitPrice, quantity, broker.spread].every(Number.isFinite)
      || quantity <= 0 || broker.spread < 0) return unavailable;
    const long = trade.direction === 'buy';
    const shift = broker.candlePrice === 'bid' ? (long ? 0 : broker.spread) : (long ? -1 : 1) * broker.spread / 2;
    const pricePnl = (price: number) => (long ? price - trade.entryPrice : trade.entryPrice - price) * quantity;
    const terminal = pricePnl(trade.exitPrice);
    let best = Math.max(0, terminal);
    let worst = Math.min(0, terminal);
    for (let index = entry + 1; index < exit; index++) {
      const bar = candles[index];
      if (!Number.isFinite(bar.high) || !Number.isFinite(bar.low)) return unavailable;
      best = Math.max(best, pricePnl(bar.high + shift), pricePnl(bar.low + shift));
      worst = Math.min(worst, pricePnl(bar.high + shift), pricePnl(bar.low + shift));
    }
    const bounds = [candles[entry], candles[exit]].flatMap(bar => [pricePnl(bar.high + shift), pricePnl(bar.low + shift)]);
    if (!bounds.every(Number.isFinite)) return unavailable;
    return { ...trade, barExcursion: {
      mfe: bounds.some(value => value > best + 1e-9) ? null : best,
      mae: bounds.some(value => value < worst - 1e-9) ? null : worst,
    } };
  });
  return { ...report, closedTrades };
}

export function TradeExcursions({ trades, currency }: { trades: MeasuredTrade[] | undefined; currency: string }) {
  const closed = trades?.filter(trade => trade.status === 'closed') ?? [];
  const affected = closed.filter(trade => trade.barExcursion?.mfe == null || trade.barExcursion?.mae == null).length;
  const format = (value: number | null | undefined) => value == null ? 'Unavailable' : value.toFixed(2);
  return <section aria-label="Closed trade excursions" className="qs-bs-section">
    <h3>Closed trade excursions</h3>
    <p>Bar-level approximation in {currency || 'account currency'}: actual fills and exit-side highs/lows of fully held bars, scaled to each closed leg. Boundary bars can only invalidate an extreme, including same-bar fills. Spread is included in the exit-side price; fees and financing are excluded. Open positions are excluded.</p>
    {!trades ? <p>Trade data unavailable.</p> : !closed.length ? <p>No closed trades.</p> : <>
      <p>{affected} of {closed.length} closed legs have an unavailable extreme.</p>
      <table><thead><tr><th>Trade</th><th>Closed quantity</th><th>MFE</th><th>MAE</th></tr></thead>
        <tbody>{closed.map((trade, index) => <tr key={index}><td>{trade.seqId}</td><td>{trade.closeQty ?? trade.qty}</td><td>{format(trade.barExcursion?.mfe)}</td><td>{format(trade.barExcursion?.mae)}</td></tr>)}</tbody>
      </table>
    </>}
  </section>;
}
