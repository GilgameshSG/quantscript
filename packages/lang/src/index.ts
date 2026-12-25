// ── QuantScript Language — Public API ────────────────────────────────────────
// @quantscript/lang

// ── Version ──────────────────────────────────────────────────────────────────
export { LANGUAGE_SPEC_VERSION, COMPILER_VERSION, VERSION_STRING } from './version.ts';

// ── Core Types ──────────────────────────────────────────────────────────────
// Re-exported from @quantscript/data for backward compatibility.
export type { Candle, Tick, Instrument, CandleSeries, SymbolInfo, AssetClass } from '@quantscript/data';

// ── Canonical Symbol Catalog ────────────────────────────────────────────────
// One catalog + resolver shared by the sim broker, the live gateways and hosts.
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
  CANONICAL_SESSION_DAYS,
  type CanonicalAssetClass,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
  type CanonicalSymbolSessionPair,
  type SymbolMechanics,
  type SymbolIdentity,
  type SymbolProvenance,
  type CanonicalSymbol,
  type SymbolDefinitionInput,
  type VenueSymbolRecord,
  type ResolvedSymbol,
} from '@quantscript/data';

// ── Adapter Interfaces & Registry ───────────────────────────────────────────
// Re-exported from @quantscript/data for backward compatibility.
export {
  AdapterRegistry,
  type DataCapability,
  type DataProvider,
  type TimeRange,
  type BaseFetchOptions,
  // REST adapter interfaces
  type CandleAdapter,
  type CandleFetchOptions,
  type TickAdapter,
  type TickFetchOptions,
  type OrderBookAdapter,
  type OrderBookFetchOptions,
  type OrderBookSnapshot,
  type OrderBookLevel,
  type QuoteAdapter,
  type QuoteFetchOptions,
  type Quote,
  type NewsAdapter,
  type NewsFetchOptions,
  type NewsItem,
  type FinancialAdapter,
  type FinancialFetchOptions,
  type FinancialStatement,
  type EconomicAdapter,
  type EconomicFetchOptions,
  type EconomicIndicator,
  type FileAdapter,
  type FileFetchOptions,
  type FileFormat,
  // Streaming types
  type StreamStatus,
  type StreamCallbacks,
  type Subscription,
  type CandleStreamAdapter,
  type CandleStreamOptions,
  type TickStreamAdapter,
  type TickStreamOptions,
  type QuoteStreamAdapter,
  type QuoteStreamOptions,
  type OrderBookStreamAdapter,
  type OrderBookStreamOptions,
  // Composite provider
  type CompositeProvider,
} from '@quantscript/data';

// Adapter logging wrapper
export { withApiLogging, type LogCallback } from '@quantscript/data';

// Quote stream registry — lives in @quantscript/live-brokers with the live adapters.

// ── Errors ──────────────────────────────────────────────────────────────────
export {
  QuantScriptParseError,
  QuantScriptRuntimeError,
  QuantScriptFailClosedError,
  QuantScriptUnknownFunctionError,
  QuantScriptUnknownSymbolError,
  QuantScriptTransientError,
  QuantScriptAbortError,
  BreakSignal,
  ContinueSignal,
  ReturnSignal,
  ExitSignal,
} from './errors.ts';

// ── Logger ──────────────────────────────────────────────────────────────────
export {
  LogLevel,
  Logger,
  parseLogLevel,
  logLevelLabel,
  logLevelName,
  createConsoleHandler,
  type LogLevelName,
  type LogTag,
  type LogEntry,
  type LogHandler,
} from './logger.ts';

// ── Environment & Value System ──────────────────────────────────────────────
export {
  Environment,
  qsNumber,
  qsBool,
  qsString,
  qsNull,
  toNumber,
  toBool,
  toString,
  isNull,
  resolveValue,
  type QSValue,
  type QSCallable,
  type ExecutionContext,
  type VarKind,
  type EnvSnapshot,
} from './environment.ts';

// ── Series ──────────────────────────────────────────────────────────────────
export {
  Series,
  createCallableSeries,
  type SeriesSnapshot,
  type CallableSeries,
} from './series.ts';

// ── AST ─────────────────────────────────────────────────────────────────────
export type * as AST from './ast.ts';

// ── Lexer & Parser ──────────────────────────────────────────────────────────
export { tokenize } from './lexer.ts';
export { parse } from './parser.ts';

// ── DataFrame ───────────────────────────────────────────────────────────────
export { DataFrame, FrameProxy, timeframeToSeconds } from './dataframe.ts';

// ── Candle Utilities ──────────────────────────────────────────────────────────
// Re-exported from @quantscript/data for backward compatibility.
export {
  parseTimeframeToSeconds,
  markLatestCandleIncomplete,
  fetchCandlesBackfill,
  DEFAULT_BACKFILL_MAX_BARS,
  type BackfillFetchOptions,
} from '@quantscript/data';

// ── Secondary Feeds (data.loadCandles) ───────────────────────────────────────
// matchSecondaryIndices/buildFillMask are the pure closed-bar visibility rule,
// exported so standalone hosts (e.g. generated .mjs backtests) align feeds with
// exactly the rule the interpreter uses rather than reimplementing it.
export {
  FeedAccessor,
  DEFAULT_FEED_ALIGN_OPTIONS,
  normalizeFeedOptions,
  derivePrimaryTfSeconds,
  matchSecondaryIndices,
  buildFillMask,
  type FeedAlignOptions,
} from './feed-accessor.ts';
export { SecondaryEvaluator, type AlignedSecurityResult } from './secondary-evaluator.ts';
export { SecondaryFeedManager, type SecondaryFeedManagerDeps, type LoadSecondaryFeedsOptions, type RefreshSecondaryFeedsOptions } from './secondary-feed-manager.ts';

// ── data.request() — dataset reads & host transport ──────────────────────────
export {
  DATA_REQUEST_DATASETS,
  DataRequestResponseError,
  type DataRequestDataset,
  type DataRequestSpec,
  type DataRequestSample,
  type DataRequestMeta,
  type DataRequestTransport,
} from './data-request.ts';
export {
  DataRequestManager,
  MAX_DATA_REQUESTS_PER_CYCLE,
  DATA_REQUEST_TIMEOUT_MS,
  type DataRequestManagerDeps,
} from './data-request-manager.ts';
export {
  createPlatformDataRequestTransport,
  type PlatformDataRequestOptions,
} from './data-request-platform.ts';

// ── Interpreter ─────────────────────────────────────────────────────────────
export {
  QuantScriptInterpreter,
  type QuantScriptInterpreterOptions,
} from './interpreter.ts';
export { BuiltinRegistry, type BuiltinRegistryDeps, type EventDrivenRegistration } from './builtin-registry.ts';
export { RuntimeContext } from './runtime-context.ts';
export { EventManager, type InterpreterEventDeps } from './event-manager.ts';
export { EngineLifecycle } from './engine-lifecycle.ts';

// ── Trading ─────────────────────────────────────────────────────────────────
// SimEngine, engine interfaces, metrics, trading types, and execution
// strategies are owned by the canonical @quantscript/sim-broker package and
// re-exported here unchanged for API compatibility.
export { SimEngine, computeMetrics, DEFAULT_STRATEGY_CONFIG } from '@quantscript/sim-broker';
export { sanitizeStrategyId, deriveDeploymentOwnershipKey } from './trading/strategy-identity.ts';
export type {
  ITradeEngine, IOrderSubmission, IBarProcessing, IStateQuery,
  IBrokerStateInjection, IRiskManagement,
} from '@quantscript/sim-broker';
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
  EquitySnapshot,
  PerformanceMetrics,
  TradingResult,
  TradeEventKind,
  TradeEvent,
} from '@quantscript/sim-broker';

// ── Execution Strategies ──────────────────────────────────────────────────────
export type {
  PositionStrategy,
  FillStrategy,
  FeeStrategy,
  MarginStrategy,
  ExecutionStrategy,
  FillResult,
  ExitResult,
  LiquidationEvent,
  BuiltinStrategyName,
} from '@quantscript/sim-broker';
export {
  // Position strategies
  NettingPosition,
  HedgingPosition,
  IsolatedMarginPosition,
  CrossMarginPosition,
  // Fill strategies
  BarTouchFill,
  BarCloseFill,
  MarkPriceFill,
  OrderBookFill,
  // Fee strategies
  NoFee,
  PerLotFee,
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
  BUILTIN_STRATEGIES,
  getBuiltinStrategy,
} from '@quantscript/sim-broker';

// ── Broker API ─────────────────────────────────────────────────────────────
export {
  type BrokerFactoryOptions,
  type BrokerAPI,
  type BrokerStatus,
  type BrokerCredentials,
  type BrokerConnectionInfo,
  type BrokerAccountInfo,
  type BrokerInstrumentInfo,
  type TradingHours,
  type BrokerOrderSide,
  type BrokerOrderType,
  type BrokerOrderStatus,
  type BrokerTimeInForce,
  type BrokerOrderRequest,
  type BrokerModifyRequest,
  type BrokerOrder,
  type BrokerPosition,
  type BrokerPositionSide,
  type BrokerTrade,
  type BrokerQuote,
  type BrokerOrderStatusResult,
} from './broker/index.ts';

// ── Canonical Trading Model ────────────────────────────────────────────────────
export type {
  QSOrderStatus,
  QSOrderRequest,
  QSOrderRequestValidation,
  QSOrder,
  QSFill,
  QSPosition,
  QSAccount,
  QSAccountView,
  QSSymbolInfo,
  QSSymbolInfoView,
  QSTradeResult,
  QSTradingHours,
  BrokerCapabilities,
  QSBrokerError,
  QSQuoteEntry,
  QSStateSnapshot,
  QSDealsHead,
} from './trading/canonical-types.ts';
export { validateQSOrderRequest } from './trading/canonical-types.ts';
export type {
  QSCancelOrderParams,
  QSModifyOrderParams,
  QSModifyPositionParams,
  QSClosePositionParams,
  QSOrderStatusResult,
} from '@quantscript/sim-broker';
export {
  qsOrderRequestToBrokerRequest,
  brokerOrderToQSOrder,
  brokerTradeToQSFill,
  brokerPositionToQSPosition,
  brokerAccountToQSAccount,
  brokerAccountToQSAccountView,
  brokerInstrumentToQSSymbolInfo,
  brokerInstrumentToQSSymbolInfoView,
  qsSymbolInfoViewToBrokerInstrument,
  qsSymbolInfoViewToQSSymbolInfo,
  qsSymbolInfoToQSSymbolInfoView,
  qsPositionToBrokerPosition,
  qsOrderToBrokerOrder,
  qsAccountViewToBrokerAccountInfo,
  qsFillToBrokerTrade,
  mapBrokerStatusToQS,
} from './trading/canonical-mappers.ts';

// ── Live Wire Abstraction ───────────────────────────────────────────────────────
export type { LiveWire, LiveWireDispatchResult, LiveWireAccountReadOptions, LiveWireStateSnapshotParams } from './broker/live-wire.ts';

// ── Live Trading (types only — implementations live in @quantscript/live-brokers) ─
export {
  type RiskGuardConfig,
  type DispatchResult,
  type DispatchedOrder,
  type LiveConfig,
  type ExternalPosition,
  DEFAULT_RISK_GUARD_CONFIG,
  DEFAULT_LIVE_CONFIG,
} from './live/types.ts';

// ── Live Broker Runtime Contract ──────────────────────────────────────────────
// Structural interfaces + the delegation contract implemented by
// @quantscript/live-brokers. The core interpreter stays backtest-only; live
// execution is attached at runtime via QuantScriptInterpreter.attachLiveRuntime().
export type {
  RiskGuardLike,
  VirtualAccountLike,
  LiveBrokerStateSyncLike,
  LiveBrokerBridgeLike,
  LiveEngineResult,
  TickOrchestrationDeps,
  LiveBrokerRuntime,
} from './live-runtime.ts';

// ── Strategy Config ─────────────────────────────────────────────────────────
export {
  extractScriptName,
  extractDataConfig,
  extractBrokerConfigFromDecl,
  extractRiskConfig,
  extractModeConfig,
  extractSimEngineConfigFromBrokerDecl,
  // Plain-record variants: a host holding a JavaScript object — a .mjs port
  // running the strategy's own declaration — reuses the interpreter's field rules.
  applyDeclAliases,
  dataConfigFromFields,
  brokerConfigFromFields,
  simEngineConfigFromFields,
  simEngineConfigFromObject,
  CANDLES_DECL_KEYS,
  BROKER_DECL_KEYS,
  BROKER_CONFIG_KEYS,
  mergeDataConfigs,
  extractDataLoadCalls,
  extractTicksConfig,
  extractInstrumentDeclarations,
  SYMBOL_DEF_KEYS,
  SYMBOL_SESSION_KEYS,
  SYMBOL_SESSION_DAY_KEYS,
  SYMBOL_SESSION_INTERVAL_KEYS,
  symbolDefKeyError,
  symbolSessionKeyError,
  symbolSessionDayKeyError,
  symbolSessionIntervalKeyError,
  type ScriptDataConfig,
  type PositionType,
  type BrokerConfigExtract,
  type DataLoadConfig,
  type TicksConfig,
  type InstrumentDeclarationEntry,
} from './strategy-config.ts';

// ── Symbol Definitions ──────────────────────────────────────────────────────
export {
  prepareSymbolDefinitions,
  prepareSymbolInstruments,
  assertRunSymbolsKnown,
  prepareAndAssertRunSymbols,
  validateSymbolDefinition,
  unknownSymbolMessage,
  type RunSymbolCheck,
} from './symbol-resolution.ts';

// ── Deployment Bindings ─────────────────────────────────────────────────────
// The versioned broker()/candles() overlay a deployment stores while its script
// source stays canonical.
export {
  parseDeploymentBinding,
  applyCandlesBinding,
  applyBrokerBinding,
  type DeploymentBindingV1,
  type DeploymentBrokerBinding,
  type DeploymentCandlesBinding,
  type ParseDeploymentBindingResult,
} from './deployment-binding.ts';

// ── Symbol Registry ─────────────────────────────────────────────────────────
export { getSymbolDefaults, registerSymbol, registerSymbols, getRegisteredSymbols, type SymbolDefaults } from '@quantscript/data';

// ── Builtins ────────────────────────────────────────────────────────────────
export {
  registerBuiltins,
  withLazySeries,
  createChartData,
  classifyPlotPanes,
  syncStrategyProperties,
  getStrategyConstants,
  InputRegistry,
  createInputBuiltins,
  EventDispatcher,
  getEventBuiltins,
  createSelectionState,
  type SelectionState,
  type TradeContext,
  type ChartData,
  type PlotData,
  type HLineData,
  type ShapeData,
  type BgColorData,
  type FillData,
  type LabelData,
  type InputDefinition,
} from './builtins/index.ts';

// ── FrameModel ───────────────────────────────────────────────────────────
export {
  FrameModel,
  createFrameModel,
  frameModelToExecutionResult,
  type FrameModelInput,
  type FrameModelOutputs,
  type FrameModelState,
  type FrameModelEvent,
  type FrameModelListener,
  type ExecutionState,
  type CandleChangeType,
  type CandleChangePayload,
  type FrameUpdatePayload,
  type FrameModelEventPayload,
} from './frame-model.ts';

// ── CSV Candles Adapter ─────────────────────────────────────────────────────
// Re-exported from @quantscript/data for backward compatibility.
export {
  fetchCandlesFromCsv,
  parseCsvText,
  parseCommentMetadata,
  inferMetadataFromFilename,
  CsvAdapterError,
  CsvCandlesAdapter,
  type CsvCandleMetadata,
  type CsvCandlesFetchOptions,
} from '@quantscript/data';

// ── Parquet Candles Adapter ─────────────────────────────────────────────────
// Re-exported from @quantscript/data for backward compatibility.
export {
  fetchCandlesFromParquet,
  streamCandlesFromParquet,
  ParquetAdapterError,
  ParquetCandlesAdapter,
  type ParquetCandleMetadata,
  type ParquetCandlesFetchOptions,
} from '@quantscript/data';

// ── SimCandle (Simulated OHLCV) Adapter ─────────────────────────────────────
export {
  generateCandles as simCandleGenerate,
  fetchCandles as simCandleFetchCandles,
  getAvailableIntervals as simCandleGetAvailableIntervals,
  getAvailableSymbols as simCandleGetAvailableSymbols,
  SimCandleError,
  SimCandleAdapter,
  type SimCandleInterval,
  type SimCandleOptions,
  type SimCandleResponse,
} from './simcandle/index.ts';

// ── Tick Engine Types ────────────────────────────────────────────────────────
// Tick engine implementation (TickEngine, FormingBarTracker) lives in
// @quantscript/live-brokers; the core package keeps only the shared types.
export type {
  TickEvent,
  FormingBarSnapshot,
  OnTickHandler,
  OnBarCompleteHandler,
  OnErrorHandler,
  TickSubscription,
  TickEngineOptions,
  TickEngineStatus,
  TickEngineStats,
  TickEngineEvent,
  BarCompletePayload,
  ErrorPayload,
} from './tick-engine/types.ts';

// ── Renderers ────────────────────────────────────────────────────────────────
export {
  RendererRegistry,
  createDefaultRegistry,
  JsonRenderer,
  AsciiRenderer,
  type Renderer,
  type ExecutionResult,
  type ScriptMetadata,
  type ConsoleOutput,
  type SerializableLogEntry,
  type SerializableInputDefinition,
} from './renderers/index.ts';

// ── Run Journal ────────────────────────────────────────────────────────────────
// Re-exported from @quantscript/journal for backward compatibility.
export {
  RunLogger,
  StdoutSink,
  JsonlSink,
  type JsonlSinkOptions,
  DEFAULT_JOURNAL_CONFIG,
  RUN_EVENT_LEVEL_RANK,
} from '@quantscript/journal';
export type {
  RunEvent,
  RunEventType,
  RunEventLevel,
  RunSink,
  JournalConfig,
  JournalOutput,
  AuditEvent,
  AuditSinkFn,
  AuditBarOHLCV,
} from '@quantscript/journal';

// ── State Snapshot (export/import for pause/resume) ────────────────────────────
export {
  serializeQSValue,
  deserializeQSValue,
  jsonSafeSerialize,
  computeHash,
  computeObjectHash,
  migrateStateSnapshot,
  CURRENT_SNAPSHOT_VERSION,
} from './state-snapshot.ts';
export type {
  StateSnapshot,
  InterpreterSnapshot,
  RuntimeSnapshot,
  TradingEngineSnapshot,
  RiskStateSnapshot,
  FrameModelSnapshot,
  SerializableQSValue,
} from './state-snapshot.ts';

// ── Worker Types (for CF-DO and other consumers) ──────────────────────────────
export type {
  Run1Result,
  WorkerDBInterface,
  ScriptRow,
  DeploymentRow,
  OrderRow,
  FillRow,
  PositionRow,
  EquitySnapshotRow,
  LogRow,
} from './worker-types.ts';

// ── Trading Performance Analytics ─────────────────────────────────────────────
// Re-exported from @quantscript/analytics for backward compatibility.
export {
  computePerformanceReport,
  reconstructEquityCurve,
  computeIntraBarMaxDrawdown,
  computeTradeMetrics,
  computeRiskMetrics,
  computeBarsPerYear,
  measureBarsPerYear,
  computeBenchmarkMetrics,
  computeDailyDealCounts,
  MIN_ANNUALISATION_DAYS,
  FULL_YEAR_ANNUALISATION_DAYS,
  ANNUALISATION_FOOTNOTE,
  coveredCalendarDays,
  classifyAnnualisation,
  classifyAnnualisationSeconds,
  formatAnnualised,
} from '@quantscript/analytics';
export type {
  PerformanceInput,
  PerformanceReport,
  EquityCurvePoint,
  TradeMetrics,
  RiskMetrics,
  BenchmarkMetrics,
  DailyDealCounts,
  EquityCurveBasis,
  AnnualisationStatus,
  AnnualisationWindow,
} from '@quantscript/analytics';
