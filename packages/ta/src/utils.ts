// ── QuantScript TA — Utility Functions ───────────────────────────────────────
// Pure functions for series analysis. Batch functions operate on number[]
// arrays. Stateful classes process one value at a time for streaming use.

// ── Crossover / Crossunder ──────────────────────────────────────────────────

/**
 * Detect crossover: a[i-1] <= b[i-1] && a[i] > b[i].
 * If b is a single number, it's treated as a constant level.
 *
 * @returns Boolean array (true where crossover occurs).
 */
export function crossover(a: number[], b: number[] | number): boolean[] {
  const result: boolean[] = new Array(a.length).fill(false);
  if (typeof b === 'number') {
    for (let i = 1; i < a.length; i++) {
      result[i] = a[i - 1] <= b && a[i] > b;
    }
  } else {
    const len = Math.min(a.length, b.length);
    for (let i = 1; i < len; i++) {
      result[i] = a[i - 1] <= b[i - 1] && a[i] > b[i];
    }
  }
  return result;
}

/**
 * Detect crossunder: a[i-1] >= b[i-1] && a[i] < b[i].
 */
export function crossunder(a: number[], b: number[] | number): boolean[] {
  const result: boolean[] = new Array(a.length).fill(false);
  if (typeof b === 'number') {
    for (let i = 1; i < a.length; i++) {
      result[i] = a[i - 1] >= b && a[i] < b;
    }
  } else {
    const len = Math.min(a.length, b.length);
    for (let i = 1; i < len; i++) {
      result[i] = a[i - 1] >= b[i - 1] && a[i] < b[i];
    }
  }
  return result;
}

// ── Highest / Lowest ────────────────────────────────────────────────────────

/**
 * Highest value over a rolling window.
 * Returns NaN for indices where the window hasn't filled yet.
 */
export function highest(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let max = -Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (data[j] > max) max = data[j];
    }
    result[i] = max;
  }
  return result;
}

/**
 * Lowest value over a rolling window.
 */
export function lowest(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let min = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (data[j] < min) min = data[j];
    }
    result[i] = min;
  }
  return result;
}

/**
 * Index of the highest value in a rolling window (relative offset, 0 = current bar).
 * Returns negative offset (e.g., -3 means 3 bars ago). NaN if window not filled.
 */
export function highestbars(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let max = -Infinity, maxBar = -1;
    for (let j = i - period + 1; j <= i; j++) {
      if (data[j] > max) { max = data[j]; maxBar = j; }
    }
    result[i] = maxBar >= 0 ? -(i - maxBar) : NaN;
  }
  return result;
}

/**
 * Index of the lowest value in a rolling window (relative offset).
 */
export function lowestbars(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    let min = Infinity, minBar = -1;
    for (let j = i - period + 1; j <= i; j++) {
      if (data[j] < min) { min = data[j]; minBar = j; }
    }
    result[i] = minBar >= 0 ? -(i - minBar) : NaN;
  }
  return result;
}

// ── Change / Falling / Rising ───────────────────────────────────────────────

/**
 * Change = data[i] - data[i - period].
 */
export function change(data: number[], period = 1): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length <= period) return result;

  for (let i = period; i < data.length; i++) {
    result[i] = data[i] - data[i - period];
  }
  return result;
}

/**
 * Falling: returns true if data[i] < data[i - period].
 */
export function falling(data: number[], period = 1): boolean[] {
  const result: boolean[] = new Array(data.length).fill(false);
  if (period <= 0 || data.length <= period) return result;

  for (let i = period; i < data.length; i++) {
    result[i] = data[i] < data[i - period];
  }
  return result;
}

/**
 * Rising: returns true if data[i] > data[i - period].
 */
export function rising(data: number[], period = 1): boolean[] {
  const result: boolean[] = new Array(data.length).fill(false);
  if (period <= 0 || data.length <= period) return result;

  for (let i = period; i < data.length; i++) {
    result[i] = data[i] > data[i - period];
  }
  return result;
}

// ── Bars Since / Value When ─────────────────────────────────────────────────

/**
 * Number of bars since the condition was last true.
 * Returns NaN if the condition has never been true.
 */
export function barssince(condition: boolean[]): number[] {
  const result: number[] = new Array(condition.length).fill(NaN);
  let lastTrue = -1;

  for (let i = condition.length - 1; i >= 0; i--) {
    if (condition[i]) lastTrue = i;
    result[i] = lastTrue >= 0 ? i - lastTrue : NaN;
  }
  // Fix: barssince at the true bar itself should be 0
  return result;
}

/**
 * Value of source when condition was last true.
 * @param occurrence - Which occurrence to use (1 = most recent, default).
 */
export function valuewhen(condition: boolean[], source: number[], occurrence = 1): number[] {
  const result: number[] = new Array(condition.length).fill(NaN);
  if (occurrence < 1) return result;

  // Walk from right to left, collecting occurrences
  const occurrences: { idx: number; val: number }[] = [];
  for (let i = condition.length - 1; i >= 0; i--) {
    if (condition[i]) {
      occurrences.push({ idx: i, val: source[i] });
    }
  }

  // For each bar, find the nth occurrence at or before it
  let occIdx = 0;
  for (let i = 0; i < condition.length; i++) {
    // Count occurrences up to and including i
    while (occIdx < occurrences.length && occurrences[occIdx].idx >= i) occIdx++;
    // occIdx now points past the last occurrence <= i (going right-to-left)
    // We need the occurrence-th one from the end
    const target = occIdx - occurrence;
    if (target >= 0) {
      result[i] = occurrences[target].val;
    }
  }

  return result;
}

// ── Cum / NZ ────────────────────────────────────────────────────────────────

/**
 * Null/undefined → NaN. Missing volume (CFD parquet files store `null`) must
 * poison arithmetic instead of coercing to 0, matching the interpreter, whose
 * DataFrame maps a missing volume to NaN.
 */
export function nullToNaN(value: number | null | undefined): number {
  return value === null || value === undefined ? NaN : value;
}

/**
 * Cumulative sum of the series.
 */
export function cum(data: number[]): number[] {
  const result: number[] = new Array(data.length);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum += nullToNaN(data[i]);
    result[i] = sum;
  }
  return result;
}

/**
 * Replace NaN/null with a replacement value (default 0).
 */
export function nz(data: number[], replacement = 0): number[] {
  return data.map(v => isNaN(v) ? replacement : v);
}

// ── Correlation / Median / PercentRank ──────────────────────────────────────

/**
 * Pearson correlation coefficient over a rolling window.
 */
export function correlation(a: number[], b: number[], period: number): number[] {
  const len = Math.min(a.length, b.length);
  const result: number[] = new Array(len).fill(NaN);
  if (period < 2 || len < period) return result;

  for (let i = period - 1; i < len; i++) {
    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0, n = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sumX += a[j]; sumY += b[j];
      sumXY += a[j] * b[j];
      sumX2 += a[j] * a[j];
      sumY2 += b[j] * b[j];
      n++;
    }
    const denom = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
    result[i] = denom === 0 ? NaN : (n * sumXY - sumX * sumY) / denom;
  }
  return result;
}

/**
 * Median over a rolling window.
 */
export function median(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length < period) return result;

  for (let i = period - 1; i < data.length; i++) {
    const window = data.slice(i - period + 1, i + 1).sort((a, b) => a - b);
    const mid = Math.floor(window.length / 2);
    result[i] = window.length % 2 ? window[mid] : (window[mid - 1] + window[mid]) / 2;
  }
  return result;
}

/**
 * Percent rank: percentage of values in the window that are below the current value.
 */
export function percentrank(data: number[], period: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (period <= 0 || data.length <= period) return result;

  for (let i = period; i < data.length; i++) {
    const curr = data[i];
    let below = 0, total = 0;
    for (let j = i - period; j < i; j++) {
      total++;
      if (data[j] < curr) below++;
    }
    result[i] = total > 0 ? 100 * below / total : NaN;
  }
  return result;
}

// ── Pivot High / Pivot Low ──────────────────────────────────────────────────

/**
 * Pivot High: returns the value if it's a local high with leftBars bars to the
 * left and rightBars bars to the right all lower. NaN otherwise.
 * Note: the pivot is detected rightBars after it occurs.
 */
export function pivothigh(data: number[], leftBars: number, rightBars: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (leftBars <= 0 || rightBars <= 0) return result;

  for (let i = rightBars; i < data.length - leftBars; i++) {
    const pivotIdx = i;
    const pivotVal = data[pivotIdx];
    let isPivot = true;

    for (let j = 1; j <= leftBars; j++) {
      if (data[pivotIdx - j] >= pivotVal) { isPivot = false; break; }
    }
    if (!isPivot) continue;

    for (let j = 1; j <= rightBars; j++) {
      if (data[pivotIdx + j] >= pivotVal) { isPivot = false; break; }
    }
    if (isPivot) result[i + rightBars] = pivotVal;
  }
  return result;
}

/**
 * Pivot Low: returns the value if it's a local low.
 */
export function pivotlow(data: number[], leftBars: number, rightBars: number): number[] {
  const result: number[] = new Array(data.length).fill(NaN);
  if (leftBars <= 0 || rightBars <= 0) return result;

  for (let i = rightBars; i < data.length - leftBars; i++) {
    const pivotIdx = i;
    const pivotVal = data[pivotIdx];
    let isPivot = true;

    for (let j = 1; j <= leftBars; j++) {
      if (data[pivotIdx - j] <= pivotVal) { isPivot = false; break; }
    }
    if (!isPivot) continue;

    for (let j = 1; j <= rightBars; j++) {
      if (data[pivotIdx + j] <= pivotVal) { isPivot = false; break; }
    }
    if (isPivot) result[i + rightBars] = pivotVal;
  }
  return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// ── Stateful Streaming Classes ────────────────────────────────────────────────
// ═════════════════════════════════════════════════════════════════════════════
// Each class processes one value at a time, matching the .qs interpreter's
// ta.* behavior. Use these in .mjs ports and live trading.

// ── Crossover / Crossunder ──────────────────────────────────────────────────

/**
 * Stateful crossover detector: a crosses above b.
 * update(a, b) returns true when a crosses above b.
 */
export class Crossover {
  private prevA = NaN;
  private prevB = NaN;
  /** Feed next bar. b can be a number (constant level) or fed separately. */
  update(a: number, b: number): boolean {
    const crossed = this.prevA <= this.prevB && a > b;
    this.prevA = a;
    this.prevB = b;
    return crossed;
  }
  reset(): void { this.prevA = NaN; this.prevB = NaN; }
}

/**
 * Stateful crossunder detector: a crosses below b.
 */
export class Crossunder {
  private prevA = NaN;
  private prevB = NaN;
  update(a: number, b: number): boolean {
    const crossed = this.prevA >= this.prevB && a < b;
    this.prevA = a;
    this.prevB = b;
    return crossed;
  }
  reset(): void { this.prevA = NaN; this.prevB = NaN; }
}

// ── Highest / Lowest ────────────────────────────────────────────────────────

/**
 * Stateful rolling highest over a fixed window.
 */
export class Highest {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.buf = new Array(period).fill(-Infinity);
  }
  update(value: number): number {
    this.buf[this.count % this.period] = value;
    this.count++;
    if (this.count < this.period) return NaN;
    let max = -Infinity;
    for (let j = 0; j < this.period; j++) {
      if (this.buf[j] > max) max = this.buf[j];
    }
    return max;
  }
  reset(): void { this.buf.fill(-Infinity); this.count = 0; }
}

/**
 * Stateful rolling lowest over a fixed window.
 */
export class Lowest {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.buf = new Array(period).fill(Infinity);
  }
  update(value: number): number {
    this.buf[this.count % this.period] = value;
    this.count++;
    if (this.count < this.period) return NaN;
    let min = Infinity;
    for (let j = 0; j < this.period; j++) {
      if (this.buf[j] < min) min = this.buf[j];
    }
    return min;
  }
  reset(): void { this.buf.fill(Infinity); this.count = 0; }
}

/**
 * Stateful highestbars: negative offset (0 = current) of highest value in window.
 */
export class HighestBars {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.buf = new Array(period).fill(NaN);
  }
  update(value: number): number {
    this.buf[this.count % this.period] = value;
    this.count++;
    if (this.count < this.period) return NaN;
    let max = -Infinity, maxBar = -1;
    for (let j = 0; j < this.period; j++) {
      const idx = (this.count - this.period + j) % this.period;
      if (this.buf[idx] > max) { max = this.buf[idx]; maxBar = j; }
    }
    return -(this.period - 1 - maxBar);
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

/**
 * Stateful lowestbars: negative offset of lowest value in window.
 */
export class LowestBars {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.buf = new Array(period).fill(NaN);
  }
  update(value: number): number {
    this.buf[this.count % this.period] = value;
    this.count++;
    if (this.count < this.period) return NaN;
    let min = Infinity, minBar = -1;
    for (let j = 0; j < this.period; j++) {
      const idx = (this.count - this.period + j) % this.period;
      if (this.buf[idx] < min) { min = this.buf[idx]; minBar = j; }
    }
    return -(this.period - 1 - minBar);
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

// ── Change / Falling / Rising ───────────────────────────────────────────────

/**
 * Stateful change: current value minus value `period` bars ago.
 */
export class Change {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period = 1) {
    this.period = period;
    this.buf = new Array(period + 1).fill(NaN);
  }
  update(value: number): number {
    this.buf[this.count % (this.period + 1)] = value;
    this.count++;
    if (this.count <= this.period) return NaN;
    const prev = this.buf[(this.count - this.period - 1) % (this.period + 1)];
    return value - prev;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

/**
 * Stateful falling: true if current < value `period` bars ago.
 */
export class Falling {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period = 1) {
    this.period = period;
    this.buf = new Array(period + 1).fill(NaN);
  }
  update(value: number): boolean {
    this.buf[this.count % (this.period + 1)] = value;
    this.count++;
    if (this.count <= this.period) return false;
    const prev = this.buf[(this.count - this.period - 1) % (this.period + 1)];
    return value < prev;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

/**
 * Stateful rising: true if current > value `period` bars ago.
 */
export class Rising {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period = 1) {
    this.period = period;
    this.buf = new Array(period + 1).fill(NaN);
  }
  update(value: number): boolean {
    this.buf[this.count % (this.period + 1)] = value;
    this.count++;
    if (this.count <= this.period) return false;
    const prev = this.buf[(this.count - this.period - 1) % (this.period + 1)];
    return value > prev;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

// ── Bars Since / Value When ─────────────────────────────────────────────────

/**
 * Stateful barssince: count of bars since condition was last true.
 */
export class Barssince {
  private count = 0;
  private sinceLast = -1;
  update(condition: boolean): number {
    this.count++;
    if (condition) { this.sinceLast = 0; return 0; }
    if (this.sinceLast < 0) return NaN;
    this.sinceLast++;
    return this.sinceLast;
  }
  reset(): void { this.count = 0; this.sinceLast = -1; }
}

/**
 * Stateful valuewhen: value of source when condition was last true.
 * @param occurrence - Which occurrence (1 = most recent).
 */
export class Valuewhen {
  private occurrence: number;
  private history: number[] = [];
  update(condition: boolean, value: number): number {
    if (condition) {
      this.history.unshift(value);
      if (this.history.length > this.occurrence + 10) this.history.length = this.occurrence + 10;
    }
    if (this.history.length < this.occurrence) return NaN;
    return this.history[this.occurrence - 1];
  }
  // Clamp like the interpreter: occurrence < 1 means "most recent".
  constructor(occurrence = 1) { this.occurrence = Math.max(1, Math.round(occurrence)); }
  reset(): void { this.history = []; }
}

// ── Cum ─────────────────────────────────────────────────────────────────────

/**
 * Stateful cumulative sum.
 */
export class Cum {
  private sum = 0;
  update(value: number | null): number {
    this.sum += nullToNaN(value);
    return this.sum;
  }
  reset(): void { this.sum = 0; }
}

// ── Correlation ─────────────────────────────────────────────────────────────

/**
 * Stateful rolling Pearson correlation over a fixed window.
 */
export class Correlation {
  private period: number;
  private bufA: number[];
  private bufB: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.bufA = new Array(period).fill(NaN);
    this.bufB = new Array(period).fill(NaN);
  }
  update(a: number, b: number): number {
    const idx = this.count % this.period;
    this.bufA[idx] = a;
    this.bufB[idx] = b;
    this.count++;
    if (this.count < this.period) return NaN;
    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0;
    for (let j = 0; j < this.period; j++) {
      sumX += this.bufA[j]; sumY += this.bufB[j];
      sumXY += this.bufA[j] * this.bufB[j];
      sumX2 += this.bufA[j] * this.bufA[j];
      sumY2 += this.bufB[j] * this.bufB[j];
    }
    const n = this.period;
    const denom = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
    return denom === 0 ? NaN : (n * sumXY - sumX * sumY) / denom;
  }
  reset(): void { this.bufA.fill(NaN); this.bufB.fill(NaN); this.count = 0; }
}

// ── Median ──────────────────────────────────────────────────────────────────

/**
 * Stateful rolling median over a fixed window.
 */
export class Median {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.buf = new Array(period).fill(NaN);
  }
  update(value: number): number {
    this.buf[this.count % this.period] = value;
    this.count++;
    if (this.count < this.period) return NaN;
    const sorted = [...this.buf].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

// ── PercentRank ─────────────────────────────────────────────────────────────

/**
 * Stateful percent rank: percentage of values in the lookback window
 * that are below the current value.
 * Matches the batch function: compares current against the previous `period` values.
 */
export class PercentRank {
  private period: number;
  private buf: number[];
  private count = 0;
  constructor(period: number) {
    this.period = period;
    this.buf = new Array(period).fill(NaN);
  }
  update(value: number): number {
    this.count++;
    if (this.count <= this.period) {
      // Still filling — store and return NaN
      this.buf[(this.count - 1) % this.period] = value;
      return NaN;
    }
    // Compare current value against the previous `period` values in the buffer
    let below = 0;
    for (let j = 0; j < this.period; j++) {
      if (this.buf[j] < value) below++;
    }
    const result = 100 * below / this.period;
    // Now overwrite the oldest slot with the current value
    this.buf[(this.count - 1) % this.period] = value;
    return result;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

// ── Pivot High / Pivot Low ──────────────────────────────────────────────────

/**
 * Stateful pivot high detector.
 * Emits the pivot value `rightBars` bars after the pivot occurs; returns null
 * until the full `leftBars + rightBars + 1` window exists and on non-pivot bars,
 * matching the interpreter's qsNull() sentinel.
 */
export class PivotHigh {
  private leftBars: number;
  private rightBars: number;
  private buf: number[];
  private count = 0;
  constructor(leftBars: number, rightBars: number) {
    this.leftBars = leftBars;
    this.rightBars = rightBars;
    const total = leftBars + rightBars + 1;
    this.buf = new Array(total).fill(NaN);
  }
  update(value: number): number | null {
    const total = this.leftBars + this.rightBars + 1;
    this.buf[this.count % total] = value;
    this.count++;
    if (this.count < total) return null;
    // Check if the bar at position (count - rightBars - 1) is a pivot high
    const pivotPos = (this.count - this.rightBars - 1 + total * 100) % total;
    const pivotVal = this.buf[pivotPos];
    for (let j = 1; j <= this.leftBars; j++) {
      const leftPos = (pivotPos - j + total) % total;
      if (this.buf[leftPos] >= pivotVal) return null;
    }
    for (let j = 1; j <= this.rightBars; j++) {
      const rightPos = (pivotPos + j) % total;
      if (this.buf[rightPos] >= pivotVal) return null;
    }
    return pivotVal;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}

/**
 * Stateful pivot low detector.
 * Emits the pivot value `rightBars` bars after the pivot occurs; returns null
 * until the full `leftBars + rightBars + 1` window exists and on non-pivot bars.
 */
export class PivotLow {
  private leftBars: number;
  private rightBars: number;
  private buf: number[];
  private count = 0;
  constructor(leftBars: number, rightBars: number) {
    this.leftBars = leftBars;
    this.rightBars = rightBars;
    const total = leftBars + rightBars + 1;
    this.buf = new Array(total).fill(NaN);
  }
  update(value: number): number | null {
    const total = this.leftBars + this.rightBars + 1;
    this.buf[this.count % total] = value;
    this.count++;
    if (this.count < total) return null;
    const pivotPos = (this.count - this.rightBars - 1 + total * 100) % total;
    const pivotVal = this.buf[pivotPos];
    for (let j = 1; j <= this.leftBars; j++) {
      const leftPos = (pivotPos - j + total) % total;
      if (this.buf[leftPos] <= pivotVal) return null;
    }
    for (let j = 1; j <= this.rightBars; j++) {
      const rightPos = (pivotPos + j) % total;
      if (this.buf[rightPos] <= pivotVal) return null;
    }
    return pivotVal;
  }
  reset(): void { this.buf.fill(NaN); this.count = 0; }
}
