import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parseTimeframeToSeconds,
  markLatestCandleIncomplete,
  confirmedCandleCount,
  alignIntrabar,
  alignIntrabarFromStream,
} from '@quantscript/data';
import type { Candle } from '@quantscript/data';

// ── parseTimeframeToSeconds ────────────────────────────────────────────────────

describe('parseTimeframeToSeconds', () => {
  it('parses minute timeframes', () => {
    expect(parseTimeframeToSeconds('1m')).toBe(60);
    expect(parseTimeframeToSeconds('5m')).toBe(300);
    expect(parseTimeframeToSeconds('15m')).toBe(900);
    expect(parseTimeframeToSeconds('30m')).toBe(1800);
    expect(parseTimeframeToSeconds('45m')).toBe(2700);
  });

  it('parses hour timeframes', () => {
    expect(parseTimeframeToSeconds('1h')).toBe(3600);
    expect(parseTimeframeToSeconds('2h')).toBe(7200);
    expect(parseTimeframeToSeconds('4h')).toBe(14400);
  });

  it('parses daily timeframes (lowercase d)', () => {
    expect(parseTimeframeToSeconds('1d')).toBe(86400);
    expect(parseTimeframeToSeconds('2d')).toBe(172800);
  });

  it('parses daily timeframes (uppercase D — DemoTrader format)', () => {
    expect(parseTimeframeToSeconds('1D')).toBe(86400);
  });

  it('parses weekly timeframes', () => {
    expect(parseTimeframeToSeconds('1w')).toBe(604800);
  });

  it('parses TwelveData long-form timeframes', () => {
    expect(parseTimeframeToSeconds('1min')).toBe(60);
    expect(parseTimeframeToSeconds('5min')).toBe(300);
    expect(parseTimeframeToSeconds('1day')).toBe(86400);
    expect(parseTimeframeToSeconds('1week')).toBe(604800);
    expect(parseTimeframeToSeconds('1month')).toBe(2592000);
  });

  it('throws on empty string', () => {
    expect(() => parseTimeframeToSeconds('')).toThrow('Empty timeframe');
  });

  it('throws on invalid format', () => {
    expect(() => parseTimeframeToSeconds('abc')).toThrow();
    expect(() => parseTimeframeToSeconds('0m')).toThrow();
  });
});

// ── markLatestCandleIncomplete ─────────────────────────────────────────────────

describe('markLatestCandleIncomplete', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeCandle(time: number): Candle {
    return { time, open: 100, high: 101, low: 99, close: 100.5, volume: 1000 };
  }

  it('marks the last candle as incomplete when bar period has not elapsed', () => {
    // Pretend it is exactly at the bar start (0 seconds into the bar)
    const now = 1700003600; // some time
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    // Last candle opened at `now`, timeframe is 1h (3600s)
    // barEnd = now + 3600, now < barEnd - 5 → should be incomplete
    const candles = [makeCandle(now - 3600), makeCandle(now)];

    markLatestCandleIncomplete(candles, '1h');

    expect(candles[0].incomplete).toBeUndefined(); // older candle untouched
    expect(candles[1].incomplete).toBe(true);
  });

  it('does NOT mark the last candle when bar period has elapsed', () => {
    const barStart = 1700000000;
    const now = barStart + 3600 + 10; // 10 seconds past bar end
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles = [makeCandle(barStart - 3600), makeCandle(barStart)];

    markLatestCandleIncomplete(candles, '1h');

    expect(candles[1].incomplete).toBeUndefined();
  });

  it('does NOT mark when within the grace period', () => {
    const barStart = 1700000000;
    // Grace period is 5s by default. now = barEnd - 3 → within grace → NOT incomplete
    const now = barStart + 3600 - 3;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles = [makeCandle(barStart)];

    markLatestCandleIncomplete(candles, '1h');

    expect(candles[0].incomplete).toBeUndefined();
  });

  it('marks when just outside the grace period', () => {
    const barStart = 1700000000;
    // now = barEnd - 6 → outside grace (6 > 5) → should be incomplete
    const now = barStart + 3600 - 6;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles = [makeCandle(barStart)];

    markLatestCandleIncomplete(candles, '1h');

    expect(candles[0].incomplete).toBe(true);
  });

  it('is a no-op on empty array', () => {
    const candles: Candle[] = [];
    markLatestCandleIncomplete(candles, '1h'); // should not throw
    expect(candles.length).toBe(0);
  });

  it('is a no-op if last candle is already marked incomplete', () => {
    const now = 1700000000;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles: Candle[] = [{ ...makeCandle(now), incomplete: true }];

    markLatestCandleIncomplete(candles, '1h');

    expect(candles[0].incomplete).toBe(true); // unchanged
  });

  it('works with daily timeframe', () => {
    const barStart = 1700000000; // some timestamp
    const now = barStart + 100; // only 100 seconds into a 86400s day
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles = [makeCandle(barStart)];

    markLatestCandleIncomplete(candles, '1d');

    expect(candles[0].incomplete).toBe(true);
  });

  it('works with TwelveData long-form timeframe', () => {
    const barStart = 1700000000;
    const now = barStart + 100; // 100 seconds into a 1h bar
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles = [makeCandle(barStart)];

    markLatestCandleIncomplete(candles, '1h');

    expect(candles[0].incomplete).toBe(true);
  });

  it('respects custom grace period', () => {
    const barStart = 1700000000;
    const barEnd = barStart + 3600;
    // now = barEnd - 8 → with default grace (5) would be incomplete,
    // but with grace=10 should NOT be incomplete
    const now = barEnd - 8;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);

    const candles = [makeCandle(barStart)];

    markLatestCandleIncomplete(candles, '1h', 10);

    expect(candles[0].incomplete).toBeUndefined();
  });
});

// ── confirmedCandleCount ───────────────────────────────────────────────────────

describe('confirmedCandleCount', () => {
  function makeCandle(time: number, incomplete?: boolean): Candle {
    const c: Candle = { time, open: 100, high: 101, low: 99, close: 100.5, volume: 1000 };
    if (incomplete) c.incomplete = true;
    return c;
  }

  it('returns full length when all candles are confirmed', () => {
    const candles = [makeCandle(1), makeCandle(2), makeCandle(3)];
    expect(confirmedCandleCount(candles)).toBe(3);
  });

  it('excludes a trailing forming bar', () => {
    const candles = [makeCandle(1), makeCandle(2), makeCandle(3, true)];
    expect(confirmedCandleCount(candles)).toBe(2);
  });

  it('excludes multiple trailing forming bars', () => {
    const candles = [makeCandle(1), makeCandle(2, true), makeCandle(3, true)];
    expect(confirmedCandleCount(candles)).toBe(1);
  });

  it('does not exclude non-trailing incomplete bars', () => {
    // Only trailing forming bars matter — a mid-series incomplete flag
    // (shouldn't happen in practice) still counts toward the confirmed prefix.
    const candles = [makeCandle(1, true), makeCandle(2), makeCandle(3)];
    expect(confirmedCandleCount(candles)).toBe(3);
  });

  it('returns 0 for empty array', () => {
    expect(confirmedCandleCount([])).toBe(0);
  });

  it('returns 0 when the only candle is forming', () => {
    expect(confirmedCandleCount([makeCandle(1, true)])).toBe(0);
  });
});

// ── alignIntrabar ─────────────────────────────────────────────────────────────

describe('alignIntrabar', () => {
  function makeCandle(time: number): Candle {
    return { time, open: 100, high: 101, low: 99, close: 100.5, volume: 1000 };
  }

  // 15m primary bars at 0, 900, 1800; 1m fill bars spanning 0..2640
  const primary = [makeCandle(0), makeCandle(900), makeCandle(1800)];
  const fill = Array.from({ length: 45 }, (_, i) => makeCandle(i * 60));

  it('buckets sub-bars into their parent bar span [T, T + tfSec)', () => {
    const map = alignIntrabar(primary, fill, 900);
    expect(map.get(0)).toHaveLength(15);    // 0..840
    expect(map.get(900)).toHaveLength(15);  // 900..1740
    expect(map.get(1800)).toHaveLength(15); // 1800..2640
  });

  it('skips sub-bars older than the first primary bar (pre-history)', () => {
    const lateFill = [makeCandle(-60), ...fill];
    const map = alignIntrabar(primary, lateFill, 900);
    expect(map.get(0)).toHaveLength(15);
  });

  it('omits primary bars without coverage in sparse mode', () => {
    const map = alignIntrabar(primary, fill.slice(0, 20), 900, true);
    expect(map.has(0)).toBe(true);
    expect(map.has(900)).toBe(true);
    expect(map.has(1800)).toBe(false); // no coverage
  });

  it('includes empty buckets for uncovered bars by default (sparse=false)', () => {
    const map = alignIntrabar(primary, fill.slice(0, 10), 900);
    expect(map.get(0)).toHaveLength(10);
    expect(map.get(900)).toEqual([]);
    expect(map.get(1800)).toEqual([]);
  });

  it('handles gaps in fill data mid-series', () => {
    const gapped = [...fill.slice(0, 15), ...fill.slice(30, 45)]; // missing 900..1740
    const map = alignIntrabar(primary, gapped, 900);
    expect(map.get(0)).toHaveLength(15);
    expect(map.get(900)).toEqual([]);
    expect(map.get(1800)).toHaveLength(15);
  });

  it('handles empty primary or fill arrays', () => {
    expect(alignIntrabar([], fill, 900).size).toBe(0);
    const map = alignIntrabar(primary, [], 900);
    expect(map.get(0)).toEqual([]);
    expect(map.get(900)).toEqual([]);
    expect(map.get(1800)).toEqual([]);
  });
});

// ── alignIntrabarFromStream ────────────────────────────────────────────────────

describe('alignIntrabarFromStream', () => {
  function makeCandle(time: number): Candle {
    return { time, open: 100, high: 101, low: 99, close: 100.5, volume: 1000 };
  }

  async function* stream(candles: Candle[]): AsyncGenerator<Candle> {
    for (const c of candles) yield c;
  }

  it('produces the same buckets as alignIntrabar from an async iterable', async () => {
    const primary = [makeCandle(0), makeCandle(900), makeCandle(1800)];
    const fill = Array.from({ length: 45 }, (_, i) => makeCandle(i * 60));
    const syncMap = alignIntrabar(primary, fill, 900);
    const streamMap = await alignIntrabarFromStream(primary, stream(fill), 900);
    expect([...streamMap.entries()]).toEqual([...syncMap.entries()]);
  });

  it('supports sparse mode', async () => {
    const primary = [makeCandle(0), makeCandle(900), makeCandle(1800)];
    const fill = Array.from({ length: 15 }, (_, i) => makeCandle(i * 60));
    const streamMap = await alignIntrabarFromStream(primary, stream(fill), 900, true);
    expect([...streamMap.keys()]).toEqual([0]);
  });
});
