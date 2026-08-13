// ── Pre-composed Execution Strategies ─────────────────────────────────────────────
// Ready-to-use strategy combinations for common broker/asset class scenarios.
// These can be used directly or serve as templates for custom strategies.

import type { ExecutionStrategy } from './types.ts';
import { NettingPosition, HedgingPosition, IsolatedMarginPosition } from './position-strategies.ts';
import { BarTouchFill, BarCloseFill, MarkPriceFill } from './fill-strategies.ts';
import { BarWakeFill } from './bar-wake-fill.ts';
import { NoFee } from './fee-strategies.ts';
import { NoMargin, SimpleMargin, RegTMargin, FundingRateMargin } from './margin-strategies.ts';

// ── Bar Match Netting ─────────────────────────────────────────────────────────────

/**
 * Netting strategy: bar-touch fill with netting position model.
 * 
 * Characteristics:
 * - One position per symbol (netting)
 * - Orders fill if price touches within bar OHLC
 * - No fee by default (opt in via fee_model)
 * - Simple leverage
 * 
 * Used by:
 * - MT5 netting accounts
 * - Simple CFD/forex strategies
 */
export const BarMatchNetting: ExecutionStrategy = {
  name: 'bar-match-netting',
  position: new NettingPosition(),
  fill: new BarTouchFill(),
  fee: new NoFee(), // Fees are opt-in via fee_model config
  margin: new SimpleMargin(),
};

// ── Bar Match Hedging (Default) ─────────────────────────────────────────────────────

/**
 * Default strategy: bar-touch fill with hedging position model.
 * 
 * Characteristics:
 * - Multiple positions per symbol allowed (hedging)
 * - Orders fill if price touches within bar OHLC
 * - No fee by default (opt in via fee_model, e.g. per-lot for MT5 brokers)
 * - Simple leverage
 * 
 * Used by:
 * - MT5 hedging accounts (default)
 * - Forex brokers allowing hedging
 * - Strategies that hold both long and short simultaneously
 */
export const BarMatchHedging: ExecutionStrategy = {
  name: 'bar-match-hedging',
  position: new HedgingPosition(),
  fill: new BarTouchFill(),
  fee: new NoFee(), // Fees are opt-in via fee_model config
  margin: new SimpleMargin(),
};

// ── Bar Wake Hedging (Live Deployment Semantics) ──────────────────────────────────

/**
 * Live-deployment-accurate strategy: bar-wake fill with hedging position model.
 * 
 * Matches Durable Object live deployment exactly: strategy wakes up every N minutes,
 * sees current price (bar close via trade.bid()/trade.ask()), places orders, sleeps.
 * 
 * Characteristics:
 * - Multiple positions per symbol allowed (hedging)
 * - Market orders fill at bar close (what trade.bid()/trade.ask() return)
 * - Limit/stop orders only evaluate at bar close (no intra-bar trigger detection)
 * - Exits (TP/SL) only evaluate at bar close
 * - No fee by default (opt in via fee_model, e.g. per-lot for MT5 brokers)
 * - Simple leverage
 * 
 * Used by:
 * - Backtests that must match live DO deployment exactly
 * - Strategies where fill realism is critical
 * - Comparing backtest vs live performance
 */
export const BarWakeHedging: ExecutionStrategy = {
  name: 'bar-wake-hedging',
  position: new HedgingPosition(),
  fill: new BarWakeFill(),
  fee: new NoFee(),
  margin: new SimpleMargin(),
};

// ── Crypto Spot ───────────────────────────────────────────────────────────────────

/**
 * Crypto spot strategy: bar-touch fill with netting, no margin.
 * 
 * Characteristics:
 * - One position per asset (netting)
 * - Orders fill if price touches within bar OHLC
 * - No fee by default (opt in via fee_model, e.g. maker-taker)
 * - No margin (cash only, no leverage)
 * - No liquidation
 * 
 * Used by:
 * - Binance spot
 * - OKX spot
 * - BTSE spot
 * - Other crypto spot exchanges
 */
export const CryptoSpotStrategy: ExecutionStrategy = {
  name: 'crypto-spot',
  position: new NettingPosition(),
  fill: new BarTouchFill(),
  fee: new NoFee(), // Fees are opt-in via fee_model config
  margin: new NoMargin(),
};

// ── Crypto Futures ────────────────────────────────────────────────────────────────

/**
 * Crypto futures strategy: mark-price fill with isolated margin.
 * 
 * Characteristics:
 * - Isolated margin per position
 * - Orders fill at mark price (bar close approximation)
 * - No fee by default (opt in via fee_model, e.g. maker-taker)
 * - Funding rate payments between longs/shorts
 * - Mark-price liquidation
 * 
 * Used by:
 * - Binance USD-M futures (perpetual)
 * - Binance Coin-M futures
 * - OKX perpetual swaps
 * - BTSE futures
 * - Other crypto derivatives exchanges
 */
export const CryptoFuturesStrategy: ExecutionStrategy = {
  name: 'crypto-futures',
  position: new IsolatedMarginPosition(),
  fill: new MarkPriceFill(),
  fee: new NoFee(), // Fees are opt-in via fee_model config
  margin: new FundingRateMargin(),
};

// ── US Equities ───────────────────────────────────────────────────────────────────

/**
 * US equities strategy: bar-touch fill with Reg T margin.
 * 
 * Characteristics:
 * - Netting position model (FIFO for tax lots)
 * - Orders fill if price touches within bar OHLC
 * - No fee by default (opt in via fee_model, e.g. per-share)
 * - Reg T margin (50% initial, 25% maintenance)
 * - PDT rule for accounts < $25k
 * 
 * Used by:
 * - Alpaca
 * - DriveWealth
 * - IBKR US equities
 */
export const USEquitiesStrategy: ExecutionStrategy = {
  name: 'us-equities',
  position: new NettingPosition(),
  fill: new BarTouchFill(),
  fee: new NoFee(), // Fees are opt-in via fee_model config
  margin: new RegTMargin(),
};

// ── Strategy Registry ─────────────────────────────────────────────────────────────

/** Map of built-in strategy names to their implementations. */
export const BUILTIN_STRATEGIES: Record<string, ExecutionStrategy> = {
  'bar-match-netting': BarMatchNetting,
  'bar-match-hedging': BarMatchHedging,
  'bar-wake-hedging': BarWakeHedging,
  'crypto-spot': CryptoSpotStrategy,
  'crypto-futures': CryptoFuturesStrategy,
  'us-equities': USEquitiesStrategy,
};

/**
 * Get a built-in strategy by name.
 * Returns undefined if the strategy name is not recognized.
 */
export function getBuiltinStrategy(name: string): ExecutionStrategy | undefined {
  return BUILTIN_STRATEGIES[name];
}
