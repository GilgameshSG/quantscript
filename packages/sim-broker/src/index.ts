// ── QuantScript SimBroker — Public API ───────────────────────────────────────────
// @quantscript/sim-broker
//
// Canonical simulated broker engine for backtesting and forwardtesting.
// @quantscript/lang re-exports this engine; no interpreter dependency.

// ── Core Engine ──────────────────────────────────────────────────────────────────
export { SimEngine } from './sim-engine.ts';
export { SimBroker } from './sim-broker.ts';
export { AbstractTradeEngine } from './abstract-trade-engine.ts';

// ── QS Canonical Trading Model ───────────────────────────────────────────────────
// The canonical types, validation, and size resolution shared by .qs and .mjs.
// @quantscript/lang re-exports these — one definition, no duplication.
export {
  validateQSOrderRequest,
} from './canonical/canonical-types.ts';
export {
  validateCanonicalOrder,
  finalizeCanonicalOrderPrep,
} from './canonical/prepare-order.ts';
export type { OrderPrepError } from './canonical/prepare-order.ts';
export type {
  QSOrderStatus,
  QSSizeSpec,
  QSOrderRequest,
  QSOrderParams,
  QSOrderRequestValidation,
  QSOrder,
  QSFill,
  QSPosition,
  QSAccount,
  QSAccountView,
  QSTradingHours,
  QSSymbolInfo,
  QSSymbolInfoView,
  QSTradeResult,
  BrokerCapabilities,
  QSBrokerError,
  QSQuoteEntry,
  QSStateSnapshot,
  QSDealsHead,
} from './canonical/canonical-types.ts';
export { resolveQSOrderSize } from './canonical/resolve-size.ts';
export type { SizeResolutionContext } from './canonical/resolve-size.ts';
export type {
  CanonicalBroker,
  QSOrderStatusResult,
  QSCancelOrderParams,
  QSModifyOrderParams,
  QSModifyPositionParams,
  QSClosePositionParams,
} from './canonical/canonical-broker.ts';

// ── Engine Interfaces (ITradeEngine composite + segregated parts) ────────────────
export type {
  ITradeEngine,
  IOrderSubmission,
  IBarProcessing,
  IStateQuery,
  IBrokerStateInjection,
  IRiskManagement,
} from './trade-engine.ts';

// ── State Snapshots ──────────────────────────────────────────────────────────────
export type { TradingEngineSnapshot, RiskStateSnapshot } from './state-snapshot.ts';

// ── Logging / Journal ────────────────────────────────────────────────────────────
export { LogLevel } from '@quantscript/data';
export type { LogTag } from '@quantscript/data';
export type { RunLogger } from '@quantscript/journal';

// ── Types ────────────────────────────────────────────────────────────────────────
export type {
  Direction,
  OrderType,
  OrderStatus,
  QtyType,
  RiskValueType,
  Order,
  ExitOrder,
  Trade,
  StrategyConfig,
  SwapMode,
  EquitySnapshot,
  AggregatedRiskMetrics,
  PerformanceMetrics,
  TradingResult,
  TradeEventKind,
  TradeEvent,
  OrderOutcomeKind,
  OrderOutcomeRecord,
  ActivityStats,
  // SimBroker clean API types
  SimPosition,
  SimOrder,
  SimAccountInfo,
  SimTradeResult,
  SimInstrumentInfo,
  SimFill,
} from './types.ts';
export { DEFAULT_STRATEGY_CONFIG, DEFAULT_SWAP_WEEKDAY_MULTIPLIERS, buildSwapWeekdayMultipliers } from './types.ts';

// ── SimBroker API Types ──────────────────────────────────────────────────────────
export type {
  SimOrderParams,
  SimLimitOrderParams,
  SimStopOrderParams,
  SimClosePositionParams,
  SimModifyPositionParams,
  SimCancelOrderParams,
  SimModifyOrderParams,
  SimSizeSpec,
  SimBrokerOptions,
  TradeNamespace,
  EntityFilter,
} from './sim-broker.ts';

// ── Data Types (re-export for SDK ergonomics) ────────────────────────────────────
export type { Candle, CandleSeries } from '@quantscript/data';

// ── Execution Strategies (interfaces, implementations, presets) ──────────────────
export {
  // Position strategies
  NettingPosition,
  HedgingPosition,
  IsolatedMarginPosition,
  CrossMarginPosition,
  // Fill strategies
  BarTouchFill,
  BarWakeFill,
  BarCloseFill,
  MarkPriceFill,
  OrderBookFill,
  // Fee strategies
  NoFee,
  PerLotFee,
  PercentFee,
  MakerTakerFee,
  PerShareFee,
  TieredFee,
  // Margin strategies
  NoMargin,
  SimpleMargin,
  RegTMargin,
  FundingRateMargin,
  PortfolioMargin,
  // Presets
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
} from './strategies/index.ts';
export type {
  PositionStrategy,
  FillStrategy,
  FillResult,
  ExitResult,
  FeeStrategy,
  MarginStrategy,
  LiquidationEvent,
  ExecutionStrategy,
  PresetCapabilities,
  BuiltinStrategyName,
  PerLotFeeOptions,
  PercentFeeOptions,
  MakerTakerFeeOptions,
  PerShareFeeOptions,
  TieredFeeOptions,
  SimpleMarginOptions,
  RegTMarginOptions,
  FundingRateMarginOptions,
} from './strategies/index.ts';

// ── Symbol Registry ──────────────────────────────────────────────────────────────
export {
  getSymbolDefaults,
  registerSymbol,
  registerSymbols,
  getRegisteredSymbols,
  type SymbolDefaults,
} from '@quantscript/data';

// ── Canonical Symbol Catalog ─────────────────────────────────────────────────────
export {
  CANONICAL_ASSET_CLASSES,
  normalizeAssetClass,
  normalizeSymbolKey,
  getCatalogSymbol,
  listCatalogSymbols,
  listKnownSymbols,
  registerUserSymbol,
  registerHostSymbol,
  resetUserSymbols,
  resolveSymbol,
  sessionStatusAt,
  NO_SESSIONS,
  type CanonicalAssetClass,
  type SymbolMechanics,
  type SymbolIdentity,
  type SymbolProvenance,
  type CanonicalSymbol,
  type SymbolDefinitionInput,
  type VenueSymbolRecord,
  type ResolvedSymbol,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
  type CanonicalSymbolSessionPair,
} from '@quantscript/data';

// ── Metrics ──────────────────────────────────────────────────────────────────────
export { computeMetrics } from './metrics.ts';

// ── Report Builder ───────────────────────────────────────────────────────────────
export { buildReport } from './report.ts';
export type { BacktestReport, OpenSection, OpenPositionRow, ReportContext } from './report.ts';

// ── Labs Report Model ────────────────────────────────────────────────────────────
export { buildLabsReport } from './labs-report.ts';
export type { LabsReportModel, LabsReportContext, LabsReportBroker, LabsResolvedAxes } from './labs-report.ts';

// ── Broker Config Schema ─────────────────────────────────────────────────────────
export {
  BROKER_CONFIG_FIELDS,
  BROKER_CONFIG_GROUPS,
  FORM_FIELD_KEYS,
  EXECUTION_STRATEGY_NAMES,
  POSITION_MODEL_NAMES,
  FILL_MODEL_NAMES,
  FEE_MODEL_NAMES,
  MARGIN_MODEL_NAMES,
  getBrokerConfigField,
  validateBrokerConfigValue,
  type BrokerConfigGroup,
  type BrokerConfigGroupId,
  type BrokerFieldDescriptor,
  type BrokerFieldKind,
  type BrokerFieldOption,
} from './broker-config-schema.ts';
