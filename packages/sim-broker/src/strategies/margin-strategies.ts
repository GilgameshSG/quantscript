// ── Margin Strategy Implementations ───────────────────────────────────────────────
// Defines leverage, liquidation, and funding behavior:
// - NoMargin: cash-only, no leverage, no liquidation
// - SimpleMargin: notional / leverage, stop-out at margin call
// - RegTMargin: initial 50%, maintenance 25%, PDT rule (US equities)
// - FundingRateMargin: mark-price liquidation + periodic funding (crypto futures)
// - PortfolioMargin: risk-based margin across correlated positions (IBKR)

import type { Candle } from '@quantscript/data';
import type { Trade } from '../types.ts';
import { MONEY_EPSILON } from '../types.ts';
import type { MarginStrategy, LiquidationEvent } from './types.ts';

// ── No Margin ─────────────────────────────────────────────────────────────────────

/**
 * No margin model: cash-only trading.
 * No leverage, no liquidation. Position size limited by available cash.
 * Used for crypto spot and cash equity accounts.
 */
export class NoMargin implements MarginStrategy {
  readonly model = 'none' as const;

  calculateMargin(_position: Trade, price: number, _leverage: number): number {
    // No margin required — full notional must be covered by cash
    return 0;
  }

  checkLiquidation(
    _equity: number,
    _positions: Trade[],
    _bar: Candle,
    _leverage: number,
    _barIndex: number,
  ): LiquidationEvent | null {
    // No liquidation in cash accounts
    return null;
  }
}

// ── Simple Margin ─────────────────────────────────────────────────────────────────

export interface SimpleMarginOptions {
  /** Stop-out percentage: liquidate when equity falls below this % of used margin. */
  stopOutPercent?: number; // Default: 50% (maintenance margin)
}

/**
 * Simple margin model: notional / leverage.
 * Stop-out when equity falls below maintenance margin.
 * Typical for MT4/MT5 forex brokers.
 * 
 * Margin = Position Notional / Leverage
 * Liquidation when: Equity < Used Margin * stopOutPercent
 */
export class SimpleMargin implements MarginStrategy {
  readonly model = 'simple' as const;
  private readonly options: SimpleMarginOptions;

  constructor(options: SimpleMarginOptions = {}) {
    this.options = options;
  }

  calculateMargin(position: Trade, price: number, leverage: number): number {
    if (leverage <= 0) leverage = 1;
    const notional = position.qty * price;
    return notional / leverage;
  }

  checkLiquidation(
    equity: number,
    positions: Trade[],
    bar: Candle,
    leverage: number,
    barIndex: number,
  ): LiquidationEvent | null {
    if (positions.length === 0) return null;

    // Calculate total used margin
    let usedMargin = 0;
    for (const pos of positions) {
      usedMargin += this.calculateMargin(pos, bar.close, leverage);
    }

    // Check stop-out condition
    const stopOutPercent = this.options.stopOutPercent ?? 0.5;
    const stopOutLevel = usedMargin * stopOutPercent;

    if (equity < stopOutLevel - MONEY_EPSILON) {
      // Liquidate the largest losing position
      const worstPosition = this.findWorstPosition(positions, bar);
      if (worstPosition) {
        return {
          trade: worstPosition,
          liquidationPrice: bar.close,
          reason: 'stop-out',
          barIndex,
        };
      }
    }

    return null;
  }

  private findWorstPosition(positions: Trade[], bar: Candle): Trade | null {
    let worst: Trade | null = null;
    let worstPnl = Infinity;

    for (const pos of positions) {
      const pnl = pos.direction === 'buy'
        ? (bar.close - pos.entryPrice) * pos.qty
        : (pos.entryPrice - bar.close) * pos.qty;
      if (pnl < worstPnl) {
        worstPnl = pnl;
        worst = pos;
      }
    }

    return worst;
  }
}

// ── Reg T Margin ──────────────────────────────────────────────────────────────────

export interface RegTMarginOptions {
  /** Initial margin requirement (default: 50% for Reg T). */
  initialMargin?: number;
  /** Maintenance margin requirement (default: 25%). */
  maintenanceMargin?: number;
  /** Pattern Day Trader rule: minimum $25k equity for unlimited day trades. */
  pdtEnabled?: boolean;
  /** PDT minimum equity threshold. */
  pdtMinimum?: number;
}

/**
 * Reg T margin model: US equity margin rules.
 * 
 * - Initial margin: 50% (can buy $2 stock for $1)
 * - Maintenance margin: 25% (minimum equity to hold position)
 * - PDT rule: accounts < $25k limited to 3 day trades per 5 days
 * 
 * Used for Alpaca, DriveWealth, and IBKR US equities.
 */
export class RegTMargin implements MarginStrategy {
  readonly model = 'reg-t' as const;
  private readonly options: RegTMarginOptions;

  constructor(options: RegTMarginOptions = {}) {
    this.options = options;
  }

  calculateMargin(position: Trade, price: number, _leverage: number): number {
    const initialMargin = this.options.initialMargin ?? 0.5;
    const notional = position.qty * price;
    return notional * initialMargin;
  }

  checkLiquidation(
    equity: number,
    positions: Trade[],
    bar: Candle,
    _leverage: number,
    barIndex: number,
  ): LiquidationEvent | null {
    if (positions.length === 0) return null;

    const maintenanceMargin = this.options.maintenanceMargin ?? 0.25;

    // Calculate total maintenance requirement
    let totalMaintenance = 0;
    for (const pos of positions) {
      const notional = pos.qty * bar.close;
      totalMaintenance += notional * maintenanceMargin;
    }

    // Check margin call condition
    if (equity < totalMaintenance - MONEY_EPSILON) {
      const worstPosition = this.findWorstPosition(positions, bar);
      if (worstPosition) {
        return {
          trade: worstPosition,
          liquidationPrice: bar.close,
          reason: 'margin-call',
          barIndex,
        };
      }
    }

    return null;
  }

  private findWorstPosition(positions: Trade[], bar: Candle): Trade | null {
    let worst: Trade | null = null;
    let worstPnl = Infinity;

    for (const pos of positions) {
      const pnl = pos.direction === 'buy'
        ? (bar.close - pos.entryPrice) * pos.qty
        : (pos.entryPrice - bar.close) * pos.qty;
      if (pnl < worstPnl) {
        worstPnl = pnl;
        worst = pos;
      }
    }

    return worst;
  }
}

// ── Funding Rate Margin ───────────────────────────────────────────────────────────

export interface FundingRateMarginOptions {
  /** Stop-out percentage for isolated margin (default: 50%). */
  stopOutPercent?: number;
  /** Funding rate interval in seconds (default: 8 hours = 28800s). */
  fundingInterval?: number;
  /** Default funding rate per interval (default: 0.01% = 0.0001). */
  defaultFundingRate?: number;
}

/**
 * Funding rate margin model: crypto futures with mark-price liquidation.
 * 
 * - Isolated margin: each position has independent margin
 * - Mark price: used for liquidation (not last price)
 * - Funding rate: periodic payment between longs and shorts
 * - ADL: Auto-Deleveraging when insurance fund is depleted
 * 
 * Used for Binance, OKX, BTSE perpetual futures.
 */
export class FundingRateMargin implements MarginStrategy {
  readonly model = 'funding-rate' as const;
  private readonly options: FundingRateMarginOptions;

  constructor(options: FundingRateMarginOptions = {}) {
    this.options = options;
  }

  calculateMargin(position: Trade, price: number, leverage: number): number {
    if (leverage <= 0) leverage = 1;
    const notional = position.qty * price;
    return notional / leverage;
  }

  checkLiquidation(
    equity: number,
    positions: Trade[],
    bar: Candle,
    leverage: number,
    barIndex: number,
  ): LiquidationEvent | null {
    if (positions.length === 0) return null;

    const stopOutPercent = this.options.stopOutPercent ?? 0.5;

    // Check each position independently (isolated margin)
    for (const pos of positions) {
      const positionMargin = this.calculateMargin(pos, pos.entryPrice, leverage);
      const unrealizedPnl = pos.direction === 'buy'
        ? (bar.close - pos.entryPrice) * pos.qty
        : (pos.entryPrice - bar.close) * pos.qty;

      // Liquidation when: margin + unrealized PnL falls below margin * stopOutPercent
      const effectiveEquity = positionMargin + unrealizedPnl;
      const liquidationLevel = positionMargin * stopOutPercent;

      if (effectiveEquity < liquidationLevel - MONEY_EPSILON) {
        return {
          trade: pos,
          liquidationPrice: bar.close,
          reason: 'mark-price',
          barIndex,
        };
      }
    }

    // Also check cross-margin condition (total equity vs total margin)
    let totalMargin = 0;
    for (const pos of positions) {
      totalMargin += this.calculateMargin(pos, bar.close, leverage);
    }

    if (equity < totalMargin * stopOutPercent - MONEY_EPSILON) {
      // Liquidate largest position
      let largest: Trade | null = null;
      let largestNotional = 0;
      for (const pos of positions) {
        const notional = pos.qty * bar.close;
        if (notional > largestNotional) {
          largestNotional = notional;
          largest = pos;
        }
      }
      if (largest) {
        return {
          trade: largest,
          liquidationPrice: bar.close,
          reason: 'mark-price',
          barIndex,
        };
      }
    }

    return null;
  }

  applyFundingRate(
    positions: Trade[],
    rate: number,
    _barTime: number,
  ): number {
    // Funding rate: longs pay shorts when rate > 0, shorts pay longs when rate < 0
    let totalFunding = 0;

    for (const pos of positions) {
      const notional = pos.qty * pos.entryPrice; // Use entry price for simplicity
      const fundingPayment = notional * rate;

      if (pos.direction === 'buy') {
        // Longs pay when rate > 0
        totalFunding -= fundingPayment;
      } else {
        // Shorts receive when rate > 0
        totalFunding += fundingPayment;
      }
    }

    return totalFunding;
  }
}

// ── Portfolio Margin (Placeholder) ────────────────────────────────────────────────

/**
 * Portfolio margin model: risk-based margin across correlated positions.
 * This is a placeholder for future IBKR-style portfolio margin calculation.
 * Currently falls back to simple margin behavior.
 */
export class PortfolioMargin implements MarginStrategy {
  readonly model = 'portfolio' as const;
  // Delegate to SimpleMargin for now (placeholder behavior)
  private readonly fallback: SimpleMargin;

  constructor(options: SimpleMarginOptions = {}) {
    this.fallback = new SimpleMargin(options);
  }

  calculateMargin(position: Trade, price: number, leverage: number): number {
    return this.fallback.calculateMargin(position, price, leverage);
  }

  checkLiquidation(
    equity: number,
    positions: Trade[],
    bar: Candle,
    leverage: number,
    barIndex: number,
  ): LiquidationEvent | null {
    return this.fallback.checkLiquidation(equity, positions, bar, leverage, barIndex);
  }
  // TODO: Implement SCAN-based portfolio margin calculation
  // This would require:
  // - Correlation data between instruments
  // - Stress testing scenarios
  // - Tiered margin based on position size
}
