// ── Execution Strategies — Public API ─────────────────────────────────────────────
// Re-exports all strategy interfaces, implementations, and presets.

// Types / Interfaces
export type {
  PositionStrategy,
  FillStrategy,
  FeeStrategy,
  MarginStrategy,
  ExecutionStrategy,
  PresetCapabilities,
  FillResult,
  ExitResult,
  LiquidationEvent,
  BuiltinStrategyName,
} from './types.ts';

// Position strategies
export {
  NettingPosition,
  HedgingPosition,
  IsolatedMarginPosition,
  CrossMarginPosition,
} from './position-strategies.ts';

// Fill strategies
export {
  BarTouchFill,
  BarCloseFill,
  MarkPriceFill,
  OrderBookFill,
} from './fill-strategies.ts';
export { BarWakeFill } from './bar-wake-fill.ts';

// Fee strategies
export {
  NoFee,
  PerLotFee,
  PercentFee,
  MakerTakerFee,
  PerShareFee,
  TieredFee,
  type PerLotFeeOptions,
  type PercentFeeOptions,
  type MakerTakerFeeOptions,
  type PerShareFeeOptions,
  type TieredFeeOptions,
} from './fee-strategies.ts';

// Margin strategies
export {
  NoMargin,
  SimpleMargin,
  RegTMargin,
  FundingRateMargin,
  PortfolioMargin,
  type SimpleMarginOptions,
  type RegTMarginOptions,
  type FundingRateMarginOptions,
} from './margin-strategies.ts';

// Presets
export {
  BarMatchNetting,
  BarMatchHedging,
  CryptoSpotStrategy,
  CryptoFuturesStrategy,
  USEquitiesStrategy,
  CRYPTO_SPOT_CAPABILITIES,
  CRYPTO_FUTURES_CAPABILITIES,
  US_EQUITIES_CAPABILITIES,
  BUILTIN_STRATEGIES,
  getBuiltinStrategy,
} from './presets.ts';
