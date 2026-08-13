// ── Relative Strength Index (RSI) ────────────────────────────────────────────
// RSI measures the magnitude of recent gains vs losses on a 0-100 scale.
// Uses Wilder's smoothing (RMA) for both average gain and average loss.
// Seed: first `period` changes are averaged (SMA), then RMA smoothing.

import { RMA } from './rma.ts';

/**
 * Compute RSI over a full array of close prices.
 * Returns NaN for indices before the indicator is ready (need period+1 prices).
 *
 * @param closes - Close price series.
 * @param period - Lookback period (typically 14).
 * @returns Array of RSI values (0-100).
 */
export function rsi(closes: number[], period: number): number[] {
  const result: number[] = new Array(closes.length).fill(NaN);
  if (period <= 0 || closes.length <= period) return result;

  // Compute price changes
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    gains.push(change > 0 ? change : 0);
    losses.push(change < 0 ? -change : 0);
  }

  // Seed: SMA of first `period` gains/losses
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < period; i++) {
    avgGain += gains[i];
    avgLoss += losses[i];
  }
  avgGain /= period;
  avgLoss /= period;

  if (avgLoss === 0) {
    result[period] = 100;
  } else {
    const rs = avgGain / avgLoss;
    result[period] = 100 - 100 / (1 + rs);
  }

  // RMA smoothing for remaining values
  for (let i = period; i < gains.length; i++) {
    avgGain = (gains[i] + avgGain * (period - 1)) / period;
    avgLoss = (losses[i] + avgLoss * (period - 1)) / period;

    if (avgLoss === 0) {
      result[i + 1] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i + 1] = 100 - 100 / (1 + rs);
    }
  }

  return result;
}

/**
 * Stateful RSI indicator — processes one close price at a time.
 * Uses Wilder's smoothing (RMA) for average gain and average loss.
 */
export class RSI {
  private period: number;
  private prevClose: number | null = null;
  private gainRMA: RMA;
  private lossRMA: RMA;

  constructor(period: number) {
    this.period = period;
    this.gainRMA = new RMA(period);
    this.lossRMA = new RMA(period);
  }

  /** Feed the next close price and return the current RSI (or NaN if not yet ready). */
  update(close: number): number {
    if (this.prevClose === null) {
      this.prevClose = close;
      return NaN;
    }

    const change = close - this.prevClose;
    this.prevClose = close;

    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;

    const avgGain = this.gainRMA.update(gain);
    const avgLoss = this.lossRMA.update(loss);

    if (isNaN(avgGain) || isNaN(avgLoss)) return NaN;
    if (avgLoss === 0) return 100;

    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  /** Reset the indicator state. */
  reset(): void {
    this.prevClose = null;
    this.gainRMA.reset();
    this.lossRMA.reset();
  }
}
