// ── QuantScript — Data Types ──────────────────────────────────────────────────

import type { CanonicalAssetClass } from './asset-class.ts';

export interface Candle {
  time: number;   // Unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  /**
   * Trading volume for the bar period.
   * - `number`: actual volume (stocks, crypto)
   * - `0`: zero volume reported (valid for some instruments)
   * - `null`: volume not available or not meaningful (forex, CFDs)
   */
  volume: number | null;
  /**
   * Whether this candle is still forming (the current/live bar).
   * Only the most recent bar at the current timeframe boundary may be incomplete.
   * Absent/`false` means the bar is fully closed.  Optional to avoid wasting
   * space on the 99.99 % of bars that are complete.
   */
  incomplete?: boolean;
  /**
   * Whether this candle was just added or updated at the live edge.
   * Set `true` by `appendCandles()` / `updateCandles()`, cleared on `setCandles()` (full reload).
   * Used by `event.onNewCandle()` to distinguish "just arrived" from "historical replay".
   * Absent/`false` for historical bars.
   */
  isCurrent?: boolean;
}

export interface Tick {
  bid: number;
  ask: number;
  /**
   * Tick volume.
   * - `number`: actual volume
   * - `null`: volume not available or not meaningful
   */
  volume: number | null;
  timestamp: number;
}

// ── Asset Class ────────────────────────────────────────────────────────────────

/**
 * Asset class for a data symbol — the canonical lowercase vocabulary shared with
 * the trading model and the symbol catalog. Normalise incoming values with
 * `normalizeAssetClass()` (legacy uppercase labels are still accepted there).
 */
export type AssetClass = CanonicalAssetClass;

// ── Instrument ─────────────────────────────────────────────────────────────────

/**
 * Describes a tradeable instrument — the "what" being charted/traded.
 * Replaces the older `SymbolInfo` with additional fields for currency
 * and exchange context.
 */
export interface Instrument {
  /** API symbol ticker (e.g. `"XAUUSD"`, `"BTC/USD"`, `"AAPL"`). */
  symbol: string;
  /** Human-readable display name (e.g. `"Gold CFD"`, `"Apple"`). */
  displayName: string;
  /** Asset class category. */
  assetClass: AssetClass;
  /** Quote/settlement currency (e.g. `"USD"`, `"EUR"`, `"BTC"`). */
  currency?: string;
  /** Exchange or venue name (e.g. `"NYSE"`, `"Binance"`). */
  exchange?: string;
}

/** @deprecated Use `Instrument` instead. */
export type SymbolInfo = Instrument;

// ── CandleSeries ───────────────────────────────────────────────────────────────

/**
 * A fetched dataset: candles bundled with their instrument context,
 * timeframe, data source, and fetch timestamp.
 *
 * This is the unit of data that flows from adapters → interpreter → FrameModel.
 */
export interface CandleSeries {
  /** The instrument this data describes. */
  instrument: Instrument;
  /** Bar interval (e.g. `"1m"`, `"1h"`, `"1d"`). */
  timeframe: string;
  /** Data provider identifier (e.g. `"twelvedata"`, `"demotrader.net"`). */
  source: string;
  /** Raw OHLCV candle data. */
  candles: Candle[];
  /** Unix timestamp (seconds) when the data was fetched. */
  fetchTime: number;
}
