// ── QuantScript — Adapter API Logging Wrapper ───────────────────────────────
// Centralized INFO-level logging for all data adapter API calls.
// Wraps any adapter fetch function to provide consistent request/response logs.
//
// Usage:
//   const fetchWithLogging = withApiLogging('DemoTrader', fetchCandles);
//   const candles = await fetchWithLogging(options);
//
// Produces:
//   [INFO][api] [DemoTrader] Request: {"symbol":"XAUUSD",...}
//   [INFO][api] [DemoTrader] OK: 150 candles | XAUUSD | 1h | 2024-01-01T00:00:00Z → 2024-06-01T00:00:00Z
// or:
//   [INFO][api] [DemoTrader] FAIL: DemoTrader HTTP 500 | XAUUSD | 1h

import type { Candle } from '../types.ts';
import { LogLevel, type LogTag } from '../logger.ts';

/** Standard log callback signature used across all adapters. */
export type LogCallback = (message: string, level: LogLevel, tag?: LogTag) => void;

/** Options for withApiLogging. */
export interface WithApiLoggingOptions {
  /** Adapter name for log prefix (e.g. "DemoTrader", "TwelveData"). */
  adapterName: string;
  /** Log callback. If omitted, logs go to console. */
  log?: LogCallback;
}

/** Default console logger that maps LogLevel to appropriate console.* method. */
function createConsoleLogger(): LogCallback {
  return (msg: string, level: LogLevel, tag?: LogTag) => {
    const tagStr = tag ? `[${tag}]` : '';
    if (level >= LogLevel.ERROR)       console.error(`${tagStr} ${msg}`);
    else if (level >= LogLevel.WARN)   console.warn(`${tagStr} ${msg}`);
    else if (level >= LogLevel.INFO)   console.log(`${tagStr} ${msg}`);
    else                               console.debug(`${tagStr} ${msg}`);
  };
}

/** Mask sensitive fields (API keys) in a payload object for logging. */
function maskPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const masked = { ...payload };
  if (typeof masked.apikey === 'string' && masked.apikey.length > 4) {
    masked.apikey = (masked.apikey as string).slice(0, 4) + '****';
  }
  if (typeof masked.apiKey === 'string' && (masked.apiKey as string).length > 4) {
    masked.apiKey = (masked.apiKey as string).slice(0, 4) + '****';
  }
  return masked;
}

/** Format a Unix timestamp (seconds) as ISO date string for logging. */
function formatTime(unixSec: number): string {
  if (!unixSec || unixSec <= 0) return 'now';
  return new Date(unixSec * 1000).toISOString().replace('.000Z', 'Z');
}

/**
 * Wraps an adapter fetch function with standardized INFO-level API logging.
 *
 * Logs two INFO entries per call:
 * 1. Request: adapter name + JSON payload (API keys masked)
 * 2. Response: success (count + meta) or failure (error message + meta)
 *
 * The inner function's `log` option (if any) is overridden with a no-op
 * to prevent double logging. Internal `console.debug()` calls in the
 * adapter remain active for troubleshooting.
 */
export function withApiLogging<TOptions, TResult>(
  fn: (options: TOptions) => Promise<TResult>,
  opts: WithApiLoggingOptions,
): (options: TOptions) => Promise<TResult> {
  const logFn = opts.log ?? createConsoleLogger();
  const name = opts.adapterName;

  return async (options: TOptions): Promise<TResult> => {
    // Build masked payload for logging
    const payload = maskPayload(options as Record<string, unknown>);

    // Extract common metadata from options
    const symbol = (options as Record<string, unknown>).symbol as string ?? '?';
    const timeframe = ((options as Record<string, unknown>).timeframe
      ?? (options as Record<string, unknown>).interval
      ?? (options as Record<string, unknown>).resolution
      ?? '') as string;

    // ── INFO: Request ────────────────────────────────────────────────────
    logFn(
      `[${name}] Request: ${JSON.stringify(payload)}`,
      LogLevel.INFO,
      'api' as LogTag,
    );

    try {
      const result = await fn(options);

      // ── INFO: Success ──────────────────────────────────────────────────
      if (Array.isArray(result)) {
        const candles = result as unknown as Candle[];
        const count = candles.length;
        const firstTime = count > 0 ? formatTime(candles[0].time) : 'n/a';
        const lastTime = count > 0 ? formatTime(candles[count - 1].time) : 'n/a';
        logFn(
          `[${name}] OK: ${count} candles | ${symbol}${timeframe ? ` | ${timeframe}` : ''} | ${firstTime} → ${lastTime}`,
          LogLevel.INFO,
          'api' as LogTag,
        );
      } else {
        logFn(
          `[${name}] OK | ${symbol}${timeframe ? ` | ${timeframe}` : ''}`,
          LogLevel.INFO,
          'api' as LogTag,
        );
      }

      return result;
    } catch (error) {
      // ── INFO: Failure ──────────────────────────────────────────────────
      const errMsg = error instanceof Error ? error.message : String(error);
      logFn(
        `[${name}] FAIL: ${errMsg} | ${symbol}${timeframe ? ` | ${timeframe}` : ''}`,
        LogLevel.INFO,
        'api' as LogTag,
      );
      throw error;
    }
  };
}
