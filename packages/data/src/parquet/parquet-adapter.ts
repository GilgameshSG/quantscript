// ── QuantScript — Parquet Candles Adapter ────────────────────────────────────
// Loads OHLCV candle data from Apache Parquet files into a standard CandleSeries.
//
// Mirrors the CSV adapter's architecture:
//   - Schema-based column detection (Parquet typed schema vs CSV text headers)
//   - Metadata from Parquet key_value_metadata footer (vs CSV `#` comments)
//   - Directory chunk discovery: {SYMBOL}_{TIMEFRAME}_{YYYY-MM}.parquet
//   - Eager fetch + streaming async generator
//
// Uses hyparquet (pure JS, zero deps) for Parquet reading.
// Works in Node.js, browsers, and Cloudflare Workers.
//
// Recognized Parquet schema column aliases (case-insensitive):
//   time  → time, timestamp, date, datetime, t
//   open  → open, o
//   high  → high, h
//   low   → low, l
//   close → close, c
//   volume → volume, vol, v
//
// Timestamp handling:
//   - Parquet TIMESTAMP logical types → normalized to unix seconds
//   - INT32/INT64 without logical type → interpreted as unix seconds or millis
//   - STRING columns → parsed via ISO 8601 / unix numeric parsing

import {
  parquetMetadataAsync,
  parquetRead,
  parquetReadObjects,
  parquetSchema,
} from 'hyparquet';
import type { AsyncBuffer, ColumnData } from 'hyparquet';

import type { Candle, CandleSeries, Instrument, AssetClass } from '../types.ts';
import { normalizeAssetClass } from '../asset-class.ts';
import { getCatalogSymbol } from '../symbol-catalog.ts';
import type {
  CandleAdapter,
  CandleFetchOptions,
  DataCapability,
  FileAdapter,
  FileFetchOptions,
} from '../adapters/types.ts';
import { LogLevel, type LogTag } from '../logger.ts';
import { isNodeRuntime, loadNodeFsPromises } from '../utils/node-runtime.ts';

// ── Error Class ─────────────────────────────────────────────────────────────

export class ParquetAdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParquetAdapterError';
  }
}

// ── Public Types ────────────────────────────────────────────────────────────

/** Explicit metadata overrides for Parquet candle import. */
export interface ParquetCandleMetadata {
  symbol?: string;
  displayName?: string;
  assetClass?: AssetClass;
  currency?: string;
  exchange?: string;
  timeframe?: string;
  source?: string;
}

/** Options for importing OHLCV candles from Parquet files. */
export interface ParquetCandlesFetchOptions {
  /**
   * File path to the Parquet file (Node.js / CLI).
   * Mutually exclusive with `arrayBuffer` — if both are provided,
   * `arrayBuffer` takes precedence.
   *
   * When the path resolves to a **directory**, the adapter discovers monthly
   * chunk files by the naming convention `{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.parquet`
   * and merges them into a single continuous series.
   */
  filePath?: string;

  /**
   * Raw Parquet file bytes (browser / playground).
   * Takes precedence over `filePath` when both are provided.
   */
  arrayBuffer?: ArrayBuffer;

  /**
   * Original filename, used only for metadata inference when `filePath` is
   * absent (browser File API). Same `{SYMBOL}_{TIMEFRAME}[_YYYY-MM].parquet`
   * convention; footer metadata and explicit `metadata` still win.
   */
  filename?: string;

  /**
   * Explicit instrument metadata. Highest priority in the resolution chain.
   * Any field not specified falls through to Parquet metadata → filename → defaults.
   */
  metadata?: ParquetCandleMetadata;

  /**
   * Custom column mapping: canonical field name → actual Parquet column name.
   * Overrides the built-in alias detection for any field.
   * Keys: 'time', 'open', 'high', 'low', 'close', 'volume'
   * Values: the exact column name in the Parquet schema (case-insensitive match).
   */
  columnMap?: Record<string, string>;

  /** Optional log callback for diagnostic messages. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;

  /** Symbol filter for directory-based multi-file discovery. */
  symbol?: string;

  /** Timeframe filter for directory-based multi-file discovery. */
  timeframe?: string;

  /** Range start (unix seconds, inclusive) — selects files and filters candles. */
  from?: number;

  /** Range end (unix seconds, inclusive) — selects files and filters candles. */
  to?: number;
}

// ── Internal Types ──────────────────────────────────────────────────────────

interface ResolvedColumns {
  time: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string; // empty string if not present
}

// ── Column Alias Map ────────────────────────────────────────────────────────

const COLUMN_ALIASES: Record<string, string[]> = {
  time:   ['time', 'timestamp', 'date', 'datetime', 't'],
  open:   ['open', 'o'],
  high:   ['high', 'h'],
  low:    ['low', 'l'],
  close:  ['close', 'c'],
  volume: ['volume', 'vol', 'v'],
};

const REQUIRED_FIELDS = ['time', 'open', 'high', 'low', 'close'];

// ── Timestamp Normalization ─────────────────────────────────────────────────

/** Custom hyparquet parsers that normalize timestamps to unix seconds. */
const TIMESTAMP_PARSERS = {
  timestampFromMilliseconds(millis: bigint): number {
    return Number(millis) / 1000;
  },
  timestampFromMicroseconds(micros: bigint): number {
    return Number(micros) / 1_000_000;
  },
  timestampFromNanoseconds(nanos: bigint): number {
    return Number(nanos) / 1_000_000_000;
  },
};

/**
 * Normalize a raw Parquet value into a unix timestamp (seconds).
 * Handles bigint (INT64 / TIMESTAMP), number (INT32 / DOUBLE), string, and Date.
 */
function normalizeTimestamp(value: unknown): number | null {
  if (value === null || value === undefined) return null;

  // bigint: INT64 column — auto-detect seconds vs millis vs micros
  if (typeof value === 'bigint') {
    const n = Number(value);
    if (value.toString().length >= 15) return Math.floor(n / 1_000_000); // micros
    if (value.toString().length >= 12) return Math.floor(n / 1000);      // millis
    return n;                                                             // seconds
  }

  // number: INT32 or DOUBLE — seconds if 10-digit, millis if 13-digit
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const s = value.toString();
    if (s.length >= 15) return Math.floor(value / 1_000_000);
    if (s.length >= 12) return Math.floor(value / 1000);
    return Math.floor(value);
  }

  // Date: hyparquet default TIMESTAMP decode (when custom parsers not applied)
  if (value instanceof Date) {
    return Math.floor(value.getTime() / 1000);
  }

  // string: ISO 8601 or numeric string
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (trimmed.length >= 12) return Math.floor(num / 1000);
      return num;
    }
    const date = new Date(trimmed);
    if (!isNaN(date.getTime())) return Math.floor(date.getTime() / 1000);
  }

  return null;
}

// ── AsyncBuffer Helpers ─────────────────────────────────────────────────────

/** Wrap a raw ArrayBuffer as a hyparquet AsyncBuffer. */
function asyncBufferFromArrayBuffer(buf: ArrayBuffer): AsyncBuffer {
  return {
    byteLength: buf.byteLength,
    slice(start: number, end?: number): ArrayBuffer {
      return buf.slice(start, end);
    },
  };
}

/**
 * Create an AsyncBuffer from a file path (Node.js) or an existing ArrayBuffer.
 * `arrayBuffer` takes precedence over `filePath`.
 */
async function createAsyncBuffer(
  filePath: string | undefined,
  arrayBuffer: ArrayBuffer | undefined,
): Promise<AsyncBuffer> {
  if (arrayBuffer !== undefined) {
    return asyncBufferFromArrayBuffer(arrayBuffer);
  }

  if (filePath !== undefined) {
    if (isNodeRuntime()) {
      const fs = await loadNodeFsPromises();
      const buf = await fs.readFile(filePath);
      return asyncBufferFromArrayBuffer(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      );
    }
    throw new ParquetAdapterError(
      'filePath is not supported in browser; use arrayBuffer instead',
    );
  }

  throw new ParquetAdapterError('Must provide filePath or arrayBuffer');
}

// ── Metadata Parsing ────────────────────────────────────────────────────────

/**
 * Extract instrument metadata from Parquet key_value_metadata (file footer).
 * Recognized keys: symbol, display_name, asset_class, currency, exchange,
 * timeframe, source.
 */
export function parseParquetKeyValueMetadata(
  kvMetadata: readonly { key: string; value?: string }[] | undefined,
): ParquetCandleMetadata {
  const result: ParquetCandleMetadata = {};
  if (!kvMetadata) return result;

  for (const kv of kvMetadata) {
    if (!kv.value) continue;
    const key = kv.key.toLowerCase();
    switch (key) {
      case 'symbol':
        result.symbol = kv.value;
        break;
      case 'display_name':
        result.displayName = kv.value;
        break;
      case 'asset_class': {
        // Accepts both the canonical lowercase labels and the legacy uppercase
        // ones; stores the normalised canonical value.
        const normalized = normalizeAssetClass(kv.value);
        if (normalized !== 'unknown' || kv.value.trim().toLowerCase() === 'unknown') {
          result.assetClass = normalized;
        }
        break;
      }
      case 'currency':
        result.currency = kv.value;
        break;
      case 'exchange':
        result.exchange = kv.value;
        break;
      case 'timeframe':
        result.timeframe = kv.value;
        break;
      case 'source':
        result.source = kv.value;
        break;
    }
  }

  return result;
}

// ── Filename Metadata Inference ─────────────────────────────────────────────

/**
 * Infer symbol and timeframe from a Parquet filename.
 * Pattern: `{SYMBOL}_{TIMEFRAME}.parquet` (e.g. `BTCUSD_1h.parquet`).
 */
export function inferMetadataFromParquetFilename(
  filePath: string,
): ParquetCandleMetadata {
  const result: ParquetCandleMetadata = {};
  const basename = filePath.replace(/^.*[\\/]/, '');
  // Monthly chunk files carry a _YYYY-MM suffix that is not part of the
  // symbol/timeframe identification (XAUUSD_1h_2025-04.parquet).
  const stripped = basename.replace(/_\d{4}-\d{2}(?=\.[Pp]arquet$)/, '');
  const match = stripped.match(
    /^([A-Za-z0-9/]+?)(?:_([0-9]+[mhdwMDW]))?\.[Pp]arquet$/,
  );
  if (match) {
    result.symbol = match[1];
    if (match[2]) {
      result.timeframe = match[2];
    }
  }
  return result;
}

// ── Metadata Resolution ─────────────────────────────────────────────────────

/** Resolve a single metadata field through the priority chain. */
export function resolveParquetMetadata(
  explicit: ParquetCandleMetadata | undefined,
  footerMeta: ParquetCandleMetadata,
  filename: ParquetCandleMetadata,
): {
  symbol: string;
  displayName: string;
  assetClass: AssetClass;
  currency: string;
  exchange?: string;
  timeframe: string;
  source: string;
} {
  const symbol = explicit?.symbol ?? footerMeta.symbol ?? filename.symbol ?? 'UNKNOWN';
  const displayName =
    explicit?.displayName ?? footerMeta.displayName ?? filename.displayName ?? symbol;
  const declaredAssetClass =
    explicit?.assetClass ?? footerMeta.assetClass ?? filename.assetClass;
  const assetClass: AssetClass =
    declaredAssetClass !== undefined
      ? normalizeAssetClass(declaredAssetClass)
      : (getCatalogSymbol(symbol)?.assetClass ?? 'unknown');
  const currency = explicit?.currency ?? footerMeta.currency ?? filename.currency ?? 'USD';
  const exchange = explicit?.exchange ?? footerMeta.exchange ?? filename.exchange;
  const timeframe =
    explicit?.timeframe ?? footerMeta.timeframe ?? filename.timeframe;
  if (!timeframe) {
    throw new ParquetAdapterError(
      'Cannot determine timeframe for Parquet candles: no explicit metadata, ' +
      'no "timeframe" key in the file footer, and the filename does not match ' +
      '{SYMBOL}_{TIMEFRAME}.parquet. Pass metadata: { timeframe: "..." } or ' +
      'load from a directory with a timeframe filter.',
    );
  }
  const source = explicit?.source ?? footerMeta.source ?? filename.source ?? 'parquet';

  return { symbol, displayName, assetClass, currency, exchange, timeframe, source };
}

// ── Column Detection ────────────────────────────────────────────────────────

/**
 * Detect column names from Parquet schema field names using aliases + optional
 * columnMap. All matching is case-insensitive.
 */
export function detectColumnsFromSchema(
  schemaFields: string[],
  columnMap?: Record<string, string>,
): ResolvedColumns {
  const lowerFields = schemaFields.map(f => f.toLowerCase());
  const originalFields = schemaFields;

  const resolved: Record<string, string> = {};

  for (const [canonical, aliases] of Object.entries(COLUMN_ALIASES)) {
    // Check columnMap first (user-specified override)
    if (columnMap?.[canonical]) {
      const mapped = columnMap[canonical].toLowerCase();
      const idx = lowerFields.indexOf(mapped);
      if (idx !== -1) {
        resolved[canonical] = originalFields[idx];
        continue;
      }
    }

    // Fall back to alias lookup
    for (const alias of aliases) {
      const idx = lowerFields.indexOf(alias);
      if (idx !== -1) {
        resolved[canonical] = originalFields[idx];
        break;
      }
    }
  }

  // Validate required fields
  const missing = REQUIRED_FIELDS.filter(f => !resolved[f]);
  if (missing.length > 0) {
    throw new ParquetAdapterError(
      `Parquet file missing required column(s): ${missing.join(', ')}. ` +
      `Found columns: [${schemaFields.join(', ')}]. ` +
      `Use columnMap to specify custom column names.`,
    );
  }

  return {
    time: resolved.time,
    open: resolved.open,
    high: resolved.high,
    low: resolved.low,
    close: resolved.close,
    volume: resolved.volume ?? '',
  };
}

// ── Core Parquet Reader (Eager) ─────────────────────────────────────────────

/**
 * Read a Parquet file and return an array of Candle objects.
 * Detects columns from schema, normalizes timestamps, and validates data.
 */
async function readParquetCandles(
  source: { filePath?: string; arrayBuffer?: ArrayBuffer },
  options: {
    columnMap?: Record<string, string>;
    log?: (message: string, level: LogLevel, tag?: LogTag) => void;
  },
): Promise<{
  candles: Candle[];
  kvMetadata: readonly { key: string; value?: string }[] | undefined;
}> {
  const file = await createAsyncBuffer(source.filePath, source.arrayBuffer);

  // 1. Read metadata to detect schema
  const metadata = await parquetMetadataAsync(file);
  const tree = parquetSchema(metadata);
  const fieldNames = tree.children.map(child => child.element.name);
  const cols = detectColumnsFromSchema(fieldNames, options.columnMap);

  // 2. Determine which columns to project
  const projectColumns = [cols.time, cols.open, cols.high, cols.low, cols.close];
  if (cols.volume) projectColumns.push(cols.volume);

  // 3. Read all rows as objects with custom timestamp parsers
  const rows = await parquetReadObjects({
    file,
    metadata,
    columns: projectColumns,
    parsers: TIMESTAMP_PARSERS as any,
  });

  // 4. Transpose objects → Candle[]
  const candles: Candle[] = [];
  let skipped = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const time = normalizeTimestamp(row[cols.time]);
    if (time === null) {
      skipped++;
      options.log?.(
        `Parquet row ${i}: skipped — cannot parse time value`,
        LogLevel.WARN,
      );
      continue;
    }

    const open = toNumber(row[cols.open]);
    const high = toNumber(row[cols.high]);
    const low = toNumber(row[cols.low]);
    const close = toNumber(row[cols.close]);

    if (open === null || high === null || low === null || close === null) {
      skipped++;
      options.log?.(
        `Parquet row ${i}: skipped — non-numeric OHLC value`,
        LogLevel.WARN,
      );
      continue;
    }

    let volume: number | null = null;
    if (cols.volume) {
      const v = toNumber(row[cols.volume]);
      if (v !== null) volume = v;
    }

    candles.push({ time, open, high, low, close, volume });
  }

  if (candles.length === 0) {
    throw new ParquetAdapterError(
      `Parquet file produced no valid candles (${rows.length} rows, ${skipped} skipped)`,
    );
  }

  // 5. Sort chronologically
  candles.sort((a, b) => a.time - b.time);

  options.log?.(
    `Parsed ${candles.length} candles from Parquet` +
    (source.filePath ? ` (${source.filePath})` : '') +
    (skipped > 0 ? `, skipped ${skipped} invalid rows` : ''),
    LogLevel.INFO,
  );

  return { candles, kvMetadata: metadata.key_value_metadata };
}

// ── Eager Fetch ─────────────────────────────────────────────────────────────

/**
 * Fetch OHLCV candles from a Parquet file or raw bytes.
 * Returns a CandleSeries suitable for loading into the interpreter.
 *
 * ```ts
 * // From file (Node.js/CLI):
 * const series = await fetchCandlesFromParquet({ filePath: './data/BTCUSD_1h.parquet' });
 *
 * // From raw bytes (browser/playground):
 * const series = await fetchCandlesFromParquet({ arrayBuffer: buf });
 *
 * // With explicit metadata:
 * const series = await fetchCandlesFromParquet({
 *   filePath: './data/data.parquet',
 *   metadata: { symbol: 'AAPL', timeframe: '1d', assetClass: 'equity' },
 * });
 * ```
 */
export async function fetchCandlesFromParquet(
  options: ParquetCandlesFetchOptions,
): Promise<CandleSeries> {
  // The requested symbol/timeframe must win over footer/filename inference in
  // every load path — a mislabeled timeframe silently corrupts cross-timeframe
  // feed alignment downstream.
  const metadata: ParquetCandleMetadata = { ...options.metadata };
  if (options.symbol && !metadata.symbol) metadata.symbol = options.symbol;
  if (options.timeframe && !metadata.timeframe) metadata.timeframe = options.timeframe;
  const opts = { ...options, metadata };

  // arrayBuffer takes precedence
  if (options.arrayBuffer !== undefined) {
    return fetchFromParquetSource(
      { arrayBuffer: options.arrayBuffer },
      opts,
    );
  }

  if (options.filePath !== undefined) {
    if (isNodeRuntime()) {
      const fs = await loadNodeFsPromises();
      const stat = await fs.stat(options.filePath);
      if (stat.isDirectory()) {
        return fetchCandlesFromParquetDirectory(options.filePath, opts, fs);
      }
      return fetchFromParquetSource({ filePath: options.filePath }, opts);
    }

    throw new ParquetAdapterError(
      'filePath is not supported in browser; use arrayBuffer instead',
    );
  }

  throw new ParquetAdapterError('Must provide filePath or arrayBuffer');
}

/**
 * Internal: fetch from a single Parquet source (file or buffer) and
 * build a CandleSeries with metadata resolution and windowing.
 */
async function fetchFromParquetSource(
  source: { filePath?: string; arrayBuffer?: ArrayBuffer },
  options: ParquetCandlesFetchOptions,
): Promise<CandleSeries> {
  const { candles, kvMetadata } = await readParquetCandles(source, {
    columnMap: options.columnMap,
    log: options.log,
  });

  // Resolve metadata
  const footerMeta = parseParquetKeyValueMetadata(kvMetadata);
  const filenameSource = source.filePath ?? options.filename;
  const filenameMeta = filenameSource
    ? inferMetadataFromParquetFilename(filenameSource)
    : {};
  const meta = resolveParquetMetadata(options.metadata, footerMeta, filenameMeta);

  // Apply from/to filters
  let filtered = candles;
  if (options.from !== undefined) {
    filtered = filtered.filter(c => c.time >= options.from!);
  }
  if (options.to !== undefined) {
    filtered = filtered.filter(c => c.time <= options.to!);
  }

  if (filtered.length === 0) {
    throw new ParquetAdapterError(
      `No candles remain after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }

  const instrument: Instrument = {
    symbol: meta.symbol,
    displayName: meta.displayName,
    assetClass: meta.assetClass,
    currency: meta.currency,
    exchange: meta.exchange,
  };

  return {
    instrument,
    timeframe: meta.timeframe,
    source: meta.source,
    candles: filtered,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

// ── Directory-Based Multi-File Loading ──────────────────────────────────────

/** Regex to extract the YYYY-MM suffix from a Parquet chunk filename. */
const CHUNK_SUFFIX_RE = /^(.+)_(\d{4}-\d{2})\.[Pp]arquet$/;

/** A discovered monthly chunk file. */
interface ChunkFile {
  filename: string;
  yearMonth: string;
  span: { start: number; end: number };
}

/**
 * Compute the unix-second time span [start, end] for a YYYY-MM month string.
 * End is the last second of the month (inclusive).
 */
function monthSpan(yearMonth: string): { start: number; end: number } {
  const [y, m] = yearMonth.split('-').map(Number);
  const start = Math.floor(Date.UTC(y, m - 1, 1) / 1000);
  const end = Math.floor(Date.UTC(y, m, 1) / 1000) - 1;
  return { start, end };
}

/**
 * Discover monthly chunk files in a directory matching the requested
 * symbol/timeframe, select the ones overlapping [from, to], and sort them
 * chronologically by filename.
 */
async function discoverParquetChunkFiles(
  dir: string,
  options: ParquetCandlesFetchOptions,
  fs: typeof import('node:fs/promises'),
): Promise<ChunkFile[]> {
  const entries = await fs.readdir(dir);
  const chunks: ChunkFile[] = [];

  for (const entry of entries) {
    const match = CHUNK_SUFFIX_RE.exec(entry);
    if (!match) continue;
    const prefix = match[1];
    const yearMonth = match[2];

    // Filter by symbol + timeframe (case-insensitive)
    if (options.symbol && options.timeframe) {
      const expected = `${options.symbol}_${options.timeframe}`.toLowerCase();
      if (prefix.toLowerCase() !== expected) continue;
    } else if (options.symbol) {
      if (!prefix.toLowerCase().startsWith(`${options.symbol}_`.toLowerCase())) continue;
    }

    chunks.push({ filename: entry, yearMonth, span: monthSpan(yearMonth) });
  }

  if (chunks.length === 0) {
    const filterDesc =
      [options.symbol, options.timeframe].filter(Boolean).join(' / ') || 'any';
    throw new ParquetAdapterError(
      `Parquet directory "${dir}" contains no chunk files matching ${filterDesc}. ` +
      `Expected naming convention: {SYMBOL}_{TIMEFRAME}_{YYYY-MM}.parquet`,
    );
  }

  // Select files overlapping [from, to]
  let selected = chunks;
  if (options.from !== undefined || options.to !== undefined) {
    const rangeFrom = options.from ?? -Infinity;
    const rangeTo = options.to ?? Infinity;
    selected = chunks.filter(c => c.span.end >= rangeFrom && c.span.start <= rangeTo);
  }

  if (selected.length === 0) {
    throw new ParquetAdapterError(
      `Parquet directory "${dir}": no chunk files overlap the requested range ` +
      `[${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}] for ` +
      `${options.symbol ?? '?'} / ${options.timeframe ?? '?'}`,
    );
  }

  // Sort alphabetically (YYYY-MM suffix sorts chronologically)
  selected.sort((a, b) => a.filename.localeCompare(b.filename));
  return selected;
}

/**
 * Load candles from a directory of monthly-chunked Parquet files.
 *
 * Naming convention: `{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.parquet`
 *
 * Behaves like a RESTful candle API: discovers the correct files for the
 * requested symbol/timeframe/range, loads only those, merges chronologically,
 * deduplicates boundary overlaps, and filters to [from, to].
 */
async function fetchCandlesFromParquetDirectory(
  dir: string,
  options: ParquetCandlesFetchOptions,
  fs: typeof import('node:fs/promises'),
): Promise<CandleSeries> {
  const log = options.log;
  const symbol = options.symbol;
  const timeframe = options.timeframe;

  const selected = await discoverParquetChunkFiles(dir, options, fs);

  // Load and merge. options.metadata already carries the requested
  // symbol/timeframe (merged in fetchCandlesFromParquet), so every chunk
  // resolves to the declared values regardless of per-file metadata.
  const byTime = new Map<number, Candle>();
  let template: CandleSeries | null = null;

  for (const chunk of selected) {
    const filePath = `${dir}/${chunk.filename}`;
    const series = await fetchFromParquetSource(
      { filePath },
      { columnMap: options.columnMap, metadata: options.metadata, log },
    );
    template ??= series;
    for (const c of series.candles) {
      byTime.set(c.time, c); // later files overwrite duplicates at boundaries
    }
  }

  // Filter to exact range
  let candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (options.from !== undefined) {
    candles = candles.filter(c => c.time >= options.from!);
  }
  if (options.to !== undefined) {
    candles = candles.filter(c => c.time <= options.to!);
  }

  if (candles.length === 0) {
    throw new ParquetAdapterError(
      `Parquet directory "${dir}": loaded ${selected.length} file(s) but no candles remain ` +
      `after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }

  log?.(
    `Parquet directory: loaded ${selected.length} file(s) for ` +
    `${symbol ?? template!.instrument.symbol} ` +
    `(${timeframe ?? template!.timeframe}) → ${candles.length} candles`,
    LogLevel.INFO,
  );

  return {
    instrument: template!.instrument,
    timeframe: template!.timeframe,
    source: template!.source,
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

// ── Streaming Fetch (generator-based) ───────────────────────────────────────

/**
 * Stream OHLCV candles from a Parquet file, raw bytes, or directory of monthly
 * chunks, yielding candles one at a time.
 *
 * Same option semantics as fetchCandlesFromParquet: directory chunk discovery
 * (`{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.parquet`), symbol/timeframe filters,
 * [from, to] range filtering, and boundary dedup between monthly chunks.
 *
 * Uses hyparquet's `onChunk` callback for row-group-level incremental
 * transposition — avoids materializing the full row array for large files.
 *
 * ```ts
 * for await (const candle of streamCandlesFromParquet({
 *   filePath: './data', symbol: 'XAUUSD', timeframe: '1m',
 *   from: startSec, to: endSec,
 * })) {
 *   // process one candle without materializing the full series
 * }
 * ```
 */
export async function* streamCandlesFromParquet(
  options: ParquetCandlesFetchOptions,
): AsyncGenerator<Candle, void, void> {
  // arrayBuffer takes precedence
  if (options.arrayBuffer !== undefined) {
    yield* streamParquetSource(
      { arrayBuffer: options.arrayBuffer },
      options,
    );
    return;
  }

  if (options.filePath !== undefined) {
    if (isNodeRuntime()) {
      const fs = await loadNodeFsPromises();
      const stat = await fs.stat(options.filePath);
      if (stat.isDirectory()) {
        yield* streamCandlesFromParquetDirectory(options.filePath, options, fs);
        return;
      }
      yield* streamParquetSource({ filePath: options.filePath }, options);
      return;
    }

    throw new ParquetAdapterError(
      'filePath is not supported in browser; use arrayBuffer instead',
    );
  }

  throw new ParquetAdapterError('Must provide filePath or arrayBuffer');
}

/**
 * Stream candles from a single Parquet source using onChunk for
 * row-group-level incremental transposition.
 */
async function* streamParquetSource(
  source: { filePath?: string; arrayBuffer?: ArrayBuffer },
  options: ParquetCandlesFetchOptions,
): AsyncGenerator<Candle, void, void> {
  const file = await createAsyncBuffer(source.filePath, source.arrayBuffer);

  // 1. Read metadata to detect schema
  const metadata = await parquetMetadataAsync(file);
  const tree = parquetSchema(metadata);
  const fieldNames = tree.children.map(child => child.element.name);
  const cols = detectColumnsFromSchema(fieldNames, options.columnMap);

  // 2. Determine projected columns
  const projectColumns = [cols.time, cols.open, cols.high, cols.low, cols.close];
  if (cols.volume) projectColumns.push(cols.volume);
  const expectedCols = new Set(projectColumns);

  // 3. Use onChunk for row-group-level streaming.
  // Collect column chunks per row range; when all columns for a range
  // arrive, transpose to candles and push to the yield queue.
  const candleQueue: Candle[] = [];
  let resolveWait: (() => void) | null = null;
  let readComplete = false;
  let readError: Error | null = null;

  // Per-range column buffer
  const rangeBuffers = new Map<
    string,
    Map<string, { data: ArrayLike<unknown>; rowStart: number; rowEnd: number }>
  >();

  function tryTransposeRange(key: string, buf: Map<string, { data: ArrayLike<unknown>; rowStart: number; rowEnd: number }>) {
    if (buf.size < expectedCols.size) return;

    const firstEntry = buf.values().next().value!;
    const numRows = firstEntry.rowEnd - firstEntry.rowStart;

    for (let i = 0; i < numRows; i++) {
      const time = normalizeTimestamp(buf.get(cols.time)!.data[i]);
      if (time === null) continue;

      const open = toNumber(buf.get(cols.open)!.data[i]);
      const high = toNumber(buf.get(cols.high)!.data[i]);
      const low = toNumber(buf.get(cols.low)!.data[i]);
      const close = toNumber(buf.get(cols.close)!.data[i]);
      if (open === null || high === null || low === null || close === null) continue;

      let volume: number | null = null;
      if (cols.volume && buf.has(cols.volume)) {
        const v = toNumber(buf.get(cols.volume)!.data[i]);
        if (v !== null) volume = v;
      }

      candleQueue.push({ time, open, high, low, close, volume });
    }

    rangeBuffers.delete(key);
    if (resolveWait) {
      resolveWait();
      resolveWait = null;
    }
  }

  // Start reading in background
  parquetRead({
    file,
    metadata,
    columns: projectColumns,
    parsers: TIMESTAMP_PARSERS as any,
    onChunk(chunk: ColumnData) {
      const key = `${chunk.rowStart}-${chunk.rowEnd}`;
      let buf = rangeBuffers.get(key);
      if (!buf) {
        buf = new Map();
        rangeBuffers.set(key, buf);
      }
      buf.set(chunk.columnName, {
        data: chunk.columnData as ArrayLike<unknown>,
        rowStart: chunk.rowStart,
        rowEnd: chunk.rowEnd,
      });
      tryTransposeRange(key, buf);
    },
  })
    .then(() => {
      readComplete = true;
      if (resolveWait) {
        resolveWait();
        resolveWait = null;
      }
    })
    .catch(err => {
      readError = err instanceof Error ? err : new Error(String(err));
      if (resolveWait) {
        resolveWait();
        resolveWait = null;
      }
    });

  // Yield candles as they become available, applying from/to filtering
  let yielded = 0;
  while (true) {
    if (readError) throw readError;

    while (candleQueue.length > 0) {
      const candle = candleQueue.shift()!;
      if (options.from !== undefined && candle.time < options.from) continue;
      if (options.to !== undefined && candle.time > options.to) continue;
      yielded++;
      yield candle;
    }

    if (readComplete) break;

    // Wait for more data
    await new Promise<void>(resolve => {
      resolveWait = resolve;
    });
  }

  // Drain any remaining
  while (candleQueue.length > 0) {
    const candle = candleQueue.shift()!;
    if (options.from !== undefined && candle.time < options.from) continue;
    if (options.to !== undefined && candle.time > options.to) continue;
    yield candle;
  }

  if (yielded === 0) {
    throw new ParquetAdapterError(
      `Parquet file produced no valid candles` +
      (source.filePath ? `: ${source.filePath}` : ''),
    );
  }

  options.log?.(
    `Streamed ${yielded} candles from Parquet` +
    (source.filePath ? ` (${source.filePath})` : ''),
    LogLevel.INFO,
  );
}

/**
 * Stream candles from a directory of monthly-chunked Parquet files.
 * Chunks are processed sequentially with boundary dedup and [from, to]
 * range filtering applied as candles are yielded.
 */
async function* streamCandlesFromParquetDirectory(
  dir: string,
  options: ParquetCandlesFetchOptions,
  fs: typeof import('node:fs/promises'),
): AsyncGenerator<Candle, void, void> {
  const selected = await discoverParquetChunkFiles(dir, options, fs);

  let yielded = 0;
  let lastTime: number | null = null;

  for (const chunk of selected) {
    const filePath = `${dir}/${chunk.filename}`;
    for await (const candle of streamParquetSource({ filePath }, options)) {
      if (options.from !== undefined && candle.time < options.from) continue;
      if (options.to !== undefined && candle.time > options.to) {
        return; // chunks are ordered, later files can only contain later candles
      }
      // Drop boundary overlaps (first occurrence wins). Chunks can overlap by
      // more than one bar, so skip anything at or before the last yielded time
      // — an equality-only check let overlapping bars replay backwards.
      if (lastTime !== null && candle.time <= lastTime) continue;
      lastTime = candle.time;
      yielded++;
      yield candle;
    }
  }

  if (yielded === 0) {
    throw new ParquetAdapterError(
      `Parquet directory "${dir}": loaded ${selected.length} file(s) but no candles remain ` +
      `after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }
}

// ── Adapter Class ───────────────────────────────────────────────────────────

/**
 * Parquet Candles adapter implementing both FileAdapter and CandleAdapter.
 * Provides a consistent interface for loading OHLCV data from Parquet files.
 *
 * Registered as `'parquet'` in the AdapterRegistry.
 */
export class ParquetCandlesAdapter implements FileAdapter, CandleAdapter {
  readonly id = 'parquet';
  readonly name = 'Parquet Import';
  readonly capabilities: ReadonlySet<DataCapability> = new Set(['file', 'candles']);

  private log?: (message: string, level: LogLevel, tag?: LogTag) => void;

  constructor(log?: (message: string, level: LogLevel, tag?: LogTag) => void) {
    this.log = log;
  }

  /** Parquet files have no predefined symbol list. */
  getAvailableSymbols(): Instrument[] {
    return [];
  }

  /** Parquet supports any timeframe from the data. */
  getAvailableTimeframes(): string[] {
    return [];
  }

  /**
   * Load candles from a Parquet file (or directory of chunked files)
   * via the FileAdapter interface.
   */
  async fetchCandlesFromFile(options: FileFetchOptions): Promise<CandleSeries> {
    return fetchCandlesFromParquet({
      filePath: options.filePath,
      columnMap: options.columnMap,
      symbol: options.symbol,
      timeframe: options.timeframe,
      from: options.from,
      to: options.to,
      log: options.log ?? this.log,
    });
  }

  /**
   * Load candles via the CandleAdapter interface.
   * Interprets `symbol` as a file path for Parquet loading.
   */
  async fetchCandles(options: CandleFetchOptions): Promise<CandleSeries> {
    return fetchCandlesFromParquet({
      filePath: options.symbol,
      metadata: {
        timeframe: options.timeframe,
      },
      log: options.log ?? this.log,
    });
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Convert a raw Parquet value to a number.
 * Handles number, bigint, and string inputs. Returns null for non-numeric.
 */
function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = parseFloat(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
