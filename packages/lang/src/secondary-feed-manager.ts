// ── Secondary Feed Manager ──────────────────────────────────────────────────────
//
// Unified logic for loading and refreshing secondary data feeds (data.loadCandles()).
// Eliminates duplication between CLI, DO workers, and playground.
//
// Responsibilities:
// - Deduplicate feeds by (provider, symbol, timeframe)
// - Load feeds from file (CSV/Parquet) or network adapters
// - Capture forming bars for trade.formingCandle() introspection (configurable)
// - Refresh feeds during polling with time-elapsed checks
// - Register feeds into the interpreter with alignment options

import type { CandleAdapter, FileAdapter } from '@quantscript/data';
import { parseTimeframeToSeconds, fetchCandlesBackfill } from '@quantscript/data';
import type { QuantScriptInterpreter } from './interpreter.ts';
import type { Candle, CandleSeries } from './types.ts';
import type { DataLoadCall } from './ast.ts';
import { LogLevel, type LogTag } from './logger.ts';
import { normalizeFeedOptions, type FeedAlignOptions } from './feed-accessor.ts';

/**
 * Resolve a file path relative to a base directory.
 * Simple replacement for path.resolve() that works in Cloudflare Workers.
 */
function resolveFilePath(base: string, file: string): string {
  // If file is already absolute (Unix or Windows), return as-is
  if (file.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(file)) return file;
  // Otherwise join with base
  return `${base}/${file}`;
}

/** Timeframe string to seconds mapping. */
export const TIMEFRAME_SECONDS: Record<string, number> = {
  '1m': 60, '5m': 300, '15m': 900, '30m': 1800,
  '1h': 3600, '4h': 14400, '1D': 86400,
};

/** Dependencies for SecondaryFeedManager. */
export interface SecondaryFeedManagerDeps {
  interpreter: QuantScriptInterpreter;
  log: (message: string, level: LogLevel, tag?: LogTag) => void;
  /** Resolve a network candle adapter by provider name. */
  resolveAdapter: (provider: string) => CandleAdapter | undefined;
  /** Resolve a file adapter by provider name (csv/parquet). Optional — CLI-only. */
  resolveFileAdapter?: (provider: string) => FileAdapter | undefined;
  /** Script directory for resolving relative file paths. Optional — CLI-only. */
  scriptDir?: string;
}

/** Options for loading secondary feeds. */
export interface LoadSecondaryFeedsOptions {
  dataLoadCalls: DataLoadCall[];
  /** Whether to capture forming bars via interpreter.setFormingBar() before stripping. */
  captureFormingBars?: boolean;
  /** Primary range for file feed windowing. Optional — CLI-only. */
  primaryRange?: { from: number; to: number };
}

/** Options for refreshing secondary feeds. */
export interface RefreshSecondaryFeedsOptions {
  dataLoadCalls: DataLoadCall[];
  /** Whether to capture forming bars via interpreter.setFormingBar() during refresh. */
  captureFormingBars?: boolean;
}

interface FeedRequest {
  varName: string;
  provider: string;
  symbol: string;
  timeframe: string;
  bars?: number;
  from?: number;
  to?: number;
  file?: string;
}

/**
 * Manages secondary feed loading and refreshing across all runtimes (CLI, DO workers, playground).
 * Unifies the deduplication, forming bar handling, and feed registration logic.
 */
export class SecondaryFeedManager {
  constructor(private deps: SecondaryFeedManagerDeps) {}

  /**
   * Load all secondary feeds declared via data.loadCandles().
   * Deduplicates by (provider, symbol, timeframe) — fetches once, registers under all varNames.
   * File feeds (CSV/Parquet) deduplicate by resolved file path.
   */
  async loadSecondaryFeeds(opts: LoadSecondaryFeedsOptions): Promise<void> {
    const { dataLoadCalls, captureFormingBars = false, primaryRange } = opts;
    if (dataLoadCalls.length === 0) return;

    const { interpreter, log, resolveAdapter, resolveFileAdapter, scriptDir } = this.deps;

    // Build request list and dedup map
    const requests: FeedRequest[] = [];
    const seen = new Map<string, string[]>(); // dedup key → list of varNames
    const optionsByVarName = new Map<string, FeedAlignOptions>();

    for (const dlc of dataLoadCalls) {
      optionsByVarName.set(dlc.varName, normalizeFeedOptions(dlc));
    }

    for (const dlc of dataLoadCalls) {
      const isFileProvider = dlc.provider === 'csv' || dlc.provider === 'parquet';
      const filePath = isFileProvider && dlc.file && scriptDir ? resolveFilePath(scriptDir, dlc.file) : undefined;
      // File key includes symbol/timeframe: the same directory can serve several
      // instruments, and declarations with different filters must not share a fetch.
      const key = filePath ? `${dlc.provider}:${filePath}:${dlc.symbol}:${dlc.timeframe}` : `${dlc.provider}:${dlc.symbol}:${dlc.timeframe}`;
      requests.push({ varName: dlc.varName, provider: dlc.provider, symbol: dlc.symbol, timeframe: dlc.timeframe, bars: dlc.bars, from: dlc.from, to: dlc.to, file: filePath });
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key)!.push(dlc.varName);
    }

    // Fetch each unique feed and register under all varNames that reference it
    const fetchedSeries = new Map<string, CandleSeries>(); // dedup key → CandleSeries

    for (const req of requests) {
      const key = req.file ? `${req.provider}:${req.file}:${req.symbol}:${req.timeframe}` : `${req.provider}:${req.symbol}:${req.timeframe}`;
      if (fetchedSeries.has(key)) {
        // Already fetched — just register under this varName
        const series = fetchedSeries.get(key)!;
        interpreter.registerFeed(req.varName, series, optionsByVarName.get(req.varName));
        continue;
      }

      // ── File feed (CSV or Parquet): load from file, no network ──
      if (req.file && resolveFileAdapter) {
        const fileAdapter = resolveFileAdapter(req.provider);
        if (!fileAdapter) {
          log(`Secondary feed '${req.varName}': ${req.provider} adapter not available — skipping`, LogLevel.WARN, 'status');
          continue;
        }
        try {
          const formatLabel = req.provider === 'parquet' ? 'Parquet' : 'CSV';
          log(`Loading secondary feed '${req.varName}' from ${formatLabel}: ${req.file}...`, LogLevel.INFO, 'status');
          // Declared symbol/timeframe narrow directory discovery to matching
          // {SYMBOL}_{TIMEFRAME}_{YYYY-MM} chunks; the primary window (when
          // the declaration doesn't pin its own range) limits which monthly
          // files are read. Single-file loads ignore symbol/timeframe and the
          // range is re-applied by the windowing filter below.
          const series = await fileAdapter.fetchCandlesFromFile({
            filePath: req.file,
            symbol: req.symbol || undefined,
            timeframe: req.timeframe || undefined,
            from: req.from ?? primaryRange?.from,
            to: req.to ?? primaryRange?.to,
            log,
          });
          // Windowing: from/to filter, then trim to last `bars` (no default — a
          // file feed without bars keeps the whole file)
          if (req.from !== undefined) series.candles = series.candles.filter((c: Candle) => c.time >= req.from!);
          if (req.to !== undefined) series.candles = series.candles.filter((c: Candle) => c.time <= req.to!);
          if (req.bars !== undefined && series.candles.length > req.bars) {
            series.candles = series.candles.slice(series.candles.length - req.bars);
          }
          fetchedSeries.set(key, series);
          interpreter.registerFeed(req.varName, series, optionsByVarName.get(req.varName));
          log(`Loaded secondary feed '${req.varName}': ${series.candles.length} bars (${series.instrument.symbol}, ${series.timeframe}) from ${formatLabel}`, LogLevel.INFO, 'status');
        } catch (err) {
          log(`Failed to load secondary feed '${req.varName}': ${err instanceof Error ? err.message : err}`, LogLevel.ERROR, 'status');
        }
        continue;
      }

      // ── Network feed ──
      const adapter = resolveAdapter(req.provider);
      if (!adapter) {
        log(`Secondary feed '${req.varName}': provider "${req.provider}" not available — skipping`, LogLevel.WARN, 'status');
        continue;
      }

      const bars = req.bars ?? 200;
      // Loud failure on unknown timeframe — a wrong bar duration would fetch
      // a silently wrong date range (TIMEFRAME_SECONDS ?? 3600 used to mask this).
      const secs = parseTimeframeToSeconds(req.timeframe);
      const to = req.to ?? Math.floor(Date.now() / 1000);
      // Bar count given WITHOUT a cut-off start date → the count is a hard
      // contract: page the provider backward until it yields exactly N bars
      // (capped at 10,000), instead of guessing a wall-clock window.
      const backfill = req.from === undefined;
      const from = req.from ?? (to - (bars * secs));

      try {
        log(`Fetching secondary feed '${req.varName}': ${req.symbol} (${req.timeframe}) from ${adapter.name}...`, LogLevel.INFO, 'status');
        const series = backfill
          ? await fetchCandlesBackfill(adapter, {
              symbol: req.symbol,
              timeframe: req.timeframe,
              bars,
              to,
              log,
            })
          : await adapter.fetchCandles({
              symbol: req.symbol,
              timeframe: req.timeframe,
              range: { from, to },
              limit: bars,
              log,
            });

        // Capture forming bar for trade.formingCandle() introspection BEFORE stripping
        if (captureFormingBars) {
          const formingBars = series.candles.filter(c => c.incomplete === true);
          for (const fb of formingBars) {
            interpreter.setFormingBar(req.symbol, fb);
          }
        }

        // Strip forming bar — most runtimes operate exclusively on confirmed bars
        series.candles = series.candles.filter(c => c.incomplete !== true);

        if (!backfill && series.candles.length > bars) {
          series.candles = series.candles.slice(series.candles.length - bars);
        }
        fetchedSeries.set(key, series);
        interpreter.registerFeed(req.varName, series, optionsByVarName.get(req.varName));
        log(`Loaded secondary feed '${req.varName}': ${series.candles.length} bars`, LogLevel.INFO, 'status');
      } catch (err) {
        log(`Failed to load secondary feed '${req.varName}': ${err instanceof Error ? err.message : err}`, LogLevel.ERROR, 'status');
      }
    }

    // Register any remaining varNames that share a dedup key with an already-fetched feed
    for (const [key, varNames] of seen) {
      const series = fetchedSeries.get(key);
      if (!series) continue;
      for (const varName of varNames) {
        // Check if already registered (the request loop may have registered some)
        interpreter.registerFeed(varName, series, optionsByVarName.get(varName));
      }
    }
  }

  /**
   * Refresh secondary feeds during live/forwardtest polling.
   * Checks each unique secondary feed (by provider:symbol:timeframe) and fetches
   * new candles if enough wall-clock time has passed for new bars to form.
   * Appends new candles to the interpreter's existing feed.
   *
   * Note: callers must invoke interpreter.reevaluateSecondaryCallbacks() after
   * this returns — even when no feed was refreshed — because the primary
   * timeline has grown and the forward-filled result series must be extended
   * to cover the newly appended bars.
   */
  async refreshSecondaryFeeds(opts: RefreshSecondaryFeedsOptions): Promise<void> {
    const { dataLoadCalls, captureFormingBars = false } = opts;
    if (dataLoadCalls.length === 0) return;

    const { interpreter, log, resolveAdapter } = this.deps;
    const seen = new Set<string>();

    for (const dlc of dataLoadCalls) {
      const key = `${dlc.provider}:${dlc.symbol}:${dlc.timeframe}`;
      if (seen.has(key)) continue;
      seen.add(key);

      // Get existing feed series to check last candle time
      const feedSeries = interpreter.getSecondaryFeedSeries(key);
      if (!feedSeries || feedSeries.candles.length === 0) continue;

      const lastCandleTime = feedSeries.candles[feedSeries.candles.length - 1].time;
      // File feeds (CSV) may declare no timeframe — the loaded series carries
      // the resolved one. Loud failure if neither is usable.
      const secs = parseTimeframeToSeconds(dlc.timeframe || feedSeries.timeframe);
      const now = Math.floor(Date.now() / 1000);

      // Only refresh if enough time has passed for at least one new bar
      if ((now - lastCandleTime) < secs) continue;

      const adapter = resolveAdapter(dlc.provider);
      if (!adapter) continue;

      const from = lastCandleTime;
      const to = now;

      try {
        log(`Refreshing secondary feed '${key}': ${dlc.symbol} (${dlc.timeframe}) from ${adapter.name}...`, LogLevel.INFO, 'status');
        const series = await adapter.fetchCandles({
          symbol: dlc.symbol,
          timeframe: dlc.timeframe,
          range: { from, to },
          limit: 50,
          log,
        });

        // Capture forming bar for trade.formingCandle() introspection
        if (captureFormingBars) {
          const formingCandle = series.candles.find(c => c.incomplete === true);
          if (formingCandle) {
            interpreter.setFormingBar(dlc.symbol, formingCandle);
          }
        }

        // Filter to candles at or after lastCandleTime, then strip forming bar.
        // Most runtimes operate exclusively on confirmed bars.
        const newCandles = series.candles
          .filter(c => c.time >= lastCandleTime)
          .filter(c => c.incomplete !== true);
        if (newCandles.length > 0) {
          interpreter.appendSecondaryCandles(key, newCandles);
        } else {
          log(`Secondary feed '${key}': no new candles since ${new Date(lastCandleTime * 1000).toISOString()}`, LogLevel.DEBUG, 'status');
        }
      } catch (err) {
        log(`Failed to refresh secondary feed '${key}': ${err instanceof Error ? err.message : err}`, LogLevel.ERROR, 'status');
      }
    }
  }
}
