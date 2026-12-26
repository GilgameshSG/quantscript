// ── Labs chart window policy ─────────────────────────────────────────────────
// Pure functions and catalogs for the toolbar's window control: quick-range
// presets (bar counts + calendar periods) and a custom From/To date range.
// All time values are Unix seconds; date strings are UTC yyyy-mm-dd with
// inclusive day bounds (from = T00:00:00Z, to = T23:59:59Z). No DOM, no fetch.

import type { CandleSeries } from '@quantscript/lang';
import type { CandleQuery } from './data-source';

// ── Window model ────────────────────────────────────────────────────────

/** Load the last N bars ending now — the historical bars-mode behavior. */
export type BarsWindow = { kind: 'bars'; bars: number };
/** No slice at all: the whole loaded file. Only meaningful for 'file' sources. */
export type AllWindow = { kind: 'all' };
/** A fixed date window, loaded up front. Inclusive bounds, Unix seconds. */
export type RangeWindow = { kind: 'range'; from: number; to: number };

export type WindowSelection = BarsWindow | AllWindow | RangeWindow;

export type WindowPresetId =
  | `bars:${number}`
  | 'all'
  | 'range:mtd'
  | 'range:1m'
  | 'range:3m'
  | 'range:6m'
  | 'range:ytd'
  | 'range:1y'
  | 'custom';

export type TimePresetId = 'range:mtd' | 'range:1m' | 'range:3m' | 'range:6m' | 'range:ytd' | 'range:1y';

export interface WindowPreset {
  id: WindowPresetId;
  label: string;
}

/** The persisted shape of a window selection (see session.ts). */
export interface SessionWindow {
  /** Preset id; `from`/`to` are authoritative only for 'custom'. */
  preset: string;
  bars?: number;
  from?: number;
  to?: number;
}

// ── Constants ───────────────────────────────────────────────────────────

/** Hard cap on bars a window may hold. Ranges are pre-clamped and trimmed to
 *  this; a truncation is always warned about, never silent. */
export const MAX_WINDOW_BARS = 20_000;

/** Wall-clock slack (weekends/holidays) when pre-clamping an oversized span,
 *  so a clamped fetch still reaches the cap. */
export const RANGE_SPAN_HEADROOM = 1.6;

/** A loaded start later than requested by at most this is a normal market
 *  closure (weekend/holiday) and does not warn. */
export const COVERAGE_GAP_SECS = 3 * 86400;

/** Bar-count choices offered by the Window dropdown. 5000 is the adapters'
 *  single-page cap; 10000 is the backfill pager's default budget. */
export const VIEW_BARS_OPTIONS = [250, 500, 1000, 2500, 5000, 10000] as const;

const TIME_PRESET_LABELS: Record<TimePresetId, string> = {
  'range:mtd': 'This month',
  'range:1m': 'Last month',
  'range:3m': 'Last 3 months',
  'range:6m': 'Last 6 months',
  'range:ytd': 'This year',
  'range:1y': 'Last year',
};

const TIME_PRESETS: WindowPreset[] =
  (Object.keys(TIME_PRESET_LABELS) as TimePresetId[]).map(id => ({ id, label: TIME_PRESET_LABELS[id] }));

const CUSTOM_PRESET: WindowPreset = { id: 'custom', label: 'Custom range' };

/** Presets for query sources (bar counts + calendar periods + custom). Host
 *  bar options outside VIEW_BARS_OPTIONS (a custom `viewBars`) get their own
 *  bar preset. */
export function queryWindowPresets(barsOptions: readonly number[] = VIEW_BARS_OPTIONS): WindowPreset[] {
  return [
    ...barsOptions.map(n => ({ id: `bars:${n}` as WindowPresetId, label: `Last ${n} bars` })),
    ...TIME_PRESETS,
    CUSTOM_PRESET,
  ];
}

/** Presets for file sources: no bar counts (files are never sliced in bars
 *  mode), "Entire file" instead. */
export function fileWindowPresets(): WindowPreset[] {
  return [{ id: 'all', label: 'Entire file' }, ...TIME_PRESETS, CUSTOM_PRESET];
}

export const QUERY_WINDOW_PRESETS: WindowPreset[] = queryWindowPresets();
export const FILE_WINDOW_PRESETS: WindowPreset[] = fileWindowPresets();

// ── UTC date math ───────────────────────────────────────────────────────

export function utcSecToDateString(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/** Unix seconds of 00:00:00Z of a yyyy-mm-dd date. NaN for malformed input. */
export function dateStringToUtcStart(s: string): number {
  return Math.floor(Date.parse(`${s}T00:00:00Z`) / 1000);
}

/** Unix seconds of 23:59:59Z of a yyyy-mm-dd date. NaN for malformed input. */
export function dateStringToUtcEnd(s: string): number {
  return Math.floor(Date.parse(`${s}T23:59:59Z`) / 1000);
}

/** Calendar month arithmetic with end-of-month clamping
 *  (Jan 31 -1m → Dec 31; Mar 31 -1m → Feb 28/29). */
export function addMonthsClamped(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1 + n, 1));
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(d, daysInMonth);
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// ── Presets → absolute ranges (calendar-period semantics) ───────────────
//
// All presets cover complete calendar periods ending before the current one,
// except 'range:mtd' (1st of this month → today) and 'range:ytd' (Jan 1 →
// today). "Last month" = the previous calendar month; "Last 3/6 months" = the
// previous 3/6 complete calendar months; "Last year" = the previous calendar
// year.

export function presetToRange(preset: TimePresetId, nowSec: number): { from: number; to: number } {
  const today = utcSecToDateString(nowSec);
  const [year, month] = today.split('-').map(Number);
  const curMonthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  // Last day of the previous calendar month (23:59:59Z the second before).
  const prevMonthEnd = utcSecToDateString(dateStringToUtcStart(curMonthStart) - 1);

  let startStr: string;
  let endStr: string;
  switch (preset) {
    case 'range:mtd':
      startStr = curMonthStart;
      endStr = today;
      break;
    case 'range:1m':
      startStr = addMonthsClamped(curMonthStart, -1);
      endStr = prevMonthEnd;
      break;
    case 'range:3m':
      startStr = addMonthsClamped(curMonthStart, -3);
      endStr = prevMonthEnd;
      break;
    case 'range:6m':
      startStr = addMonthsClamped(curMonthStart, -6);
      endStr = prevMonthEnd;
      break;
    case 'range:ytd':
      startStr = `${year}-01-01`;
      endStr = today;
      break;
    case 'range:1y':
      startStr = `${year - 1}-01-01`;
      endStr = `${year - 1}-12-31`;
      break;
  }
  return { from: dateStringToUtcStart(startStr), to: dateStringToUtcEnd(endStr) };
}

// ── Range loading ───────────────────────────────────────────────────────

export interface RangeLoadPlan {
  /** Fetch start after pre-clamping (never before `from`). */
  effectiveFrom: number;
  /** Wall-clock bar estimate of the requested span. */
  estimatedBars: number;
  /** True when the fetch start was pulled in past `from` (a truncation). */
  clamped: boolean;
}

/** Bound an oversized range before fetching: fetchers see only a span that can
 *  yield at most ~cap bars (times weekend headroom), never an unbounded one. */
export function planRangeLoad(from: number, to: number, tfSecs: number): RangeLoadPlan {
  const estimatedBars = Math.ceil((to - from + 1) / tfSecs);
  if (estimatedBars <= MAX_WINDOW_BARS) return { effectiveFrom: from, estimatedBars, clamped: false };
  const span = Math.ceil(tfSecs * MAX_WINDOW_BARS * RANGE_SPAN_HEADROOM);
  const effectiveFrom = Math.max(from, to - span);
  return { effectiveFrom, estimatedBars, clamped: effectiveFrom > from };
}

export function buildCandleQuery(
  sel: WindowSelection,
  symbol: string,
  timeframe: string,
  nowSec: number,
  tfSecs: number,
): CandleQuery {
  if (sel.kind === 'range') {
    if (!(sel.from < sel.to)) throw new Error('window "from" must be before "to"');
    const plan = planRangeLoad(sel.from, sel.to, tfSecs);
    return { symbol, timeframe, bars: MAX_WINDOW_BARS, from: plan.effectiveFrom, to: sel.to };
  }
  if (sel.kind === 'bars') return { symbol, timeframe, bars: sel.bars, to: nowSec };
  throw new Error('an "all" window has no candle query');
}

export interface AppliedWindow {
  series: CandleSeries;
  /** True when candles over the cap were dropped from the front. */
  trimmed: boolean;
  actualFrom: number;
  actualTo: number;
}

/** Cut a loaded series to the window. `all` never slices; `bars` keeps the
 *  last N; `range` filters [from,to]. Over the cap, the most recent bars win
 *  (range windows only — files and bar windows are never trimmed). */
export function applyWindowToSeries(series: CandleSeries, sel: WindowSelection, cap = MAX_WINDOW_BARS): AppliedWindow {
  const candles = series.candles;
  let out = candles;
  if (sel.kind === 'bars') out = candles.slice(-sel.bars);
  else if (sel.kind === 'range') out = candles.filter(c => c.time >= sel.from && c.time <= sel.to);
  let trimmed = false;
  if (sel.kind === 'range' && out.length > cap) {
    out = out.slice(out.length - cap);
    trimmed = true;
  }
  return {
    series: out === candles ? series : { ...series, candles: out },
    trimmed,
    actualFrom: out.length > 0 ? out[0].time : 0,
    actualTo: out.length > 0 ? out[out.length - 1].time : 0,
  };
}

/** Resolve the window for a freshly loaded file series. Only range windows
 *  slice a file series (bars-mode is whole-file behavior on a file source).
 *  When the requested range has no candles in the new files, fall back to the
 *  entire file instead of leaving the chart empty. */
export function resolveFileLoadWindow(
  series: CandleSeries,
  requested: WindowSelection,
): { sel: WindowSelection; reset: boolean } {
  if (requested.kind !== 'range') return { sel: requested, reset: false };
  const applied = applyWindowToSeries(series, requested);
  if (applied.series.candles.length > 0) return { sel: requested, reset: false };
  return { sel: { kind: 'all' }, reset: true };
}

export function windowWarning(
  kind: 'cap' | 'coverage',
  requested: { from: number; to: number },
  actual: { from: number; to: number },
  capBars = MAX_WINDOW_BARS,
): string {
  const req = `${utcSecToDateString(requested.from)} → ${utcSecToDateString(requested.to)}`;
  const act = `${utcSecToDateString(actual.from)} → ${utcSecToDateString(actual.to)}`;
  if (kind === 'cap') {
    return `⚠ Window truncated to the most recent ${capBars.toLocaleString('en-US')} bars — requested ${req}, loaded ${act}. Narrow the range for a full window.`;
  }
  return `⚠ Window shorter than requested: requested ${req}, loaded ${act} — the source may not cover the full range.`;
}

export function windowSig(sel: WindowSelection): string {
  if (sel.kind === 'bars') return `b:${sel.bars}`;
  if (sel.kind === 'all') return 'a';
  return `r:${sel.from}:${sel.to}`;
}

// ── Session restore ─────────────────────────────────────────────────────

export interface RestoreWindowResult {
  sel: WindowSelection;
  preset: WindowPresetId;
  note?: { line: string; level: string };
}

/** Rebuild a window from a persisted session. Time presets are rolling (recomputed
 *  from `nowSec`); a custom range restores its exact saved bounds. A legacy
 *  `bars`-only session keeps bars-mode behavior on every source kind. */
export function restoreWindow(
  sessionWindow: SessionWindow | undefined,
  legacyBars: number | undefined,
  barsOptions: readonly number[],
  sourceKind: 'query' | 'file',
  nowSec: number,
  defaultBars: number,
): RestoreWindowResult {
  const fallback: RestoreWindowResult =
    sourceKind === 'file'
      ? { sel: { kind: 'all' }, preset: 'all' }
      : { sel: { kind: 'bars', bars: defaultBars }, preset: `bars:${defaultBars}` };

  const preset = sessionWindow?.preset;
  if (preset != null) {
    const barsMatch = /^bars:(\d+)$/.exec(preset);
    if (barsMatch) {
      const n = Number(barsMatch[1]);
      if (barsOptions.includes(n)) return { sel: { kind: 'bars', bars: n }, preset: `bars:${n}` };
      return fallback;
    }
    if (preset === 'all') {
      if (sourceKind === 'file') return { sel: { kind: 'all' }, preset: 'all' };
      return {
        ...fallback,
        note: { line: '⚠ Session: "Entire file" window is not available for this source — using the default window.', level: 'info' },
      };
    }
    if ((['range:mtd', 'range:1m', 'range:3m', 'range:6m', 'range:ytd', 'range:1y'] as string[]).includes(preset)) {
      const range = presetToRange(preset as TimePresetId, nowSec);
      return { sel: { kind: 'range', ...range }, preset: preset as TimePresetId };
    }
    if (preset === 'custom') {
      const { from, to } = sessionWindow ?? {};
      if (typeof from === 'number' && typeof to === 'number' && Number.isFinite(from) && Number.isFinite(to) && from < to) {
        return { sel: { kind: 'range', from, to }, preset: 'custom' };
      }
      return {
        ...fallback,
        note: { line: '⚠ Session: stored window is invalid — using the default.', level: 'warn' },
      };
    }
    return fallback;
  }

  if (typeof legacyBars === 'number' && barsOptions.includes(legacyBars)) {
    return { sel: { kind: 'bars', bars: legacyBars }, preset: `bars:${legacyBars}` };
  }
  return fallback;
}
