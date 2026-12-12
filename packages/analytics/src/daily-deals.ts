// ── QuantScript — Daily Deal Activity ────────────────────────────────────────
// Buckets fills into UTC days, counting opening and closing deals separately.

import type { BrokerTrade } from './broker-trade.ts';
import type { DailyDealCounts } from './types.ts';

const SECONDS_PER_DAY = 86400;

/** Snap a Unix-seconds timestamp down to the UTC midnight starting its day. */
function utcDayStart(timestamp: number): number {
  return Math.floor(timestamp / SECONDS_PER_DAY) * SECONDS_PER_DAY;
}

/**
 * Count opening (IN) and closing (OUT) deals per UTC day.
 *
 * Returns a dense series — every day between the first and last is present, with
 * days carrying no deals zero-filled — so a charting caller can plot it against a
 * continuous time axis without the axis compressing around trading gaps. The
 * series spans the candle range when one is supplied, extended as needed to
 * include every deal day, so the OUT counts always sum to
 * `computeTradeMetrics(fills).totalTrades` regardless of how the range is passed.
 *
 * Deals whose `entryType` is neither exactly 'IN' nor 'OUT' are counted in neither
 * bucket. That deliberately matches `computeTradeMetrics`, which excludes MT5's
 * 'INOUT' (position-flip) deals from both trade count and PnL statistics; counting
 * them here would make the bars disagree with the headline trade figure.
 *
 * @param fills Chronologically sorted fills/deals from the broker.
 * @param rangeStart Optional period start (Unix seconds), typically the first candle.
 * @param rangeEnd Optional period end (Unix seconds), typically the last candle.
 * @returns One entry per UTC day, ascending by `time`.
 */
export function computeDailyDealCounts(
  fills: BrokerTrade[],
  rangeStart?: number,
  rangeEnd?: number,
): DailyDealCounts[] {
  const buckets = new Map<number, DailyDealCounts>();

  let firstDealDay: number | null = null;
  let lastDealDay: number | null = null;

  for (const fill of fills) {
    const side = fill.entryType;
    if (side !== 'IN' && side !== 'OUT') continue;

    const day = utcDayStart(fill.timestamp);
    let bucket = buckets.get(day);
    if (!bucket) {
      bucket = { time: day, in: 0, out: 0 };
      buckets.set(day, bucket);
      if (firstDealDay === null || day < firstDealDay) firstDealDay = day;
      if (lastDealDay === null || day > lastDealDay) lastDealDay = day;
    }

    if (side === 'IN') bucket.in += 1;
    else bucket.out += 1;
  }

  if (firstDealDay === null || lastDealDay === null) return [];

  // Extend the candle range to cover every deal day, never shrink it: days that
  // traded must survive, and leading/trailing quiet days stay for axis continuity.
  const startDay =
    rangeStart != null
      ? Math.min(utcDayStart(rangeStart), firstDealDay)
      : firstDealDay;
  const endDay =
    rangeEnd != null
      ? Math.max(utcDayStart(rangeEnd), lastDealDay)
      : lastDealDay;

  const result: DailyDealCounts[] = [];
  for (let day = startDay; day <= endDay; day += SECONDS_PER_DAY) {
    result.push(buckets.get(day) ?? { time: day, in: 0, out: 0 });
  }
  return result;
}
