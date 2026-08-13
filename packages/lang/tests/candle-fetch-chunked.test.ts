import { describe, it, expect } from 'vitest';
import { fetchCandlesChunked } from '@quantscript/data';
import type { Candle, CandleSeries, CandleAdapter, CandleFetchOptions, DataCapability } from '@quantscript/data';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const TF = '1m';
const TF_SECS = 60;

/** Generate one candle per TF_SECS step over [from, to] (inclusive). */
function genCandles(from: number, to: number, extra: Partial<Candle> = {}): Candle[] {
  const candles: Candle[] = [];
  for (let t = from; t <= to; t += TF_SECS) {
    candles.push({ time: t, open: 100, high: 101, low: 99, close: 100.5, volume: 10, ...extra });
  }
  return candles;
}

function makeSeries(candles: Candle[]): CandleSeries {
  return {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: TF,
    source: 'mock',
    candles,
    fetchTime: 1700000000,
  };
}

/** Mock CandleAdapter that records every fetchCandles call. */
function mockAdapter(impl: (opts: CandleFetchOptions, callIndex: number) => Candle[]) {
  const calls: CandleFetchOptions[] = [];
  const adapter: CandleAdapter = {
    id: 'mock',
    name: 'Mock Provider',
    capabilities: new Set<DataCapability>(['candles']),
    getAvailableSymbols: () => [],
    getAvailableTimeframes: () => [TF],
    fetchCandles: async (opts) => {
      calls.push(opts);
      return makeSeries(impl(opts, calls.length - 1));
    },
  };
  return { adapter, calls };
}

// ── Tests ────────────────────────────────────────────────────────────────────────

describe('fetchCandlesChunked', () => {
  it('splits a long range into ≤3000-bar windows with limit per call', async () => {
    // 7200 one-minute bars → 3 windows of 3000/3000/1200
    const from = 0;
    const to = 7200 * TF_SECS - 1; // 431999
    const { adapter, calls } = mockAdapter(opts => genCandles(opts.range.from, opts.range.to));

    const result = await fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from, to });

    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.limit).toBe(3000);
      expect(call.symbol).toBe('TEST');
      expect(call.timeframe).toBe(TF);
    }
    expect(calls[0].range).toEqual({ from: 0, to: 180000 - 1 });
    expect(calls[1].range).toEqual({ from: 180000, to: 360000 - 1 });
    expect(calls[2].range).toEqual({ from: 360000, to: 431999 }); // clamped to overall `to`

    expect(result.candles).toHaveLength(7200);
    expect(result.candles[0].time).toBe(0);
    expect(result.candles[result.candles.length - 1].time).toBe(431940);
    expect(result.timeframe).toBe(TF);
  });

  it('honors a custom chunkBars value', async () => {
    const from = 0;
    const to = 250 * TF_SECS - 1; // 250 bars, chunkBars 100 → 3 windows
    const { adapter, calls } = mockAdapter(opts => genCandles(opts.range.from, opts.range.to));

    const result = await fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from, to, chunkBars: 100 });

    expect(calls).toHaveLength(3);
    expect(calls.every(c => c.limit === 100)).toBe(true);
    expect(result.candles).toHaveLength(250);
  });

  it('dedupes bars on overlapping window edges and merges chronologically', async () => {
    // Each window returns one extra bar past its window end, duplicating the
    // next window's first bar.
    const from = 0;
    const to = 200 * TF_SECS - 1; // 200 bars, chunkBars 100 → 2 windows
    const { adapter, calls } = mockAdapter(opts =>
      genCandles(opts.range.from, Math.min(opts.range.to + TF_SECS, to)));

    const result = await fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from, to, chunkBars: 100 });

    expect(calls).toHaveLength(2);
    expect(result.candles).toHaveLength(200); // no duplicate at the window seam
    for (let i = 1; i < result.candles.length; i++) {
      expect(result.candles[i].time).toBeGreaterThan(result.candles[i - 1].time);
    }
  });

  it('tolerates empty windows (no-data errors) and keeps the rest', async () => {
    const from = 0;
    const to = 300 * TF_SECS - 1; // 3 windows of 100 bars
    const { adapter, calls } = mockAdapter((opts, callIndex) => {
      if (callIndex === 1) throw new Error('No data available for TEST in requested range');
      return genCandles(opts.range.from, opts.range.to);
    });

    const result = await fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from, to, chunkBars: 100 });

    expect(calls).toHaveLength(3);
    expect(result.candles).toHaveLength(200); // middle window skipped
  });

  it('rethrows genuine fetch failures', async () => {
    const { adapter } = mockAdapter(() => { throw new Error('HTTP 500: upstream exploded'); });

    await expect(
      fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from: 0, to: 100 * TF_SECS - 1 }),
    ).rejects.toThrow('HTTP 500');
  });

  it('strips incomplete (still-forming) bars', async () => {
    const from = 0;
    const to = 10 * TF_SECS - 1;
    const { adapter } = mockAdapter(opts => {
      const bars = genCandles(opts.range.from, opts.range.to);
      bars[bars.length - 1] = { ...bars[bars.length - 1], incomplete: true };
      return bars;
    });

    const result = await fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from, to });

    expect(result.candles).toHaveLength(9);
    expect(result.candles.every(c => c.incomplete !== true)).toBe(true);
  });

  it('drops bars outside the requested overall range', async () => {
    const from = 10 * TF_SECS;
    const to = 20 * TF_SECS - 1;
    // Adapter misbehaves and returns bars beyond the requested window
    const { adapter } = mockAdapter(() => genCandles(0, 30 * TF_SECS));

    const result = await fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from, to });

    expect(result.candles[0].time).toBe(from);
    expect(result.candles[result.candles.length - 1].time).toBeLessThanOrEqual(to);
    expect(result.candles).toHaveLength(10);
  });

  it('throws when the entire range yields no data', async () => {
    const { adapter } = mockAdapter(() => { throw new Error('no data'); });

    await expect(
      fetchCandlesChunked(adapter, { symbol: 'TEST', timeframe: TF, from: 0, to: 100 * TF_SECS - 1 }),
    ).rejects.toThrow(/returned no data/);
  });
});
