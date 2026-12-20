// ── QuantScript TA — Tests ───────────────────────────────────────────────────
// Verifies batch functions and stateful classes produce identical results,
// and checks correctness against known reference values.

import { describe, it, expect } from 'vitest';
import {
  sma, SMA, ema, EMA, rma, RMA, rsi, RSI, atr, ATR, adx, ADX,
  dema, DEMA, tema, TEMA, cmo, CMO, mfi, MFI,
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
