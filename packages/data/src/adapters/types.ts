// ── QuantScript — Data Adapter Interfaces ─────────────────────────────────────
// Layered architecture for multiple data types and delivery patterns.
//
// Hierarchy:
//   DataProvider (base: id, name, capabilities)
//     ├── REST Adapters (one-shot fetch)
//     │   ├── CandleAdapter      → fetchCandles()
//     │   ├── TickAdapter        → fetchTicks()
//     │   ├── OrderBookAdapter   → fetchOrderBook()
//     │   ├── QuoteAdapter       → fetchQuote()
//     │   ├── NewsAdapter        → fetchNews()
//     │   ├── FinancialAdapter   → fetchFinancials()
//     │   ├── EconomicAdapter    → fetchIndicators()
//     │   └── FileAdapter        → fetchFromFile()
//     │
//     └── Streaming Adapters (continuous)
//         ├── CandleStreamAdapter    → subscribe(candles)
//         ├── TickStreamAdapter      → subscribe(ticks)
//         ├── QuoteStreamAdapter     → subscribe(quotes)
//         └── OrderBookStreamAdapter → subscribe(orderbook)

import type { Candle, CandleSeries, Instrument, Tick } from '../types.ts';
import type { LogLevel, LogTag } from '../logger.ts';

// ── Data Capabilities ─────────────────────────────────────────────────────────

/** What kind of data a provider can supply. */
export type DataCapability =
  // REST / request-response
  | 'candles'
  | 'ticks'
  | 'orderbook'
  | 'quotes'
  | 'news'
  | 'financials'
  | 'economic'
  | 'file'
  // Streaming
  | 'stream:candles'
  | 'stream:ticks'
  | 'stream:quotes'
  | 'stream:orderbook';

// ── Base Provider Interface ───────────────────────────────────────────────────

/**
 * Base interface for all data providers.
 * Provides identity and capability discovery only.
 * Data access is through specialized adapter interfaces.
 */
export interface DataProvider {
  /** Unique machine-readable ID (e.g. "twelvedata", "demotrader.net"). */
  readonly id: string;

  /** Human-readable name (e.g. "Twelve Data", "DemoTrader.net"). */
  readonly name: string;

  /** Set of data types this provider supports. */
  readonly capabilities: ReadonlySet<DataCapability>;

  /** Returns the list of instruments available from this provider. */
  getAvailableSymbols(): Instrument[];
}

// ── Common Request Types ──────────────────────────────────────────────────────

/** Time range for historical data requests. */
export interface TimeRange {
  /** Start as Unix timestamp in seconds. */
  from: number;
  /** End as Unix timestamp in seconds. 0 = "up to now". */
  to: number;
}

/** Common options shared by all REST adapter fetch calls. */
export interface BaseFetchOptions {
  /** Instrument symbol. */
  symbol: string;
  /** Optional log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

// ── REST Adapter Interfaces ───────────────────────────────────────────────────

// ── Candle Adapter (REST) ─────────────────────────────────────────────────────

/** Options for fetching candles. Adapter-specific options extend this. */
export interface CandleFetchOptions extends BaseFetchOptions {
  /** Timeframe / resolution string (adapter-specific, e.g. "1h", "1day"). */
  timeframe: string;
  /** Time range for historical data. */
  range: TimeRange;
  /** Maximum number of bars to return. */
  limit?: number;
  /**
   * Optional target end price for adapters that support backward generation.
   * When set, the adapter should produce candles whose last bar connects
   * seamlessly to this price. Ignored by adapters that don't support it.
   */
  endPrice?: number;
  /**
   * When true, the request is for data up to the current moment ("live").
   * The adapter may mark the last bar as `incomplete` (still forming).
   * When false/absent, all returned bars should be fully completed.
   */
  live?: boolean;
}

/**
 * REST adapter for fetching OHLCV candle data.
 * Extends DataProvider with candle-specific methods.
 */
export interface CandleAdapter extends DataProvider {
  /** Returns timeframes supported by this adapter. */
  getAvailableTimeframes(): string[];

  /** Fetch historical OHLCV candles as a CandleSeries. */
  fetchCandles(options: CandleFetchOptions): Promise<CandleSeries>;
}

// ── Tick Adapter (REST) ───────────────────────────────────────────────────────

/** Options for fetching ticks. */
export interface TickFetchOptions extends BaseFetchOptions {
  /** Time range for historical data. */
  range: TimeRange;
  /** Maximum number of ticks to return. */
  limit?: number;
}

/** REST adapter for fetching tick data. */
export interface TickAdapter extends DataProvider {
  /** Fetch historical tick data. */
  fetchTicks(options: TickFetchOptions): Promise<Tick[]>;
}

// ── Order Book Adapter (REST) ─────────────────────────────────────────────────

/** A single price level in the order book. */
export interface OrderBookLevel {
  price: number;
  quantity: number;
}

/** Level 2 order book snapshot. */
export interface OrderBookSnapshot {
  symbol: string;
  timestamp: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

/** Options for fetching order book. */
export interface OrderBookFetchOptions extends BaseFetchOptions {
  /** Number of levels per side. */
  depth?: number;
}

/** REST adapter for fetching order book snapshots. */
export interface OrderBookAdapter extends DataProvider {
  /** Fetch order book snapshot. */
  fetchOrderBook(options: OrderBookFetchOptions): Promise<OrderBookSnapshot>;
}

// ── Quote Adapter (REST) ──────────────────────────────────────────────────────

/** Real-time quote snapshot. */
export interface Quote {
  symbol: string;
  timestamp: number;
  bid: number;
  ask: number;
  last: number;
  volume: number;
}

/** Options for fetching a quote. */
export interface QuoteFetchOptions extends BaseFetchOptions {}

/** REST adapter for fetching real-time quotes. */
export interface QuoteAdapter extends DataProvider {
  /** Fetch current quote. */
  fetchQuote(options: QuoteFetchOptions): Promise<Quote>;
}

// ── News / Sentiment Adapter (REST) ───────────────────────────────────────────

/** A news article or sentiment data point. */
export interface NewsItem {
  timestamp: number;
  title: string;
  source: string;
  url: string;
  /** Sentiment score if available: -1 (bearish) to +1 (bullish). */
  sentiment?: number;
  /** Related symbols. */
  symbols: string[];
}

/** Options for fetching news. */
export interface NewsFetchOptions {
  /** Symbols to fetch news for. */
  symbols?: string[];
  /** Time range for news. */
  range: TimeRange;
  /** Maximum number of items. */
  limit?: number;
  /** Optional log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

/** REST adapter for fetching news and sentiment data. */
export interface NewsAdapter extends DataProvider {
  /** Fetch news articles. */
  fetchNews(options: NewsFetchOptions): Promise<NewsItem[]>;
}

// ── Financial Data Adapter (REST) ─────────────────────────────────────────────

/** Financial statement data. */
export interface FinancialStatement {
  symbol: string;
  period: 'quarterly' | 'annual';
  endDate: string; // ISO date
  revenue?: number;
  netIncome?: number;
  eps?: number;
  /** Raw key-value pairs for provider-specific fields. */
  fields: Record<string, number | string>;
}

/** Options for fetching financial data. */
export interface FinancialFetchOptions {
  /** Instrument symbol. */
  symbol: string;
  /** Reporting period. */
  period?: 'quarterly' | 'annual';
  /** Maximum number of statements. */
  limit?: number;
  /** Optional log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

/** REST adapter for fetching fundamental/financial data. */
export interface FinancialAdapter extends DataProvider {
  /** Fetch financial statements. */
  fetchFinancials(options: FinancialFetchOptions): Promise<FinancialStatement[]>;
}

// ── Economic Indicators Adapter (REST) ────────────────────────────────────────

/** Economic indicator data point. */
export interface EconomicIndicator {
  /** Indicator name (e.g. "GDP", "CPI", "UNEMPLOYMENT"). */
  name: string;
  /** Date of the data point (ISO date). */
  date: string;
  /** Indicator value. */
  value: number;
  /** Previous revision. */
  previous?: number;
}

/** Options for fetching economic indicators. */
export interface EconomicFetchOptions {
  /** Indicator names to fetch. */
  indicators: string[];
  /** Optional time range. */
  range?: TimeRange;
  /** Optional log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
}

/** REST adapter for fetching economic indicators. */
export interface EconomicAdapter extends DataProvider {
  /** Fetch economic indicators. */
  fetchIndicators(options: EconomicFetchOptions): Promise<EconomicIndicator[]>;
}

// ── File Import Adapter ───────────────────────────────────────────────────────

/** Supported file formats for import. */
export type FileFormat = 'csv' | 'json' | 'parquet';

/** Options for importing data from file. */
export interface FileFetchOptions {
  /** Absolute or relative file path (or directory for multi-file CSV discovery). */
  filePath: string;
  /** File format (auto-detected from extension if omitted). */
  format?: FileFormat;
  /** Column mapping for CSV: columnName -> Candle field. */
  columnMap?: Record<string, string>;
  /** Optional log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
  /** Symbol filter for directory-based CSV discovery. */
  symbol?: string;
  /** Timeframe filter for directory-based CSV discovery. */
  timeframe?: string;
  /** Range start (unix seconds, inclusive) — selects files and filters candles. */
  from?: number;
  /** Range end (unix seconds, inclusive) — selects files and filters candles. */
  to?: number;
}

/** Adapter for importing data from CSV/JSON files. */
export interface FileAdapter extends DataProvider {
  /** Import OHLCV candles from file as a CandleSeries. */
  fetchCandlesFromFile(options: FileFetchOptions): Promise<CandleSeries>;
}

// ── Streaming Types ───────────────────────────────────────────────────────────

/** Connection status for streaming adapters. */
export type StreamStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Callbacks for streaming data. */
export interface StreamCallbacks<T> {
  onData: (data: T) => void;
  onError?: (error: Error) => void;
  onStatus?: (status: StreamStatus) => void;
}

/** Subscription handle returned by subscribe(). */
export interface Subscription {
  /** Symbols currently subscribed. */
  readonly symbols: ReadonlySet<string>;
  /** Unsubscribe specific symbols. */
  unsubscribe(symbols: string[]): void;
  /** Unsubscribe all and clean up. */
  dispose(): void;
}

// ── Streaming Adapter Interfaces ──────────────────────────────────────────────

// ── Candle Stream Adapter (WebSocket / SSE) ───────────────────────────────────

/** Options for subscribing to candle streams. */
export interface CandleStreamOptions {
  /** Timeframe for candle aggregation server-side. */
  timeframe: string;
  /** Callbacks for incoming data. */
  callbacks: StreamCallbacks<Candle>;
}

/** Streaming adapter for real-time candle data. */
export interface CandleStreamAdapter extends DataProvider {
  /** Current connection status. */
  readonly status: StreamStatus;

  /** Open the connection. Must be called before subscribe(). */
  connect(): Promise<void>;

  /** Subscribe to candle streams for given symbols. */
  subscribe(symbols: string[], options: CandleStreamOptions): Promise<Subscription>;

  /** Close the connection and clean up all subscriptions. */
  disconnect(): Promise<void>;
}

// ── Tick Stream Adapter ───────────────────────────────────────────────────────

/** Options for subscribing to tick streams. */
export interface TickStreamOptions {
  /** Callbacks for incoming data. */
  callbacks: StreamCallbacks<Tick>;
}

/** Streaming adapter for real-time tick data. */
export interface TickStreamAdapter extends DataProvider {
  readonly status: StreamStatus;
  connect(): Promise<void>;
  subscribe(symbols: string[], options: TickStreamOptions): Promise<Subscription>;
  disconnect(): Promise<void>;
}

// ── Quote Stream Adapter ──────────────────────────────────────────────────────

/** Options for subscribing to quote streams. */
export interface QuoteStreamOptions {
  /** Callbacks for incoming data. */
  callbacks: StreamCallbacks<Quote>;
}

/** Streaming adapter for real-time quote data. */
export interface QuoteStreamAdapter extends DataProvider {
  readonly status: StreamStatus;
  connect(): Promise<void>;
  subscribe(symbols: string[], options: QuoteStreamOptions): Promise<Subscription>;
  disconnect(): Promise<void>;
}

// ── Order Book Stream Adapter ─────────────────────────────────────────────────

/** Options for subscribing to order book streams. */
export interface OrderBookStreamOptions {
  /** Number of levels per side. */
  depth?: number;
  /** Callbacks for incoming data. */
  callbacks: StreamCallbacks<OrderBookSnapshot>;
}

/** Streaming adapter for real-time order book data. */
export interface OrderBookStreamAdapter extends DataProvider {
  readonly status: StreamStatus;
  connect(): Promise<void>;
  subscribe(symbols: string[], options: OrderBookStreamOptions): Promise<Subscription>;
  disconnect(): Promise<void>;
}

// ── Composite Provider ────────────────────────────────────────────────────────

/**
 * A DataProvider that composes multiple adapter implementations.
 * This is the recommended pattern for providers that support
 * multiple data types (e.g. TwelveData provides candles + ticks + quotes).
 */
export interface CompositeProvider extends DataProvider {
  /** Get the candle REST adapter, if supported. */
  getCandleAdapter(): CandleAdapter | undefined;
  /** Get the candle streaming adapter, if supported. */
  getCandleStreamAdapter(): CandleStreamAdapter | undefined;
  /** Get the tick REST adapter, if supported. */
  getTickAdapter(): TickAdapter | undefined;
  /** Get the tick streaming adapter, if supported. */
  getTickStreamAdapter(): TickStreamAdapter | undefined;
  /** Get the quote adapter, if supported. */
  getQuoteAdapter(): QuoteAdapter | undefined;
  /** Get the news adapter, if supported. */
  getNewsAdapter(): NewsAdapter | undefined;
  /** Get the financial adapter, if supported. */
  getFinancialAdapter(): FinancialAdapter | undefined;
  /** Get the economic adapter, if supported. */
  getEconomicAdapter(): EconomicAdapter | undefined;
  /** Get the file adapter, if supported. */
  getFileAdapter(): FileAdapter | undefined;
}
