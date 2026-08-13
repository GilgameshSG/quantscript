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
