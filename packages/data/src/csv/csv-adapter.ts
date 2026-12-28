// ── QuantScript — CSV Candles Adapter ────────────────────────────────────────
// Loads OHLCV candle data from CSV files (or raw text) into a standard CandleSeries.
//
// CSV Format (pandas-inspired):
//   - Optional `#` comment lines at the top for metadata: `# key: value`
//   - A header row with column names (case-insensitive, aliases supported)
//   - Data rows with OHLCV values
//
// Recognized metadata keys: symbol, display_name, asset_class, currency, exchange, timeframe, source
// Recognized column aliases:
//   time  → time, timestamp, date, datetime, t
//   open  → open, o
//   high  → high, h
//   low   → low, l
//   close → close, c
//   volume → volume, vol, v
//
// Timestamp formats:
//   - Unix seconds (10-digit integer)
//   - Unix milliseconds (13-digit integer, auto-divided by 1000)
//   - ISO 8601: 2024-01-15T09:30:00Z, 2024-01-15T09:30:00, 2024-01-15 09:30:00
//   - Date only: 2024-01-15 (treated as midnight UTC)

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

export class CsvAdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvAdapterError';
  }
}

// ── Public Types ────────────────────────────────────────────────────────────

/** Explicit metadata overrides for CSV candle import. */
export interface CsvCandleMetadata {
  symbol?: string;
  displayName?: string;
  assetClass?: AssetClass;
  currency?: string;
  exchange?: string;
  timeframe?: string;
  source?: string;
}

/** Options for importing OHLCV candles from CSV. */
export interface CsvCandlesFetchOptions {
  /**
   * File path to the CSV file (Node.js / CLI).
   * Mutually exclusive with `textContent` — if both are provided,
   * `textContent` takes precedence.
   *
   * When the path resolves to a **directory**, the adapter discovers monthly
   * chunk files by the naming convention `{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.csv`
   * and merges them into a single continuous series (like a RESTful candle API).
   */
  filePath?: string;

  /**
   * Raw CSV text content (browser / playground File API / drag-drop).
   * Takes precedence over `filePath` when both are provided.
   */
  textContent?: string;

  /**
   * Original filename, used only for metadata inference when `filePath` is
   * absent (browser File API). Same `{SYMBOL}_{TIMEFRAME}[_YYYY-MM].csv`
   * convention; comment metadata and explicit `metadata` still win.
   */
  filename?: string;

  /**
   * Explicit instrument metadata. Highest priority in the resolution chain.
   * Any field not specified falls through to comment metadata → filename → defaults.
   */
  metadata?: CsvCandleMetadata;

  /**
   * Custom column mapping: canonical field name → actual CSV column name.
   * Overrides the built-in alias detection for any field.
   * Keys: 'time', 'open', 'high', 'low', 'close', 'volume'
   * Values: the exact header string in the CSV (case-insensitive match).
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

interface ColumnPositions {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number; // -1 if not present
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

// ── Timestamp Parsing ───────────────────────────────────────────────────────

/**
 * Parse a timestamp string/number into Unix seconds.
 * Returns null on failure.
 */
export function parseTimestamp(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  // Pure numeric: Unix seconds or milliseconds
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    // 12+ digits = milliseconds
    if (trimmed.length >= 12) {
      return Math.floor(num / 1000);
    }
    return num;
  }

  // ISO 8601 or date string
  const date = new Date(trimmed);
  if (!isNaN(date.getTime())) {
    return Math.floor(date.getTime() / 1000);
  }

  return null;
}

// ── Comment Metadata Parsing ────────────────────────────────────────────────

/**
 * Extract metadata key-value pairs from leading `#` comment lines.
 * Comment lines have the format: `# key: value`
 * Parsing stops at the first non-comment, non-blank line.
 */
export function parseCommentMetadata(text: string): CsvCandleMetadata {
  const result: CsvCandleMetadata = {};
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const stripped = line.trim();
    if (stripped === '') continue;
    if (!stripped.startsWith('#')) break;

    const content = stripped.slice(1).trim();
    const colonIdx = content.indexOf(':');
    if (colonIdx === -1) continue;

    const key = content.slice(0, colonIdx).trim().toLowerCase();
    const value = content.slice(colonIdx + 1).trim();
    if (!value) continue;

    switch (key) {
      case 'symbol':
        result.symbol = value;
        break;
      case 'display_name':
        result.displayName = value;
        break;
      case 'asset_class': {
        // Accepts both the canonical lowercase labels and the legacy uppercase
        // ones; stores the normalised canonical value.
        const normalized = normalizeAssetClass(value);
        if (normalized !== 'unknown' || value.trim().toLowerCase() === 'unknown') {
          result.assetClass = normalized;
        }
        break;
      }
      case 'currency':
        result.currency = value;
        break;
      case 'exchange':
        result.exchange = value;
        break;
      case 'timeframe':
        result.timeframe = value;
        break;
      case 'source':
        result.source = value;
        break;
    }
  }

  return result;
}

// ── Filename Metadata Inference ─────────────────────────────────────────────

/**
 * Infer symbol and timeframe from a filename.
 * Pattern: `{SYMBOL}_{TIMEFRAME}.csv` (e.g. `BTCUSD_1h.csv`, `AAPL.csv`).
 */
export function inferMetadataFromFilename(filePath: string): CsvCandleMetadata {
  const result: CsvCandleMetadata = {};

  // Extract basename
  const basename = filePath.replace(/^.*[\\/]/, '');
  // Dated chunk files carry a _YYYY-MM (or _YYYY-MM_DD) suffix that is not
  // part of the symbol/timeframe identification (XAUUSD_1h_2026-08.csv).
  const stripped = basename.replace(/_\d{4}-\d{2}(?:[_-]\d{2})?(?=\.[Cc][Ss][Vv]$)/, '');
  const match = stripped.match(/^([A-Za-z0-9/]+?)(?:_([0-9]+[mhdwMDW]))?\.[Cc][Ss][Vv]$/);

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
export function resolveMetadata(
  explicit: CsvCandleMetadata | undefined,
  comments: CsvCandleMetadata,
  filename: CsvCandleMetadata,
): {
  symbol: string;
  displayName: string;
  assetClass: AssetClass;
  currency: string;
  exchange?: string;
  timeframe: string;
  source: string;
} {
  const symbol = explicit?.symbol ?? comments.symbol ?? filename.symbol ?? 'UNKNOWN';
  const displayName = explicit?.displayName ?? comments.displayName ?? filename.displayName ?? symbol;
  const declaredAssetClass = explicit?.assetClass ?? comments.assetClass ?? filename.assetClass;
  const assetClass: AssetClass =
    declaredAssetClass !== undefined
      ? normalizeAssetClass(declaredAssetClass)
      : (getCatalogSymbol(symbol)?.assetClass ?? 'unknown');
  const currency = explicit?.currency ?? comments.currency ?? filename.currency ?? 'USD';
  const exchange = explicit?.exchange ?? comments.exchange ?? filename.exchange;
  const timeframe = explicit?.timeframe ?? comments.timeframe ?? filename.timeframe ?? '1d';
  const source = explicit?.source ?? comments.source ?? filename.source ?? 'csv';

  return { symbol, displayName, assetClass, currency, exchange, timeframe, source };
}

// ── Column Detection ────────────────────────────────────────────────────────

/**
 * Detect column positions from a header row using aliases + optional columnMap.
 * All matching is case-insensitive.
 */
export function detectColumns(
  headerRow: string,
  columnMap?: Record<string, string>,
): ColumnPositions {
  const headers = splitCsvRow(headerRow).map(h => h.trim().toLowerCase());

  const positions: Record<string, number> = {};

  for (const [canonical, aliases] of Object.entries(COLUMN_ALIASES)) {
    // Check columnMap first (user-specified override)
    if (columnMap && columnMap[canonical]) {
      const mapped = columnMap[canonical].toLowerCase();
      const idx = headers.indexOf(mapped);
      if (idx !== -1) {
        positions[canonical] = idx;
        continue;
      }
    }

    // Fall back to alias lookup
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx !== -1) {
        positions[canonical] = idx;
        break;
      }
    }
  }

  // Validate required fields
  const missing = REQUIRED_FIELDS.filter(f => positions[f] === undefined);
  if (missing.length > 0) {
    throw new CsvAdapterError(
      `CSV missing required column(s): ${missing.join(', ')}. ` +
      `Found columns: [${headers.join(', ')}]. Use columnMap to specify custom column names.`,
    );
  }

  return {
    time:   positions.time,
    open:   positions.open,
    high:   positions.high,
    low:    positions.low,
    close:  positions.close,
    volume: positions.volume ?? -1,
  };
}

// ── CSV Row Splitter ────────────────────────────────────────────────────────

/**
 * Split a CSV row respecting double-quoted fields.
 * Handles: commas within quotes, escaped quotes (`""`), and unquoted fields.
 * Does NOT handle newlines within quoted fields (not needed for OHLCV data).
 */
export function splitCsvRow(row: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < row.length; i++) {
    const ch = row[i];

    if (inQuotes) {
      if (ch === '"') {
        // Check for escaped quote ""
        if (i + 1 < row.length && row[i + 1] === '"') {
          current += '"';
          i++; // skip next quote
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        fields.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
  }

  fields.push(current);
  return fields;
}

// ── Core CSV Parser ─────────────────────────────────────────────────────────

/**
 * Parse raw CSV text into a CandleSeries.
 * This is the core parsing function — no file I/O.
 */
export function parseCsvText(
  text: string,
  options: Pick<CsvCandlesFetchOptions, 'columnMap' | 'metadata' | 'log' | 'filename'> & { filePath?: string },
): CandleSeries {
  // Strip BOM
  const clean = text.replace(/^\uFEFF/, '');

  if (!clean.trim()) {
    throw new CsvAdapterError(
      `CSV is empty${options.filePath ? `: ${options.filePath}` : ''}`,
    );
  }

  const lines = clean.split(/\r?\n/);

  // 1. Parse comment metadata from leading `#` lines
  const commentMeta = parseCommentMetadata(clean);

  // 2. Find the header row (first non-comment, non-blank line)
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].trim();
    if (stripped === '' || stripped.startsWith('#')) continue;
    headerIdx = i;
    break;
  }

  if (headerIdx === -1) {
    throw new CsvAdapterError('CSV has no header row (only comments or blank lines)');
  }

  // 3. Detect column positions
  const cols = detectColumns(lines[headerIdx], options.columnMap);

  // 4. Resolve metadata
  const filenameSource = options.filePath ?? options.filename;
  const filenameMeta = filenameSource ? inferMetadataFromFilename(filenameSource) : {};
  const meta = resolveMetadata(options.metadata, commentMeta, filenameMeta);

  // 5. Parse data rows
  const candles: Candle[] = [];
  const seenTimes = new Set<number>();
  let totalAttempted = 0;
  let skippedCount = 0;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '' || line.startsWith('#')) continue;

    totalAttempted++;
    const candle = parseCandleRow(splitCsvRow(line), cols, i, options.log);
    if (candle === null) {
      skippedCount++;
      continue;
    }
    if (seenTimes.has(candle.time)) {
      options.log?.(`Duplicate CSV timestamp ${candle.time}; keeping first row`, LogLevel.WARN);
      continue;
    }
    seenTimes.add(candle.time);
    candles.push(candle);
  }

  if (candles.length === 0) {
    throw new CsvAdapterError(
      `CSV produced no valid candle rows (${totalAttempted} rows attempted, all failed parsing)`,
    );
  }

  // 6. Sort chronologically (oldest first)
  candles.sort((a, b) => a.time - b.time);

  if (options.log) {
    options.log(
      `Parsed ${candles.length} candles from CSV${options.filePath ? ` (${options.filePath})` : ''}` +
      (skippedCount > 0 ? `, skipped ${skippedCount} invalid rows` : ''),
      LogLevel.INFO,
    );
  }

  // 7. Build CandleSeries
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
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

// ── Fetch Function (with file I/O) ─────────────────────────────────────────

/**
 * Fetch OHLCV candles from a CSV file or text content.
 * Returns a CandleSeries suitable for loading into the interpreter.
 *
 * ```ts
 * // From file (Node.js/CLI):
 * const series = await fetchCandlesFromCsv({ filePath: './data/BTCUSD_1h.csv' });
 *
 * // From text (browser/playground):
 * const series = await fetchCandlesFromCsv({ textContent: csvString });
 *
 * // With explicit metadata:
 * const series = await fetchCandlesFromCsv({
 *   textContent: csvString,
 *   metadata: { symbol: 'AAPL', timeframe: '1d', assetClass: 'equity' },
 * });
 * ```
 */
export async function fetchCandlesFromCsv(
  options: CsvCandlesFetchOptions,
): Promise<CandleSeries> {
  // The requested symbol/timeframe must win over comment/filename inference
  // in every load path — a mislabeled timeframe silently corrupts
  // cross-timeframe feed alignment downstream.
  const metadata: CsvCandleMetadata = { ...options.metadata };
  if (options.symbol && !metadata.symbol) metadata.symbol = options.symbol;
  if (options.timeframe && !metadata.timeframe) metadata.timeframe = options.timeframe;
  const opts = { ...options, metadata };

  // textContent takes precedence
  if (options.textContent !== undefined) {
    const series = parseCsvText(options.textContent, {
      columnMap: opts.columnMap,
      metadata: opts.metadata,
      log: opts.log,
      filename: opts.filename,
    });
    series.candles = filterCandleRange(series.candles, opts);
    return series;
  }

  if (options.filePath !== undefined) {
    // Node.js environment: read from disk through the builtin fs
    if (isNodeRuntime()) {
      try {
        const fs = await loadNodeFsPromises();
        const stat = await fs.stat(options.filePath);
        if (stat.isDirectory()) {
          return await fetchCandlesFromDirectory(options.filePath, opts, fs);
        }
        const text = await fs.readFile(options.filePath, 'utf-8');
        const series = parseCsvText(text, {
          columnMap: opts.columnMap,
          metadata: opts.metadata,
          log: opts.log,
          filePath: options.filePath,
        });
        series.candles = filterCandleRange(series.candles, opts);
        return series;
      } catch (err: unknown) {
        if (err instanceof CsvAdapterError) throw err;
        const message = err instanceof Error ? err.message : String(err);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new CsvAdapterError(`CSV file not found: ${options.filePath}`);
        }
        throw new CsvAdapterError(`Failed to read CSV file: ${options.filePath} — ${message}`);
      }
    }

    // Browser environment: filePath not supported
    throw new CsvAdapterError(
      'filePath is not supported in browser; use textContent instead',
    );
  }

  throw new CsvAdapterError('Must provide filePath or textContent');
}

/** Apply the inclusive [from, to] range filter to parsed candles. */
function filterCandleRange(
  candles: Candle[],
  options: Pick<CsvCandlesFetchOptions, 'from' | 'to'>,
): Candle[] {
  let filtered = candles;
  if (options.from !== undefined) {
    filtered = filtered.filter(c => c.time >= options.from!);
  }
  if (options.to !== undefined) {
    filtered = filtered.filter(c => c.time <= options.to!);
  }
  if (filtered.length === 0) {
    throw new CsvAdapterError(
      `No candles remain after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }
  return filtered;
}

// ── Directory-Based Multi-File Loading ──────────────────────────────────────

/** Regex to extract the YYYY-MM suffix from a chunk filename. */
const CHUNK_SUFFIX_RE = /^(.+)_(\d{4}-\d{2})\.csv$/;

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
  const end = Math.floor(Date.UTC(y, m, 1) / 1000) - 1; // last second of month
  return { start, end };
}

/**
 * Discover monthly chunk files in a directory matching the requested
 * symbol/timeframe, select the ones overlapping [from, to], and sort them
 * chronologically by filename. Shared by the eager and streaming loaders.
 */
async function discoverChunkFiles(
  dir: string,
  options: CsvCandlesFetchOptions,
  fs: typeof import('node:fs/promises'),
): Promise<ChunkFile[]> {
  const entries = await fs.readdir(dir);
  const chunks: ChunkFile[] = [];

  for (const entry of entries) {
    const match = CHUNK_SUFFIX_RE.exec(entry);
    if (!match) continue;
    const prefix = match[1]; // e.g. "BTCUSD_15m"
    const yearMonth = match[2]; // e.g. "2025-07"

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
    const filterDesc = [options.symbol, options.timeframe].filter(Boolean).join(' / ') || 'any';
    throw new CsvAdapterError(
      `CSV directory "${dir}" contains no chunk files matching ${filterDesc}. ` +
      `Expected naming convention: {SYMBOL}_{TIMEFRAME}_{YYYY-MM}.csv`,
    );
  }

  // ── Select files overlapping [from, to] ──
  let selected = chunks;
  if (options.from !== undefined || options.to !== undefined) {
    const rangeFrom = options.from ?? -Infinity;
    const rangeTo = options.to ?? Infinity;
    selected = chunks.filter(c => c.span.end >= rangeFrom && c.span.start <= rangeTo);
  }

  if (selected.length === 0) {
    throw new CsvAdapterError(
      `CSV directory "${dir}": no chunk files overlap the requested range ` +
      `[${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}] for ${options.symbol ?? '?'} / ${options.timeframe ?? '?'}`,
    );
  }

  // Sort alphabetically (YYYY-MM suffix sorts chronologically)
  selected.sort((a, b) => a.filename.localeCompare(b.filename));
  return selected;
}

/**
 * Load candles from a directory of monthly-chunked CSV files.
 *
 * Naming convention: `{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.csv`
 *
 * Behaves like a RESTful candle API: discovers the correct files for the
 * requested symbol/timeframe/range, loads only those, merges chronologically,
 * deduplicates boundary overlaps, and filters to [from, to].
 */
async function fetchCandlesFromDirectory(
  dir: string,
  options: CsvCandlesFetchOptions,
  fs: typeof import('node:fs/promises'),
): Promise<CandleSeries> {
  const log = options.log;
  const symbol = options.symbol;
  const timeframe = options.timeframe;

  // ── Discover, select, and sort matching chunk files ──
  const selected = await discoverChunkFiles(dir, options, fs);

  // ── Load and merge ──
  const byTime = new Map<number, Candle>();
  let template: CandleSeries | null = null;

  for (const chunk of selected) {
    const filePath = `${dir}/${chunk.filename}`;
    const text = await fs.readFile(filePath, 'utf-8');
    const series = parseCsvText(text, {
      columnMap: options.columnMap,
      metadata: options.metadata,
      log,
      filePath,
    });
    template ??= series;
    for (const c of series.candles) {
      byTime.set(c.time, c); // later files overwrite duplicates at boundaries
    }
  }

  // ── Filter to exact range ──
  let candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (options.from !== undefined) {
    candles = candles.filter(c => c.time >= options.from!);
  }
  if (options.to !== undefined) {
    candles = candles.filter(c => c.time <= options.to!);
  }

  if (candles.length === 0) {
    throw new CsvAdapterError(
      `CSV directory "${dir}": loaded ${selected.length} file(s) but no candles remain ` +
      `after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }

  log?.(
    `CSV directory: loaded ${selected.length} file(s) for ${symbol ?? template!.instrument.symbol} ` +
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
 * Stream OHLCV candles from a CSV file, text content, or directory of monthly
 * chunks, yielding candles one at a time as they are parsed.
 *
 * Same option semantics as fetchCandlesFromCsv: directory chunk discovery
 * (`{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.csv`), symbol/timeframe filters, [from, to]
 * range filtering, and boundary dedup between monthly chunks.
 *
 * Differences from the eager fetch:
 * - Candles are yielded in file order and are NOT globally sorted — each CSV
 *   file must contain rows in ascending time order (the standard convention).
 * - When `to` is provided, streaming stops early once a candle exceeds it
 *   (requires ascending rows within each file).
 * - Boundary duplicates between monthly chunks are dropped (first occurrence
 *   wins), matching the eager fetch's dedup behavior.
 * - Metadata resolution (comments, filename inference) is skipped — only
 *   candles are produced; pass `symbol`/`timeframe` explicitly for discovery.
 *
 * ```ts
 * for await (const candle of streamCandlesFromCsv({
 *   filePath: './data', symbol: 'XAUUSD', timeframe: '1m',
 *   from: startSec, to: endSec,
 * })) {
 *   // process one candle without materializing the full series
 * }
 * ```
 */
export async function* streamCandlesFromCsv(
  options: CsvCandlesFetchOptions,
): AsyncGenerator<Candle, void, void> {
  // textContent takes precedence
  if (options.textContent !== undefined) {
    yield* streamCsvTextInRange(options.textContent, options);
    return;
  }

  if (options.filePath !== undefined) {
    // Node.js environment: read from disk through the builtin fs
    if (isNodeRuntime()) {
      const fs = await loadNodeFsPromises();
      const stat = await fs.stat(options.filePath);
      if (stat.isDirectory()) {
        yield* streamCandlesFromDirectory(options.filePath, options, fs);
        return;
      }
      const text = await fs.readFile(options.filePath, 'utf-8');
      yield* streamCsvTextInRange(text, options);
      return;
    }

    // Browser environment: filePath not supported
    throw new CsvAdapterError(
      'filePath is not supported in browser; use textContent instead',
    );
  }

  throw new CsvAdapterError('Must provide filePath or textContent');
}

/** Stream a single CSV text body with inclusive [from, to] range filtering. */
async function* streamCsvTextInRange(
  text: string,
  options: CsvCandlesFetchOptions,
): AsyncGenerator<Candle, void, void> {
  let yielded = 0;
  for (const candle of streamCsvText(text, options)) {
    if (options.from !== undefined && candle.time < options.from) continue;
    if (options.to !== undefined && candle.time > options.to) continue;
    yielded++;
    yield candle;
  }
  if (yielded === 0) {
    throw new CsvAdapterError(
      `No candles remain after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }
}

/**
 * Stream candles from a single CSV text body (header/metadata handling shared
 * with parseCsvText). Yields candles in file order; throws when no valid
 * candle rows exist, mirroring the eager path.
 */
function* streamCsvText(
  text: string,
  options: CsvCandlesFetchOptions,
): Generator<Candle, void, void> {
  // Strip BOM
  const clean = text.replace(/^\uFEFF/, '');

  if (!clean.trim()) {
    throw new CsvAdapterError(
      `CSV is empty${options.filePath ? `: ${options.filePath}` : ''}`,
    );
  }

  const lines = clean.split(/\r?\n/);

  // 1. Parse comment metadata from leading `#` lines
  const commentMeta = parseCommentMetadata(clean);

  // 2. Find the header row (first non-comment, non-blank line)
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].trim();
    if (stripped === '' || stripped.startsWith('#')) continue;
    headerIdx = i;
    break;
  }

  if (headerIdx === -1) {
    throw new CsvAdapterError('CSV has no header row (only comments or blank lines)');
  }

  // 3. Detect column positions
  const cols = detectColumns(lines[headerIdx], options.columnMap);

  // 4. Parse data rows, yielding each valid candle
  let totalAttempted = 0;
  let yieldedCount = 0;
  let skippedCount = 0;
  const seenTimes = new Set<number>();

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '' || line.startsWith('#')) continue;

    totalAttempted++;
    const candle = parseCandleRow(splitCsvRow(line), cols, i, options.log);
    if (candle === null) {
      skippedCount++;
      continue;
    }
    if (seenTimes.has(candle.time)) {
      options.log?.(`Duplicate CSV timestamp ${candle.time}; keeping first row`, LogLevel.WARN);
      continue;
    }
    seenTimes.add(candle.time);
    yieldedCount++;
    yield candle;
  }

  if (yieldedCount === 0) {
    throw new CsvAdapterError(
      `CSV produced no valid candle rows (${totalAttempted} rows attempted, all failed parsing)`,
    );
  }

  options.log?.(
    `Parsed ${yieldedCount} candles from CSV${options.filePath ? ` (${options.filePath})` : ''}` +
    (skippedCount > 0 ? `, skipped ${skippedCount} invalid rows` : ''),
    LogLevel.INFO,
  );
}

/**
 * Stream candles from a directory of monthly-chunked CSV files.
 * Chunks are processed in chronological order with boundary dedup and
 * [from, to] range filtering applied as candles are yielded.
 */
async function* streamCandlesFromDirectory(
  dir: string,
  options: CsvCandlesFetchOptions,
  fs: typeof import('node:fs/promises'),
): AsyncGenerator<Candle, void, void> {
  const selected = await discoverChunkFiles(dir, options, fs);

  let yielded = 0;
  let lastTime: number | null = null;

  for (const chunk of selected) {
    const filePath = `${dir}/${chunk.filename}`;
    const text = await fs.readFile(filePath, 'utf-8');
    for (const candle of streamCsvText(text, { ...options, filePath })) {
      if (options.from !== undefined && candle.time < options.from) continue;
      if (options.to !== undefined && candle.time > options.to) {
        // Chunks are ordered by month and rows are ascending — later files can
        // only contain later candles, so the stream is exhausted.
        return;
      }
      // Drop boundary overlaps (first occurrence wins, like the eager Map).
      // Chunks can overlap by more than one bar, so skip anything at or before
      // the last yielded time — an equality-only check let the earlier bars of
      // an overlapping chunk replay backwards into the fill stream.
      if (lastTime !== null && candle.time <= lastTime) continue;
      lastTime = candle.time;
      yielded++;
      yield candle;
    }
  }

  if (yielded === 0) {
    throw new CsvAdapterError(
      `CSV directory "${dir}": loaded ${selected.length} file(s) but no candles remain ` +
      `after filtering to [${options.from ?? '-Inf'}, ${options.to ?? '+Inf'}]`,
    );
  }
}

// ── Adapter Class ───────────────────────────────────────────────────────────

/**
 * CSV Candles adapter implementing both FileAdapter and CandleAdapter.
 * Provides a consistent interface for loading OHLCV data from CSV files.
 *
 * Registered as `'csv'` in the AdapterRegistry.
 */
export class CsvCandlesAdapter implements FileAdapter, CandleAdapter {
  readonly id = 'csv';
  readonly name = 'CSV Import';
  readonly capabilities: ReadonlySet<DataCapability> = new Set(['file', 'candles']);

  private log?: (message: string, level: LogLevel, tag?: LogTag) => void;

  constructor(log?: (message: string, level: LogLevel, tag?: LogTag) => void) {
    this.log = log;
  }

  /** CSV has no predefined symbol list. */
  getAvailableSymbols(): Instrument[] {
    return [];
  }

  /** CSV supports any timeframe from the data. */
  getAvailableTimeframes(): string[] {
    return [];
  }

  /**
   * Load candles from a CSV file (or directory of chunked files) via the FileAdapter interface.
   */
  async fetchCandlesFromFile(options: FileFetchOptions): Promise<CandleSeries> {
    return fetchCandlesFromCsv({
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
   * Interprets `symbol` as a file path for CSV loading.
   * Useful for DataService registry integration.
   */
  async fetchCandles(options: CandleFetchOptions): Promise<CandleSeries> {
    return fetchCandlesFromCsv({
      filePath: options.symbol,
      metadata: {
        timeframe: options.timeframe,
      },
      log: options.log ?? this.log,
    });
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function parseField(
  fields: string[],
  colIdx: number,
  name: string,
  lineNum: number,
  log?: (message: string, level: LogLevel, tag?: LogTag) => void,
): number | null {
  const raw = fields[colIdx];
  if (raw === undefined || raw.trim() === '') {
    skipRow(lineNum, `missing ${name} value`, log);
    return null;
  }
  const val = parseFloat(raw.trim());
  if (isNaN(val)) {
    skipRow(lineNum, `non-numeric value in ${name} column: '${raw.trim()}'`, log);
    return null;
  }
  return val;
}

function skipRow(
  lineNum: number,
  reason: string,
  log?: (message: string, level: LogLevel, tag?: LogTag) => void,
): void {
  if (log) {
    log(`CSV row ${lineNum + 1}: skipped — ${reason}`, LogLevel.WARN);
  }
}

/**
 * Parse a single CSV data row into a candle.
 * Shared by the eager (parseCsvText) and streaming (streamCandlesFromCsv) paths.
 * Returns null when the row is invalid (missing/non-numeric fields, bad timestamp).
 */
function parseCandleRow(
  fields: string[],
  cols: ColumnPositions,
  lineNum: number,
  log?: (message: string, level: LogLevel, tag?: LogTag) => void,
): Candle | null {
  // Extract time
  const timeVal = fields[cols.time];
  if (timeVal === undefined || timeVal.trim() === '') {
    skipRow(lineNum, 'missing time value', log);
    return null;
  }

  const time = parseTimestamp(timeVal);
  if (time === null) {
    skipRow(lineNum, `cannot parse timestamp '${timeVal.trim()}'`, log);
    return null;
  }

  // Extract OHLC
  const open  = parseField(fields, cols.open, 'open', lineNum, log);
  const high  = parseField(fields, cols.high, 'high', lineNum, log);
  const low   = parseField(fields, cols.low, 'low', lineNum, log);
  const close = parseField(fields, cols.close, 'close', lineNum, log);

  if (open === null || high === null || low === null || close === null) {
    return null;
  }

  // Extract volume (optional)
  let volume: number | null = null;
  if (cols.volume >= 0) {
    const volStr = fields[cols.volume]?.trim();
    if (volStr !== undefined && volStr !== '') {
      const v = parseFloat(volStr);
      if (!isNaN(v)) {
        volume = v;
      }
      // Empty or NaN volume → null (not an error)
    }
  }

  return { time, open, high, low, close, volume };
}
