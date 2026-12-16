import { describe, it, expect } from 'vitest';
import {
  ANNUALISATION_FOOTNOTE,
  FULL_YEAR_ANNUALISATION_DAYS,
  MIN_ANNUALISATION_DAYS,
  classifyAnnualisation,
  classifyAnnualisationSeconds,
  coveredCalendarDays,
  formatAnnualised,
} from '../src/annualisation.ts';

function utcMs(y: number, m: number, d: number, h = 0): number {
  return Date.UTC(y, m - 1, d, h);
}describe('coveredCalendarDays', () => {
  it('counts inclusive UTC calendar dates', () => {
    expect(coveredCalendarDays(utcMs(2025, 1, 1), utcMs(2025, 1, 1))).toBe(1);
    expect(coveredCalendarDays(utcMs(2025, 1, 1), utcMs(2025, 1, 1, 23))).toBe(1);
    expect(coveredCalendarDays(utcMs(2025, 1, 1, 23), utcMs(2025, 1, 2))).toBe(2);
    expect(coveredCalendarDays(utcMs(2025, 1, 1), utcMs(2025, 1, 30))).toBe(30);
    expect(coveredCalendarDays(utcMs(2025, 1, 1), utcMs(2025, 12, 31))).toBe(365);
  });

  it('returns 0 for invalid or reversed spans', () => {
    expect(coveredCalendarDays(utcMs(2025, 1, 2), utcMs(2025, 1, 1))).toBe(0);
    expect(coveredCalendarDays(NaN, utcMs(2025, 1, 1))).toBe(0);
  });
});

describe('classifyAnnualisation', () => {
  it('uses 30 and 365 covered UTC calendar dates as boundaries', () => {
    expect(MIN_ANNUALISATION_DAYS).toBe(30);
    expect(FULL_YEAR_ANNUALISATION_DAYS).toBe(365);

    expect(classifyAnnualisation(utcMs(2025, 1, 1), utcMs(2025, 1, 29))).toEqual({
      calendarDays: 29,
      status: 'insufficient',
    });
    expect(classifyAnnualisation(utcMs(2025, 1, 1), utcMs(2025, 1, 30))).toEqual({
      calendarDays: 30,
      status: 'extrapolated',
    });
    expect(classifyAnnualisation(utcMs(2025, 1, 1), utcMs(2025, 12, 30))).toEqual({
      calendarDays: 364,
      status: 'extrapolated',
    });
    expect(classifyAnnualisation(utcMs(2025, 1, 1), utcMs(2025, 12, 31))).toEqual({
      calendarDays: 365,
      status: 'full',
    });
  });

  it('classifies Unix-second timestamps identically', () => {
    const start = Math.floor(utcMs(2025, 1, 1) / 1000);
    expect(classifyAnnualisationSeconds(start, start + 29 * 86400)).toEqual({
      calendarDays: 30,
      status: 'extrapolated',
    });
    expect(classifyAnnualisationSeconds(start, start + 365 * 86400)).toEqual({
      calendarDays: 366,
      status: 'full',
    });
  });
});

describe('formatAnnualised', () => {
  it('renders em dash below 30 dates or for missing values', () => {
    expect(formatAnnualised('1.234', 'insufficient')).toBe('—');
    expect(formatAnnualised(null, 'extrapolated')).toBe('—');
    expect(formatAnnualised('2.5%', 'insufficient', 'N/A')).toBe('N/A');
  });

  it('marks extrapolated values with * and leaves full-year values plain', () => {
    expect(formatAnnualised('1.234', 'extrapolated')).toBe('1.234*');
    expect(formatAnnualised('2.5%', 'extrapolated')).toBe('2.5%*');
    expect(formatAnnualised('1.234', 'full')).toBe('1.234');
    expect(ANNUALISATION_FOOTNOTE).toBe(
      '* Annualized from less than one year of data; treat as provisional.',
    );
  });
});
