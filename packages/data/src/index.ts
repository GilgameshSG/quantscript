// ── QuantScript Data — Public API ────────────────────────────────────────────────
// @quantscript/data
//
// Standalone data adapters, utilities, and interfaces for OHLCV candle data.
// Fully decoupled from the QuantScript interpreter.

// ── Core Types ──────────────────────────────────────────────────────────────────
export type { Candle, Tick, Instrument, CandleSeries, SymbolInfo, AssetClass } from './types.ts';

// ── Asset Class Vocabulary ──────────────────────────────────────────────────────
export {
  CANONICAL_ASSET_CLASSES,
  LEGACY_ASSET_CLASS_MAP,
  normalizeAssetClass,
  type CanonicalAssetClass,
  type LegacyAssetClass,
} from './asset-class.ts';

// ── Symbol Registry (compatibility shim) ────────────────────────────────────────
export {
  getSymbolDefaults,
  registerSymbol,
  registerSymbols,
  getRegisteredSymbols,
  type SymbolDefaults,
} from './symbol-registry.ts';

// ── Symbol Catalog ──────────────────────────────────────────────────────────────
export {
  GENERIC_SYMBOL_MECHANICS,
  normalizeSymbolKey,
  getCatalogSymbol,
  listCatalogSymbols,
  listKnownSymbols,
  registerUserSymbol,
  registerHostSymbol,
  resetUserSymbols,
  resolveSymbol,
  resolveBaseSymbol,
  type SymbolMechanics,
  type SymbolIdentity,
  type SymbolProvenance,
  type CanonicalSymbol,
  type SymbolDefinitionInput,
  type VenueSymbolRecord,
  type ResolvedSymbol,
} from './symbol-catalog.ts';

// ── Trading Sessions ────────────────────────────────────────────────────────────
export {
  CANONICAL_SESSION_DAYS,
  NO_SESSIONS,
  MIN_REST_MS,
  REST_HORIZON_DAYS,
  REST_WAKE_BUFFER_MS,
  MAX_REST_WAKE_JITTER_MS,
  parseTradingHoursOffset,
  formatUtcOffsetHHMM,
  computeNextRestWindow,
  computeRestWakeTime,
  sessionStatusAt,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
  type CanonicalSymbolSessionPair,
  type RestWindow,
} from './sessions.ts';

// ── Logger ──────────────────────────────────────────────────────────────────────
export {
  LogLevel,
  Logger,
  parseLogLevel,
  logLevelLabel,
  logLevelName,
  createConsoleHandler,
} from './logger.ts';
export type { LogLevelName, LogEntry, LogHandler, LogTag } from './logger.ts';

// ── Adapter Interfaces & Registry ───────────────────────────────────────────────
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
} from './adapters/index.ts';

// Adapter logging wrapper
export { withApiLogging, type LogCallback, type WithApiLoggingOptions } from './adapters/logging.ts';

// ── Candle Utilities ────────────────────────────────────────────────────────────
export {
  parseTimeframeToSeconds,
  markLatestCandleIncomplete,
  confirmedCandleCount,
  alignIntrabar,
  alignIntrabarFromStream,
} from './utils/candle-utils.ts';
export { fetchCandlesChunked, type ChunkedFetchOptions } from './utils/candle-fetch-chunked.ts';
export {
  fetchCandlesBackfill,
  DEFAULT_BACKFILL_MAX_BARS,
  type BackfillFetchOptions,
} from './utils/candle-fetch-backfill.ts';

// ── CSV Candles Adapter ─────────────────────────────────────────────────────────
export {
  fetchCandlesFromCsv,
  streamCandlesFromCsv,
  parseCsvText,
  parseCommentMetadata,
  inferMetadataFromFilename,
  resolveMetadata,
  detectColumns,
  splitCsvRow,
  parseTimestamp,
  CsvAdapterError,
  CsvCandlesAdapter,
  type CsvCandleMetadata,
  type CsvCandlesFetchOptions,
} from './csv/index.ts';

// ── Parquet Candles Adapter ─────────────────────────────────────────────────────
export {
  fetchCandlesFromParquet,
  streamCandlesFromParquet,
  parseParquetKeyValueMetadata,
  inferMetadataFromParquetFilename,
  resolveParquetMetadata,
  detectColumnsFromSchema,
  ParquetAdapterError,
  ParquetCandlesAdapter,
  type ParquetCandleMetadata,
  type ParquetCandlesFetchOptions,
} from './parquet/index.ts';
