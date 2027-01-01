#!/usr/bin/env node
// ── QuantScript CLI ───────────────────────────────────────────────────────────

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from '../parser.ts';
import { QuantScriptInterpreter } from '../interpreter.ts';
import { LogLevel, logLevelName, parseLogLevel, type LogTag } from '../logger.ts';
import { DataFrame } from '../dataframe.ts';
import { extractDataConfig, extractTicksConfig, mergeDataConfigs, extractBrokerConfigFromDecl, extractModeConfig, extractDataLoadCalls, extractSimEngineConfigFromBrokerDecl } from '../strategy-config.ts';
import { prepareAndAssertRunSymbols } from '../symbol-resolution.ts';
import { normalizeFeedOptions, type FeedAlignOptions } from '../feed-accessor.ts';
import { VERSION_STRING, COMPILER_VERSION } from '../version.ts';
import type { Candle, CandleSeries } from '../types.ts';
import { createDefaultRegistry } from '../renderers/index.ts';
import type { SerializableLogEntry } from '../renderers/index.ts';
import { frameModelToExecutionResult, type FrameModel } from '../frame-model.ts';
import type { RunEventType } from '@quantscript/journal';
import { AdapterRegistry, streamCandlesFromCsv, streamCandlesFromParquet, alignIntrabarFromStream } from '@quantscript/data';
import type { CandleAdapter, FileAdapter } from '@quantscript/data';
import { CsvCandlesAdapter, ParquetCandlesAdapter } from '@quantscript/data';
import { fetchCandlesChunked, fetchCandlesBackfill } from '@quantscript/data';
import { parseTimeframeToSeconds } from '@quantscript/data';
import type { PerformanceMetrics } from '../trading/types.ts';
import { buildReport, type OpenSection, type ActivityStats } from '@quantscript/sim-broker';
import { SecondaryFeedManager } from '../secondary-feed-manager.ts';
import { createPlatformDataRequestTransport } from '../data-request-platform.ts';

// ── Logger (default console handler) ──────────────────────────────────────────

// ANSI color codes matching playground log-level colors
const ANSI = {
  RESET:  '\x1b[0m',
  DEBUG:  '\x1b[90m',  // bright black (dim grey)
  INFO:   '\x1b[36m',  // cyan
  NOTICE: '\x1b[32m',  // green
  WARN:   '\x1b[33m',  // yellow
  ERROR:  '\x1b[31m',  // red
} as const;

function createConsoleLogFn(minLevel: LogLevel = LogLevel.INFO) {
  const useColor = process.stdout.isTTY === true;

  const levelColor: Record<number, string> = {
    [LogLevel.DEBUG]:  ANSI.DEBUG,
    [LogLevel.INFO]:   ANSI.INFO,
    [LogLevel.NOTICE]: ANSI.NOTICE,
    [LogLevel.WARN]:   ANSI.WARN,
    [LogLevel.ERROR]:  ANSI.ERROR,
  };

  return function log(message: string, level: LogLevel, _tag?: LogTag): void {
    if (level < minLevel) return;
    const colored = useColor ? `${levelColor[level] ?? ''}${message}${ANSI.RESET}` : message;
    if (level >= LogLevel.ERROR) {
      console.error(colored);
    } else if (level >= LogLevel.WARN) {
      console.warn(colored);
    } else {
      console.log(colored);
    }
  };
}

// ── Candle Adapter Registry ──────────────────────────────────────────────────

/**
 * Create a registry with all available candle adapters.
 * The CLI uses this to resolve providers by name or capability,
 * without hardcoding specific provider knowledge.
 */
function createCandleAdapterRegistry(log?: (message: string, level: LogLevel, tag?: LogTag) => void): AdapterRegistry {
  const registry = new AdapterRegistry();
  // Note: live data adapters (demotrader.net, twelvedata) are registered by
  // @quantscript/live-brokers — the core CLI is backtest-only.
  registry.register(new CsvCandlesAdapter(log));
  registry.register(new ParquetCandlesAdapter(log));
  return registry;
}

/**
 * Resolve a file-based candle adapter by provider name ('csv' or 'parquet').
 * Returns undefined if the provider is missing or lacks the file capability.
 */
function resolveFileAdapter(registry: AdapterRegistry, providerName: string): FileAdapter | undefined {
  const provider = registry.get(providerName);
  if (!provider || !provider.capabilities.has('file')) return undefined;
  return provider as FileAdapter;
}

/** Lenient timeframe parse: returns null instead of throwing on unknown strings. */
function tryParseTimeframeToSeconds(tf: string): number | null {
  try {
    return parseTimeframeToSeconds(tf);
  } catch {
    return null;
  }
}

/**
 * Resolve a candle adapter by provider name.
 * Returns undefined if the provider is not registered or doesn't support candles.
 */
function resolveCandleAdapter(registry: AdapterRegistry, providerName: string | undefined): CandleAdapter | undefined {
  if (!providerName) return undefined;
  
  const provider = registry.get(providerName);
  if (!provider) return undefined;
  
  // Check if the provider supports candle fetching
  if (!provider.capabilities.has('candles')) return undefined;
  
  return provider as CandleAdapter;
}

// ── Secondary Feed Loading ───────────────────────────────────────────────────

/**
 * Load secondary data feeds declared via data.loadCandles() in the script.
 * For each data load call, resolves the candle adapter, fetches data,
 * and registers it with the interpreter as a named feed.
 * CSV feeds (adapter: "csv", file: "...") load from disk; relative paths
 * resolve against the script directory. When the path is a directory of
 * monthly chunks, a declared symbol/resolution narrows discovery to the
 * matching `{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.csv` files and the primary window
 * limits which months are read.
 */
// ── Secondary Feed Management ─────────────────────────────────────────────────
// Secondary feed loading and refreshing is now handled by SecondaryFeedManager
// (see ../secondary-feed-manager.ts). This eliminates duplication between CLI,
// DO workers, and playground.

// ── Declaration Config Helper ────────────────────────────────────────────────

/**
 * Extract merged config from broker() and mode() declarations.
 * Returns undefined if no declarations exist.
 */
function extractDeclConfig(ast: any): Record<string, unknown> | undefined {
  const parts: Record<string, unknown>[] = [];

  if (ast.brokerDecls?.length) {
    const brokerCfg = extractBrokerConfigFromDecl(ast.brokerDecls[0]);
    parts.push(brokerCfg as unknown as Record<string, unknown>);
  }

  if (ast.modeDecl) {
    const modeCfg = extractModeConfig(ast.modeDecl);
    parts.push(modeCfg as Record<string, unknown>);
  }

  return parts.length > 0 ? Object.assign({}, ...parts) : undefined;
}

// ── Subcommand: run1 ────────────────────────────────────────────────────────

interface Run1Options {
  renderer?: string;
  symbol?: string;
  timeframe?: string;
  barCount?: number;
  provider?: string;
  /** CSV primary data file override (resolved against cwd, not the script directory). */
  file?: string;
  /** CSV intrabar fill file override (resolved against cwd, not the script directory). */
  fillFile?: string;
  /** Window start (unix seconds) override for candles() from_timestamp. */
  from?: number;
  /** Window end (unix seconds) override for candles() to_timestamp. */
  to?: number;
  logLevel?: LogLevel;
  pollInterval?: number;
  maxPolls?: number;
  /** Directory for JSONL journal run files (default: .qs/runs). */
  journalDir?: string;
  /** Override the auto-generated JSONL filename (e.g. "my-strategy_a3f71c.jsonl"). */
  journalName?: string;
  /** Suppress strategy console.log and engine event stdout (report box still prints). */
  quiet?: boolean;
  /** Do not write a JSONL journal file. */
  jsonlNone?: boolean;
  /** Include trade/order/position events in the JSONL journal. */
  jsonlTrades?: boolean;
  /** Include ALL events in the JSONL journal (legacy behavior). */
  jsonlFull?: boolean;
  /** Minimum level captured in the JSONL journal (independent of --log-level). */
  jsonlLevel?: string;
  /** Account snapshot frequency in JSONL journal: "daily" (default) or "monthly". */
  snapshotFreq?: 'daily' | 'monthly';
  /** Print a machine-readable summary JSON block after the report. */
  summaryJson?: boolean;
  /** Input overrides from repeatable --input name=value flags (keyed by title or id). */
  inputOverrides?: Record<string, string>;
  /** @deprecated Use jsonlNone instead. */
  noJournal?: boolean;
  /** @deprecated Use jsonlLevel instead. */
  journalLevel?: string;
}

/**
 * Exit 2 when a --input key matched no input declared by the script, so a
 * misspelled sweep axis fails loudly instead of silently running defaults.
 */
function rejectUnknownInputOverrides(interpreter: QuantScriptInterpreter): void {
  const registry = interpreter.getInputRegistry();
  const unknown = registry.getUnconsumedStringOverrides();
  if (unknown.length === 0) return;
  const available = registry.getDefinitions().map(def => def.title ?? def.id);
  const hint = available.length > 0
    ? `Available inputs: ${available.map(name => `"${name}"`).join(', ')}`
    : 'This script declares no inputs.';
  console.error(
    `Error: unknown --input name${unknown.length > 1 ? 's' : ''} ${unknown.map(name => `"${name}"`).join(', ')}. ${hint}`,
  );
  process.exit(2);
}

async function run1Command(filePath: string, opts: Run1Options): Promise<void> {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    console.error(`Error: File not found: ${resolvedPath}`);
    process.exit(1);
  }

  const source = fs.readFileSync(resolvedPath, 'utf-8');

  // Parse
  const { ast, errors, warnings } = parse(source);
  for (const warn of warnings) {
    console.warn(warn);
  }
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(err);
    }
    process.exit(1);
  }
  if (!ast) {
    console.error('Error: Failed to parse script');
    process.exit(1);
    return; // unreachable, but satisfies TypeScript
  }

  // Extract config
  const hasModeDecl = !!ast.modeDecl;
  const isLiveScript = hasModeDecl && extractModeConfig(ast.modeDecl!).mode === 'live';
  // Resolve mode for display: explicit mode() > indicator default
  const resolvedMode: string = hasModeDecl
    ? (extractModeConfig(ast.modeDecl!).mode ?? 'backtest')
    : 'indicator';
  const scriptTypeLabel = resolvedMode.charAt(0).toUpperCase() + resolvedMode.slice(1);

  // Extract data configuration from candles() declaration
  const dataDeclConfig = extractDataConfig(ast.candlesDecls ?? []);

  // Extract broker/mode declarations
  const declConfig = extractDeclConfig(ast);

  const mergedDataConfig = mergeDataConfigs(
    {
      symbol: opts.symbol,
      timeframe: opts.timeframe,
      bars: opts.barCount,
      provider: opts.provider,
      // CLI-provided paths are cwd-relative; resolve to absolute here so the
      // downstream script-directory resolution passes them through unchanged.
      file: opts.file ? path.resolve(process.cwd(), opts.file) : undefined,
      fillFile: opts.fillFile ? path.resolve(process.cwd(), opts.fillFile) : undefined,
      from: opts.from,
      to: opts.to,
    },
    dataDeclConfig,
    declConfig,
  );

  // Determine if we're using a renderer (collects output) or default console
  const useRenderer = !!opts.renderer;

  // Collectors for renderer mode
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const logEntries: SerializableLogEntry[] = [];

  // Choose log function: collecting or console
  // --quiet forces ERROR level so engine events (INFO/NOTICE/WARN) are suppressed
  const effectiveLogLevel = opts.quiet ? LogLevel.ERROR : (opts.logLevel ?? LogLevel.INFO);
  const log = useRenderer
    ? (message: string, level: LogLevel, tag?: LogTag) => {
        logEntries.push({
          message,
          level: logLevelName(level),
          tag,
          timestamp: Date.now(),
        });
      }
    : createConsoleLogFn(effectiveLogLevel);

  if (!useRenderer) {
    log(`── QuantScript v${COMPILER_VERSION} — ${scriptTypeLabel} ──`, LogLevel.INFO);
  }

  // Load data: Only fetch if candles() is explicitly declared (parity with liveCommand)
  // No auto-defaults — scripts should explicitly declare their data needs
  const hasDataDecl = (ast.candlesDecls?.length ?? 0) > 0;

  // Resolve effective data parameters only if data() is declared
  const effectiveSymbol = hasDataDecl ? mergedDataConfig.symbol : undefined;
  const effectiveTimeframe = hasDataDecl ? mergedDataConfig.timeframe : undefined;
  const effectiveBars = hasDataDecl ? mergedDataConfig.bars : undefined;
  let effectiveProvider = hasDataDecl ? mergedDataConfig.provider : undefined;

  // ── Symbol catalog: install script-defined symbols and refuse an unknown
  //    tradable symbol before any data is loaded. ──
  try {
    prepareAndAssertRunSymbols(ast, {
      mode: resolvedMode,
      primarySymbol: effectiveSymbol,
      venueSymbols: Object.values(mergedDataConfig.symbols ?? {}),
    });
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  // Auto-detect file adapter from --file extension when adapter is csv/unset
  // and the file is actually a .parquet (or vice versa).
  // For directories, peek at the contents to determine the format.
  if (hasDataDecl && mergedDataConfig.file) {
    const fileLower = mergedDataConfig.file.toLowerCase();
    if (fileLower.endsWith('.parquet') && (effectiveProvider === 'csv' || !effectiveProvider)) {
      effectiveProvider = 'parquet';
    } else if (fileLower.endsWith('.csv') && effectiveProvider === 'parquet') {
      effectiveProvider = 'csv';
    } else {
      // Directory or extensionless path: peek at contents to detect format
      try {
        const resolvedFile = path.resolve(process.cwd(), mergedDataConfig.file);
        const stat = await fs.promises.stat(resolvedFile);
        if (stat.isDirectory() && (effectiveProvider === 'csv' || !effectiveProvider)) {
          const entries = await fs.promises.readdir(resolvedFile);
          const hasParquet = entries.some(e => e.toLowerCase().endsWith('.parquet'));
          if (hasParquet) {
            effectiveProvider = 'parquet';
          }
        }
      } catch {
        // File doesn't exist yet or can't be read — let the adapter handle the error
      }
    }
  }

  // Create candle adapter registry for provider-agnostic data fetching
  const candleRegistry = createCandleAdapterRegistry(useRenderer ? undefined : log);

  let series: CandleSeries;
  let fillSeries: CandleSeries | null = null;
  let fillBarMap: Map<number, Candle[]> | null = null;
  if (hasDataDecl && (effectiveProvider === 'csv' || effectiveProvider === 'parquet')) {
    // ── File data source (CSV or Parquet): load candles from a local file ────
    // candles({ adapter: "csv", file: "./data/BTCUSD_1h.csv" })
    // candles({ adapter: "parquet", file: "./data/BTCUSD_1h.parquet" })
    // Symbol/timeframe resolve from file metadata / filename; declared symbol /
    // resolution act as overrides.
    const isParquet = effectiveProvider === 'parquet';
    const formatLabel = isParquet ? 'Parquet' : 'CSV';
    if (!mergedDataConfig.file) {
      console.error(`candles({ adapter: "${effectiveProvider}", file: "./data/BTCUSD_1h.${isParquet ? 'parquet' : 'csv'}" }) requires a file: parameter`);
      process.exit(1);
    }
    const fileAdapter = resolveFileAdapter(candleRegistry, effectiveProvider);
    if (!fileAdapter) {
      console.error(`${formatLabel} adapter not available in the candle adapter registry`);
      process.exit(1);
      return; // unreachable, but satisfies TypeScript
    }
    // Relative paths resolve against the script directory; absolute paths pass through
    const scriptDir = path.dirname(resolvedPath);
    const dataPath = path.resolve(scriptDir, mergedDataConfig.file!);
    if (!useRenderer) {
      log(`Loading candles from ${formatLabel}: ${dataPath}...`, LogLevel.INFO, 'status');
    }
    try {
      const result = await fileAdapter.fetchCandlesFromFile({
        filePath: dataPath,
        symbol: effectiveSymbol,
        timeframe: effectiveTimeframe,
        from: mergedDataConfig.from,
        to: mergedDataConfig.to,
        log: useRenderer ? undefined : log,
      });
      // Declared symbol / resolution override the file's resolved metadata
      if (effectiveSymbol) {
        result.instrument = { ...result.instrument, symbol: effectiveSymbol, displayName: effectiveSymbol };
      }
      if (effectiveTimeframe) {
        result.timeframe = effectiveTimeframe;
      }
      // Windowing: from/to filter, then trim to last `bars` — lets parameter
      // sweeps reuse one large file with different date windows
      if (mergedDataConfig.from !== undefined) {
        result.candles = result.candles.filter(c => c.time >= mergedDataConfig.from!);
      }
      if (mergedDataConfig.to !== undefined) {
        result.candles = result.candles.filter(c => c.time <= mergedDataConfig.to!);
      }
      if (effectiveBars && result.candles.length > effectiveBars) {
        result.candles = result.candles.slice(result.candles.length - effectiveBars);
      }
      if (result.candles.length === 0) {
        throw new Error(`no candles left after windowing (file: ${dataPath})`);
      }
      series = result;
      if (!useRenderer) {
        log(`Loaded ${series.candles.length} candles for ${series.instrument.symbol} (${series.timeframe}) from ${formatLabel}`, LogLevel.INFO, 'status');
      }

      // ── Intrabar fill series: broker("sim", { config: { fill_timeframe } }) ──
      // A declared fill_timeframe is a correctness requirement, so a missing
      // fill_file or a timeframe mismatch is fatal (same handling as the API path).
      const simCfg = ast.brokerDecls?.length ? extractSimEngineConfigFromBrokerDecl(ast.brokerDecls[0]) : {};
      if (simCfg.fillTimeframe && resolvedMode === 'backtest' && series.candles.length > 0) {
        if (!mergedDataConfig.fillFile) {
          throw new Error(`broker fill_timeframe "${simCfg.fillTimeframe}" declared but candles() has no fill_file — file backtests require fill_file: "<path>" for intrabar simulation`);
        }
        const fillPath = path.resolve(scriptDir, mergedDataConfig.fillFile);
        // Compute the fill range from the primary series BEFORE loading so the
        // adapter can select only the relevant chunk files in directory mode.
        const primaryTfSecs = tryParseTimeframeToSeconds(series.timeframe) ?? 3600;
        const fillFrom = series.candles[0].time;
        const fillTo = series.candles[series.candles.length - 1].time + primaryTfSecs - 1;
        let fillIsParquet = fillPath.toLowerCase().endsWith('.parquet');
        // Directory auto-detect: peek at contents for Parquet files (matches primary file logic)
        if (!fillIsParquet) {
          try {
            const fillStat = await fs.promises.stat(fillPath);
            if (fillStat.isDirectory()) {
              const fillEntries = await fs.promises.readdir(fillPath);
              if (fillEntries.some((e: string) => e.toLowerCase().endsWith('.parquet'))) {
                fillIsParquet = true;
              }
            }
          } catch { /* let the adapter handle the error */ }
        }
        const fillFormatLabel = fillIsParquet ? 'Parquet' : 'CSV';
        if (!useRenderer) {
          log(`Loading fill bars (${simCfg.fillTimeframe}) from ${fillFormatLabel}: ${fillPath}...`, LogLevel.INFO, 'status');
        }
        // Streaming path: stream fill candles directly into the alignment map
        // (two-pointer scan) — no intermediate full fill series is materialized.
        const fillStreamFn = fillIsParquet ? streamCandlesFromParquet : streamCandlesFromCsv;
        const fillStream = fillStreamFn({
          filePath: fillPath,
          symbol: effectiveSymbol,
          timeframe: simCfg.fillTimeframe,
          from: fillFrom,
          to: fillTo,
          log: useRenderer ? undefined : log,
        });
        fillBarMap = await alignIntrabarFromStream(series.candles, fillStream, primaryTfSecs);
        let totalSubBars = 0;
        for (const arr of fillBarMap.values()) totalSubBars += arr.length;
        if (totalSubBars === 0) {
          throw new Error(`fill_file "${fillPath}" has no candles overlapping the primary series' time window`);
        }
        if (!useRenderer) {
          log(`Streamed ${totalSubBars} fill bars (${simCfg.fillTimeframe}) from ${fillFormatLabel} into intrabar alignment map`, LogLevel.INFO, 'status');
        }
      }
    } catch (err) {
      console.error(`Failed to load ${formatLabel} data: ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
  } else if (hasDataDecl && effectiveSymbol && effectiveTimeframe && effectiveProvider && (effectiveBars || mergedDataConfig.from !== undefined || mergedDataConfig.to !== undefined)) {
    // Resolve the candle adapter by provider name
    const candleAdapter = resolveCandleAdapter(candleRegistry, effectiveProvider);
    
    if (candleAdapter) {
      // Compute from/to/limit based on which parameters are available.
      // Supports four combinations:
      //   1) bars only            → last N bars from now   (exact-count backfill)
      //   2) from + to            → all bars in range (± bars cap)
      //   3) from + bars (no to)  → N bars forward from start
      //   4) to + bars (no from)  → last N bars ending at to (exact-count backfill)
      const timeframeSeconds: Record<string, number> = {
        '1m': 60, '5m': 300, '15m': 900, '30m': 1800,
        '1h': 3600, '4h': 14400, '1D': 86400,
      };
      const secs = timeframeSeconds[effectiveTimeframe] ?? 3600;
      let from = 0;
      let to = Math.floor(Date.now() / 1000);
      let limit: number | undefined;

      // Bar count given WITHOUT a cut-off start date → the count is a hard
      // contract: page the provider backward until it yields exactly N bars
      // (capped at 10,000), instead of guessing a wall-clock window.
      const backfill = mergedDataConfig.from === undefined && !!effectiveBars;

      if (backfill) {
        to = mergedDataConfig.to ?? Math.floor(Date.now() / 1000);
        limit = effectiveBars;
      } else if (mergedDataConfig.from !== undefined && mergedDataConfig.to !== undefined) {
        from = mergedDataConfig.from;
        to = mergedDataConfig.to;
        limit = effectiveBars;
      } else if (mergedDataConfig.from !== undefined && effectiveBars) {
        from = mergedDataConfig.from;
        to = mergedDataConfig.from + (effectiveBars * secs);
        limit = effectiveBars;
      } else {
        // Only from/to without bars — use as-is
        from = mergedDataConfig.from ?? Math.floor(Date.now() / 1000);
        to = mergedDataConfig.to ?? Math.floor(Date.now() / 1000);
      }

      const rangeDesc = limit
        ? `${limit} bars of ${effectiveSymbol} (${effectiveTimeframe})`
        : `${effectiveSymbol} (${effectiveTimeframe}) [${new Date(from * 1000).toISOString()} → ${new Date(to * 1000).toISOString()}]`;
      if (!useRenderer) {
        log(`Fetching ${rangeDesc} from ${candleAdapter.name}...`, LogLevel.INFO, 'status');
      }
      try {
        const result = backfill
          ? await fetchCandlesBackfill(candleAdapter, {
              symbol: effectiveSymbol,
              timeframe: effectiveTimeframe,
              bars: effectiveBars!,
              to,
              log: useRenderer ? undefined : log,
            })
          : await candleAdapter.fetchCandles({
              symbol: effectiveSymbol,
              timeframe: effectiveTimeframe,
              range: { from, to },
              limit,
              log: useRenderer ? undefined : log,
            });
        // Trim to requested bar count (API may return more)
        if (!backfill && limit && result.candles.length > limit) {
          result.candles = result.candles.slice(result.candles.length - limit);
        }
        series = result;
        if (!useRenderer) {
          log(`Loaded ${series.candles.length} candles for ${effectiveSymbol}`, LogLevel.INFO, 'status');
        }

        // ── Intrabar fill series: broker("sim", { config: { fill_timeframe } }) ──
        // Backtest-only. Fetched in ≤3000-bar windows via the same adapter; a
        // declared fill_timeframe is a correctness requirement, so failures here
        // are fatal (same handling as the primary fetch).
        const simCfg = ast.brokerDecls?.length ? extractSimEngineConfigFromBrokerDecl(ast.brokerDecls[0]) : {};
        if (simCfg.fillTimeframe && resolvedMode === 'backtest' && series.candles.length > 0) {
          const fillTfSecs = parseTimeframeToSeconds(simCfg.fillTimeframe);
          const fillFrom = series.candles[0].time;
          const fillTo = series.candles[series.candles.length - 1].time + secs - 1;
          const approxBars = Math.ceil((fillTo - fillFrom + 1) / fillTfSecs);
          const chunkCount = Math.max(1, Math.ceil(approxBars / 3000));
          if (!useRenderer) {
            log(`Fetching ~${approxBars} fill bars (${simCfg.fillTimeframe}) in ${chunkCount} chunk(s) for intrabar simulation...`, LogLevel.INFO, 'status');
          }
          fillSeries = await fetchCandlesChunked(candleAdapter, {
            symbol: effectiveSymbol,
            timeframe: simCfg.fillTimeframe,
            from: fillFrom,
            to: fillTo,
            log: useRenderer ? undefined : log,
          });
          if (!useRenderer) {
            log(`Loaded ${fillSeries.candles.length} fill bars (${simCfg.fillTimeframe}) for intrabar simulation`, LogLevel.INFO, 'status');
          }
        }
      } catch (err) {
        console.error(`Failed to fetch data from ${candleAdapter.name}: ${err instanceof Error ? err.message : err}`);
        process.exit(1);
      }
    } else {
      // Unknown or unsupported provider — the local CLI can only read files.
      // Fail fast: silently running with 0 bars produces a meaningless report.
      console.error(
        `Data provider "${effectiveProvider}" is not available in the local CLI — it reads candles from CSV/Parquet files only.\n` +
        `  Local file:  candles({ adapter: "csv", file: "./data/BTCUSD_1h.csv" }), or --adapter csv --file <path>\n` +
        `  Online feed: run the script in the Playground (https://www.quantscript.com/playground), which streams from demotrader.net and twelvedata.`,
      );
      process.exit(1);
    }
  } else {
    // No candles() declaration or incomplete parameters — start with empty data
    series = {
      instrument: { symbol: '', displayName: '', assetClass: 'unknown' },
      timeframe: effectiveTimeframe ?? '',
      source: 'none',
      candles: [],
      fetchTime: Math.floor(Date.now() / 1000),
    };
    if (!useRenderer) {
      if (hasDataDecl) {
        log(`candles() declaration incomplete (need symbol, resolution, adapter, and at least bars or from/to — or adapter: "csv"/"parquet" with file) — skipping data fetch`, LogLevel.WARN, 'status');
      } else {
        log(`No candles() declaration found — skipping data fetch`, LogLevel.INFO, 'status');
      }
    }
  }
  const bars = series.candles;

  // Create DataFrame
  const df = new DataFrame(bars);

  // Resolve JSONL tier → typeFilter
  const JSONL_SUMMARY_TYPES: RunEventType[] = ['run.manifest', 'run.summary', 'console.journal', 'account.snapshot'];
  const JSONL_TRADES_TYPES: RunEventType[] = [
    'run.started', 'run.manifest', 'run.summary', 'run.ended',
    'account.snapshot',
    'trade.filled', 'trade.rejected',
    'order.rejected', 'order.cancelled',
    'position.closed',
    'broker.warning', 'error',
  ];
  const jsonlNone = opts.jsonlNone || opts.noJournal || false;
  const jsonlLevel = opts.jsonlLevel || opts.journalLevel;
  let jsonlTypeFilter: RunEventType[] | null;
  if (opts.jsonlFull) {
    jsonlTypeFilter = null; // all types pass
  } else if (opts.jsonlTrades) {
    jsonlTypeFilter = JSONL_TRADES_TYPES;
  } else {
    jsonlTypeFilter = JSONL_SUMMARY_TYPES; // default: summary only
  }

  // Create interpreter (owns its FrameModel internally)
  const interpreter = new QuantScriptInterpreter({
    log,
    stdout: useRenderer
      ? (msg) => { stdoutLines.push(msg); }
      : opts.quiet
        ? (_msg) => { /* --quiet: strategy console.log suppressed */ }
        : (msg) => { console.log(msg); },
    stderr: useRenderer
      ? (msg) => { stderrLines.push(msg); }
      : (msg) => { console.error(msg); },
    journalDir: opts.journalDir,
    journalName: opts.journalName,
    sourceFile: resolvedPath,
    journal: {
      ...(jsonlNone ? { jsonl: false } : { typeFilter: jsonlTypeFilter }),
      ...(jsonlLevel ? { level: jsonlLevel.toUpperCase() } : {}),
      ...(opts.snapshotFreq ? { snapshotFrequency: opts.snapshotFreq } : {}),
    },
  });

  // data.request() transport: reads the same two values every other adapter reads
  // from the environment. Left unconfigured rather than fatal — a script that does
  // not declare data.request() never finds out, and one that does gets an error
  // naming the missing variable.
  interpreter.setDataRequestTransport(createPlatformDataRequestTransport({
    name: 'cli',
    baseUrl: process.env.QUANTSCRIPT_PLATFORM_URL ?? process.env.PLATFORM_URL ?? '',
    workerSecret: process.env.WORKER_SECRET ?? process.env.QUANTSCRIPT_WORKER_SECRET ?? '',
  }));

  if (opts.inputOverrides && Object.keys(opts.inputOverrides).length > 0) {
    interpreter.getInputRegistry().setStringOverrides(opts.inputOverrides);
  }

  // ── Detect live script → downgrade to forwardtest mode ────────────────────
  if (isLiveScript) {
    interpreter.setModeOverride('forwardtest');
    log(`NOTICE: Script declares mode({ type: "live" }) — run1 mode downgraded to forwardtest (SimBroker). Use 'quantscript run' for real trading.`, LogLevel.INFO);
  }

  // Load candle data into the interpreter's FrameModel
  // For forwardtest mode (downgraded live), disable auto-execute during initial load
  if (isLiveScript) {
    interpreter.setAutoExecute(false);
  }
  await interpreter.loadCandles(series);
  if (isLiveScript) {
    interpreter.setAutoExecute(true);
  }

  // Hand the intrabar fill data to the interpreter (before execution)
  // CSV path uses the pre-built alignment map (streaming); API path uses the full series.
  if (fillBarMap) {
    interpreter.setFillBarMap(fillBarMap);
  } else if (fillSeries) {
    interpreter.setFillCandles(fillSeries);
  }

  // Load secondary data feeds (data.loadCandles())
  const run1PrimaryRange = series.candles.length > 0
    ? { from: series.candles[0].time, to: series.candles[series.candles.length - 1].time }
    : undefined;
  const feedManager = new SecondaryFeedManager({
    interpreter,
    log,
    resolveAdapter: (provider) => resolveCandleAdapter(candleRegistry, provider),
    resolveFileAdapter: (provider) => resolveFileAdapter(candleRegistry, provider),
    scriptDir: path.dirname(resolvedPath),
  });
  await feedManager.loadSecondaryFeeds({ dataLoadCalls: ast.dataLoadCalls ?? [], captureFormingBars: false, primaryRange: run1PrimaryRange });

  // ── Execute ──────────────────────────────────────────────────────────────
  if (isLiveScript) {
    // Forwardtest mode (downgraded from live): async path with polling loop
    interpreter.updateCode(source);
    let result: { errors: number; framesExecuted: number; totalFrames: number };
    try {
      const asyncResult = await interpreter.triggerExecutionAsync();
      result = asyncResult ?? { errors: 0, framesExecuted: 0, totalFrames: 0 };
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }

    // Get FrameModel for renderer/report access
    const model = interpreter.getFrameModel();

    if (result.errors === 0) rejectUnknownInputOverrides(interpreter);

    // ── Renderer mode (one-shot snapshot for forwardtest) ─────────────────────────
    if (useRenderer) {
      const registry = createDefaultRegistry();
      const renderer = registry.get(opts.renderer!);
      if (!renderer) {
        console.error(`Error: Unknown renderer "${opts.renderer}". Available: ${registry.getNames().join(', ')}`);
        process.exit(1);
      }
      model.outputs.console = { stdout: stdoutLines, stderr: stderrLines };
      model.outputs.logs = logEntries;
      const executionResult = frameModelToExecutionResult(model);
      if (!executionResult) {
        console.error('Error: FrameModel has no metadata — cannot render');
        process.exit(1);
      }
      await renderer.render(executionResult);
      return;
    }

    // ── exit() builtin: script requested immediate termination ──────────────
    if (interpreter.isExitRequested()) {
      const reason = interpreter.getExitReason();
      log(`Script called exit()${reason ? `: ${reason}` : ''}`, LogLevel.INFO, 'status');
      const engine = interpreter.getTradingEngine();
      if (engine) engine.finalize();
      process.exit(0);
    }

    // ── Forwardtest polling loop ──────────────────────────────────────────────
    // Poll interval precedence: CLI --poll flag > script's poll parameter > 0 (no polling if no data())
    const pollIntervalSec = opts.pollInterval ?? mergedDataConfig.poll ?? (hasDataDecl ? 60 : 0);
    const maxPolls = opts.maxPolls ?? 0; // 0 = unlimited
    let lastCandleTime = series.candles[series.candles.length - 1]?.time ?? 0;
    let pollCount = 0;

    log(`Initial execution: ${result.framesExecuted}/${result.totalFrames} frames`, LogLevel.INFO);

    // Resolve the candle adapter for polling (must support 'candles' capability)
    const pollAdapter = resolveCandleAdapter(candleRegistry, effectiveProvider);

    // poll=0 or no data() or no adapter: skip polling loop — script completes after initial execution
    if (pollIntervalSec <= 0 || !effectiveSymbol || !effectiveTimeframe || !pollAdapter) {
      if (pollIntervalSec <= 0) {
        log(`No polling loop (poll=0) — exiting after initial execution`, LogLevel.INFO, 'status');
      } else if (!effectiveSymbol || !effectiveTimeframe) {
        log(`No polling loop (missing data() parameters) — exiting after initial execution`, LogLevel.INFO, 'status');
      } else {
        log(`No polling loop (provider "${effectiveProvider}" not available) — exiting after initial execution`, LogLevel.INFO, 'status');
      }
      const engine = interpreter.getTradingEngine();
      if (engine) engine.finalize();
      process.exit(0);
    }

    log(`Starting forwardtest polling loop (every ${pollIntervalSec}s${maxPolls > 0 ? `, max ${maxPolls} polls` : ''})...`, LogLevel.INFO, 'status');
    log(`Press Ctrl+C to stop`, LogLevel.INFO);
    console.log('');

    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const shutdown = () => {
      console.log('\n');
      log(`Shutting down paper mode...`, LogLevel.INFO, 'status');
      if (pollTimer) clearInterval(pollTimer);
      // Finalize: print performance summary; positions stay open (matching live)
      const engine = interpreter.getTradingEngine();
      if (engine) {
        engine.finalize();
      }
      process.exit(0);
    };

    pollTimer = setInterval(async () => {
      pollCount++;

      if (maxPolls > 0 && pollCount > maxPolls) {
        log(`[Poll #${pollCount}] Max polls reached (${maxPolls}). Stopping...`, LogLevel.INFO, 'status');
        if (pollTimer) clearInterval(pollTimer);
        shutdown();
        return;
      }

      const pollFrom = lastCandleTime + 1;

      try {
        const newSeries = await pollAdapter.fetchCandles({
          symbol: effectiveSymbol!,
          timeframe: effectiveTimeframe!,
          range: { from: pollFrom, to: 0 },
          log: useRenderer ? undefined : log,
        });
        const newCandles = newSeries.candles;

        if (newCandles.length > 0) {
          // Strip forming bar — CLI operates exclusively on confirmed bars
          const freshCandles = newCandles
            .filter(c => c.time > lastCandleTime)
            .filter(c => c.incomplete !== true);

          if (freshCandles.length > 0) {
            log(`[Poll #${pollCount}] Received ${freshCandles.length} new candle(s)`, LogLevel.INFO, 'status');
            await interpreter.appendCandlesAsync(freshCandles);

            // All fresh candles are confirmed — advance to the last one
            lastCandleTime = freshCandles[freshCandles.length - 1].time;

            // Refresh secondary feeds (data.loadCandles()) if new bars are available
            const feedManager = new SecondaryFeedManager({
              interpreter,
              log,
              resolveAdapter: (provider) => resolveCandleAdapter(candleRegistry, provider),
            });
            await feedManager.refreshSecondaryFeeds({ dataLoadCalls: ast.dataLoadCalls ?? [], captureFormingBars: false });

            // Withdraw last cycle's data.request() results so the re-execution below
            // fetches afresh. This interpreter outlives a single decision, so without
            // it a strategy would gate forever on the sample its first cycle pulled.
            // A no-op for scripts that declare nothing.
            interpreter.invalidateDataRequests();

            // Re-align callback results to the grown primary timeline — required
            // even when no new secondary bar confirmed (mid-window), otherwise
            // the freshly appended bars read null for secondary variables.
            await interpreter.reevaluateSecondaryCallbacks();

            // Check if script called exit() during re-execution
            if (interpreter.isExitRequested()) {
              const reason = interpreter.getExitReason();
              log(`[Poll #${pollCount}] Script called exit()${reason ? `: ${reason}` : ''}`, LogLevel.INFO, 'status');
              if (pollTimer) clearInterval(pollTimer);
              shutdown();
              return;
            }
          } else {
            log(`[Poll #${pollCount}] No new candles`, LogLevel.DEBUG, 'status');
          }
        }
      } catch (err) {
        log(`[Poll #${pollCount}] Error: ${err instanceof Error ? err.message : err}`, LogLevel.ERROR, 'status');
      }
    }, pollIntervalSec * 1000);

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

  } else {
    // Indicator / backtest / forwardtest (non-live): async one-shot execution
    const result = await interpreter.executeWithDataFrame(ast, df, series.candles);

    // Get FrameModel for renderer/report access
    const model = interpreter.getFrameModel();

    if (result.errors === 0) rejectUnknownInputOverrides(interpreter);

    // ── Renderer mode ───────────────────────────────────────────────────────
    if (useRenderer) {
      const registry = createDefaultRegistry();
      const renderer = registry.get(opts.renderer!);
      if (!renderer) {
        console.error(`Error: Unknown renderer "${opts.renderer}". Available: ${registry.getNames().join(', ')}`);
        process.exit(1);
      }
      model.outputs.console = { stdout: stdoutLines, stderr: stderrLines };
      model.outputs.logs = logEntries;
      const executionResult = frameModelToExecutionResult(model);
      if (!executionResult) {
        console.error('Error: FrameModel has no metadata — cannot render');
        process.exit(1);
      }
      await renderer.render(executionResult);
      return;
    }

    // ── Default console mode (backward compatible) ───────────────────────────
    if (result.errors > 0) {
      console.error(`\nExecution completed with ${result.errors} error(s), ${result.framesExecuted}/${result.totalFrames} frames`);
      process.exit(1);
    }

    // Build the backtest report and print it to console (human-readable).
    // The structured metrics are already in the JSONL via run.summary — no need
    // to duplicate the text report in the machine-readable journal.
    const report = buildBacktestReport(model, series, interpreter.getInputRegistry().getResolvedInputs());
    for (const line of report.lines) console.log(line);

    // Journal location — the JSONL file is the machine-readable record of the run
    const journal = interpreter.getRunJournal();
    if (journal?.filePath) {
      console.log(`Journal: ${journal.filePath} (${journal.eventCount} events)`);
    }

    // Machine-readable summary block (same payload as the run.summary journal event)
    if (opts.summaryJson) {
      const trading = model.outputs.trading;
      const seriesBars = series.candles;
      const summary = {
        metrics: trading?.metrics ?? null,
        initialCapital: trading?.initialCapital ?? null,
        finalEquity: trading?.finalEquity ?? null,
        stopOutCount: trading?.stopOutCount ?? null,
        endOfDataAutoCloseCount: trading?.endOfDataAutoCloseCount ?? null,
        openPnl: trading?.openPnl ?? null,
        openSwap: trading?.openSwap ?? null,
        openCommission: trading?.openCommission ?? null,
        openPositionCount: trading?.openPositionCount ?? null,
        finalPositionSize: trading?.finalPositionSize ?? null,
        activity: trading?.activity ?? null,
        symbol: series.instrument.symbol || null,
        timeframe: series.timeframe || null,
        barCount: seriesBars.length,
        startTime: seriesBars.length > 0 ? new Date(seriesBars[0].time * 1000).toISOString() : null,
        endTime: seriesBars.length > 0 ? new Date(seriesBars[seriesBars.length - 1].time * 1000).toISOString() : null,
        inputs: interpreter.getInputRegistry().getResolvedInputs(),
      };
      console.log('=== SUMMARY JSON ===');
      console.log(JSON.stringify(summary));
    }
  }
}

// ── Sample Data Generator ────────────────────────────────────────────────────

function generateSampleBars(count: number = 100): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const startTime = Math.floor(Date.now() / 1000) - count * 86400;

  for (let i = 0; i < count; i++) {
    const change = (Math.random() - 0.48) * 2;
    const open = price;
    const close = price + change;
    const high = Math.max(open, close) + Math.random() * 1;
    const low = Math.min(open, close) - Math.random() * 1;
    const volume = Math.floor(Math.random() * 1000000) + 100000;

    bars.push({
      time: startTime + i * 86400,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return bars;
}

// ── Console Report ─────────────────────────────────────────────────────────

/** Structured backtest report — rendered to console (text lines) and as run.summary (JSON). */
interface BacktestReport {
  /** Human-readable report lines (printed to console). */
  lines: string[];
  /** Full performance metrics (null when the run produced no trading). */
  metrics: PerformanceMetrics | null;
  /** Risk section, derived from metrics (null when no trading). */
  risk: Record<string, number | null> | null;
  /** Account section: initial capital / final equity (null when no trading). */
  account: { initialCapital: number; finalEquity: number } | null;
  /** Open-position section at end of data (null when no trading). */
  open: OpenSection | null;
  /** Activity section: order/fill/volume aggregation. */
  activity: ActivityStats | null;
  /** Resolved script inputs as label=value strings. */
  inputs: string[];
}

/**
 * Build the backtest report by delegating to the shared `buildReport()` from
 * @quantscript/sim-broker, then splicing in CLI-specific sections (chart model
 * plot/hline/shape counts, Backtest Inputs from script input() definitions).
 *
 * The shared function produces the canonical Results / Risk / Account / Activity
 * sections; this wrapper adds the two sections that only the CLI has data for.
 */
function buildBacktestReport(
  model: FrameModel,
  series: CandleSeries,
  resolvedInputs?: Record<string, number | boolean | string | null>,
): BacktestReport {
  const bars = series.candles;
  const symbol = series.instrument.symbol;
  const timeframe = series.timeframe;
  const chart = model.outputs.chart;
  const plotCount = chart.plots.length;
  const hlineCount = chart.hlines.length;
  const shapeCount = chart.shapes.length;
  const barCount = bars.length;
  const trading = model.outputs.trading;
  const inputs = model.outputs.inputs;
  const meta = model.state.scriptMetadata;

  // Chart summary: include plot/hline/shape counts (CLI-specific — .mjs has no chart)
  const chartParts: string[] = [`${barCount} bar${barCount !== 1 ? 's' : ''}`];
  if (plotCount > 0) chartParts.push(`${plotCount} plot${plotCount !== 1 ? 's' : ''}`);
  if (hlineCount > 0) chartParts.push(`${hlineCount} hline${hlineCount !== 1 ? 's' : ''}`);
  if (shapeCount > 0) chartParts.push(`${shapeCount} trade_marker${shapeCount !== 1 ? 's' : ''}`);

  // Script input labels — show the values the run actually used, which differ
  // from defval when --input overrides are supplied.
  const inputStrs: string[] = [];
  if (inputs && inputs.length > 0) {
    for (const inp of inputs) {
      const label = inp.title ?? inp.id;
      const value = resolvedInputs && label in resolvedInputs ? resolvedInputs[label] : inp.defval;
      inputStrs.push(`${label}=${value}`);
    }
  }

  // Delegate to shared report builder
  const base = trading
    ? buildReport(trading, {
        symbol,
        timeframe,
        barCount,
        startDate: bars.length > 0 ? bars[0].time : null,
        endDate: bars.length > 0 ? bars[bars.length - 1].time : null,
        scriptName: meta?.name,
        mode: meta?.mode,
        chartSummary: chartParts.join(', '),
        inputs: inputStrs,
      })
    : { lines: [], metrics: null, risk: null, account: null, open: null, activity: null, inputLabels: inputStrs };

  // Splice in CLI-only Backtest Inputs section before Backtest Results
  if (trading || (inputs && inputs.length > 0)) {
    const resultsIdx = base.lines.findIndex(l => l.startsWith('━━━ Backtest Results'));
    const insertIdx = resultsIdx >= 0 ? resultsIdx : base.lines.length;
    const inputsLines: string[] = [`━━━ Backtest Inputs ${'━'.repeat(27)}`];
    const ohlcvParts: string[] = [];
    if (symbol) ohlcvParts.push(`symbol=${symbol}`);
    if (timeframe) ohlcvParts.push(`tf=${timeframe}`);
    if (bars.length > 0) {
      ohlcvParts.push(`start=${new Date(bars[0].time * 1000).toISOString()}`);
      ohlcvParts.push(`end=${new Date(bars[bars.length - 1].time * 1000).toISOString()}`);
    }
    if (ohlcvParts.length > 0) inputsLines.push(`OHLCV: ${ohlcvParts.join(',')}`);
    if (inputStrs.length > 0) inputsLines.push(`Inputs: ${inputStrs.join(',')}`);
    base.lines.splice(insertIdx, 0, ...inputsLines);
  }

  return {
    lines: base.lines,
    metrics: base.metrics,
    risk: base.risk,
    account: base.account,
    open: base.open,
    activity: base.activity,
    inputs: base.inputLabels,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

// --flag=value is accepted as sugar for --flag value; both normalize to the
// two-token form so every validator and position stripper sees one shape.
const VALUE_FLAGS = [
  '--renderer', '--symbol', '--adapter', '--timeframe', '--bars', '--file', '--fill-file',
  '--from', '--to', '--poll', '--max-polls', '--log-level', '--loglevel', '--journal-dir',
  '--journal-name', '--jsonl-level', '--journal-level', '--snapshot-freq',
] as const;
const BOOLEAN_FLAGS = ['--quiet', '--jsonl-none', '--no-journal', '--jsonl-trades', '--jsonl-full', '--summary-json'] as const;

function normalizeFlagArgs(rawArgs: string[]): string[] {
  const out: string[] = [];
  for (const token of rawArgs) {
    const eq = token.indexOf('=');
    if (eq > 0 && token.startsWith('--') && (VALUE_FLAGS as readonly string[]).includes(token.slice(0, eq))) {
      out.push(token.slice(0, eq), token.slice(eq + 1));
    } else {
      out.push(token);
    }
  }
  return out;
}

const args = normalizeFlagArgs(process.argv.slice(2));

// Handle --version / -v flag
if (args.includes('--version') || args.includes('-v')) {
  console.log(VERSION_STRING);
  process.exit(0);
}

// A value flag may be given once, and the two alias pairs may not both be
// given: a second copy used to fall through as a confusing "Unknown option".
for (const flag of VALUE_FLAGS) {
  if (args.filter((a) => a === flag).length > 1) {
    console.error(`Duplicate option "${flag}": pass it once.`);
    process.exit(2);
  }
}
if (args.includes('--log-level') && args.includes('--loglevel')) {
  console.error('Conflicting options "--log-level" and "--loglevel": pass one.');
  process.exit(2);
}
if (args.includes('--jsonl-level') && args.includes('--journal-level')) {
  console.error('Conflicting options "--jsonl-level" and "--journal-level": pass one.');
  process.exit(2);
}

// ── Option value validation ─────────────────────────────────────────────────
// A value flag that is present must carry a usable value. An omitted trailing
// value, a value that is actually the next flag, or a malformed value used to
// be dropped silently and the script default kept (--snapshot-freq bar,
// --bars abc, --symbol --timeframe 15m). Exit 2 instead, naming the expected
// vocabulary.
function looksLikeOptionToken(token: string): boolean {
  return token.startsWith('--') || /^-[A-Za-z]/.test(token);
}

function requireFlagValue(flag: string, idx: number, expected: string): string {
  const value = args[idx + 1];
  if (value === undefined || value === '' || looksLikeOptionToken(value)) {
    console.error(`Invalid ${flag}: missing value; expected ${expected}.`);
    process.exit(2);
  }
  return value;
}

function parseIntegerFlag(flag: string, idx: number, min: number, expected: string): number {
  const raw = requireFlagValue(flag, idx, expected);
  const value = parseInt(raw, 10);
  if (!/^-?\d+$/.test(raw) || value < min) {
    console.error(`Invalid ${flag} value "${raw}": expected ${expected}.`);
    process.exit(2);
  }
  return value;
}

function parseEnumFlag(flag: string, idx: number, allowed: readonly string[]): string {
  const expected = `one of ${allowed.join(', ')}`;
  const raw = requireFlagValue(flag, idx, expected);
  if (!allowed.includes(raw.toLowerCase())) {
    console.error(`Invalid ${flag} value "${raw}": expected ${expected}.`);
    process.exit(2);
  }
  return raw.toLowerCase();
}

// Extract --renderer flag
const rendererIdx = args.indexOf('--renderer');
let rendererName: string | undefined;
if (rendererIdx !== -1) {
  rendererName = requireFlagValue('--renderer', rendererIdx, '<name>');
}

// Extract --symbol flag
const symbolIdx = args.indexOf('--symbol');
let symbolName: string | undefined;
if (symbolIdx !== -1) {
  symbolName = requireFlagValue('--symbol', symbolIdx, '<ticker>');
}

// Extract --adapter flag (provider name, e.g. demotrader.net, twelvedata)
const adapterIdx = args.indexOf('--adapter');
let adapterName: string | undefined;
if (adapterIdx !== -1) {
  adapterName = requireFlagValue('--adapter', adapterIdx, '<name>');
}

// Extract --timeframe flag
const timeframeIdx = args.indexOf('--timeframe');
let timeframeName: string | undefined;
if (timeframeIdx !== -1) {
  timeframeName = requireFlagValue('--timeframe', timeframeIdx, '<tf>');
}

// Extract --bars flag
const barsIdx = args.indexOf('--bars');
let barCount: number | undefined;
if (barsIdx !== -1) {
  barCount = parseIntegerFlag('--bars', barsIdx, 1, 'a positive integer');
}

// Extract --file flag (CSV primary data file, cwd-relative)
const fileIdx = args.indexOf('--file');
let fileValue: string | undefined;
if (fileIdx !== -1) {
  fileValue = requireFlagValue('--file', fileIdx, '<path>');
}

// Extract --fill-file flag (CSV intrabar fill file, cwd-relative)
const fillFileIdx = args.indexOf('--fill-file');
let fillFileValue: string | undefined;
if (fillFileIdx !== -1) {
  fillFileValue = requireFlagValue('--fill-file', fillFileIdx, '<path>');
}

// Parse a --from/--to value as integer Unix seconds. parseInt would silently
// turn "2026-06-01" into 2026, so reject anything that isn't all digits.
function parseWindowSeconds(flag: string, raw: string): number {
  if (!/^\d+$/.test(raw)) {
    let hint = '';
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
      const ms = Date.parse(`${raw.slice(0, 10)}T00:00:00Z`);
      if (!isNaN(ms)) hint = ` (did you mean ${Math.floor(ms / 1000)}?)`;
    } else if (/^\d{4}-\d{2}$/.test(raw)) {
      // YYYY-MM is the window format the qsto.mjs .mjs ports accept; name the
      // equivalent Unix seconds for this flag so copying a port's range works.
      const [y, m] = raw.split('-').map(Number);
      if (m >= 1 && m <= 12) {
        const start = Math.floor(Date.UTC(y, m - 1, 1) / 1000);
        const end = Math.floor(Date.UTC(y, m, 1) / 1000) - 1;
        const secs = flag === '--to' ? end : start;
        hint = ` (${raw} is the format .mjs ports take; for run1 use Unix seconds: ${secs})`;
      }
    }
    console.error(`Invalid ${flag} value "${raw}": expected integer Unix seconds${hint}`);
    process.exit(2);
  }
  return parseInt(raw, 10);
}

// Extract --from flag (window start, unix seconds)
const fromIdx = args.indexOf('--from');
let fromValue: number | undefined;
if (fromIdx !== -1) {
  fromValue = parseWindowSeconds('--from', requireFlagValue('--from', fromIdx, 'integer Unix seconds'));
}

// Extract --to flag (window end, unix seconds)
const toIdx = args.indexOf('--to');
let toValue: number | undefined;
if (toIdx !== -1) {
  toValue = parseWindowSeconds('--to', requireFlagValue('--to', toIdx, 'integer Unix seconds'));
}

// ── Poll flags ────────────────────────────────────────────────────────────────

// Extract --poll flag (polling interval in seconds)
const pollIdx = args.indexOf('--poll');
let pollInterval: number | undefined;
if (pollIdx !== -1) {
  pollInterval = parseIntegerFlag('--poll', pollIdx, 0, 'a non-negative integer (seconds)');
}

// Extract --max-polls flag (max number of polling iterations, 0 = unlimited)
const maxPollsIdx = args.indexOf('--max-polls');
let maxPollsValue: number | undefined;
if (maxPollsIdx !== -1) {
  maxPollsValue = parseIntegerFlag('--max-polls', maxPollsIdx, 0, 'a non-negative integer (0 = unlimited)');
}

// Extract --log-level flag (supports both --log-level and --loglevel, plus LOG_LEVEL env var)
const LOG_LEVEL_NAMES = ['debug', 'info', 'notice', 'warn', 'error'] as const;
const logLevelIdx = args.indexOf('--log-level');
const loglevelIdx = args.indexOf('--loglevel');
let logLevelValue: string | undefined;
if (logLevelIdx !== -1) {
  logLevelValue = parseEnumFlag('--log-level', logLevelIdx, LOG_LEVEL_NAMES);
} else if (loglevelIdx !== -1) {
  logLevelValue = parseEnumFlag('--loglevel', loglevelIdx, LOG_LEVEL_NAMES);
} else if (process.env.LOG_LEVEL) {
  const envValue = process.env.LOG_LEVEL;
  if (!LOG_LEVEL_NAMES.includes(envValue.toLowerCase() as (typeof LOG_LEVEL_NAMES)[number])) {
    console.error(`Invalid LOG_LEVEL value "${envValue}": expected one of ${LOG_LEVEL_NAMES.join(', ')}.`);
    process.exit(2);
  }
  logLevelValue = envValue;
}
const effectiveLogLevel = logLevelValue ? parseLogLevel(logLevelValue) : LogLevel.INFO;

// ── Journal flags ────────────────────────────────────────────────────────────

// Extract --journal-dir flag (JSONL run file directory)
const journalDirIdx = args.indexOf('--journal-dir');
let journalDirValue: string | undefined;
if (journalDirIdx !== -1) {
  journalDirValue = requireFlagValue('--journal-dir', journalDirIdx, '<dir>');
}

// Extract --journal-name flag (override JSONL output filename)
const journalNameIdx = args.indexOf('--journal-name');
let journalNameValue: string | undefined;
if (journalNameIdx !== -1) {
  journalNameValue = requireFlagValue('--journal-name', journalNameIdx, '<name>');
}

// --quiet flag (boolean: suppress strategy + engine stdout, keep report box)
const quietIdx = args.indexOf('--quiet');
const quietValue = quietIdx !== -1;

// JSONL tier flags (consistent --jsonl-* family)
const jsonlNoneIdx = args.indexOf('--jsonl-none');
const noJournalIdx = args.indexOf('--no-journal'); // deprecated alias
const jsonlNoneValue = jsonlNoneIdx !== -1 || noJournalIdx !== -1;
const jsonlTradesIdx = args.indexOf('--jsonl-trades');
const jsonlTradesValue = jsonlTradesIdx !== -1;
const jsonlFullIdx = args.indexOf('--jsonl-full');
const jsonlFullValue = jsonlFullIdx !== -1;
const journalTiers: string[] = [];
if (jsonlNoneValue) journalTiers.push('--jsonl-none');
if (jsonlTradesValue) journalTiers.push('--jsonl-trades');
if (jsonlFullValue) journalTiers.push('--jsonl-full');
if (journalTiers.length > 1) {
  console.error(`Conflicting journal tier options: ${journalTiers.join(', ')}. Choose one of --jsonl-none, --jsonl-trades, --jsonl-full.`);
  process.exit(2);
}

// --jsonl-level (replaces --journal-level; both accepted)
const JSONL_LEVEL_NAMES = ['debug', 'info', 'notice', 'warn', 'error'] as const;
const jsonlLevelIdx = args.indexOf('--jsonl-level');
const journalLevelIdx = args.indexOf('--journal-level'); // deprecated alias
let jsonlLevelValue: string | undefined;
if (jsonlLevelIdx !== -1) {
  jsonlLevelValue = parseEnumFlag('--jsonl-level', jsonlLevelIdx, JSONL_LEVEL_NAMES);
} else if (journalLevelIdx !== -1) {
  jsonlLevelValue = parseEnumFlag('--journal-level', journalLevelIdx, JSONL_LEVEL_NAMES);
}

// Extract --summary-json flag (boolean: print machine-readable summary block)
const summaryJsonIdx = args.indexOf('--summary-json');
const summaryJsonValue = summaryJsonIdx !== -1;

// --snapshot-freq (daily | monthly)
const SNAPSHOT_FREQ_NAMES = ['daily', 'monthly'] as const;
const snapshotFreqIdx = args.indexOf('--snapshot-freq');
let snapshotFreqValue: 'daily' | 'monthly' | undefined;
if (snapshotFreqIdx !== -1) {
  snapshotFreqValue = parseEnumFlag('--snapshot-freq', snapshotFreqIdx, SNAPSHOT_FREQ_NAMES) as 'daily' | 'monthly';
}

// --input name=value (repeatable; name is the input title or registered id)
const inputOverrides: Record<string, string> = {};
const inputFlagPositions: number[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] !== '--input') continue;
  const raw = args[i + 1];
  if (raw === undefined) {
    console.error('Error: --input requires name=value');
    process.exit(2);
  }
  const eq = raw.indexOf('=');
  if (eq <= 0) {
    console.error(`Invalid --input "${raw}": expected name=value`);
    process.exit(2);
  }
  inputOverrides[raw.slice(0, eq).trim()] = raw.slice(eq + 1);
  inputFlagPositions.push(i, i + 1);
}

// Remove named flags and their values from args to get clean positional args
const flagPositions = new Set<number>();
for (const [idx] of [[rendererIdx], [symbolIdx], [adapterIdx], [timeframeIdx], [barsIdx], [fileIdx], [fillFileIdx], [fromIdx], [toIdx], [pollIdx], [maxPollsIdx], [logLevelIdx], [loglevelIdx], [journalDirIdx], [journalNameIdx], [jsonlLevelIdx], [journalLevelIdx], [snapshotFreqIdx]]) {
  if (idx !== -1) { flagPositions.add(idx); flagPositions.add(idx + 1); }
}
for (const pos of inputFlagPositions) flagPositions.add(pos);
// Boolean flags take no value — remove only the flag itself
for (const idx of [quietIdx, jsonlNoneIdx, noJournalIdx, jsonlTradesIdx, jsonlFullIdx, summaryJsonIdx]) {
  if (idx !== -1) flagPositions.add(idx);
}
const cleanArgs = args.filter((_, i) => !flagPositions.has(i));

const subcommand = cleanArgs[0] || 'run1';

if (subcommand === '--help' || subcommand === '-h') {
  console.log(`QuantScript CLI

Usage:
  quantscript run1 <file.qs> [options]    Execute script once and exit

run1 options:
  --symbol <ticker>       Override symbol from candles() declaration
  --timeframe <tf>        Override timeframe from candles() declaration
  --bars <count>          Override bar count from candles() declaration
  --adapter <name>        Override data provider
  --file <path>           Override data file (auto-detects csv/parquet from extension), cwd-relative
  --fill-file <path>      Override CSV/Parquet intrabar fill file, cwd-relative
  --from <unix-secs>      Override window start (from_timestamp); YYYY-MM-DD is rejected
  --to <unix-secs>        Override window end (to_timestamp); YYYY-MM-DD is rejected
  --renderer <name>       Use a specific renderer (e.g., json)
  --poll <seconds>        Polling interval in seconds
  --max-polls <count>     Max polling iterations (0 = unlimited)
  --log-level <level>     Console log level (debug, info, notice, warn, error; default: info)
  --quiet                 Suppress strategy and engine stdout (report box still prints)
  --journal-dir <dir>     Directory for JSONL journal run files (default: .qs/runs)
  --journal-name <name>   Override JSONL output filename (e.g. "my-strategy_a3f71c.jsonl")
  --jsonl-none            Do not write a JSONL journal file
  --jsonl-trades          Include trade/order/position events in the JSONL journal
  --jsonl-full            Include ALL events in the JSONL journal (legacy behavior)
  --jsonl-level <level>   Minimum severity for JSONL journal entries (default: info)
  --snapshot-freq <freq>  Account snapshot frequency: daily (default) or monthly
  --summary-json          Print machine-readable summary JSON after the report
  --input <name=value>    Override a script input (repeatable; name is the input
                          title or its id, e.g. --input "Fast Length=20")

Notes:
  run1: Executes once and exits. If mode({ type: "live" }), auto-downgrades to forwardtest (SimBroker).
        Live execution (real broker connections, quote streams, polling loops) is
        provided by the separate @quantscript/live-brokers CLI (quantscript-live).
  Journal: each run1 writes a JSONL event file to .qs/runs/ (default: summary only; see --jsonl-* flags).
`);
  process.exit(0);
}

switch (subcommand) {
  case 'run1':
    // Reject unknown options instead of silently dropping them. A typo such as
    // --fromm (for --from) or --timefrm leaves the token in cleanArgs, where it
    // used to be ignored: the run then succeeded with the default window / data,
    // which is easy to miss and breaks reproducibility.
    const unknownOption = cleanArgs.slice(2).find((a) => a.startsWith('-'));
    if (unknownOption) {
      const optionName = unknownOption.split('=')[0];
      if ((BOOLEAN_FLAGS as readonly string[]).includes(optionName) && unknownOption.includes('=')) {
        console.error(`Invalid ${optionName}: flag takes no value.`);
        process.exit(2);
      }
      console.error(`Unknown option "${optionName}". Run "quantscript run1 --help" to list supported options.`);
      process.exit(2);
    }
    // Stray non-option tokens after the script (e.g. a flag value left behind
    // by a typo) used to be ignored too; reject them the same way.
    const unexpectedArgument = cleanArgs.slice(2).find((a) => !a.startsWith('-'));
    if (unexpectedArgument) {
      console.error(`Unexpected argument "${unexpectedArgument}". Run "quantscript run1 --help" to list supported options.`);
      process.exit(2);
    }
    if (cleanArgs.length < 2) {
      console.error('Usage: quantscript run1 <file.qs> [--symbol <ticker>] [--timeframe <tf>] [--bars <count>] [--adapter <name>] [--renderer <name>] [--poll <seconds>] [--max-polls <count>] [--input <name=value>]...');
      process.exit(1);
    }
    run1Command(cleanArgs[1], {
      renderer: rendererName,
      symbol: symbolName,
      provider: adapterName,
      timeframe: timeframeName,
      barCount: barCount,
      file: fileValue,
      fillFile: fillFileValue,
      from: fromValue,
      to: toValue,
      logLevel: effectiveLogLevel,
      pollInterval: pollInterval,
      maxPolls: maxPollsValue,
      journalDir: journalDirValue,
      journalName: journalNameValue,
      quiet: quietValue,
      jsonlNone: jsonlNoneValue,
      jsonlTrades: jsonlTradesValue,
      jsonlFull: jsonlFullValue,
      jsonlLevel: jsonlLevelValue,
      snapshotFreq: snapshotFreqValue,
      summaryJson: summaryJsonValue,
      inputOverrides: Object.keys(inputOverrides).length > 0 ? inputOverrides : undefined,
    });
    break;
  default:
    console.error(`Unknown subcommand: ${subcommand}`);
    console.error('Available: run1');
    process.exit(1);
}
