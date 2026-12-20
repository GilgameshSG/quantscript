// ── Null-volume parity and pivot sentinels (QS-031) ─────────────────────────
// The interpreter's DataFrame maps a missing candle volume (CFD parquet files
// store null) to NaN, so ta.cum/obv/mfi produce NaN. The streaming classes must
// do the same instead of letting JS coerce null to 0 (which fabricated
// cum=0 / obv=0 / mfi=100). Pivots must use the interpreter's null sentinel and
// never emit before the full left + right + 1 window exists.

import { describe, it, expect } from 'vitest';
import { cum, obv, mfi, Cum, OBV, MFI, PivotHigh, PivotLow } from '../src/index.ts';

describe('null-volume parity (QS-031)', () => {
  it('cum() and Cum treat null as NaN and stay NaN', () => {
    expect(cum([1, null as unknown as number, 3])).toEqual([1, NaN, NaN]);

    const c = new Cum();
    expect(c.update(1)).toBe(1);
    expect(c.update(null)).toBeNaN();
    expect(c.update(3)).toBeNaN();
  });

  it('obv() and OBV treat null volume as NaN on non-flat bars', () => {
    expect(obv([1, 2, 3], [10, null as unknown as number, 30])).toEqual([10, NaN, NaN]);

    const o = new OBV();
    expect(o.update(1, 10)).toBe(10); // seeds with the first bar's volume (TA-Lib OBV)
    expect(o.update(2, null)).toBeNaN();
    expect(o.update(3, 30)).toBeNaN();
  });

  it('OBV ignores null volume on a flat-close bar, matching the interpreter', () => {
    const o = new OBV();
    expect(o.update(5, 10)).toBe(10); // seeds with the first bar's volume
    expect(o.update(5, null)).toBe(10); // flat bar: volume never read
    expect(o.update(6, 4)).toBe(14);
  });

  it('mfi() and MFI return NaN on null volume instead of 100', () => {
    const m = new MFI(2);
    expect(m.update(10, 8, 9, 100)).toBeNaN(); // warmup
    expect(m.update(11, 9, 10, 100)).toBeNaN(); // warmup
    // Bar 2 is a down move whose volume is null: the sum is poisoned.
    expect(m.update(10, 8, 9, null)).toBeNaN();

    const arr = mfi([10, 11, 10], [8, 9, 8], [9, 10, 9], [100, null as unknown as number, 100], 2);
    expect(arr[2]).toBeNaN();
  });

  it('mfi() and MFI return NaN, not 100, on rising bars with null volume', () => {
    const arr = mfi([10, 11, 12], [8, 9, 10], [9, 10, 11], [100, null as unknown as number, 100], 2);
    expect(arr[2]).toBeNaN();
    const m = new MFI(2);
    m.update(10, 8, 9, 100);
    m.update(11, 9, 10, null);
    expect(m.update(12, 10, 11, 100)).toBeNaN();
  });
});

describe('PivotHigh / PivotLow sentinels and warmup (QS-031)', () => {
  it('PivotHigh returns null until the full window exists and on non-pivots', () => {
    const ph = new PivotHigh(2, 2); // 5-bar window
    const out = [1, 2, 3, 2, 1, 2, 3, 2, 1].map(v => ph.update(v));
    expect(out.slice(0, 4)).toEqual([null, null, null, null]);
    expect(out[4]).toBe(3); // peak at index 2, confirmed two bars later
    expect(out[5]).toBeNull();
    expect(out[6]).toBeNull();
    expect(out[8]).toBe(3); // peak at index 6, confirmed at index 8
  });

  it('PivotLow returns null until the full window exists and on non-pivots', () => {
    const pl = new PivotLow(2, 2);
    const out = [3, 2, 1, 2, 3].map(v => pl.update(v));
    expect(out.slice(0, 4)).toEqual([null, null, null, null]);
    expect(out[4]).toBe(1);
  });

  it('reset() clears pivot state', () => {
    const ph = new PivotHigh(2, 2);
    [1, 2, 3, 2, 1].forEach(v => ph.update(v));
    ph.reset();
    expect(ph.update(1)).toBeNull();
  });
});
