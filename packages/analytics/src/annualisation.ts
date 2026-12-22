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

// ── Display helpers (shared by platform UI and labs-ui) ──────────────────────────

/** Unknown or missing dates are treated as insufficient: no annualised figure is
 *  shown until 30 covered calendar dates. */
export function windowForDates(
  startMs: number | null | undefined,
  endMs: number | null | undefined,
): AnnualisationWindow {
  if (startMs == null || endMs == null || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { calendarDays: 0, status: 'insufficient' };
  }
  return classifyAnnualisation(startMs, endMs);
}

export function windowForIsoDates(
  start: string | null | undefined,
  end: string | null | undefined,
): AnnualisationWindow {
  if (!start || !end) return { calendarDays: 0, status: 'insufficient' };
  return windowForDates(new Date(start).getTime(), new Date(end).getTime());
}

/** Prefer the status recorded on a report, falling back to its covered dates for
 *  older cached reports that predate the status fields. */
export function windowForRisk(
  risk: { annualisationStatus?: AnnualisationStatus; annualisationDays?: number } | null | undefined,
  startMs: number | null | undefined,
  endMs: number | null | undefined,
): AnnualisationWindow {
  const status = risk?.annualisationStatus;
  const days = risk?.annualisationDays;
  if (
    (status === 'insufficient' || status === 'extrapolated' || status === 'full') &&
    typeof days === 'number' &&
    Number.isFinite(days)
  ) {
    return { calendarDays: days, status };
  }
  return windowForDates(startMs, endMs);
}

/** Format a number to fixed decimals, returning null when it is not a value. */
export function fmtNumberOrNull(v: number | null | undefined, decimals = 2): string | null {
  if (v == null || Number.isNaN(v)) return null;
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '-';
  return v.toFixed(decimals);
}

/** Format an annualised ratio with the shared `*` / em-dash convention. */
export function fmtAnnualisedNumber(
  v: number | null | undefined,
  window: AnnualisationWindow,
  decimals = 2,
): string {
  return formatAnnualised(fmtNumberOrNull(v, decimals), window.status);
}
