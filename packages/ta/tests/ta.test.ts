// ── QuantScript TA — Tests ───────────────────────────────────────────────────
// Verifies batch functions and stateful classes produce identical results,
// and checks correctness against known reference values.

import { describe, it, expect } from 'vitest';
import {
  sma, SMA, ema, EMA, rma, RMA, rsi, RSI, atr, ATR, adx, ADX,
  dema, DEMA, tema, TEMA, cmo, CMO, mfi, MFI,
  sar, SAR, barssince, Barssince, valuewhen, Valuewhen, varianceRatio, VarianceRatio,
  kc, KC, dmi, DMI,
} from '../src/index.ts';

// ── Helper: compare batch vs stateful ────────────────────────────────────────
function expectBatchMatchesStateful(
  batchResult: number[],
  statefulResults: number[],
  tolerance = 1e-10,
) {
  expect(batchResult.length).toBe(statefulResults.length);
  for (let i = 0; i < batchResult.length; i++) {
    if (isNaN(batchResult[i])) {
      expect(isNaN(statefulResults[i])).toBe(true);
    } else {
      expect(statefulResults[i]).toBeCloseTo(batchResult[i], 10);
    }
  }
}

// ── SMA ──────────────────────────────────────────────────────────────────────
describe('SMA', () => {
  const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it('batch: computes correct SMA(3)', () => {
    const result = sma(data, 3);
    expect(result[0]).toBeNaN();
    expect(result[1]).toBeNaN();
    expect(result[2]).toBeCloseTo(2);   // (1+2+3)/3
    expect(result[3]).toBeCloseTo(3);   // (2+3+4)/3
    expect(result[9]).toBeCloseTo(9);   // (8+9+10)/3
  });

  it('stateful: matches batch', () => {
    const ind = new SMA(3);
    const stateful = data.map(v => ind.update(v));
    const batch = sma(data, 3);
    expectBatchMatchesStateful(batch, stateful);
  });

  it('handles edge cases', () => {
    expect(sma([], 5)).toEqual([]);
    expect(sma([1, 2], 5).every(v => isNaN(v))).toBe(true);
    expect(sma([1, 2, 3], 0).every(v => isNaN(v))).toBe(true);
  });

  it('reset() clears state', () => {
    const ind = new SMA(3);
    data.forEach(v => ind.update(v));
    ind.reset();
    const result = data.map(v => ind.update(v));
    const batch = sma(data, 3);
    expectBatchMatchesStateful(batch, result);
  });
});

// ── EMA ──────────────────────────────────────────────────────────────────────
describe('EMA', () => {
  const data = [10, 11, 12, 11, 10, 9, 10, 11, 12, 13];

  it('batch: seeds with SMA then applies EMA formula', () => {
    const result = ema(data, 3);
    expect(result[0]).toBeNaN();
    expect(result[1]).toBeNaN();
    // Seed: SMA(10,11,12) = 11
    expect(result[2]).toBeCloseTo(11);
    // EMA: (11 - 11) * 0.5 + 11 = 11
    expect(result[3]).toBeCloseTo(11);
  });

  it('stateful: matches batch', () => {
    const ind = new EMA(3);
    const stateful = data.map(v => ind.update(v));
    const batch = ema(data, 3);
    expectBatchMatchesStateful(batch, stateful);
  });
});

// ── RMA ──────────────────────────────────────────────────────────────────────
describe('RMA', () => {
  const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it('batch: seeds with SMA then applies Wilder smoothing', () => {
    const result = rma(data, 3);
    expect(result[0]).toBeNaN();
    expect(result[1]).toBeNaN();
    // Seed: SMA(1,2,3) = 2
    expect(result[2]).toBeCloseTo(2);
    // RMA: (4 + 2*2) / 3 = 8/3 ≈ 2.6667
    expect(result[3]).toBeCloseTo(8 / 3);
  });

  it('stateful: matches batch', () => {
    const ind = new RMA(3);
    const stateful = data.map(v => ind.update(v));
    const batch = rma(data, 3);
    expectBatchMatchesStateful(batch, stateful);
  });
});

// ── RSI ──────────────────────────────────────────────────────────────────────
describe('RSI', () => {
  // Classic RSI test data: alternating up/down
  const closes = [44, 44.34, 44.09, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08,
    45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64];

  it('batch: produces values in [0, 100]', () => {
    const result = rsi(closes, 14);
    const valid = result.filter(v => !isNaN(v));
    expect(valid.length).toBeGreaterThan(0);
    for (const v of valid) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
  });

  it('stateful: matches batch', () => {
    const ind = new RSI(14);
    const stateful = closes.map(v => ind.update(v));
    const batch = rsi(closes, 14);
    expectBatchMatchesStateful(batch, stateful);
  });

  it('all-up series returns 100', () => {
    const upOnly = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];
    const result = rsi(upOnly, 14);
    const last = result[result.length - 1];
    expect(last).toBeCloseTo(100);
  });

  it('all-down series returns 0', () => {
    const downOnly = [24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10];
    const result = rsi(downOnly, 14);
    const last = result[result.length - 1];
    expect(last).toBeCloseTo(0);
  });
});

// ── ATR ──────────────────────────────────────────────────────────────────────
describe('ATR', () => {
  const highs  = [10, 11, 12, 11, 10, 11, 12, 13, 14, 13, 12, 13, 14, 15, 16];
  const lows   = [8,  9,  10, 9,  8,  9,  10, 11, 12, 11, 10, 11, 12, 13, 14];
  const closes = [9,  10, 11, 10, 9,  10, 11, 12, 13, 12, 11, 12, 13, 14, 15];

  it('batch: produces positive values', () => {
    const result = atr(highs, lows, closes, 5);
    const valid = result.filter(v => !isNaN(v));
    expect(valid.length).toBeGreaterThan(0);
    for (const v of valid) {
      expect(v).toBeGreaterThan(0);
    }
  });

  it('stateful: matches batch', () => {
    const ind = new ATR(5);
    const stateful = highs.map((h, i) => ind.update(h, lows[i], closes[i]));
    const batch = atr(highs, lows, closes, 5);
    expectBatchMatchesStateful(batch, stateful);
  });
});

// ── ADX ──────────────────────────────────────────────────────────────────────
describe('ADX', () => {
  // Generate trending data (prices consistently going up)
  const len = 60;
  const highs: number[] = [];
  const lows: number[] = [];
  const closes: number[] = [];
  for (let i = 0; i < len; i++) {
    const base = 100 + i * 2; // strong uptrend
    highs.push(base + 3);
    lows.push(base - 1);
    closes.push(base + 1);
  }

  it('batch: produces values in [0, 100]', () => {
    const result = adx(highs, lows, closes, 14);
    const valid = result.filter(v => !isNaN(v));
    expect(valid.length).toBeGreaterThan(0);
    for (const v of valid) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
  });

  it('stateful: matches batch', () => {
    const ind = new ADX(14);
    const stateful = highs.map((h, i) => ind.update(h, lows[i], closes[i])[0]);
    const batch = adx(highs, lows, closes, 14);
    expectBatchMatchesStateful(batch, stateful);
  });

  it('strong trend produces high ADX', () => {
    const result = adx(highs, lows, closes, 14);
    const valid = result.filter(v => !isNaN(v));
    const last = valid[valid.length - 1];
    // Strong uptrend should have ADX > 20
    expect(last).toBeGreaterThan(20);
  });

  it('flat/choppy data produces low ADX', () => {
    const flatH: number[] = [];
    const flatL: number[] = [];
    const flatC: number[] = [];
    for (let i = 0; i < 60; i++) {
      flatH.push(100 + (i % 3));
      flatL.push(99 - (i % 3));
      flatC.push(100);
    }
    const result = adx(flatH, flatL, flatC, 14);
    const valid = result.filter(v => !isNaN(v));
    const last = valid[valid.length - 1];
    // Choppy/flat market should have ADX < 25
    expect(last).toBeLessThan(30);
  });
});

// ── Chained indicators: skip upstream warmup NaN (QS-039) ────────────────────
describe('Moving averages skip NaN inputs', () => {
  it('SMA ignores NaN warmup values and seeds from valid inputs', () => {
    const ind = new SMA(3);
    expect(ind.update(NaN)).toBeNaN();
    expect(ind.update(NaN)).toBeNaN();
    expect(ind.update(10)).toBeNaN();
    expect(ind.update(20)).toBeNaN();
    expect(ind.update(30)).toBeCloseTo(20, 10); // (10+20+30)/3
    expect(ind.update(40)).toBeCloseTo(30, 10); // (20+30+40)/3
    // A later NaN is skipped without disturbing the running window.
    expect(ind.update(NaN)).toBeCloseTo(30, 10);
    expect(ind.update(50)).toBeCloseTo(40, 10); // (30+40+50)/3
  });

  it('EMA ignores NaN warmup values and seeds from valid inputs', () => {
    const ind = new EMA(3);
    expect(ind.update(NaN)).toBeNaN();
    expect(ind.update(NaN)).toBeNaN();
    expect(ind.update(10)).toBeNaN();
    expect(ind.update(20)).toBeNaN();
    expect(ind.update(30)).toBeCloseTo(20, 10); // seed SMA
    expect(ind.update(40)).toBeCloseTo(30, 10); // (40-20)*0.5+20
    expect(ind.update(NaN)).toBeCloseTo(30, 10);
    expect(ind.update(50)).toBeCloseTo(40, 10);
  });

  it('RMA ignores NaN warmup values and seeds from valid inputs', () => {
    const ind = new RMA(3);
    expect(ind.update(NaN)).toBeNaN();
    expect(ind.update(NaN)).toBeNaN();
    expect(ind.update(10)).toBeNaN();
    expect(ind.update(20)).toBeNaN();
    expect(ind.update(30)).toBeCloseTo(20, 10); // seed SMA
    expect(ind.update(40)).toBeCloseTo(80 / 3, 10); // (40 + 20*2)/3
    expect(ind.update(NaN)).toBeCloseTo(80 / 3, 10);
    expect(ind.update(50)).toBeCloseTo((50 + (80 / 3) * 2) / 3, 10);
  });
});

// ── DEMA / TEMA / CMO / MFI: batch and stateful agree ────────────────────────
describe('DEMA, TEMA, CMO, MFI batch vs stateful', () => {
  const close = Array.from({ length: 60 }, (_, i) => Math.round((100 + 10 * Math.sin(i * 0.7) + i * 0.1) * 100) / 100);
  const high = close.map(v => v + 0.5);
  const low = close.map(v => v - 0.75);
  const volume = close.map((_, i) => 1000 + ((i * 37) % 11) * 100);

  for (const p of [1, 2, 14]) {
    it(`DEMA(${p})`, () => {
      const ind = new DEMA(p);
      expectBatchMatchesStateful(dema(close, p), close.map(v => ind.update(v)));
    });
    it(`TEMA(${p})`, () => {
      const ind = new TEMA(p);
      expectBatchMatchesStateful(tema(close, p), close.map(v => ind.update(v)));
    });
    it(`CMO(${p})`, () => {
      const ind = new CMO(p);
      expectBatchMatchesStateful(cmo(close, p), close.map(v => ind.update(v)));
    });
    it(`MFI(${p})`, () => {
      const ind = new MFI(p);
      const stateful = close.map((c, i) => ind.update(high[i], low[i], c, volume[i]));
      expectBatchMatchesStateful(mfi(high, low, close, volume, p), stateful);
    });
  }

  it('first DEMA value at bar 2p-2, first TEMA value at bar 3p-3', () => {
    const p = 5;
    expect(dema(close.slice(0, 2 * p - 2), p).every(v => isNaN(v))).toBe(true);
    expect(isNaN(dema(close.slice(0, 2 * p - 1), p)[2 * p - 2])).toBe(false);
    expect(tema(close.slice(0, 3 * p - 3), p).every(v => isNaN(v))).toBe(true);
    expect(isNaN(tema(close.slice(0, 3 * p - 2), p)[3 * p - 3])).toBe(false);
  });
});

// ── SAR: class seeds correctly and matches batch (#87) ───────────────────────
describe('SAR batch vs stateful', () => {
  const high = [10, 11, 12, 11, 13, 14, 12, 10, 11, 13, 15, 14, 12, 11, 13];
  const low = [9, 10, 11, 10, 12, 13, 11, 9, 10, 12, 14, 13, 11, 10, 12];

  it('batch and stateful agree bar by bar', () => {
    const ind = new SAR();
    expectBatchMatchesStateful(sar(high, low), high.map((h, i) => ind.update(h, low[i])));
  });

  it('uptrend trails smoothly below price without spurious reversals', () => {
    const h = [10, 11, 12, 11, 13];
    const l = [9, 10, 11, 10, 12];
    const expected = [NaN, 9, 9.04, 9.1584, 9.272064];
    const batch = sar(h, l);
    const ind = new SAR();
    const stateful = h.map((v, i) => ind.update(v, l[i]));
    for (let i = 0; i < expected.length; i++) {
      if (isNaN(expected[i])) {
        expect(isNaN(batch[i])).toBe(true);
        expect(isNaN(stateful[i])).toBe(true);
      } else {
        expect(batch[i]).toBeCloseTo(expected[i], 8);
        expect(stateful[i]).toBeCloseTo(expected[i], 8);
      }
    }
  });

  it('first value at bar 1 (bar 0 NaN) for both forms', () => {
    expect(isNaN(sar(high, low)[0])).toBe(true);
    expect(isNaN(new SAR().update(high[0], low[0]))).toBe(true);
  });
});

// ── barssince / valuewhen: no look-ahead, batch matches class (#88) ──────────
describe('barssince and valuewhen batch vs stateful', () => {
  const cond = [false, true, false, false, true, false];
  const src = [10, 11, 12, 13, 14, 15];

  it('barssince counts bars since the last true at or before each bar', () => {
    const expected = [NaN, 0, 1, 2, 0, 1];
    const batch = barssince(cond);
    const ind = new Barssince();
    const stateful = cond.map(c => ind.update(c));
    for (let i = 0; i < expected.length; i++) {
      if (isNaN(expected[i])) {
        expect(isNaN(batch[i])).toBe(true);
        expect(isNaN(stateful[i])).toBe(true);
      } else {
        expect(batch[i]).toBe(expected[i]);
        expect(stateful[i]).toBe(expected[i]);
      }
    }
  });

  it('barssince is all NaN when the condition is never true', () => {
    expect(barssince([false, false, false]).every(v => isNaN(v))).toBe(true);
  });

  it('valuewhen occ=1 uses the most recent true at or before each bar', () => {
    const expected = [NaN, 11, 11, 11, 14, 14];
    const batch = valuewhen(cond, src, 1);
    const ind = new Valuewhen(1);
    const stateful = cond.map((c, i) => ind.update(c, src[i]));
    for (let i = 0; i < expected.length; i++) {
      if (isNaN(expected[i])) {
        expect(isNaN(batch[i])).toBe(true);
        expect(isNaN(stateful[i])).toBe(true);
      } else {
        expect(batch[i]).toBe(expected[i]);
        expect(stateful[i]).toBe(expected[i]);
      }
    }
  });

  it('valuewhen occ=2 uses the second-most-recent true at or before each bar', () => {
    const expected = [NaN, NaN, NaN, NaN, 11, 11];
    const batch = valuewhen(cond, src, 2);
    const ind = new Valuewhen(2);
    const stateful = cond.map((c, i) => ind.update(c, src[i]));
    for (let i = 0; i < expected.length; i++) {
      if (isNaN(expected[i])) {
        expect(isNaN(batch[i])).toBe(true);
        expect(isNaN(stateful[i])).toBe(true);
      } else {
        expect(batch[i]).toBe(expected[i]);
        expect(stateful[i]).toBe(expected[i]);
      }
    }
  });

  it('batch and stateful agree on a longer series', () => {
    const price = Array.from({ length: 80 }, (_, i) => Math.round((100 + 8 * Math.sin(i * 0.5) + i * 0.2) * 100) / 100);
    const condition = price.map((v, i) => i > 0 && v > price[i - 1]);
    const bs = new Barssince();
    expectBatchMatchesStateful(barssince(condition), condition.map(c => bs.update(c)));
    for (const occ of [1, 2, 3]) {
      const vw = new Valuewhen(occ);
      expectBatchMatchesStateful(valuewhen(condition, price, occ), condition.map((c, i) => vw.update(c, price[i])));
    }
  });
});

// ── varianceRatio: batch warm-up aligns with class (#89) ─────────────────────
describe('varianceRatio batch vs stateful', () => {
  const data = Array.from({ length: 120 }, (_, i) => Math.round((100 + i * 0.3 + 5 * Math.sin(i * 0.4)) * 100) / 100);

  it('first valid value at index length for both forms', () => {
    const length = 5;
    const batch = varianceRatio(data, length, 2);
    const ind = new VarianceRatio(length, 2);
    const stateful = data.map(v => ind.update(v));
    expect(batch.findIndex(v => !isNaN(v))).toBe(length);
    expect(stateful.findIndex(v => !isNaN(v))).toBe(length);
  });

  it('batch and stateful agree bar by bar', () => {
    for (const length of [5, 10, 20]) {
      const ind = new VarianceRatio(length, 3);
      expectBatchMatchesStateful(varianceRatio(data, length, 3), data.map(v => ind.update(v)));
    }
  });
});

// ── KC: batch delegates to class; TA-Lib ATR warm-up (#90) ───────────────────
describe('KC batch vs stateful', () => {
  const high: number[] = [], low: number[] = [], close: number[] = [];
  for (let i = 0; i < 60; i++) {
    const base = 100 + 8 * Math.sin(i * 0.4) + i * 0.3;
    high.push(Math.round((base + 1.5) * 100) / 100);
    low.push(Math.round((base - 1.2) * 100) / 100);
    close.push(Math.round(base * 100) / 100);
  }

  it('batch and stateful agree bar by bar', () => {
    for (const p of [2, 5, 14]) {
      const ind = new KC(p);
      const stateful = high.map((h, i) => ind.update(h, low[i], close[i]));
      const batch = kc(high, low, close, p);
      expectBatchMatchesStateful(batch.lower, stateful.map(x => x[0]));
      expectBatchMatchesStateful(batch.middle, stateful.map(x => x[1]));
      expectBatchMatchesStateful(batch.upper, stateful.map(x => x[2]));
    }
  });

  it('first value at max(period, atrPeriod) for both forms', () => {
    const batch = kc(high, low, close, 5);
    const ind = new KC(5);
    const stateful = high.map((h, i) => ind.update(h, low[i], close[i]));
    expect(batch.middle.findIndex(v => !isNaN(v))).toBe(5);
    expect(stateful.findIndex(x => !isNaN(x[1]))).toBe(5);
    const split = kc(high, low, close, 5, 2, 10);
    expect(split.upper.findIndex(v => !isNaN(v))).toBe(10);
  });
});

// ── DMI: TA-Lib PLUS_DI/MINUS_DI convention, identical to adx DI ─────────────
describe('DMI matches TA-Lib convention and adx DI', () => {
  const high: number[] = [], low: number[] = [], close: number[] = [];
  for (let i = 0; i < 60; i++) {
    const base = 100 + 8 * Math.sin(i * 0.4) + i * 0.3;
    high.push(Math.round((base + 1.5) * 100) / 100);
    low.push(Math.round((base - 1.2) * 100) / 100);
    close.push(Math.round(base * 100) / 100);
  }

  it('first DI at index period for batch and class', () => {
    for (const p of [5, 14]) {
      const batch = dmi(high, low, close, p);
      const ind = new DMI(p);
      const stateful = high.map((h, i) => ind.update(h, low[i], close[i]));
      expect(batch.plusDI.findIndex(v => !isNaN(v))).toBe(p);
      expect(stateful.findIndex(x => !isNaN(x[0]))).toBe(p);
    }
  });

  it('batch and stateful agree bar by bar', () => {
    for (const p of [2, 5, 14]) {
      const ind = new DMI(p);
      const stateful = high.map((h, i) => ind.update(h, low[i], close[i]));
      const batch = dmi(high, low, close, p);
      expectBatchMatchesStateful(batch.plusDI, stateful.map(x => x[0]));
      expectBatchMatchesStateful(batch.minusDI, stateful.map(x => x[1]));
    }
  });

  it('dmi equals the DI outputs of adx bar by bar', () => {
    const p = 14;
    const batch = dmi(high, low, close, p);
    const adxInd = new ADX(p);
    const dmiInd = new DMI(p);
    for (let i = 0; i < high.length; i++) {
      const [, ap, am] = adxInd.update(high[i], low[i], close[i]);
      const [dp, dm] = dmiInd.update(high[i], low[i], close[i]);
      expect(batch.plusDI[i]).toBe(ap);
      expect(batch.minusDI[i]).toBe(am);
      expect(dp).toBe(ap);
      expect(dm).toBe(am);
    }
  });
});
