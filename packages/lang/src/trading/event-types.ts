// ── QuantScript — Event Types ─────────────────────────────────────────────────────
// Candle type used by event dispatcher. Trade entities use canonical types
// (QSOrder, QSFill, QSPosition) from trading/canonical-types.ts.

import type { Candle } from '../types.ts';

// ── MqlCandle ─────────────────────────────────────────────────────────────────────

/** MqlCandle — passed to onNewCandle handlers. */
export interface MqlCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  incomplete: boolean;
  isCurrent: boolean;
}

/** Convert a Candle to an MqlCandle. */
export function candleToMql(candle: Candle): MqlCandle {
  return {
    time: candle.time,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
    incomplete: candle.incomplete ?? false,
    isCurrent: candle.isCurrent ?? false,
  };
}
