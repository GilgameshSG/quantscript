// ── QuantScript — Backfill Candle Fetch Tests ────────────────────────────────
// Tests for fetchCandlesBackfill(): the exact-bar-count contract used when a
// caller requests N bars WITHOUT a cut-off start date. The helper pages the
// provider backward until it holds N bars (capped) or history is exhausted.

import { describe, it, expect } from 'vitest';
import type { Candle, CandleSeries } from '../src/types.ts';
import type { CandleAdapter, CandleFetchOptions } from '../src/adapters/types.ts';
import { LogLevel } from '../src/logger.ts';
import {
  fetchCandlesBackfill,
  DEFAULT_BACKFILL_MAX_BARS,
} from '../src/utils/candle-fetch-backfill.ts';

// ── Stub Adapter ─────────────────────────────────────────────────────────────

interface StubOpts {
  /** Full synthetic candle universe, keyed by bar time (Unix seconds). */
  universe: Map<number, Candle>;
  /** If set, throw this message when a fetch window contains zero bars. */
  emptyError?: string;
  /** Always throw this message (simulates a hard provider/auth failure). */
  hardError?: string;
  /**
   * When true the adapter ignores `range.from` and returns every bar with
   * time <= range.to — used to verify the helper's defensive window filter.
   */
  ignoreFrom?: boolean;
}

/**
 * A range-clamped stub adapter: returns every universe bar with
 * from <= time <= to (or, when `ignoreFrom`, everything <= to).
 */
function makeStub(opts: StubOpts): CandleAdapter {
  const calls: Array<{ from: number; to: number }> = [];
  const adapter: CandleAdapter & { calls: typeof calls } = {
    id: 'stub',
    name: 'stub-feed',
    capabilities: new Set(['candles']),
    calls,
    getAvailableSymbols: () => [],
    getAvailableTimeframes: () => ['5m'],
    async fetchCandles(o: CandleFetchOptions): Promise<CandleSeries> {
      if (opts.hardError) throw new Error(opts.hardError);
      const from = o.range.from;
      const to = o.range.to;
      calls.push({ from, to });
      const bars = [...opts.universe.values()]
        .filter((c) => (opts.ignoreFrom ? c.time <= to : c.time >= from && c.time <= to))
        .sort((a, b) => a.time - b.time);
      if (bars.length === 0 && opts.emptyError) throw new Error(opts.emptyError);
      return {
        instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'CRYPTO' },
        timeframe: o.timeframe,
        source: 'stub',
        candles: bars,
        fetchTime: Math.floor(Date.now() / 1000),
      };
    },
  };
  return adapter;
}

function mkCandle(time: number): Candle {
  const p = 100 + (time % 1000) * 0.01;
  return { time, open: p, high: p + 1, low: p - 1, close: p, volume: null };
}

/** Build a contiguous run of `count` bars ending at `end`, spaced by `tfSecs`. */
function runOfBars(end: number, count: number, tfSecs: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) out.push(mkCandle(end - i * tfSecs));
  return out;
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('fetchCandlesBackfill', () => {
  const TF = '5m';
  const TF_SEC = 300;
  const TO = 1_700_000_000; // window end, Unix seconds

  it('returns exactly N bars when the provider serves them contiguously', async () => {
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO, 20, TF_SEC)) universe.set(c.time, c);
    const series = await fetchCandlesBackfill(makeStub({ universe }), {
      symbol: 'TEST', timeframe: TF, bars: 10, to: TO,
    });
    expect(series.candles).toHaveLength(10);
    // Most-recent N, ascending order
    expect(series.candles[9].time).toBe(TO);
    expect(series.candles[0].time).toBe(TO - 9 * TF_SEC);
  });

  it('pages backward to satisfy N bars across a gap-short window (weekend/holiday)', async () => {
    // 4 recent bars, then a large gap, then 8 older bars.
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO, 4, TF_SEC)) universe.set(c.time, c);
    const olderEnd = TO - 40 * TF_SEC; // multi-hour gap (a "weekend/session break")
    for (const c of runOfBars(olderEnd, 8, TF_SEC)) universe.set(c.time, c);

    const adapter = makeStub({ universe });
    const series = await fetchCandlesBackfill(adapter, {
      symbol: 'TEST', timeframe: TF, bars: 10, to: TO,
    });
    // Old single-window logic would have returned only 4. Backfill walks
    // past the gap and collects the older 6 to reach exactly 10.
    expect(series.candles).toHaveLength(10);
    expect(adapter.calls.length).toBeGreaterThan(1);
    // Ascending + deduped
    const times = series.candles.map((c) => c.time);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(new Set(times).size).toBe(times.length);
  });

  describe.each([
    ['empty response', undefined],
    ['no-data exception', 'no data available'],
  ] as const)('market gaps with %s', (_label, emptyError) => {
    it('retrieves all 1500 gold bars across a full weekend after collecting 1379', async () => {
      const recent = runOfBars(TO, 1379, TF_SEC);
      const olderEnd = recent.at(-1)!.time - 48 * 3600;
      const older = runOfBars(olderEnd, 200, TF_SEC);
      const universe = new Map([...recent, ...older].map(c => [c.time, c]));
      const adapter = makeStub({ universe, emptyError });
      const warns: string[] = [];
      const series = await fetchCandlesBackfill(adapter, {
        symbol: 'XAUUSD', timeframe: TF, bars: 1500, to: TO,
        log: (msg, level) => { if (level === LogLevel.WARN) warns.push(msg); },
      });
      const expected = [...universe.values()].sort((a, b) => a.time - b.time).slice(-1500);
      expect(series.candles).toEqual(expected);
      expect(series.candles).toHaveLength(1500);
      expect(warns).toEqual([]);
      expect(adapter.calls.length).toBeLessThanOrEqual(40);
    });

    it('crosses a weekend even when only one bar remains', async () => {
      const recent = runOfBars(TO, 9, TF_SEC);
      const older = runOfBars(TO - 72 * 3600, 5, TF_SEC);
      const universe = new Map([...recent, ...older].map(c => [c.time, c]));
      const adapter = makeStub({ universe, emptyError });
      const series = await fetchCandlesBackfill(adapter, {
        symbol: 'TEST', timeframe: TF, bars: 10, to: TO,
      });
      expect(series.candles).toEqual([older[0], ...recent.slice().reverse()]);
      expect(adapter.calls.length).toBeLessThanOrEqual(40);
    });

    it.each([['1m', 60], ['5m', 300], ['1h', 3600]] as const)(
      'starts inside a three-day closure on %s', async (timeframe, seconds) => {
        const candles = runOfBars(TO - 72 * 3600, 10, seconds);
        const universe = new Map(candles.map(c => [c.time, c]));
        const adapter = makeStub({ universe, emptyError });
        const series = await fetchCandlesBackfill(adapter, {
          symbol: 'TEST', timeframe, bars: 3, to: TO,
        });
        expect(series.candles).toEqual(candles.slice(0, 3).reverse());
        expect(adapter.calls.length).toBeLessThanOrEqual(40);
      },
    );
  });

  it('bounds the search when the provider returns empty arrays forever', async () => {
    const adapter = makeStub({ universe: new Map() });
    await expect(fetchCandlesBackfill(adapter, {
      symbol: 'TEST', timeframe: TF, bars: 5, to: TO,
    })).rejects.toThrow(/no data/i);
    // Two consecutive week-long empty windows end the search — far short of
    // the 40-page request budget.
    expect(adapter.calls.length).toBeLessThan(20);
    for (let i = 1; i < adapter.calls.length; i++) {
      expect(adapter.calls[i].to).toBe(adapter.calls[i - 1].from - 1);
    }
  });

  it('stops widening after repeated week-long empty windows (provider outage)', async () => {
    // 10 bars at the tip, then nothing — the feed is up for the first request
    // and dead afterwards (the incident signature).
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO, 10, TF_SEC)) universe.set(c.time, c);
    const adapter = makeStub({ universe, emptyError: 'no data available' });
    const warns: string[] = [];
    const series = await fetchCandlesBackfill(adapter, {
      symbol: 'XAUUSD.c', timeframe: TF, bars: 100, to: TO,
      log: (msg, level) => { if (level === LogLevel.WARN) warns.push(msg); },
    });
    expect(series.candles).toHaveLength(10);
    expect(adapter.calls.length).toBeLessThanOrEqual(10);
    // Never widens past ~a week of slots at 5m.
    for (const call of adapter.calls) {
      expect(call.to - call.from).toBeLessThanOrEqual(7 * 86400 + TF_SEC);
    }
    // The search gives up within a bounded look-back, not months of history.
    expect(TO - adapter.calls.at(-1)!.from).toBeLessThan(30 * 86400);
    expect(warns.some((w) => /only 10 bars/i.test(w) && /7-day windows/.test(w))).toBe(true);
  });

  it('ignores bars the provider leaks outside the requested window', async () => {
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO, 20, TF_SEC)) universe.set(c.time, c);
    // ignoreFrom returns every bar <= windowTo, including far-older ones that
    // the helper must filter out and never double-count.
    const series = await fetchCandlesBackfill(makeStub({ universe, ignoreFrom: true }), {
      symbol: 'TEST', timeframe: TF, bars: 10, to: TO,
    });
    expect(series.candles).toHaveLength(10);
    expect(series.candles[9].time).toBe(TO);
    const times = series.candles.map((c) => c.time);
    expect(new Set(times).size).toBe(10);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('returns what exists with a WARN when history is insufficient', async () => {
    // Only 6 bars exist in the whole universe, far from `to`.
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO - 5 * TF_SEC, 6, TF_SEC)) universe.set(c.time, c);
    // Empty windows (beyond the 6 bars) throw "no data" so paging halts.
    const adapter = makeStub({ universe, emptyError: 'no data available' });
    const warns: string[] = [];
    const series = await fetchCandlesBackfill(adapter, {
      symbol: 'TEST', timeframe: TF, bars: 50, to: TO,
      log: (msg, level) => { if (level === LogLevel.WARN) warns.push(msg); },
    });
    expect(series.candles).toHaveLength(6);
    expect(warns.some((w) => /only 6 bars/i.test(w) && /requested 50/i.test(w))).toBe(true);
  });

  it('throws on a hard provider failure before anything is collected', async () => {
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO, 5, TF_SEC)) universe.set(c.time, c);
    const adapter = makeStub({ universe, hardError: 'HTTP 500 upstream' });
    await expect(
      fetchCandlesBackfill(adapter, { symbol: 'TEST', timeframe: TF, bars: 5, to: TO }),
    ).rejects.toThrow(/HTTP 500/);
  });

  it('throws on unknown symbol (empty windows, nothing ever collected)', async () => {
    const universe = new Map<number, Candle>(); // empty
    const adapter = makeStub({ universe, emptyError: 'Data not found' });
    await expect(
      fetchCandlesBackfill(adapter, { symbol: 'NOPE', timeframe: TF, bars: 5, to: TO }),
    ).rejects.toThrow(/not found/i);
    expect(adapter.calls.length).toBeLessThan(20);
  });

  it('caps at maxBars (default 10,000) and logs a cap WARN', async () => {
    const universe = new Map<number, Candle>();
    // Provide more than the cap so the trim is observable.
    for (const c of runOfBars(TO, DEFAULT_BACKFILL_MAX_BARS + 50, TF_SEC)) universe.set(c.time, c);
    const warns: string[] = [];
    const series = await fetchCandlesBackfill(makeStub({ universe }), {
      symbol: 'TEST', timeframe: TF, bars: DEFAULT_BACKFILL_MAX_BARS + 50, to: TO,
      log: (msg, level) => { if (level === LogLevel.WARN) warns.push(msg); },
    });
    expect(series.candles.length).toBe(DEFAULT_BACKFILL_MAX_BARS);
    expect(warns.some((w) => /exceeds hard cap/i.test(w))).toBe(true);
  });

  it('honors a custom maxBars override', async () => {
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(TO, 30, TF_SEC)) universe.set(c.time, c);
    const series = await fetchCandlesBackfill(makeStub({ universe }), {
      symbol: 'TEST', timeframe: TF, bars: 30, to: TO, maxBars: 8,
    });
    expect(series.candles).toHaveLength(8);
    expect(series.candles[7].time).toBe(TO);
  });

  it('defaults `to` to now and preserves instrument/source from the provider', async () => {
    const now = Math.floor(Date.now() / 1000);
    // Align to a tf boundary-ish value so the recent bar is inside the window.
    const universe = new Map<number, Candle>();
    for (const c of runOfBars(now, 5, TF_SEC)) universe.set(c.time, c);
    const series = await fetchCandlesBackfill(makeStub({ universe }), {
      symbol: 'TEST', timeframe: TF, bars: 5,
    });
    expect(series.candles).toHaveLength(5);
    expect(series.instrument.symbol).toBe('TEST');
    expect(series.source).toBe('stub');
  });
});
