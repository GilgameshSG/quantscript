// ── QuantScript — Series<T> & CallableSeries ──────────────────────────────────

import type { QSValue } from './environment.ts';
import { qsNull } from './environment.ts';

// ── Series<T> — Time-series storage ─────────────────────────────────────────

export interface SeriesSnapshot<T> {
  values: (T | undefined)[];
  currentFrame: number;
}

export class Series<T> {
  private values: (T | undefined)[] = [];
  private _currentFrame = -1;

  get currentFrame(): number { return this._currentFrame; }
  get length(): number { return this.values.length; }

  advanceFrame(frameIndex: number): void { this._currentFrame = frameIndex; }
  set(value: T): void { this.values[this._currentFrame] = value; }

  get(offset: number = 0): T | undefined {
    // Lookbacks only reach into the past. Negative offsets would resolve past
    // the current frame, where pre-filled column series already hold future
    // bars (issue #115), so they are out of range like any offset before bar 0.
    if (offset < 0) return undefined;
    const idx = this._currentFrame - offset;
    if (idx < 0 || idx >= this.values.length) return undefined;
    return this.values[idx];
  }

  getAtFrame(frameIndex: number): T | undefined {
    if (frameIndex < 0 || frameIndex >= this.values.length) return undefined;
    return this.values[frameIndex];
  }

  setAtFrame(frameIndex: number, value: T): void {
    this.values[frameIndex] = value;
  }

  toArray(): (T | undefined)[] { return [...this.values]; }
  clear(): void { this.values = []; this._currentFrame = -1; }

  forEach(callback: (value: T, index: number) => void): void {
    for (let i = 0; i < this.values.length; i++) {
      const v = this.values[i];
      if (v !== undefined) callback(v, i);
    }
  }

  *[Symbol.iterator](): Iterator<T> {
    for (let i = 0; i < this.values.length; i++) {
      const v = this.values[i];
      if (v !== undefined) yield v;
    }
  }

  snapshot(): SeriesSnapshot<T> {
    return { values: [...this.values], currentFrame: this._currentFrame };
  }

  restore(snap: SeriesSnapshot<T>): void {
    this.values = [...snap.values];
    this._currentFrame = snap.currentFrame;
  }
}

// ── ShiftedSeries — offset view for nested historical access ─────────────────
// A historical access (`close[1]`) returns a past value that still carries a
// series for further lookback or lazy math: with `pair = close + close[1]`,
// `pair[1]` must read `close[1] + close[2]` (issue #86). The view answers
// get(k) with base.get(k + offset); views are cached per (base, offset) so
// ta.* indicator state keys stay stable across bars.

const shiftedViews = new WeakMap<Series<any>, Map<number, Series<any>>>();

export function shiftedSeries<T>(base: Series<T>, offset: number): Series<T> {
  if (!offset) return base;
  let byOffset = shiftedViews.get(base);
  if (!byOffset) {
    byOffset = new Map();
    shiftedViews.set(base, byOffset);
  }
  let view = byOffset.get(offset);
  if (!view) {
    view = {
      get(k: number = 0): T | undefined { return base.get(k + offset); },
      get length(): number { return base.length; },
      get currentFrame(): number { return base.currentFrame; },
    } as unknown as Series<T>;
    byOffset.set(offset, view);
  }
  return view as Series<T>;
}

// ── CallableSeries — Core QuantScript Abstraction ─────────────────────────────
// A callable function that acts as both a time-series accessor and a value.
// The `.series` field is the compatibility bridge for ta.* builtins.

export interface CallableSeries {
  (offset?: number): QSValue;
  readonly name: string;
  readonly series: Series<QSValue>;
  get(offset?: number): QSValue;
}

export function createCallableSeries(
  name: string,
  series: Series<QSValue>,
  evaluator?: (offset: number) => QSValue
): CallableSeries {
  const callable = ((offset: number = 0): QSValue => {
    if (evaluator) return evaluator(offset);
    return series.get(offset) ?? qsNull();
  }) as CallableSeries;

  Object.defineProperty(callable, 'name', { value: name, writable: false });
  Object.defineProperty(callable, 'series', { value: series, writable: false });
  callable.get = (offset: number = 0): QSValue =>
    series.get(offset) ?? qsNull();

  return callable;
}
