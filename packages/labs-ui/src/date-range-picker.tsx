"use client";

// ── Chart window date-range picker ───────────────────────────────────────────
// One widget in the chart toolbar: a trigger showing the current window range;
// clicking opens a two-month calendar popover (hotel/booking style). First
// click picks the start day, second click picks the end day and applies the
// range (UTC day bounds). All time values are Unix seconds; day cells carry
// UTC midnight seconds. No external date library.

import { useCallback, useEffect, useRef, useState } from 'react';
import { dateStringToUtcEnd, dateStringToUtcStart, utcSecToDateString } from './chart-window';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;

// ── Pure helpers ────────────────────────────────────────────────────────

export interface MonthCell {
  /** UTC midnight of the cell's day, Unix seconds. */
  sec: number;
  day: number;
  inMonth: boolean;
}

/** 42 day cells (6 Monday-first weeks) for a calendar month. */
export function monthGrid(year: number, month: number): MonthCell[] {
  const first = Date.UTC(year, month, 1) / 1000;
  const lead = (new Date(first * 1000).getUTCDay() + 6) % 7; // Monday-first
  const start = first - lead * 86400;
  const out: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const sec = start + i * 86400;
    const d = new Date(sec * 1000);
    out.push({ sec, day: d.getUTCDate(), inMonth: d.getUTCMonth() === month });
  }
  return out;
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

/** Human label for the trigger, e.g. "Nov 1 – Nov 30, 2026". */
export function formatPickerRange(fromSec: number | null, toSec: number | null): string {
  const fmtSingle = (sec: number): string => {
    const d = new Date(sec * 1000);
    return `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  };
  if (fromSec == null && toSec == null) return 'Select range';
  if (fromSec == null) return fmtSingle(toSec!);
  if (toSec == null) return fmtSingle(fromSec);
  if (utcSecToDateString(fromSec) === utcSecToDateString(toSec)) return fmtSingle(fromSec);
  const f = new Date(fromSec * 1000);
  const t = new Date(toSec * 1000);
  const fy = f.getUTCFullYear();
  const ty = t.getUTCFullYear();
  const fromPart = `${MONTH_SHORT[f.getUTCMonth()]} ${f.getUTCDate()}`;
  const toPart = `${MONTH_SHORT[t.getUTCMonth()]} ${t.getUTCDate()}`;
  return fy === ty
    ? `${fromPart} – ${toPart}, ${fy}`
    : `${fromPart}, ${fy} – ${toPart}, ${ty}`;
}

function dayStart(sec: number): number {
  return dateStringToUtcStart(utcSecToDateString(sec));
}

// ── Component ───────────────────────────────────────────────────────────

export interface DateRangePickerProps {
  /** The window currently displayed (requested range or loaded window), Unix s. */
  from: number | null;
  to: number | null;
  /** A complete day-bounded range was picked (from = day start, to = day end). */
  onApply: (from: number, to: number) => void;
  disabled?: boolean;
}

export function DateRangePicker({ from, to, onApply, disabled = false }: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ year: number; month: number }>(() => {
    const d = new Date((from ?? to ?? 0) * 1000);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
  });
  // Draft selection: day-start seconds. Both set = a complete range (the next
  // click starts a new one).
  const [selStart, setSelStart] = useState<number | null>(null);
  const [selEnd, setSelEnd] = useState<number | null>(null);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const openPicker = useCallback(() => {
    if (disabled) return;
    if (open) {
      setOpen(false);
      return;
    }
    const anchor = from ?? to ?? Math.floor(Date.now() / 1000);
    const d = new Date(anchor * 1000);
    setView({ year: d.getUTCFullYear(), month: d.getUTCMonth() });
    // Prefill with the displayed window so the popover opens on the current
    // selection; the first click starts a fresh range.
    setSelStart(from != null ? dayStart(from) : null);
    setSelEnd(to != null ? dayStart(to) : null);
    setHoverSec(null);
    setPos(null);
    setOpen(true);
  }, [disabled, open, from, to]);

  const handleDay = useCallback((day: number) => {
    if (selStart == null || selEnd != null) {
      setSelStart(day);
      setSelEnd(null);
      setHoverSec(null);
      return;
    }
    if (day < selStart) {
      setSelStart(day);
      setHoverSec(null);
      return;
    }
    setSelEnd(day);
    setOpen(false);
    setHoverSec(null);
    onApply(selStart, dateStringToUtcEnd(utcSecToDateString(day)));
  }, [selStart, selEnd, onApply]);

  // Place the fixed-position popover under the trigger (flip above if it would
  // overflow, clamp horizontally). Re-placed on resize while open.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const t = triggerRef.current?.getBoundingClientRect();
      const p = popoverRef.current?.getBoundingClientRect();
      if (!t || !p) return;
      const margin = 8;
      const left = Math.min(
        Math.max(margin, t.right - p.width),
        Math.max(margin, window.innerWidth - p.width - margin),
      );
      let top = t.bottom + 4;
      if (top + p.height > window.innerHeight - margin) top = Math.max(margin, t.top - p.height - 4);
      setPos({ left, top });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  // Close on outside click / Escape while open.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Highlighted span: the complete draft, or start→hover preview while picking.
  let lo: number | null = null;
  let hi: number | null = null;
  if (selStart != null) {
    const other = selEnd ?? hoverSec ?? selStart;
    lo = Math.min(selStart, other);
    hi = Math.max(selStart, other);
  }
  const todayStart = dayStart(Math.floor(Date.now() / 1000));
  const months = [view, shiftMonth(view.year, view.month, 1)];
  const hint = selStart == null
    ? 'Click a start date'
    : selEnd == null
      ? `Start ${MONTH_SHORT[new Date(selStart * 1000).getUTCMonth()]} ${new Date(selStart * 1000).getUTCDate()} — click an end date`
      : 'Click a date to start a new range';

  return (
    <span className="qs-drp">
      <button
        ref={triggerRef}
        type="button"
        className="qs-chart-select qs-drp-trigger"
        disabled={disabled}
        onClick={openPicker}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Chart window — click to pick a date range (UTC days)"
      >
        <span className="qs-drp-trigger-text">{formatPickerRange(from, to)}</span>
        <span className="qs-drp-caret">▾</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="qs-drp-popover"
          role="dialog"
          aria-label="Pick a chart window date range"
          style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
        >
          <div className="qs-drp-header">
            <button
              type="button"
              className="qs-drp-nav"
              aria-label="Previous month"
              onClick={() => setView(v => shiftMonth(v.year, v.month, -1))}
            >
              ‹
            </button>
            <div className="qs-drp-months">
              {months.map(({ year, month }) => (
                <div key={`${year}-${month}`} className="qs-drp-month">
                  <div className="qs-drp-month-title">{MONTH_NAMES[month]} {year}</div>
                  <div className="qs-drp-grid" onMouseLeave={() => setHoverSec(null)}>
                    {WEEKDAYS.map(w => (
                      <div key={w} className="qs-drp-weekday">{w}</div>
                    ))}
                    {monthGrid(year, month).map(cell => {
                      const d = new Date(cell.sec * 1000);
                      const cls = ['qs-drp-day'];
                      if (!cell.inMonth) cls.push('qs-drp-day-dim');
                      if (cell.sec === todayStart) cls.push('qs-drp-day-today');
                      if (lo != null && hi != null) {
                        if (cell.sec === lo) cls.push('qs-drp-day-start');
                        if (cell.sec === hi) cls.push('qs-drp-day-end');
                        if (cell.sec > lo && cell.sec < hi) cls.push('qs-drp-day-range');
                      }
                      return (
                        <button
                          key={cell.sec}
                          type="button"
                          className={cls.join(' ')}
                          aria-label={`${MONTH_SHORT[d.getUTCMonth()]} ${cell.day}, ${d.getUTCFullYear()}`}
                          onClick={() => handleDay(cell.sec)}
                          onMouseEnter={() => setHoverSec(cell.sec)}
                        >
                          {cell.day}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="qs-drp-nav"
              aria-label="Next month"
              onClick={() => setView(v => shiftMonth(v.year, v.month, 1))}
            >
              ›
            </button>
          </div>
          <div className="qs-drp-footer">{hint}</div>
        </div>
      )}
    </span>
  );
}
