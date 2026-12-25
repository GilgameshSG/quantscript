// ── QuantScript — Chunked Candle Fetch Tests ─────────────────────────────────
// Tests for fetchCandlesChunked(): the [from, to] date-range fetcher that
// splits long spans into sequential provider windows. Focus here is the
// maxWindows guard (unbounded spans must refuse, not fetch forever) and the
// window merge behavior.

import { describe, it, expect } from 'vitest';
import type { Candle, CandleSeries } from '../src/types.ts';
import type { CandleAdapter, CandleFetchOptions } from '../src/adapters/types.ts';
import { fetchCandlesChunked } from '../src/utils/candle-fetch-chunked.ts';

function mkCandle(time: number): Candle {
  const p = 100 + (time % 1000) * 0.01;
  return { time, open: p, high: p + 1, low: p - 1, close: p, volume: null };
}

function makeUniverse(count: number, tfSecs: number, start: number): Map<number, Candle> {
  const m = new Map<number, Candle>();
  for (let i = 0; i < count; i++) {
    const c = mkCandle(start + i * tfSecs);
    m.set(c.time, c);
  }
  return m;
}

function makeStub(universe: Map<number, Candle>): CandleAdapter & { calls: number } {
  const adapter = {
    id: 'stub',
    name: 'stub-feed',
    capabilities: new Set(['candles']) as Set<string>,
    calls: 0,
    getAvailableSymbols: () => [],
    getAvailableTimeframes: () => ['5m'],
    async fetchCandles(o: CandleFetchOptions): Promise<CandleSeries> {
      adapter.calls++;
      const bars = [...universe.values()].filter((c) => c.time >= o.range.from && c.time <= o.range.to);
      if (bars.length === 0) throw new Error('no data returned');
      return {
        instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'crypto' },
        timeframe: o.timeframe,
        source: 'stub',
        candles: bars,
        fetchTime: Math.floor(Date.now() / 1000),
      };
    },
  };
  return adapter as CandleAdapter & { calls: number };
}

describe('fetchCandlesChunked', () => {
  const TF = '5m';
  const TF_SECS = 300;
  const START = 1_700_000_000;

  it('merges sequential windows chronologically and dedupes', async () => {
    const universe = makeUniverse(10, TF_SECS, START);
    const stub = makeStub(universe);
    const series = await fetchCandlesChunked(stub, {
      symbol: 'TEST', timeframe: TF,
      from: START, to: START + 9 * TF_SECS,
      chunkBars: 3,
    });
    expect(series.candles.map((c) => c.time)).toEqual([...universe.keys()].sort((a, b) => a - b));
    expect(stub.calls).toBe(4); // 10 bars in 3-bar windows
  });

  it('strips incomplete bars and clamps to the requested range', async () => {
    const universe = makeUniverse(6, TF_SECS, START);
    const last = universe.get(START + 5 * TF_SECS)!;
    universe.set(last.time, { ...last, incomplete: true });
    const stub = makeStub(universe);
    const series = await fetchCandlesChunked(stub, {
      symbol: 'TEST', timeframe: TF,
      from: START + TF_SECS, to: START + 5 * TF_SECS,
      chunkBars: 10,
    });
    expect(series.candles.map((c) => c.time)).toEqual([START + TF_SECS, START + 2 * TF_SECS, START + 3 * TF_SECS, START + 4 * TF_SECS]);
  });

  it('refuses spans implying more windows than maxWindows', async () => {
    const universe = makeUniverse(2, TF_SECS, START);
    const stub = makeStub(universe);
    await expect(fetchCandlesChunked(stub, {
      symbol: 'TEST', timeframe: TF,
      from: START, to: START + 100 * TF_SECS, // 101 bars ⇒ 51 windows of 2
      chunkBars: 2,
      maxWindows: 50,
    })).rejects.toThrow(/refuses 51 windows.*max 50/);
    expect(stub.calls).toBe(0); // refuses before any fetch
  });

  it('allows the span when windows fit under maxWindows', async () => {
    const universe = makeUniverse(6, TF_SECS, START);
    const stub = makeStub(universe);
    const series = await fetchCandlesChunked(stub, {
      symbol: 'TEST', timeframe: TF,
      from: START, to: START + 5 * TF_SECS,
      chunkBars: 2,
      maxWindows: 3,
    });
    expect(series.candles).toHaveLength(6);
  });

  it('throws when the entire range yields no data', async () => {
    const stub = makeStub(new Map());
    await expect(fetchCandlesChunked(stub, {
      symbol: 'TEST', timeframe: TF,
      from: START, to: START + TF_SECS,
    })).rejects.toThrow(/no data/);
  });
});
