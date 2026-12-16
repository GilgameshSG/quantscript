// ── QuantScript — Annualisation Convention ───────────────────────────────────
// Annualised figures (Sharpe, Sortino, Calmar, annualised volatility and
// annualised return/ROI) extrapolate the observed window to a full year, so a
// short window produces misleading numbers. One rule is shared by analytics,
// sim-broker, platform UI and CLI/report tooling:
//
//   covered UTC calendar dates   display
//   < 30                         — / N/A  (status "insufficient")
//   30–364                       value*  (status "extrapolated")
//   >= 365                       value   (status "full")
//
// Covered dates are inclusive: Jan 1–Jan 30 is 30 calendar days; Jan 1–Dec 31
// is 365 calendar days. The value stays a number in the data object; status is
// carried separately so every surface formats it the same way.

export const MIN_ANNUALISATION_DAYS = 30;
export const FULL_YEAR_ANNUALISATION_DAYS = 365;
export const ANNUALISATION_FOOTNOTE =
  '* Annualized from less than one year of data; treat as provisional.';

export type AnnualisationStatus = 'insufficient' | 'extrapolated' | 'full';

export interface AnnualisationWindow {
  /** Inclusive UTC calendar dates covered by the span. */
  calendarDays: number;
  status: AnnualisationStatus;
}

const MS_PER_DAY = 86_400_000;

/** Inclusive UTC calendar dates between two timestamps in milliseconds. */
export function coveredCalendarDays(startMs: number, endMs: number): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  return Math.floor(endMs / MS_PER_DAY) - Math.floor(startMs / MS_PER_DAY) + 1;
}

/** Classify a millisecond timestamp span under the annualisation convention. */
export function classifyAnnualisation(startMs: number, endMs: number): AnnualisationWindow {
  const calendarDays = coveredCalendarDays(startMs, endMs);
  if (calendarDays < MIN_ANNUALISATION_DAYS) {
    return { calendarDays, status: 'insufficient' };
  }
  if (calendarDays < FULL_YEAR_ANNUALISATION_DAYS) {
    return { calendarDays, status: 'extrapolated' };
  }
  return { calendarDays, status: 'full' };
}

/** Same classification for Unix timestamps in seconds. */
export function classifyAnnualisationSeconds(startSec: number, endSec: number): AnnualisationWindow {
  return classifyAnnualisation(startSec * 1000, endSec * 1000);
}

/**
 * Add the convention's marker to an already-formatted annualised value:
 * em dash when status is insufficient or the value is missing, `*` when
 * extrapolated, plain otherwise.
 */
export function formatAnnualised(
  formatted: string | null,
  status: AnnualisationStatus,
  empty = '—',
): string {
  if (formatted == null || formatted === empty || status === 'insufficient') return empty;
  return status === 'extrapolated' ? `${formatted}*` : formatted;
}
