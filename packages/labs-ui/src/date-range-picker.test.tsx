import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DateRangePicker, monthGrid, shiftMonth, formatPickerRange } from './date-range-picker';

const sec = (iso: string) => Date.parse(iso) / 1000;

describe('monthGrid', () => {
  it('lays out six Monday-first weeks', () => {
    const cells = monthGrid(2026, 10); // November 2026 (0-based month)
    expect(cells).toHaveLength(42);
    // Nov 1, 2026 is a Sunday → the grid opens on Monday Oct 26.
    expect(cells[0].inMonth).toBe(false);
    const nov1 = cells.findIndex(c => c.inMonth);
    expect(nov1).toBe(6);
    expect(cells[nov1].day).toBe(1);
    expect(new Date(cells[nov1].sec * 1000).toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(cells.filter(c => c.inMonth)).toHaveLength(30);
  });

  it('starts on Monday when the first of the month is a Monday', () => {
    const cells = monthGrid(2026, 5); // June 2026 starts on a Monday
    expect(cells[0].inMonth).toBe(true);
    expect(cells[0].day).toBe(1);
  });
});

describe('shiftMonth', () => {
  it('rolls across year boundaries both ways', () => {
    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
    expect(shiftMonth(2026, 5, -6)).toEqual({ year: 2025, month: 11 });
  });
});

describe('formatPickerRange', () => {
  it('formats same-year ranges with one year', () => {
    expect(formatPickerRange(sec('2026-11-01T00:00:00Z'), sec('2026-11-30T23:59:59Z')))
      .toBe('Nov 1 – Nov 30, 2026');
  });

  it('formats cross-year ranges with both years', () => {
    expect(formatPickerRange(sec('2025-12-01T00:00:00Z'), sec('2026-01-31T23:59:59Z')))
      .toBe('Dec 1, 2025 – Jan 31, 2026');
  });

  it('collapses a single day', () => {
    expect(formatPickerRange(sec('2026-11-15T00:00:00Z'), sec('2026-11-15T23:59:59Z')))
      .toBe('Nov 15, 2026');
  });

  it('falls back when nothing is loaded', () => {
    expect(formatPickerRange(null, null)).toBe('Select range');
    expect(formatPickerRange(sec('2026-11-15T00:00:00Z'), null)).toBe('Nov 15, 2026');
  });
});

describe('DateRangePicker markup', () => {
  it('renders a closed trigger showing the window range', () => {
    const html = renderToStaticMarkup(
      <DateRangePicker
        from={sec('2026-11-01T00:00:00Z')}
        to={sec('2026-11-30T23:59:59Z')}
        onApply={() => {}}
      />,
    );
    expect(html).toContain('Nov 1 – Nov 30, 2026');
    expect(html).toContain('qs-drp-trigger');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('qs-drp-popover');
  });

  it('renders the prompt label when no window is loaded', () => {
    const html = renderToStaticMarkup(
      <DateRangePicker from={null} to={null} onApply={() => {}} />,
    );
    expect(html).toContain('Select range');
  });
});
