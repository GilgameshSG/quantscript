// ── QuantScript — SimCandle Data Adapter ─────────────────────────────────────
// Generates simulated OHLCV candle data following the TwelveData API payload format.
// No API key required. No network calls. Pure computation.
//
// Uses Geometric Brownian Motion (GBM) with symbol-calibrated parameters
// to produce realistic price series. Supports seeding from an input candle
// so generated data continues naturally from existing data.
//
// Response format mirrors TwelveData's time_series endpoint:
// {
//   meta: { symbol, interval, currency, exchange_timezone, exchange, type },
//   values: [{ datetime, open, high, low, close, volume }],
//   status: "ok"
// }

import type { Candle, CandleSeries, Instrument } from '../types.ts';
import type { CandleAdapter, CandleFetchOptions, DataCapability } from '@quantscript/data';
import { LogLevel, type LogTag } from '../logger.ts';

// ── Public Types ────────────────────────────────────────────────────────────

/** Intervals accepted by SimCandle (matches TwelveData intervals). */
export type SimCandleInterval =
  | '1min' | '5min' | '15min' | '30min' | '45min'
  | '1h'   | '2h'   | '4h'    | '8h'
  | '1day' | '1week' | '1month';

const AVAILABLE_INTERVALS: SimCandleInterval[] = [
  '1min', '5min', '15min', '30min', '45min',
  '1h', '2h', '4h', '8h',
  '1day', '1week', '1month',
];

/** Default PRNG seed used when the caller does not supply one. Ensures deterministic output. */
const DEFAULT_SEED = 31415926;

const AVAILABLE_SYMBOLS: Instrument[] = [
  // Crypto
  { symbol: 'BTC/USD',   assetClass: 'CRYPTO',      displayName: 'Bitcoin',          currency: 'USD', exchange: 'Binance' },
  { symbol: 'ETH/USD',   assetClass: 'CRYPTO',      displayName: 'Ethereum',         currency: 'USD', exchange: 'Binance' },
  // Commodities
  { symbol: 'XAU/USD',   assetClass: 'COMMODITIES', displayName: 'Gold',             currency: 'USD' },
  { symbol: 'XAG/USD',   assetClass: 'COMMODITIES', displayName: 'Silver',           currency: 'USD' },
  { symbol: 'UKOIL/USD', assetClass: 'COMMODITIES', displayName: 'UK Oil (Brent)',   currency: 'USD' },
  { symbol: 'USOIL/USD', assetClass: 'COMMODITIES', displayName: 'US Oil (WTI)',     currency: 'USD' },
  // Stocks
  { symbol: 'AAPL',      assetClass: 'STOCKS',      displayName: 'Apple',            currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'META',      assetClass: 'STOCKS',      displayName: 'Meta',             currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'NVDA',      assetClass: 'STOCKS',      displayName: 'Nvidia',           currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'TSLA',      assetClass: 'STOCKS',      displayName: 'Tesla',            currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'MSFT',      assetClass: 'STOCKS',      displayName: 'Microsoft',        currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'AMZN',      assetClass: 'STOCKS',      displayName: 'Amazon',           currency: 'USD', exchange: 'NASDAQ' },
  // ETFs (quant favorites)
  { symbol: 'SPY',       assetClass: 'STOCKS',      displayName: 'SPDR S&P 500 ETF', currency: 'USD', exchange: 'NYSE' },
  { symbol: 'QQQ',       assetClass: 'STOCKS',      displayName: 'Invesco QQQ (Nasdaq 100)', currency: 'USD', exchange: 'NASDAQ' },
  { symbol: 'IWM',       assetClass: 'STOCKS',      displayName: 'iShares Russell 2000', currency: 'USD', exchange: 'NYSE' },
  { symbol: 'DIA',       assetClass: 'STOCKS',      displayName: 'SPDR Dow Jones',   currency: 'USD', exchange: 'NYSE' },
  { symbol: 'GLD',       assetClass: 'STOCKS',      displayName: 'SPDR Gold Shares', currency: 'USD', exchange: 'NYSE' },
  { symbol: 'TLT',       assetClass: 'STOCKS',      displayName: 'iShares 20+ Yr Treasury', currency: 'USD', exchange: 'NYSE' },
  { symbol: 'ARKK',      assetClass: 'STOCKS',      displayName: 'ARK Innovation',   currency: 'USD', exchange: 'NYSE' },
  // Volatility
  { symbol: 'VIX',       assetClass: 'INDICES',     displayName: 'CBOE Volatility Index', currency: 'USD' },
  // Indices
  { symbol: 'US500USD',  assetClass: 'INDICES',     displayName: 'S&P 500',          currency: 'USD' },
  { symbol: 'WS30USD',   assetClass: 'INDICES',     displayName: 'Dow Jones',        currency: 'USD' },
  { symbol: 'JP225USD',  assetClass: 'INDICES',     displayName: 'Nikkei 225',       currency: 'USD' },
  // Forex
  { symbol: 'EUR/USD',   assetClass: 'FOREX',       displayName: 'Euro / US Dollar', currency: 'USD' },
  { symbol: 'USD/JPY',   assetClass: 'FOREX',       displayName: 'US Dollar / Yen',  currency: 'USD' },
];

export function getAvailableIntervals(): SimCandleInterval[] {
  return [...AVAILABLE_INTERVALS];
}

export function getAvailableSymbols(): Instrument[] {
  return [...AVAILABLE_SYMBOLS];
}

// ── Symbol Price Profiles ───────────────────────────────────────────────────
// Each instrument has calibrated: base price, annual drift, annual volatility,
// and mean volume. These approximate real-world levels.

interface PriceProfile {
  basePrice: number;
  annualDrift: number;
  annualVol: number;
  meanVolume: number;
  volStd: number;
  decimals: number;
}

const PRICE_PROFILES: Record<string, PriceProfile> = {
  // Crypto
  'BTC/USD':   { basePrice: 42000,   annualDrift: 0.40, annualVol: 0.70, meanVolume: 25000,       volStd: 12000,      decimals: 2 },
  'ETH/USD':   { basePrice: 2300,    annualDrift: 0.35, annualVol: 0.80, meanVolume: 180000,      volStd: 80000,      decimals: 2 },
  // Commodities
  'XAU/USD':   { basePrice: 2050,    annualDrift: 0.10, annualVol: 0.14, meanVolume: 180000,      volStd: 60000,      decimals: 2 },
  'XAG/USD':   { basePrice: 24,      annualDrift: 0.08, annualVol: 0.22, meanVolume: 90000,       volStd: 35000,      decimals: 3 },
  'UKOIL/USD': { basePrice: 82,      annualDrift: 0.05, annualVol: 0.30, meanVolume: 350000,      volStd: 120000,     decimals: 2 },
  'USOIL/USD': { basePrice: 78,      annualDrift: 0.05, annualVol: 0.32, meanVolume: 420000,      volStd: 150000,     decimals: 2 },
  // Stocks
  'AAPL':      { basePrice: 195,     annualDrift: 0.18, annualVol: 0.28, meanVolume: 55000000,    volStd: 18000000,   decimals: 2 },
  'META':      { basePrice: 380,     annualDrift: 0.22, annualVol: 0.38, meanVolume: 22000000,    volStd: 8000000,    decimals: 2 },
  'NVDA':      { basePrice: 480,     annualDrift: 0.45, annualVol: 0.55, meanVolume: 45000000,    volStd: 18000000,   decimals: 2 },
  'TSLA':      { basePrice: 250,     annualDrift: 0.30, annualVol: 0.65, meanVolume: 120000000,   volStd: 50000000,   decimals: 2 },
  'MSFT':      { basePrice: 420,     annualDrift: 0.20, annualVol: 0.28, meanVolume: 28000000,    volStd: 9000000,    decimals: 2 },
  'AMZN':      { basePrice: 155,     annualDrift: 0.22, annualVol: 0.35, meanVolume: 65000000,    volStd: 22000000,   decimals: 2 },
  // ETFs
  'SPY':       { basePrice: 480,     annualDrift: 0.12, annualVol: 0.18, meanVolume: 85000000,    volStd: 25000000,   decimals: 2 },
  'QQQ':       { basePrice: 420,     annualDrift: 0.15, annualVol: 0.22, meanVolume: 55000000,    volStd: 18000000,   decimals: 2 },
  'IWM':       { basePrice: 205,     annualDrift: 0.10, annualVol: 0.24, meanVolume: 32000000,    volStd: 10000000,   decimals: 2 },
  'DIA':       { basePrice: 395,     annualDrift: 0.10, annualVol: 0.16, meanVolume: 4500000,     volStd: 1500000,    decimals: 2 },
  'GLD':       { basePrice: 195,     annualDrift: 0.10, annualVol: 0.14, meanVolume: 8500000,     volStd: 2800000,    decimals: 2 },
  'TLT':       { basePrice: 95,      annualDrift: -0.02, annualVol: 0.15, meanVolume: 38000000,   volStd: 12000000,   decimals: 2 },
  'ARKK':      { basePrice: 55,      annualDrift: -0.08, annualVol: 0.55, meanVolume: 12000000,   volStd: 5000000,    decimals: 2 },
  // Volatility (VIX is mean-reverting around 18–22)
  'VIX':       { basePrice: 20,      annualDrift: -0.01, annualVol: 0.65, meanVolume: 0,          volStd: 0,          decimals: 2 },
  // Indices
  'US500USD':  { basePrice: 4800,    annualDrift: 0.12, annualVol: 0.18, meanVolume: 3500000000,  volStd: 800000000,  decimals: 2 },
  'WS30USD':   { basePrice: 38000,   annualDrift: 0.10, annualVol: 0.16, meanVolume: 280000000,   volStd: 80000000,   decimals: 2 },
  'JP225USD':  { basePrice: 33000,   annualDrift: 0.08, annualVol: 0.20, meanVolume: 1200000000,  volStd: 400000000,  decimals: 2 },
  // Forex
  'EUR/USD':   { basePrice: 1.085,   annualDrift: -0.01, annualVol: 0.065, meanVolume: 500000,    volStd: 150000,     decimals: 5 },
  'USD/JPY':   { basePrice: 148.5,   annualDrift: 0.02,  annualVol: 0.07,  meanVolume: 400000,    volStd: 120000,     decimals: 3 },
};

// ── TwelveData-Compatible Response Types ────────────────────────────────────

interface TwelveDataMeta {
  symbol: string;
  interval: string;
  currency: string;
  exchange_timezone: string;
  exchange: string;
  mic_code?: string;
  type: string;
}

interface TwelveDataBar {
  datetime: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume?: string;
}

export interface SimCandleResponse {
  meta: TwelveDataMeta;
  values: TwelveDataBar[];
  status: string;
  /** Index into `values` of the bar that is still forming (if any). */
  incompleteIdx?: number;
}

// ── Options ─────────────────────────────────────────────────────────────────

/** Options for {@link generateCandles}. */
export interface SimCandleOptions {
  /** Symbol (e.g. `"BTC/USD"`, `"AAPL"`, `"EUR/USD"`). */
  symbol: string;

  /** Bar interval. Default: `"1day"`. */
  interval?: SimCandleInterval;

  /** Number of candles to generate (1–5000). Default: 500. */
  outputsize?: number;

  /**
   * Optional seed candle. When provided, generated data starts from this candle's
   * close price and continues from its timestamp + one interval.
   * Useful for generating realistic continuation data from existing chart data.
   */
  seedCandle?: Candle;

  /**
   * Optional end timestamp (Unix seconds). When provided, generated candles
   * end at this time and go backward by `outputsize` bars. Useful for fetching
   * historical data for a specific time window instead of "ending at now".
   * Snapped to the nearest bar boundary for deterministic output.
   */
  endTime?: number;

  /**
   * Optional target end price. When provided alongside `endTime`, the generator
   * walks GBM backward from this price so that the last generated bar's close
   * connects seamlessly to this price as the "next open".
   * Used for history fetches to eliminate price gaps at the boundary.
   */
  endPrice?: number;

  /**
   * Numeric seed for the PRNG. Output is always deterministic — when omitted,
   * a hardcoded default seed (31415926) is used so results are reproducible.
   */
  seed?: number;

  /** Optional log callback for diagnostic messages. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;

  /**
   * When true, the generator produces `outputsize - 1` completed bars plus
   * one incomplete "current" bar at the snapped bar boundary.
   * Only applies to the default (no endTime) forward-walk path.
   * Default: false (all bars completed).
   */
  live?: boolean;
}

// ── PRNG ────────────────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGaussian(rng: () => number): () => number {
  return function () {
    const u1 = rng() || 1e-10;
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

// ── Interval → Seconds ──────────────────────────────────────────────────────

function intervalToSeconds(interval: SimCandleInterval): number {
  const map: Record<SimCandleInterval, number> = {
    '1min': 60, '5min': 300, '15min': 900, '30min': 1800, '45min': 2700,
    '1h': 3600, '2h': 7200, '4h': 14400, '8h': 28800,
    '1day': 86400, '1week': 604800, '1month': 2592000, // 30-day month
  };
  return map[interval];
}

function intervalToAssetType(symbol: string): string {
  const profile = PRICE_PROFILES[symbol];
  if (!profile) return 'stock';
  if (symbol.includes('/')) {
    if (symbol.startsWith('EUR') || symbol.startsWith('GBP') || symbol.startsWith('USD') || symbol.startsWith('AUD') || symbol.startsWith('NZD') || symbol.startsWith('CAD') || symbol.startsWith('CHF')) return 'forex';
    return 'crypto';
  }
  if (symbol.includes('OIL') || symbol.startsWith('XAU') || symbol.startsWith('XAG')) return 'commodity';
  if (symbol === 'VIX' || symbol.startsWith('US') || symbol.startsWith('WS') || symbol.startsWith('JP') || symbol.startsWith('UK')) return 'index';
  return 'stock';
}

// ── Backward Walk ──────────────────────────────────────────────────────────

/**
 * Generate candles by walking GBM backward from a known end price.
 * The last bar's close, after applying gap noise, connects seamlessly to `endPrice`.
 * Consumes the same number of PRNG calls per bar as the forward walk.
 */
function generateBackwardBars(
  endPrice: number,
  startTime: number,
  outputsize: number,
  barSec: number,
  interval: SimCandleInterval,
  profile: PriceProfile,
  drift: number,
  vol: number,
  gaussian: () => number,
): TwelveDataBar[] {
  const subSteps = 6;
  const dt = barSec / (365.25 * 24 * 3600);
  const subDt = dt / subSteps;
  const subDrift = (profile.annualDrift - 0.5 * profile.annualVol * profile.annualVol) * subDt;
  const subVol = profile.annualVol * Math.sqrt(subDt);
  const d = profile.decimals;

  const bars: TwelveDataBar[] = new Array(outputsize);
  let price = endPrice; // this is the "next open" that bar[count-1] must connect to

  for (let i = outputsize - 1; i >= 0; i--) {
    // 1. Reverse the gap noise: price = prevClose such that prevClose * (1 + noise) = nextOpen
    const gapNoise = gaussian() * 0.0005;
    const close = price / (1 + gapNoise);

    // 2. Reverse the intra-bar sub-steps: walk backward from close to get open
    let current = close;
    let high = current;
    let low = current;

    for (let s = 0; s < subSteps; s++) {
      // Reverse: divide by exp(subDrift + subVol * Z) to go backward
      current /= Math.exp(subDrift + subVol * gaussian());
      high = Math.max(high, current);
      low = Math.min(low, current);
    }

    const open = current;
    price = open; // for next iteration (walking to earlier bar)

    // 3. Volume: same forward formula (deterministic with current PRNG state)
    let volume = 0;
    if (profile.meanVolume > 0) {
      const logMean = Math.log(profile.meanVolume) - 0.5 * (profile.volStd / profile.meanVolume) ** 2;
      const logStd = profile.volStd / profile.meanVolume;
      volume = Math.max(1, Math.round(Math.exp(logMean + logStd * gaussian())));
    }

    const time = startTime + i * barSec;
    const datetime = formatDatetime(time, interval);

    bars[i] = {
      datetime,
      open:  roundTo(open, d).toFixed(d),
      high:  roundTo(high, d).toFixed(d),
      low:   roundTo(low, d).toFixed(d),
      close: roundTo(close, d).toFixed(d),
      volume: String(volume),
    };
  }

  return bars;
}

// ── Generator ───────────────────────────────────────────────────────────────

/**
 * Generate simulated OHLCV candles following the TwelveData time_series response format.
 *
 * ```ts
 * // Basic usage
 * const response = generateCandles({ symbol: 'BTC/USD', interval: '1h', outputsize: 200 });
 *
 * // With seed candle (continue from existing data)
 * const lastCandle = existingCandles[existingCandles.length - 1];
 * const response = generateCandles({ symbol: 'AAPL', seedCandle: lastCandle });
 *
 * // Deterministic (for tests)
 * const response = generateCandles({ symbol: 'TSLA', seed: 42 });
 * ```
 */
export function generateCandles(options: SimCandleOptions): SimCandleResponse {
  const symbol = options.symbol;
  const interval = options.interval ?? '1day';
  const outputsize = Math.max(1, Math.min(5000, options.outputsize ?? 500));

  // Get price profile (fall back to reasonable defaults for unknown symbols)
  const profile = PRICE_PROFILES[symbol] ?? {
    basePrice: 100,
    annualDrift: 0.10,
    annualVol: 0.30,
    meanVolume: 1000000,
    volStd: 300000,
    decimals: 2,
  };

  // Initialize PRNG (always deterministic; uses DEFAULT_SEED if caller did not supply one)
  const rng = mulberry32(options.seed ?? DEFAULT_SEED);
  const gaussian = makeGaussian(rng);

  // Determine starting conditions
  const barSec = intervalToSeconds(interval);
  let startTime: number;
  let startPrice: number;
  let snappedNow: number | undefined;

  if (options.seedCandle) {
    startPrice = options.seedCandle.close;
    startTime = options.seedCandle.time + barSec;
  } else if (options.endPrice != null && options.endTime && options.endTime > 0) {
    // Backward walk: generate candles ending at endTime, with the last bar's
    // close connecting seamlessly to endPrice (the first existing candle's open).
    const snappedEnd = Math.floor(options.endTime / barSec) * barSec;
    startTime = snappedEnd - outputsize * barSec;
    startPrice = options.endPrice; // used as anchor for backward walk
  } else if (options.endTime && options.endTime > 0) {
    // End at the specified time (used for history fetches targeting a specific window)
    // Snap to bar boundary for deterministic timestamps
    const snappedEnd = Math.floor(options.endTime / barSec) * barSec;
    startTime = snappedEnd - outputsize * barSec;
    startPrice = profile.basePrice;
  } else {
    // Start ~outputsize bars ago from now
    // Snap to bar boundary so loading within the same bar period is deterministic
    const now = Math.floor(Date.now() / 1000);
    snappedNow = Math.floor(now / barSec) * barSec;
    startTime = snappedNow - outputsize * barSec;
    startPrice = profile.basePrice;
  }

  // GBM parameters
  const dt = barSec / (365.25 * 24 * 3600);
  const drift = (profile.annualDrift - 0.5 * profile.annualVol * profile.annualVol) * dt;
  const vol = profile.annualVol * Math.sqrt(dt);

  // Generate bars
  const values: TwelveDataBar[] = [];
  let price = startPrice;
  let incompleteIdx: number | undefined;

  // Backward walk mode: generate candles in reverse from endPrice
  if (options.endPrice != null && options.endTime && options.endTime > 0 && !options.seedCandle) {
    const backwardBars = generateBackwardBars(
      options.endPrice, startTime, outputsize, barSec, interval,
      profile, drift, vol, gaussian,
    );
    values.push(...backwardBars);
  } else {
    // Forward walk (default)
    // Reserve one slot for the incomplete "current" bar only when live mode is requested
    const completedBars = (snappedNow != null && options.live) ? outputsize - 1 : outputsize;
    for (let i = 0; i < completedBars; i++) {
    const time = startTime + i * barSec;
    const datetime = formatDatetime(time, interval);

    // Open: slight gap from previous close
    const gapNoise = gaussian() * 0.0005;
    const open = price * (1 + gapNoise);

    // Intra-bar simulation: 6 sub-steps for realistic H/L/C
    let high = open, low = open, current = open;
    const subSteps = 6;
    const subDt = dt / subSteps;
    const subDrift = (profile.annualDrift - 0.5 * profile.annualVol * profile.annualVol) * subDt;
    const subVol = profile.annualVol * Math.sqrt(subDt);

    for (let s = 0; s < subSteps; s++) {
      current *= Math.exp(subDrift + subVol * gaussian());
      high = Math.max(high, current);
      low = Math.min(low, current);
    }

    const close = current;
    price = close;

    // Volume: log-normal distribution (skip for indices with no traded volume like VIX)
    let volume = 0;
    if (profile.meanVolume > 0) {
      const logMean = Math.log(profile.meanVolume) - 0.5 * (profile.volStd / profile.meanVolume) ** 2;
      const logStd = profile.volStd / profile.meanVolume;
      volume = Math.max(1, Math.round(Math.exp(logMean + logStd * gaussian())));
    }

    const d = profile.decimals;
    values.push({
      datetime,
      open:  roundTo(open, d).toFixed(d),
      high:  roundTo(high, d).toFixed(d),
      low:   roundTo(low, d).toFixed(d),
      close: roundTo(close, d).toFixed(d),
      volume: String(volume),
    });
  }

    // Incomplete "current" bar at the snapped bar boundary (live mode only)
    if (snappedNow != null && options.live) {
      const incompleteTime = snappedNow;
      const datetime = formatDatetime(incompleteTime, interval);
      const gapNoise = gaussian() * 0.0005;
      const open = price * (1 + gapNoise);
      let high = open, low = open, current = open;
      const subSteps = 6;
      const subDt = dt / subSteps;
      const subDrift = (profile.annualDrift - 0.5 * profile.annualVol * profile.annualVol) * subDt;
      const subVol = profile.annualVol * Math.sqrt(subDt);
      for (let s = 0; s < subSteps; s++) {
        current *= Math.exp(subDrift + subVol * gaussian());
        high = Math.max(high, current);
        low = Math.min(low, current);
      }
      const close = current;
      let volume = 0;
      if (profile.meanVolume > 0) {
        const logMean = Math.log(profile.meanVolume) - 0.5 * (profile.volStd / profile.meanVolume) ** 2;
        const logStd = profile.volStd / profile.meanVolume;
        volume = Math.max(1, Math.round(Math.exp(logMean + logStd * gaussian())));
      }
      const d = profile.decimals;
      values.push({
        datetime,
        open:  roundTo(open, d).toFixed(d),
        high:  roundTo(high, d).toFixed(d),
        low:   roundTo(low, d).toFixed(d),
        close: roundTo(close, d).toFixed(d),
        volume: String(volume),
      });
      // Mark the last bar as incomplete
      incompleteIdx = values.length - 1;
    }
  } // end of forward walk else block

  // Build meta (TwelveData format)
  const known = AVAILABLE_SYMBOLS.find(s => s.symbol === symbol);
  const meta: TwelveDataMeta = {
    symbol,
    interval,
    currency: profile.basePrice < 10 ? 'USD' : 'USD', // forex also USD-denominated
    exchange_timezone: 'UTC',
    exchange: known?.exchange ?? 'Simulated',
    type: intervalToAssetType(symbol),
  };

  const response: SimCandleResponse = { meta, values, status: 'ok' };
  if (incompleteIdx != null) response.incompleteIdx = incompleteIdx;

  if (options.log) {
    options.log(
      `[SimCandle] Generated ${outputsize} bars for ${symbol} ${interval} ` +
      `(price range: ${roundTo(Math.min(...values.map(v => parseFloat(v.low))), 2)} – ` +
      `${roundTo(Math.max(...values.map(v => parseFloat(v.high))), 2)})`,
      LogLevel.INFO,
    );
  }

  return response;
}

// ── Convert to CandleSeries ─────────────────────────────────────────────────

/**
 * Generate candles and convert to CandleSeries (the standard adapter output).
 * This is the main entry point for interpreter integration.
 */
export function fetchCandles(options: SimCandleOptions): CandleSeries {
  const response = generateCandles(options);
  const interval = options.interval ?? '1day';
  const isIntraday = !interval.endsWith('day') && !interval.endsWith('week') && !interval.endsWith('month');

  const candles: Candle[] = [];
  for (let i = 0; i < response.values.length; i++) {
    const bar = response.values[i];
    const time = parseTimestamp(bar.datetime, isIntraday);
    if (time === null) continue;
    const candle: Candle = {
      time,
      open:   parseFloat(bar.open),
      high:   parseFloat(bar.high),
      low:    parseFloat(bar.low),
      close:  parseFloat(bar.close),
      volume: bar.volume != null ? parseFloat(bar.volume) : null,
    };
    if (response.incompleteIdx === i) {
      candle.incomplete = true;
    }
    candles.push(candle);
  }

  candles.sort((a, b) => a.time - b.time);

  const known = AVAILABLE_SYMBOLS.find(s => s.symbol === options.symbol);
  const instrument: Instrument = known ?? {
    symbol: options.symbol,
    displayName: options.symbol,
    assetClass: 'STOCKS',
    currency: 'USD',
  };

  return {
    instrument,
    timeframe: interval,
    source: 'simcandle',
    candles,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

// ── Timestamp Parsing (same logic as TwelveData adapter) ────────────────────

function parseTimestamp(datetime: string, _isIntraday: boolean): number | null {
  const naiveStr = datetime.includes(' ')
    ? datetime.replace(' ', 'T')
    : datetime + 'T00:00:00';
  const ms = Date.parse(naiveStr + 'Z');
  if (Number.isNaN(ms)) return null;
  return Math.floor(ms / 1000);
}

// ── DateTime Formatting ─────────────────────────────────────────────────────

function formatDatetime(unixSeconds: number, interval: SimCandleInterval): string {
  const d = new Date(unixSeconds * 1000);
  const isIntraday = !interval.endsWith('day') && !interval.endsWith('week') && !interval.endsWith('month');

  if (isIntraday) {
    return d.toISOString().replace('T', ' ').replace('.000Z', '');
  }
  return d.toISOString().split('T')[0];
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function roundTo(v: number, d: number): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

// ── Error Class ─────────────────────────────────────────────────────────────

export class SimCandleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimCandleError';
  }
}

// ── CandleAdapter Implementation ────────────────────────────────────────────

/**
 * SimCandle implementation of the CandleAdapter interface.
 * Generates simulated OHLCV data locally — no API key or network required.
 *
 * Follows the TwelveData payload format internally for consistency.
 */
export class SimCandleAdapter implements CandleAdapter {
  readonly id = 'simcandle';
  readonly name = 'Sim OHLC';
  readonly capabilities: ReadonlySet<DataCapability> = new Set(['candles']);

  private log?: (message: string, level: LogLevel, tag?: LogTag) => void;
  private seed?: number;

  constructor(log?: (message: string, level: LogLevel, tag?: LogTag) => void, seed?: number) {
    this.log = log;
    this.seed = seed;
  }

  getAvailableSymbols(): Instrument[] {
    return getAvailableSymbols();
  }

  getAvailableTimeframes(): string[] {
    return getAvailableIntervals();
  }

  async fetchCandles(options: CandleFetchOptions): Promise<CandleSeries> {
    return fetchCandles({
      symbol: options.symbol,
      interval: options.timeframe as SimCandleInterval,
      outputsize: options.limit,
      endTime: options.range.to > 0 ? options.range.to : undefined,
      endPrice: options.endPrice,
      live: options.live,
      seed: this.seed,
      log: this.log,
    });
  }
}
