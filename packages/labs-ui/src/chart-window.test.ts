import { describe, it, expect } from 'vitest';
import type { Candle, CandleSeries } from '@quantscript/lang';
import {
  MAX_WINDOW_BARS,
  RANGE_SPAN_HEADROOM,
  QUERY_WINDOW_PRESETS,
  FILE_WINDOW_PRESETS,
  queryWindowPresets,
  fileWindowPresets,
  utcSecToDateString,
  dateStringToUtcStart,
  dateStringToUtcEnd,
  addMonthsClamped,
  presetToRange,
  planRangeLoad,
  buildCandleQuery,
  applyWindowToSeries,
  resolveFileLoadWindow,
  windowWarning,
  windowSig,
  restoreWindow,
  type TimePresetId,
} from './chart-window';

// Fixed "now": 2026-12-26T12:00:00Z.
const NOW = Date.parse('2026-12-26T12:00:00Z') / 1000;

function makeBars(count: number, startTimeSecs: number, stepSecs = 3600): Candle[] {
  const bars: Candle[] = [];
  for (let i = 0; i < count; i++) {
    bars.push({ time: startTimeSecs + i * stepSecs, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 });
  }
  return bars;
}

function makeSeries(candles: Candle[]): CandleSeries {
  return {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
    timeframe: '1h',
    source: 'test',
    candles,
    fetchTime: NOW,
  };
}

describe('preset catalogs', () => {
  it('offers bar presets, calendar periods and custom for query sources', () => {
    const ids = QUERY_WINDOW_PRESETS.map(p => p.id);
    expect(ids).toContain('bars:250');
    expect(ids).toContain('bars:10000');
    expect(ids).toContain('range:mtd');
    expect(ids).toContain('range:1m');
    expect(ids).toContain('range:3m');
    expect(ids).toContain('range:6m');
    expect(ids).toContain('range:ytd');
    expect(ids).toContain('range:1y');
    expect(ids).toContain('custom');
    expect(ids).not.toContain('all');
    expect(QUERY_WINDOW_PRESETS.find(p => p.id === 'range:ytd')?.label).toBe('This year');
    expect(QUERY_WINDOW_PRESETS.find(p => p.id === 'range:mtd')?.label).toBe('This month');
  });

  it('offers Entire file and no bar presets for file sources', () => {
    const ids = FILE_WINDOW_PRESETS.map(p => p.id);
    expect(ids).toContain('all');
    expect(ids).toContain('custom');
    expect(ids.filter(id => id.startsWith('bars:'))).toEqual([]);
    expect(FILE_WINDOW_PRESETS.find(p => p.id === 'all')?.label).toBe('Entire file');
  });

  it('gives host bar options outside VIEW_BARS_OPTIONS their own preset', () => {
    const ids = queryWindowPresets([250, 500, 800]).map(p => p.id);
    const nonBarIds = QUERY_WINDOW_PRESETS.filter(p => !p.id.startsWith('bars:')).map(p => p.id);
    expect(ids).toEqual(['bars:250', 'bars:500', 'bars:800', ...nonBarIds]);
  });

  it('file presets equal the constant', () => {
    expect(fileWindowPresets()).toEqual(FILE_WINDOW_PRESETS);
  });
});

describe('UTC date math', () => {
  it('round-trips dates and day bounds', () => {
    const start = dateStringToUtcStart('2025-03-01');
    const end = dateStringToUtcEnd('2025-03-01');
    expect(start).toBe(Date.parse('2025-03-01T00:00:00Z') / 1000);
    expect(end).toBe(Date.parse('2025-03-01T23:59:59Z') / 1000);
    expect(utcSecToDateString(start)).toBe('2025-03-01');
    expect(utcSecToDateString(end)).toBe('2025-03-01');
    expect(end - start).toBe(86399);
  });

  it('clamps month arithmetic to month ends', () => {
    expect(addMonthsClamped('2026-01-31', -1)).toBe('2025-12-31');
    expect(addMonthsClamped('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonthsClamped('2024-03-31', -1)).toBe('2024-02-29');
    expect(addMonthsClamped('2024-02-29', -12)).toBe('2023-02-28');
  });
});

describe('presetToRange (calendar periods)', () => {
  const range = (id: TimePresetId) => {
    const r = presetToRange(id, NOW);
    return [utcSecToDateString(r.from), utcSecToDateString(r.to)];
  };

  it('covers the previous complete calendar months', () => {
    expect(range('range:1m')).toEqual(['2026-11-01', '2026-11-30']);
    expect(range('range:3m')).toEqual(['2026-09-01', '2026-11-30']);
    expect(range('range:6m')).toEqual(['2026-06-01', '2026-11-30']);
  });

  it('covers the previous calendar year for Last year', () => {
    expect(range('range:1y')).toEqual(['2025-01-01', '2025-12-31']);
  });

  it('covers Jan 1 → today for This year (YTD)', () => {
    expect(range('range:ytd')).toEqual(['2026-01-01', '2026-12-26']);
  });

  it('covers the 1st of this month → today for This month (MTD)', () => {
    expect(range('range:mtd')).toEqual(['2026-12-01', '2026-12-26']);
  });

  it('makes MTD a single day on the 1st of the month', () => {
    const first = Date.parse('2026-12-01T09:00:00Z') / 1000;
    const r = presetToRange('range:mtd', first);
    expect([utcSecToDateString(r.from), utcSecToDateString(r.to)]).toEqual(['2026-12-01', '2026-12-01']);
  });

  it('makes YTD a single day on Jan 1', () => {
    const jan1 = Date.parse('2027-01-01T09:00:00Z') / 1000;
    const r = presetToRange('range:ytd', jan1);
    expect([utcSecToDateString(r.from), utcSecToDateString(r.to)]).toEqual(['2027-01-01', '2027-01-01']);
  });

  it('uses inclusive full-day bounds', () => {
    const r = presetToRange('range:1m', NOW);
    expect(new Date(r.from * 1000).toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(new Date(r.to * 1000).toISOString()).toBe('2026-11-30T23:59:59.000Z');
  });
});

describe('planRangeLoad', () => {
  const TF_1H = 3600;

  it('does not clamp ranges within the cap', () => {
    const from = NOW - 10_000 * TF_1H;
    const plan = planRangeLoad(from, NOW, TF_1H);
    expect(plan.effectiveFrom).toBe(from);
    expect(plan.estimatedBars).toBe(10_001);
    expect(plan.clamped).toBe(false);
  });

  it('clamps deeply oversized ranges to a bounded span', () => {
    const from = NOW - 500_000 * TF_1H;
    const plan = planRangeLoad(from, NOW, TF_1H);
    expect(plan.estimatedBars).toBe(500_001);
    expect(plan.effectiveFrom).toBe(NOW - Math.ceil(TF_1H * MAX_WINDOW_BARS * RANGE_SPAN_HEADROOM));
    expect(plan.clamped).toBe(true);
    expect(plan.effectiveFrom).toBeGreaterThan(from);
  });

  it('keeps from when headroom already covers a barely-over estimate', () => {
    const from = NOW - Math.floor(MAX_WINDOW_BARS * 1.3) * TF_1H;
    const plan = planRangeLoad(from, NOW, TF_1H);
    expect(plan.effectiveFrom).toBe(from);
    expect(plan.clamped).toBe(false);
  });
});

describe('buildCandleQuery', () => {
  const TF_1H = 3600;

  it('builds the classic last-N-bars query for bar windows', () => {
    expect(buildCandleQuery({ kind: 'bars', bars: 500 }, 'XAUUSD', '1h', NOW, TF_1H))
      .toEqual({ symbol: 'XAUUSD', timeframe: '1h', bars: 500, to: NOW });
  });

  it('builds a pre-clamped from/to query for range windows', () => {
    const from = NOW - 500_000 * TF_1H;
    const q = buildCandleQuery({ kind: 'range', from, to: NOW }, 'XAUUSD', '1h', NOW, TF_1H);
    expect(q.symbol).toBe('XAUUSD');
    expect(q.to).toBe(NOW);
    expect(q.from).toBe(NOW - Math.ceil(TF_1H * MAX_WINDOW_BARS * RANGE_SPAN_HEADROOM));
    expect(q.from).toBeGreaterThan(from);
    expect(q.bars).toBe(MAX_WINDOW_BARS);
  });

  it('passes small ranges through unclamped', () => {
    const from = NOW - 100 * TF_1H;
    const q = buildCandleQuery({ kind: 'range', from, to: NOW }, 'XAUUSD', '1h', NOW, TF_1H);
    expect(q.from).toBe(from);
  });

  it('throws on inverted ranges and on all-windows', () => {
    expect(() => buildCandleQuery({ kind: 'range', from: NOW, to: NOW }, 'X', '1h', NOW, TF_1H)).toThrow();
    expect(() => buildCandleQuery({ kind: 'all' }, 'X', '1h', NOW, TF_1H)).toThrow();
  });
});

describe('applyWindowToSeries', () => {
  const candles = makeBars(20, 1_700_000_000);

  it('leaves all-windows untouched', () => {
    const applied = applyWindowToSeries(makeSeries(candles), { kind: 'all' }, 5);
    expect(applied.series.candles).toEqual(candles);
    expect(applied.trimmed).toBe(false);
  });

  it('keeps the last N bars for bar windows and never trims them', () => {
    const applied = applyWindowToSeries(makeSeries(candles), { kind: 'bars', bars: 5 }, 3);
    expect(applied.series.candles.map(c => c.time)).toEqual(candles.slice(-5).map(c => c.time));
    expect(applied.trimmed).toBe(false);
  });

  it('filters range windows inclusively', () => {
    const applied = applyWindowToSeries(
      makeSeries(candles),
      { kind: 'range', from: candles[5].time, to: candles[9].time },
    );
    expect(applied.series.candles.map(c => c.time)).toEqual(candles.slice(5, 10).map(c => c.time));
    expect(applied.actualFrom).toBe(candles[5].time);
    expect(applied.actualTo).toBe(candles[9].time);
  });

  it('trims oversized range windows to the most recent bars', () => {
    const applied = applyWindowToSeries(
      makeSeries(candles),
      { kind: 'range', from: candles[0].time, to: candles[19].time },
      5,
    );
    expect(applied.trimmed).toBe(true);
    expect(applied.series.candles.map(c => c.time)).toEqual(candles.slice(-5).map(c => c.time));
  });

  it('preserves series identity when nothing changes', () => {
    const series = makeSeries(candles);
    expect(applyWindowToSeries(series, { kind: 'all' }).series).toBe(series);
  });
});

describe('resolveFileLoadWindow', () => {
  const candles = makeBars(20, 1_700_000_000);
  const series = makeSeries(candles);
  const lastTime = candles[candles.length - 1].time;

  it('keeps a range window that overlaps the loaded files', () => {
    const requested = { kind: 'range' as const, from: candles[5].time, to: candles[9].time };
    expect(resolveFileLoadWindow(series, requested)).toEqual({ sel: requested, reset: false });
  });

  it('falls back to the entire file when the range has no candles in it', () => {
    const requested = { kind: 'range' as const, from: lastTime + 3600, to: lastTime + 86400 };
    expect(resolveFileLoadWindow(series, requested)).toEqual({ sel: { kind: 'all' }, reset: true });
  });

  it('leaves non-range windows untouched', () => {
    expect(resolveFileLoadWindow(series, { kind: 'all' })).toEqual({ sel: { kind: 'all' }, reset: false });
    expect(resolveFileLoadWindow(series, { kind: 'bars', bars: 500 }))
      .toEqual({ sel: { kind: 'bars', bars: 500 }, reset: false });
  });
});

describe('windowWarning', () => {
  const requested = { from: dateStringToUtcStart('2025-01-01'), to: dateStringToUtcEnd('2025-12-31') };
  const actual = { from: dateStringToUtcStart('2025-06-01'), to: dateStringToUtcEnd('2025-12-31') };

  it('names the cap and both windows for truncations', () => {
    const msg = windowWarning('cap', requested, actual);
    expect(msg).toContain('20,000');
    expect(msg).toContain('2025-01-01');
    expect(msg).toContain('2025-12-31');
    expect(msg).toContain('2025-06-01');
  });

  it('mentions no cap for coverage gaps', () => {
    const msg = windowWarning('coverage', requested, actual);
    expect(msg).not.toContain('20,000');
    expect(msg).toContain('2025-01-01');
    expect(msg).toContain('2025-06-01');
  });
});

describe('windowSig', () => {
  it('keys by window contents', () => {
    expect(windowSig({ kind: 'bars', bars: 500 })).toBe('b:500');
    expect(windowSig({ kind: 'all' })).toBe('a');
    expect(windowSig({ kind: 'range', from: 1, to: 2 })).toBe('r:1:2');
  });
});

describe('restoreWindow', () => {
  const barsOptions = [250, 500, 1000];

  it('restores a stored bar preset', () => {
    const r = restoreWindow({ preset: 'bars:500' }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 500 });
    expect(r.preset).toBe('bars:500');
    expect(r.note).toBeUndefined();
  });

  it('maps an Entire file session to the default on query sources', () => {
    const r = restoreWindow({ preset: 'all' }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 250 });
    expect(r.note?.level).toBe('info');
  });

  it('restores Entire file on file sources', () => {
    const r = restoreWindow({ preset: 'all' }, undefined, barsOptions, 'file', NOW, 250);
    expect(r.sel).toEqual({ kind: 'all' });
    expect(r.note).toBeUndefined();
  });

  it('rolls time presets forward to the current date', () => {
    const r = restoreWindow({ preset: 'range:1m', from: 1, to: 2 }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'range', ...presetToRange('range:1m', NOW) });
    expect(r.preset).toBe('range:1m');
  });

  it('restores This month as a rolling range', () => {
    const r = restoreWindow({ preset: 'range:mtd' }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'range', ...presetToRange('range:mtd', NOW) });
    expect(r.preset).toBe('range:mtd');
  });

  it('restores a custom range frozen at its stored bounds', () => {
    const r = restoreWindow({ preset: 'custom', from: 100, to: 200 }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'range', from: 100, to: 200 });
    expect(r.preset).toBe('custom');
  });

  it('falls back with a warning on an invalid custom range', () => {
    const r = restoreWindow({ preset: 'custom', from: 200, to: 100 }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 250 });
    expect(r.note?.level).toBe('warn');
  });

  it('keeps a legacy bars-only session in bars mode on file sources', () => {
    const r = restoreWindow(undefined, 500, barsOptions, 'file', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 500 });
    expect(r.preset).toBe('bars:500');
  });

  it('migrates a valid legacy bars value', () => {
    const r = restoreWindow(undefined, 250, barsOptions, 'query', NOW, 1000);
    expect(r.sel).toEqual({ kind: 'bars', bars: 250 });
  });

  it('ignores legacy bars outside the offered options', () => {
    const r = restoreWindow(undefined, 999, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 250 });
  });

  it('defaults to Entire file on file sources with no session', () => {
    const r = restoreWindow(undefined, undefined, barsOptions, 'file', NOW, 250);
    expect(r.sel).toEqual({ kind: 'all' });
    expect(r.preset).toBe('all');
  });

  it('ignores an unknown preset id', () => {
    const r = restoreWindow({ preset: 'range:7y' }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 250 });
  });

  it('falls back when a stored bar preset is no longer offered', () => {
    const r = restoreWindow({ preset: 'bars:999' }, undefined, barsOptions, 'query', NOW, 250);
    expect(r.sel).toEqual({ kind: 'bars', bars: 250 });
  });
});
