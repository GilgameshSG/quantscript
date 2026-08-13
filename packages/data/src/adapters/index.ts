// ── QuantScript — Adapter Module Barrel Export ────────────────────────────────

// Types and interfaces
export type {
  // Capabilities
  DataCapability,

  // Base provider
  DataProvider,

  // Common types
  TimeRange,
  BaseFetchOptions,

  // REST adapter interfaces
  CandleAdapter,
  CandleFetchOptions,
  TickAdapter,
  TickFetchOptions,
  OrderBookAdapter,
  OrderBookFetchOptions,
  OrderBookSnapshot,
  OrderBookLevel,
  QuoteAdapter,
  QuoteFetchOptions,
  Quote,
  NewsAdapter,
  NewsFetchOptions,
  NewsItem,
  FinancialAdapter,
  FinancialFetchOptions,
  FinancialStatement,
  EconomicAdapter,
  EconomicFetchOptions,
  EconomicIndicator,
  FileAdapter,
  FileFetchOptions,
  FileFormat,

  // Streaming types
  StreamStatus,
  StreamCallbacks,
  Subscription,

  // Streaming adapter interfaces
  CandleStreamAdapter,
  CandleStreamOptions,
  TickStreamAdapter,
  TickStreamOptions,
  QuoteStreamAdapter,
  QuoteStreamOptions,
  OrderBookStreamAdapter,
  OrderBookStreamOptions,

  // Composite provider
  CompositeProvider,
} from './types.ts';

// Registry
export { AdapterRegistry } from './registry.ts';

// Logging
export { withApiLogging, type LogCallback, type WithApiLoggingOptions } from './logging.ts';
