// ── Fee Strategy Implementations ──────────────────────────────────────────────────
// Defines how commissions are calculated:
// - NoFee: zero commission (default when no fee_model is declared)
// - PerLotFee: fixed fee per lot/contract (MT5 brokers)
// - PercentFee: percentage of fill notional
// - MakerTakerFee: different rates for maker/taker (crypto exchanges)
// - PerShareFee: per-share commission + SEC fee (US equities)
// - TieredFee: volume-based tiers (IBKR)

import type { Direction, StrategyConfig } from '../types.ts';
import type { FeeStrategy } from './types.ts';
import { getSymbolDefaults } from '@quantscript/data';

// ── No Fee ────────────────────────────────────────────────────────────────────────

/**
 * No fee model: zero commission.
 * Default when a script declares no fee_model.
 */
export class NoFee implements FeeStrategy {
  readonly model = 'none' as const;

  calculateFee(
    _symbol: string | undefined,
    _fillPrice: number,
    _fillQty: number,
    _isMaker: boolean,
    _config: StrategyConfig,
    _direction?: Direction,
  ): number {
    return 0;
  }
}

// ── Per Lot Fee ───────────────────────────────────────────────────────────────────

export interface PerLotFeeOptions {
  /** Fixed fee per lot/contract. */
  perLot: number;
  /** Minimum fee per trade. */
  minFee?: number;
}

/**
 * Per lot fee model: fixed fee per lot/contract.
 * Typical for MT5/MT4 forex brokers.
 * 
 * Example: $10 per lot means 0.01 lot = $0.10 fee
 */
export class PerLotFee implements FeeStrategy {
  readonly model = 'per-lot' as const;
  private readonly options: PerLotFeeOptions;

  constructor(options: PerLotFeeOptions) {
    this.options = options;
  }

  calculateFee(
    symbol: string | undefined,
    _fillPrice: number,
    fillQty: number,
    _isMaker: boolean,
    _config: StrategyConfig,
    _direction?: Direction,
  ): number {
    // Convert base units to lots using the symbol's contractSize
    const defaults = symbol ? getSymbolDefaults(symbol) : null;
    const contractSize = defaults?.contractSize ?? 1;
    const lots = fillQty / contractSize;
    const fee = lots * this.options.perLot;
    return Math.max(fee, this.options.minFee ?? 0);
  }
}

// ── Percent Fee ───────────────────────────────────────────────────────────────────

export interface PercentFeeOptions {
  /** Fee as a percentage of fill notional (e.g., 0.05 = 0.05%). */
  percent: number;
}

/**
 * Percent fee model: percentage of the fill notional value.
 * Charged on both entry and exit fills.
 *
 * Example: percent 0.05 on a $10,000 fill = $5 fee
 */
export class PercentFee implements FeeStrategy {
  readonly model = 'percent' as const;
  private readonly options: PercentFeeOptions;

  constructor(options: PercentFeeOptions) {
    this.options = options;
  }

  calculateFee(
    _symbol: string | undefined,
    fillPrice: number,
    fillQty: number,
    _isMaker: boolean,
    _config: StrategyConfig,
    _direction?: Direction,
  ): number {
    const notional = fillPrice * fillQty;
    return notional * (this.options.percent / 100);
  }
}

// ── Maker/Taker Fee ───────────────────────────────────────────────────────────────

export interface MakerTakerFeeOptions {
  /** Fee rate for maker orders (providing liquidity). Typically lower. */
  maker: number; // e.g., 0.001 = 0.1%
  /** Fee rate for taker orders (taking liquidity). Typically higher. */
  taker: number; // e.g., 0.001 = 0.1%
  /** Whether fees are paid in quote currency (default) or base currency. */
  feeInQuote?: boolean;
}

/**
 * Maker/taker fee model: different rates for maker/taker.
 * Typical for crypto exchanges (Binance, OKX, BTSE).
 * 
 * Maker: limit orders that rest on the book
 * Taker: market orders or limits that fill immediately
 * 
 * In simulation, we approximate:
 * - Market orders = taker
 * - Limit orders = maker (if they don't fill immediately)
 */
export class MakerTakerFee implements FeeStrategy {
  readonly model = 'maker-taker' as const;
  private readonly options: MakerTakerFeeOptions;

  constructor(options: MakerTakerFeeOptions) {
    this.options = options;
  }

  calculateFee(
    _symbol: string | undefined,
    fillPrice: number,
    fillQty: number,
    isMaker: boolean,
    _config: StrategyConfig,
    _direction?: Direction,
  ): number {
    const rate = isMaker ? this.options.maker : this.options.taker;
    const notional = fillPrice * fillQty;
    return notional * rate;
  }
}

// ── Per Share Fee ─────────────────────────────────────────────────────────────────

export interface PerShareFeeOptions {
  /** Fee per share (e.g., $0.005/share for Alpaca). */
  perShare: number;
  /** Minimum fee per trade. */
  minFee?: number;
  /** Maximum fee as percentage of trade value (cap). */
  maxFeePercent?: number;
  /** SEC fee rate (for sells only, currently $8 per $1M = 0.000008). */
  secFeeRate?: number;
}

/**
 * Per share fee model: per-share commission + regulatory fees.
 * Typical for US equities brokers (Alpaca, DriveWealth, IBKR).
 * 
 * Includes:
 * - Per-share commission
 * - SEC fee (sells only)
 * - FINRA TAF (Trading Activity Fee)
 */
export class PerShareFee implements FeeStrategy {
  readonly model = 'per-share' as const;
  private readonly options: PerShareFeeOptions;

  constructor(options: PerShareFeeOptions) {
    this.options = options;
  }

  calculateFee(
    _symbol: string | undefined,
    fillPrice: number,
    fillQty: number,
    _isMaker: boolean,
    _config: StrategyConfig,
    direction?: Direction,
  ): number {
    // Per-share commission
    let fee = fillQty * this.options.perShare;

    // Apply minimum fee
    fee = Math.max(fee, this.options.minFee ?? 0);

    // Apply maximum fee cap
    if (this.options.maxFeePercent != null) {
      const notional = fillPrice * fillQty;
      const maxFee = notional * (this.options.maxFeePercent / 100);
      fee = Math.min(fee, maxFee);
    }

    // SEC fee (sells only)
    if (direction === 'sell' && this.options.secFeeRate != null) {
      const notional = fillPrice * fillQty;
      fee += notional * this.options.secFeeRate;
    }

    return fee;
  }
}

// ── Tiered Fee ────────────────────────────────────────────────────────────────────

export interface TieredFeeOptions {
  /** Fee tiers based on 30-day rolling volume (in USD). */
  tiers: Array<{
    /** Minimum 30-day volume to qualify for this tier. */
    minVolume: number;
    /** Maker fee rate for this tier. */
    maker: number;
    /** Taker fee rate for this tier. */
    taker: number;
  }>;
  /** Default rates if volume doesn't qualify for any tier. */
  default: { maker: number; taker: number };
}

/**
 * Tiered fee model: volume-based fee tiers.
 * Typical for IBKR and larger exchanges.
 * 
 * Note: In simulation, we use the default tier since we don't track
 * 30-day rolling volume. For accurate simulation, extend with volume tracking.
 */
export class TieredFee implements FeeStrategy {
  readonly model = 'tiered' as const;
  private readonly options: TieredFeeOptions;

  constructor(options: TieredFeeOptions) {
    this.options = options;
  }

  calculateFee(
    _symbol: string | undefined,
    fillPrice: number,
    fillQty: number,
    isMaker: boolean,
    _config: StrategyConfig,
    _direction?: Direction,
  ): number {
    // Use default tier (no volume tracking in simulation)
    const rate = isMaker ? this.options.default.maker : this.options.default.taker;
    const notional = fillPrice * fillQty;
    return notional * rate;
  }
}
