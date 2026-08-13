// ── QuantScript — SimCandle Adapter Tests ───────────────────────────────────

import { describe, it, expect } from 'vitest';
import {
  generateCandles,
  fetchCandles,
  getAvailableIntervals,
  getAvailableSymbols,
  SimCandleAdapter,
} from '../src/simcandle/adapter.js';
import type { Candle } from '../src/types.js';

// ── Response Format ─────────────────────────────────────────────────────────

describe('SimCandle response format (TwelveData-compatible)', () => {
  it('returns meta with symbol, interval, currency, exchange, type', () => {
    const resp = generateCandles({ symbol: 'BTC/USD', seed: 42 });
    expect(resp.meta.symbol).toBe('BTC/USD');
    expect(resp.meta.interval).toBe('1day');
    expect(resp.meta.currency).toBe('USD');
    expect(resp.meta.exchange_timezone).toBe('UTC');
    expect(resp.meta.type).toBe('crypto');
  });

  it('returns values array with OHLCV string fields', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 10 });
    expect(resp.values).toHaveLength(10);
    const bar = resp.values[0];
    expect(bar.datetime).toBeDefined();
    expect(typeof bar.open).toBe('string');
    expect(typeof bar.high).toBe('string');
    expect(typeof bar.low).toBe('string');
    expect(typeof bar.close).toBe('string');
    expect(typeof bar.volume).toBe('string');
    expect(parseFloat(bar.open)).toBeGreaterThan(0);
  });

  it('returns status "ok"', () => {
    const resp = generateCandles({ symbol: 'EUR/USD', seed: 42 });
    expect(resp.status).toBe('ok');
  });

  it('VIX meta type is index', () => {
    const resp = generateCandles({ symbol: 'VIX', seed: 42, outputsize: 5 });
    expect(resp.meta.type).toBe('index');
  });

  it('SPY meta type is stock', () => {
    const resp = generateCandles({ symbol: 'SPY', seed: 42, outputsize: 5 });
    expect(resp.meta.type).toBe('stock');
  });
});

// ── Price Realism ───────────────────────────────────────────────────────────

describe('Price realism per instrument', () => {
  it('BTC/USD prices in reasonable crypto range', () => {
    const resp = generateCandles({ symbol: 'BTC/USD', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(1000);   // not absurdly low
    expect(Math.max(...prices)).toBeLessThan(500000);     // not absurdly high
  });

  it('AAPL prices in reasonable stock range', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(10);
    expect(Math.max(...prices)).toBeLessThan(5000);
  });

  it('EUR/USD prices in reasonable forex range', () => {
    const resp = generateCandles({ symbol: 'EUR/USD', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(0.5);
    expect(Math.max(...prices)).toBeLessThan(3);
  });

  it('TSLA prices in reasonable stock range', () => {
    const resp = generateCandles({ symbol: 'TSLA', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(5);
    expect(Math.max(...prices)).toBeLessThan(5000);
  });

  it('XAU/USD prices in reasonable gold range', () => {
    const resp = generateCandles({ symbol: 'XAU/USD', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(100);
    expect(Math.max(...prices)).toBeLessThan(20000);
  });

  it('SPY prices in reasonable ETF range', () => {
    const resp = generateCandles({ symbol: 'SPY', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(50);
    expect(Math.max(...prices)).toBeLessThan(2000);
  });

  it('VIX prices in reasonable volatility index range (10–80)', () => {
    const resp = generateCandles({ symbol: 'VIX', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(1);
    expect(Math.max(...prices)).toBeLessThan(200);
  });

  it('VIX always reports zero volume (index, not traded)', () => {
    const resp = generateCandles({ symbol: 'VIX', seed: 42, outputsize: 50 });
    for (const bar of resp.values) {
      expect(parseInt(bar.volume!)).toBe(0);
    }
  });

  it('QQQ prices in reasonable ETF range', () => {
    const resp = generateCandles({ symbol: 'QQQ', seed: 42, outputsize: 100 });
    const prices = resp.values.map(v => parseFloat(v.close));
    expect(Math.min(...prices)).toBeGreaterThan(50);
    expect(Math.max(...prices)).toBeLessThan(2000);
  });
});

// ── OHLCV Integrity ────────────────────────────────────────────────────────

describe('OHLCV bar integrity', () => {
  it('high >= max(open, close) and low <= min(open, close)', () => {
    const resp = generateCandles({ symbol: 'BTC/USD', seed: 42, outputsize: 200 });
    for (const bar of resp.values) {
      const o = parseFloat(bar.open);
      const h = parseFloat(bar.high);
      const l = parseFloat(bar.low);
      const c = parseFloat(bar.close);
      expect(h).toBeGreaterThanOrEqual(Math.max(o, c));
      expect(l).toBeLessThanOrEqual(Math.min(o, c));
      expect(l).toBeGreaterThan(0);
    }
  });

  it('volume is always positive', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 100 });
    for (const bar of resp.values) {
      expect(parseInt(bar.volume!)).toBeGreaterThan(0);
    }
  });

  it('timestamps are strictly ascending', () => {
    const resp = generateCandles({ symbol: 'TSLA', seed: 42, interval: '1h', outputsize: 50 });
    for (let i = 1; i < resp.values.length; i++) {
      const prev = new Date(resp.values[i - 1].datetime.replace(' ', 'T') + 'Z').getTime();
      const curr = new Date(resp.values[i].datetime.replace(' ', 'T') + 'Z').getTime();
      expect(curr).toBeGreaterThan(prev);
    }
  });

  it('daily interval produces date-only timestamps', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, interval: '1day', outputsize: 5 });
    for (const bar of resp.values) {
      expect(bar.datetime).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('intraday interval produces datetime timestamps', () => {
    const resp = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1h', outputsize: 5 });
    for (const bar of resp.values) {
      expect(bar.datetime).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    }
  });
});

// ── Seed Candle Input ───────────────────────────────────────────────────────

describe('seedCandle input', () => {
  it('continues from seed candle close price', () => {
    const seedCandle = { time: 1700000000, open: 42000, high: 42500, low: 41800, close: 42200, volume: 1000 };
    const resp = generateCandles({ symbol: 'BTC/USD', seedCandle, seed: 42, outputsize: 10 });

    // First generated candle should start after the seed candle
    const firstOpen = parseFloat(resp.values[0].open);
    // Open should be close to seed close (within ~2% gap)
    expect(firstOpen).toBeGreaterThan(seedCandle.close * 0.95);
    expect(firstOpen).toBeLessThan(seedCandle.close * 1.05);
  });

  it('generated timestamps start after seed candle time', () => {
    const seedCandle = { time: 1700000000, open: 100, high: 105, low: 95, close: 102, volume: 500 };
    const series = fetchCandles({ symbol: 'AAPL', seedCandle, seed: 42, interval: '1day', outputsize: 5 });
    expect(series.candles[0].time).toBeGreaterThan(seedCandle.time);
    // Daily candles round to midnight, so gap depends on seed time's intraday offset.
    // Verify the gap is positive and less than 2 days.
    const gap = series.candles[0].time - seedCandle.time;
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThan(172800); // < 2 days
  });
});

// ── endTime Parameter (History Fetch) ────────────────────────────────────────

describe('endTime parameter for history fetching', () => {
  it('generates candles ending at endTime instead of now', () => {
    const endTime = 1700000000; // some past timestamp
    const resp = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 10, endTime });
    // Last candle should be at or just before endTime
    const lastBar = resp.values[resp.values.length - 1];
    const lastTime = new Date(lastBar.datetime.replace(' ', 'T') + 'Z').getTime() / 1000;
    expect(lastTime).toBeLessThanOrEqual(endTime);
    // First candle should be approximately endTime - 10 * 86400
    const firstBar = resp.values[0];
    const firstTime = new Date(firstBar.datetime.replace(' ', 'T') + 'Z').getTime() / 1000;
    const expectedFirst = endTime - 10 * 86400;
    // Allow 1 day tolerance for daily rounding
    expect(Math.abs(firstTime - expectedFirst)).toBeLessThan(86400);
  });

  it('all generated candles have timestamps strictly before endTime', () => {
    const endTime = 1690000000;
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, interval: '1h', outputsize: 20, endTime });
    for (const bar of resp.values) {
      const t = new Date(bar.datetime.replace(' ', 'T') + 'Z').getTime() / 1000;
      expect(t).toBeLessThan(endTime);
    }
  });

  it('endTime + same seed produces identical output (deterministic history)', () => {
    const endTime = 1700000000;
    const a = generateCandles({ symbol: 'SPY', endTime, outputsize: 50 });
    const b = generateCandles({ symbol: 'SPY', endTime, outputsize: 50 });
    expect(a).toEqual(b);
  });

  it('SimCandleAdapter passes range.to as endTime for history fetches', async () => {
    const adapter = new SimCandleAdapter(undefined, 42);
    const beforeTs = 1700000000;
    const series = await adapter.fetchCandles({
      symbol: 'BTC/USD',
      timeframe: '1day',
      range: { from: beforeTs - 10 * 86400, to: beforeTs },
      limit: 10,
    });
    expect(series.candles.length).toBe(10);
    // All candles should be before the requested timestamp
    for (const c of series.candles) {
      expect(c.time).toBeLessThan(beforeTs);
    }
  });
});

// ── Deterministic Output ────────────────────────────────────────────────────

describe('deterministic output with seed', () => {
  it('same seed produces identical output', () => {
    const a = generateCandles({ symbol: 'BTC/USD', seed: 42, outputsize: 50 });
    const b = generateCandles({ symbol: 'BTC/USD', seed: 42, outputsize: 50 });
    expect(a).toEqual(b);
  });

  it('different seeds produce different output', () => {
    const a = generateCandles({ symbol: 'BTC/USD', seed: 42, outputsize: 50 });
    const b = generateCandles({ symbol: 'BTC/USD', seed: 99, outputsize: 50 });
    expect(a.values[0].close).not.toBe(b.values[0].close);
  });

  it('no seed supplied still produces deterministic output (hardcoded default)', () => {
    const a = generateCandles({ symbol: 'SPY', outputsize: 50 });
    const b = generateCandles({ symbol: 'SPY', outputsize: 50 });
    expect(a).toEqual(b);
  });

  it('default seed output differs from explicit seed 42 output', () => {
    const defaultSeed = generateCandles({ symbol: 'AAPL', outputsize: 10 });
    const seed42 = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 10 });
    expect(defaultSeed.values[0].close).not.toBe(seed42.values[0].close);
  });
});

// ── Outputsize ──────────────────────────────────────────────────────────────

describe('outputsize parameter', () => {
  it('respects requested outputsize', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 250 });
    expect(resp.values).toHaveLength(250);
  });

  it('clamps to minimum 1', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 0 });
    expect(resp.values).toHaveLength(1);
  });

  it('clamps to maximum 5000', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 99999 });
    expect(resp.values).toHaveLength(5000);
  });
});

// ── fetchCandles (CandleSeries output) ──────────────────────────────────────

describe('fetchCandles returns CandleSeries', () => {
  it('returns proper CandleSeries with instrument metadata', () => {
    const series = fetchCandles({ symbol: 'BTC/USD', seed: 42, outputsize: 100 });
    expect(series.instrument.symbol).toBe('BTC/USD');
    expect(series.instrument.assetClass).toBe('CRYPTO');
    expect(series.source).toBe('simcandle');
    expect(series.timeframe).toBe('1day');
    expect(series.candles).toHaveLength(100);
  });

  it('candles have correct OHLCV types', () => {
    const series = fetchCandles({ symbol: 'AAPL', seed: 42, outputsize: 10 });
    const c = series.candles[0];
    expect(typeof c.time).toBe('number');
    expect(typeof c.open).toBe('number');
    expect(typeof c.high).toBe('number');
    expect(typeof c.low).toBe('number');
    expect(typeof c.close).toBe('number');
    expect(typeof c.volume).toBe('number');
  });

  it('candles are sorted chronologically', () => {
    const series = fetchCandles({ symbol: 'TSLA', seed: 42, outputsize: 50 });
    for (let i = 1; i < series.candles.length; i++) {
      expect(series.candles[i].time).toBeGreaterThan(series.candles[i - 1].time);
    }
  });
});

// ── Adapter Class ───────────────────────────────────────────────────────────

describe('SimCandleAdapter class', () => {
  it('has correct id and name', () => {
    const adapter = new SimCandleAdapter();
    expect(adapter.id).toBe('simcandle');
    expect(adapter.name).toBe('Sim OHLC');
  });

  it('capabilities include candles', () => {
    const adapter = new SimCandleAdapter();
    expect(adapter.capabilities.has('candles')).toBe(true);
  });

  it('getAvailableSymbols returns instruments', () => {
    const adapter = new SimCandleAdapter();
    const symbols = adapter.getAvailableSymbols();
    expect(symbols.length).toBeGreaterThan(0);
    expect(symbols.find(s => s.symbol === 'BTC/USD')).toBeDefined();
  });

  it('getAvailableTimeframes returns all intervals', () => {
    const adapter = new SimCandleAdapter();
    const tfs = adapter.getAvailableTimeframes();
    expect(tfs).toContain('1min');
    expect(tfs).toContain('1day');
    expect(tfs).toContain('1month');
  });

  it('fetchCandles via CandleAdapter interface works', async () => {
    const adapter = new SimCandleAdapter();
    const series = await adapter.fetchCandles({
      symbol: 'BTC/USD',
      timeframe: '1h',
      range: { from: 0, to: 0 },
      limit: 50,
    });
    expect(series.candles).toHaveLength(50);
    expect(series.source).toBe('simcandle');
  });
});

// ── Available Symbols/Intervals ─────────────────────────────────────────────

describe('available symbols and intervals', () => {
  it('getAvailableSymbols returns all known instruments', () => {
    const symbols = getAvailableSymbols();
    expect(symbols.length).toBeGreaterThanOrEqual(25);
    const btcUsd = symbols.find(s => s.symbol === 'BTC/USD');
    expect(btcUsd).toBeDefined();
    expect(btcUsd?.assetClass).toBe('CRYPTO');
    // Verify new ETF/index symbols are present
    expect(symbols.find(s => s.symbol === 'SPY')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'VIX')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'QQQ')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'IWM')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'DIA')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'TLT')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'GLD')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'MSFT')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'AMZN')).toBeDefined();
    expect(symbols.find(s => s.symbol === 'ARKK')).toBeDefined();
    // Verify VIX asset class
    const vix = symbols.find(s => s.symbol === 'VIX');
    expect(vix?.assetClass).toBe('INDICES');
  });

  it('getAvailableIntervals returns TwelveData-compatible intervals', () => {
    const intervals = getAvailableIntervals();
    expect(intervals).toContain('1min');
    expect(intervals).toContain('5min');
    expect(intervals).toContain('1h');
    expect(intervals).toContain('1day');
    expect(intervals).toContain('1week');
    expect(intervals).toContain('1month');
  });
});

// ── Unknown Symbol Fallback ─────────────────────────────────────────────────

describe('unknown symbol fallback', () => {
  it('generates data for unknown symbols with default profile', () => {
    const resp = generateCandles({ symbol: 'UNKNOWN/USD', seed: 42, outputsize: 20 });
    expect(resp.values).toHaveLength(20);
    const prices = resp.values.map(v => parseFloat(v.close));
    // Default profile uses basePrice=100, so prices should be roughly in that range
    expect(Math.min(...prices)).toBeGreaterThan(10);
    expect(Math.max(...prices)).toBeLessThan(1000);
  });
});

// ── Bar-Boundary Snapping ────────────────────────────────────────────────────

describe('endTime bar-boundary snapping', () => {
  it('same-bar-period endTime values produce identical output (daily)', () => {
    // Both timestamps fall within the same UTC day for 1day bars
    const endTime1 = 1700000000; // 2023-11-14 22:13:20 UTC
    const endTime2 = 1700040000; // 2023-11-15 09:20:00 UTC (same UTC day? No, different day)
    // Actually let's pick two timestamps in the same UTC day:
    // 2023-11-15 00:00:00 UTC = 1700006400
    // 2023-11-15 23:59:59 UTC = 1700092799
    const a = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 10, endTime: 1700006400 });
    const b = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 10, endTime: 1700092799 });
    expect(a).toEqual(b);
  });

  it('same-bar-period endTime values produce identical output (hourly)', () => {
    // Two timestamps within the same UTC hour
    // 2023-11-15 14:00:00 UTC = 1700056800
    // 2023-11-15 14:59:59 UTC = 1700060399
    const a = generateCandles({ symbol: 'AAPL', seed: 42, interval: '1h', outputsize: 10, endTime: 1700056800 });
    const b = generateCandles({ symbol: 'AAPL', seed: 42, interval: '1h', outputsize: 10, endTime: 1700060399 });
    expect(a).toEqual(b);
  });

  it('different-bar-period endTime values produce different calendar dates', () => {
    // Two timestamps in different UTC days
    const a = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 10, endTime: 1700006400 });
    const b = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 10, endTime: 1700092800 }); // next day
    // The bar arrays have different datetime strings (shifted by one day)
    expect(a.values[0].datetime).not.toBe(b.values[0].datetime);
    // But the last bars should differ too
    expect(a.values[9].datetime).not.toBe(b.values[9].datetime);
  });

  it('snapped endTime produces bar-aligned timestamps', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, interval: '1h', outputsize: 5, endTime: 1700060399 });
    for (const bar of resp.values) {
      const t = new Date(bar.datetime.replace(' ', 'T') + 'Z').getTime() / 1000;
      expect(t % 3600).toBe(0); // aligned to hour boundary
    }
  });
});

// ── Backward Walk (endPrice) ──────────────────────────────────────────────────

describe('backward walk (endPrice)', () => {
  it('last generated candle connects to endPrice', () => {
    const endPrice = 50000;
    const endTime = 1700000000;
    const resp = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 50, endTime, endPrice });
    expect(resp.values).toHaveLength(50);
    // The close of the last bar, after applying gap noise, should produce ~endPrice
    // gap noise is gaussian() * 0.0005, so max ~0.5% deviation
    const lastClose = parseFloat(resp.values[resp.values.length - 1].close);
    expect(lastClose).toBeGreaterThan(endPrice * 0.98);
    expect(lastClose).toBeLessThan(endPrice * 1.02);
  });

  it('backward walk timestamps are strictly ascending', () => {
    const resp = generateCandles({ symbol: 'AAPL', seed: 42, interval: '1day', outputsize: 20, endTime: 1700000000, endPrice: 200 });
    for (let i = 1; i < resp.values.length; i++) {
      const prev = new Date(resp.values[i - 1].datetime.replace(' ', 'T') + 'Z').getTime();
      const curr = new Date(resp.values[i].datetime.replace(' ', 'T') + 'Z').getTime();
      expect(curr).toBeGreaterThan(prev);
    }
  });

  it('backward walk timestamps are all before endTime', () => {
    const endTime = 1700000000;
    const resp = generateCandles({ symbol: 'TSLA', seed: 42, interval: '1h', outputsize: 30, endTime, endPrice: 250 });
    for (const bar of resp.values) {
      const t = new Date(bar.datetime.replace(' ', 'T') + 'Z').getTime() / 1000;
      expect(t).toBeLessThan(endTime);
    }
  });

  it('backward walk OHLCV integrity', () => {
    const resp = generateCandles({ symbol: 'SPY', seed: 42, interval: '1day', outputsize: 50, endTime: 1700000000, endPrice: 480 });
    for (const bar of resp.values) {
      const o = parseFloat(bar.open);
      const h = parseFloat(bar.high);
      const l = parseFloat(bar.low);
      const c = parseFloat(bar.close);
      expect(h).toBeGreaterThanOrEqual(Math.max(o, c));
      expect(l).toBeLessThanOrEqual(Math.min(o, c));
      expect(l).toBeGreaterThan(0);
      expect(parseInt(bar.volume!)).toBeGreaterThan(0);
    }
  });

  it('price continuity between backward and forward candles', () => {
    // Generate 100 forward candles
    const forward = generateCandles({ symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 100 });
    const firstOpen = parseFloat(forward.values[0].open);
    const firstTime = new Date(forward.values[0].datetime.replace(' ', 'T') + 'Z').getTime() / 1000;

    // Generate 50 backward candles ending just before the first forward candle
    const backward = generateCandles({
      symbol: 'BTC/USD', seed: 42, interval: '1day', outputsize: 50,
      endTime: firstTime - 1,
      endPrice: firstOpen,
    });

    expect(backward.values).toHaveLength(50);

    // The last backward candle's close should be close to the first forward candle's open
    const lastBackwardClose = parseFloat(backward.values[backward.values.length - 1].close);
    // Allow ~1% tolerance for gap noise
    expect(Math.abs(lastBackwardClose - firstOpen) / firstOpen).toBeLessThan(0.01);
  });

  it('backward walk without endTime falls back to forward walk', () => {
    // endPrice without endTime should use forward walk (endPrice is ignored)
    const a = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 10, endPrice: 500 });
    const b = generateCandles({ symbol: 'AAPL', seed: 42, outputsize: 10 });
    // Both should use the same forward path since endTime is not set
    expect(a.values[0].close).toBe(b.values[0].close);
  });
});

// ── History Fetch Integration ──────────────────────────────────────────────

describe('history fetch integration with endPrice', () => {
  it('SimCandleAdapter.fetchCandles with endPrice produces seamless history', async () => {
    const adapter = new SimCandleAdapter(undefined, 42);

    // Initial fetch: 100 daily candles ending at now
    const initial = await adapter.fetchCandles({
      symbol: 'BTC/USD',
      timeframe: '1day',
      range: { from: 0, to: 0 }, // 0 = now
      limit: 100,
    });
    expect(initial.candles.length).toBe(100);

    // History fetch: 50 candles before the first candle, anchored at its open
    const firstCandle = initial.candles[0];
    const history = await adapter.fetchCandles({
      symbol: 'BTC/USD',
      timeframe: '1day',
      range: { from: firstCandle.time - 50 * 86400, to: firstCandle.time - 1 },
      limit: 50,
      endPrice: firstCandle.open,
    });

    expect(history.candles.length).toBe(50);

    // All history candles should be before the first initial candle
    for (const c of history.candles) {
      expect(c.time).toBeLessThan(firstCandle.time);
    }

    // Last history candle's close should connect to first initial candle's open
    const lastHistoryClose = history.candles[history.candles.length - 1].close;
    expect(Math.abs(lastHistoryClose - firstCandle.open) / firstCandle.open).toBeLessThan(0.01);
  });
});

// ── Incomplete (current) bar ────────────────────────────────────────────────

describe('incomplete bar (current forming bar)', () => {
  it('live mode produces exactly outputsize bars with last one incomplete', () => {
    const series = fetchCandles({ symbol: 'BTC/USD', interval: '1day', outputsize: 120, seed: 42, live: true });
    expect(series.candles.length).toBe(120);
    const last = series.candles[series.candles.length - 1];
    expect(last.incomplete).toBe(true);
    // All other bars should NOT have incomplete set
    for (let i = 0; i < series.candles.length - 1; i++) {
      expect(series.candles[i].incomplete).toBeUndefined();
    }
  });

  it('without live flag, all bars are completed (default walk)', () => {
    const series = fetchCandles({ symbol: 'BTC/USD', interval: '1day', outputsize: 120, seed: 42 });
    expect(series.candles.length).toBe(120);
    for (const c of series.candles) {
      expect(c.incomplete).toBeUndefined();
    }
  });

  it('incomplete bar timestamp is at the snapped bar boundary', () => {
    const series = fetchCandles({ symbol: 'AAPL', interval: '1day', outputsize: 50, seed: 42, live: true });
    const last = series.candles[series.candles.length - 1];
    expect(last.incomplete).toBe(true);
    // Daily bar: timestamp should be at midnight UTC
    expect(last.time % 86400).toBe(0);
  });

  it('incomplete bar has valid OHLCV values', () => {
    const series = fetchCandles({ symbol: 'BTC/USD', interval: '1h', outputsize: 20, seed: 42, live: true });
    const last = series.candles[series.candles.length - 1];
    expect(last.incomplete).toBe(true);
    expect(last.open).toBeGreaterThan(0);
    expect(last.high).toBeGreaterThanOrEqual(last.low);
    expect(last.high).toBeGreaterThan(0);
    expect(last.low).toBeGreaterThan(0);
    expect(last.close).toBeGreaterThan(0);
    expect(last.volume).toBeGreaterThanOrEqual(1);
  });

  it('backward walk (endTime + endPrice) does NOT produce incomplete bars even with live', () => {
    const series = fetchCandles({
      symbol: 'BTC/USD', interval: '1day', outputsize: 50,
      endTime: 1700006400, endPrice: 50000, seed: 42, live: true,
    });
    expect(series.candles.length).toBe(50);
    for (const c of series.candles) {
      expect(c.incomplete).toBeUndefined();
    }
  });

  it('seedCandle continuation does NOT produce incomplete bars', () => {
    const seed: Candle = { time: 1700000000, open: 100, high: 105, low: 95, close: 102, volume: 1000 };
    const series = fetchCandles({ symbol: 'AAPL', interval: '1day', outputsize: 20, seedCandle: seed, seed: 42 });
    expect(series.candles.length).toBe(20);
    for (const c of series.candles) {
      expect(c.incomplete).toBeUndefined();
    }
  });

  it('incomplete bar connects to last completed bar', () => {
    const series = fetchCandles({ symbol: 'BTC/USD', interval: '1day', outputsize: 30, seed: 42, live: true });
    const secondLast = series.candles[series.candles.length - 2];
    const last = series.candles[series.candles.length - 1];
    expect(last.incomplete).toBe(true);
    // The incomplete bar's open should be close to the previous bar's close
    // (small gap noise, within 0.5%)
    expect(Math.abs(last.open - secondLast.close) / secondLast.close).toBeLessThan(0.005);
  });

  it('generateCandles response includes incompleteIdx only when live=true', () => {
    const withLive = generateCandles({ symbol: 'BTC/USD', interval: '1day', outputsize: 10, seed: 42, live: true });
    expect(withLive.incompleteIdx).toBe(9);
    expect(withLive.values.length).toBe(10);

    const withoutLive = generateCandles({ symbol: 'BTC/USD', interval: '1day', outputsize: 10, seed: 42 });
    expect(withoutLive.incompleteIdx).toBeUndefined();
    expect(withoutLive.values.length).toBe(10);
  });

  it('generateCandles response has no incompleteIdx for backward walk', () => {
    const resp = generateCandles({
      symbol: 'BTC/USD', interval: '1day', outputsize: 10,
      endTime: 1700006400, endPrice: 50000, seed: 42,
    });
    expect(resp.incompleteIdx).toBeUndefined();
  });

  it('hard limit caps outputsize at 5000', () => {
    const resp = generateCandles({ symbol: 'BTC/USD', interval: '1day', outputsize: 10000, seed: 42 });
    expect(resp.values.length).toBe(5000);
  });

  it('SimCandleAdapter forwards live flag to produce incomplete bar', async () => {
    const adapter = new SimCandleAdapter(undefined, 42);
    const series = await adapter.fetchCandles({
      symbol: 'BTC/USD', timeframe: '1day',
      range: { from: 0, to: 0 }, limit: 50, live: true,
    });
    expect(series.candles.length).toBe(50);
    expect(series.candles[series.candles.length - 1].incomplete).toBe(true);
  });

  it('SimCandleAdapter without live returns all completed bars', async () => {
    const adapter = new SimCandleAdapter(undefined, 42);
    const series = await adapter.fetchCandles({
      symbol: 'BTC/USD', timeframe: '1day',
      range: { from: 0, to: 0 }, limit: 50,
    });
    expect(series.candles.length).toBe(50);
    for (const c of series.candles) {
      expect(c.incomplete).toBeUndefined();
    }
  });
});
