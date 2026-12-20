// ── TA-Lib reference ─────────────────────────────────────────────────────────
// Checks every indicator that follows TA-Lib's algorithm against TA-Lib's npm
// package (`ta-lib`, a devDependency), batch and stateful, on seeded random
// walks with 2-decimal prices, at short and long periods.
//
// Policy: TA-Lib is the primary reference for our hand-rolled implementation,
// used here as a test oracle only — never a runtime dependency. Where we
// deliberately differ, the "known differences" block below pins QuantScript's
// own conventions — a change there is a decision, not a fix.

import { describe, it, expect } from 'vitest';
import * as talib from 'ta-lib/js';
import {
  sma, SMA, ema, EMA, wma, WMA, rma, RMA, dema, DEMA, tema, TEMA, linreg, LinReg,
  mom, MOM, roc, ROC, cmo, CMO, rsi, RSI, stdev, STDEV, variance, Variance, dev, DEV,
  willr, WillR, stoch, Stoch, vwma, VWMA, vwap, VWAP, bbands, BBands, mfi, MFI,
  highest, Highest, lowest, Lowest, median, Median, correlation, Correlation,
  tr, TR, atr, ATR, obv, OBV, adx, ADX, dmi, DMI, cci, CCI, sar, SAR, macd, MACD,
} from '../src/index.ts';

interface Bars { high: number[]; low: number[]; close: number[]; volume: number[] }

function randomWalk(seed: number, length: number): Bars {
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const round2 = (x: number) => Math.round(x * 100) / 100;
  const bars: Bars = { high: [], low: [], close: [], volume: [] };
  let close = 100;
  for (let i = 0; i < length; i++) {
    const open = close;
    close = round2(Math.max(1, open * (1 + (rand() - 0.5) * 0.04)));
    bars.high.push(round2(Math.max(open, close) * (1 + rand() * 0.01)));
    bars.low.push(round2(Math.min(open, close) * (1 - rand() * 0.01)));
    bars.close.push(close);
    bars.volume.push(Math.round(1000 + rand() * 9000));
  }
  return bars;
}

/** TA-Lib's output placed at its bar indices, NaN before its first value. */
function aligned(length: number, begIdx: number, values: ArrayLike<number>): number[] {
  const out = new Array(length).fill(NaN);
  for (let k = 0; k < values.length; k++) out[begIdx + k] = values[k];
  return out;
}

function expectMatches(label: string, actual: number[], expected: number[], tol = 1e-9, skip?: (i: number) => boolean): void {
  expect(actual.length, label).toBe(expected.length);
  let skipped = 0;
  for (let i = 0; i < expected.length; i++) {
    if (skip?.(i)) { skipped++; continue; }
    const a = actual[i];
    const b = expected[i];
    if (Number.isNaN(b)) {
      expect(a, `${label} bar ${i}: no value expected`).toBeNaN();
      continue;
    }
    expect(Math.abs(a - b), `${label} bar ${i}: ${a} vs TA-Lib ${b}`).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(b)));
  }
  expect(skipped, `${label}: bars left out as known differences`).toBeLessThanOrEqual(expected.length / 4);
}

const DATASETS: [string, Bars][] = [
  ['random walk A', randomWalk(1, 600)],
  ['random walk B', randomWalk(2, 600)],
];
const PERIODS = [2, 5, 14, 30, 100];

type Case = {
  name: string;
  batch: (d: Bars, p: number) => number[];
  stream: (d: Bars, p: number) => number[];
  ref: (d: Bars, p: number) => number[];
  tol?: (p: number) => number;
  /** Bars where this implementation knowingly differs from TA-Lib; checked separately below. */
  differs?: (d: Bars, p: number) => ((i: number) => boolean) | undefined;
};

/** Bars whose typical price differs from the previous one by a rounding residue: TA-Lib counts no move there. */
function typicalTies(d: Bars): number[] {
  const tp = d.close.map((c, i) => (d.high[i] + d.low[i] + c) / 3);
  const ties: number[] = [];
  for (let t = 1; t < tp.length; t++) {
    const diff = Math.abs(tp[t] - tp[t - 1]);
    if (diff > 0 && diff <= 1e-14 * (Math.abs(tp[t]) + Math.abs(tp[t - 1]))) ties.push(t);
  }
  return ties;
}
const windowHasTie = (d: Bars, p: number) => { const ties = typicalTies(d); return (i: number) => ties.some((t) => t <= i && t > i - p); };

function flatWindow(a: number[], b: number[], p: number) {
  return (i: number) => {
    if (i < p - 1) return false;
    const wa = a.slice(i - p + 1, i + 1), wb = b.slice(i - p + 1, i + 1);
    return wa.every((v) => v === wa[0]) || wb.every((v) => v === wb[0]);
  };
}

const one = (d: Bars, r: { begIdx: number; values: ArrayLike<number> }) => aligned(d.close.length, r.begIdx, r.values);
const run1 = (make: () => { update(v: number): number }, src: number[]) => { const x = make(); return src.map((v) => x.update(v)); };
const hlc = (d: Bars) => ({ high: d.high, low: d.low, close: d.close });

const CASES: Case[] = [
  { name: 'sma', batch: (d, p) => sma(d.close, p), stream: (d, p) => run1(() => new SMA(p), d.close), ref: (d, p) => one(d, talib.sma(d.close, { timePeriod: p })) },
  { name: 'ema', batch: (d, p) => ema(d.close, p), stream: (d, p) => run1(() => new EMA(p), d.close), ref: (d, p) => one(d, talib.ema(d.close, { timePeriod: p })) },
  { name: 'wma', batch: (d, p) => wma(d.close, p), stream: (d, p) => run1(() => new WMA(p), d.close), ref: (d, p) => one(d, talib.wma(d.close, { timePeriod: p })) },
  { name: 'rma', batch: (d, p) => rma(d.close, p), stream: (d, p) => run1(() => new RMA(p), d.close), ref: (d, p) => one(d, talib.rma(d.close, { timePeriod: p })) },
  { name: 'dema', batch: (d, p) => dema(d.close, p), stream: (d, p) => run1(() => new DEMA(p), d.close), ref: (d, p) => one(d, talib.dema(d.close, { timePeriod: p })) },
  { name: 'tema', batch: (d, p) => tema(d.close, p), stream: (d, p) => run1(() => new TEMA(p), d.close), ref: (d, p) => one(d, talib.tema(d.close, { timePeriod: p })) },
  { name: 'linreg', batch: (d, p) => linreg(d.close, p), stream: (d, p) => run1(() => new LinReg(p), d.close), ref: (d, p) => one(d, talib.linearreg(d.close, { timePeriod: p })) },
  { name: 'mom', batch: (d, p) => mom(d.close, p), stream: (d, p) => run1(() => new MOM(p), d.close), ref: (d, p) => one(d, talib.mom(d.close, { timePeriod: p })) },
  { name: 'roc', batch: (d, p) => roc(d.close, p), stream: (d, p) => run1(() => new ROC(p), d.close), ref: (d, p) => one(d, talib.roc(d.close, { timePeriod: p })) },
  { name: 'cmo (TA-Lib CMOU)', batch: (d, p) => cmo(d.close, p), stream: (d, p) => run1(() => new CMO(p), d.close), ref: (d, p) => one(d, talib.cmou(d.close, { timePeriod: p })) },
  { name: 'rsi', batch: (d, p) => rsi(d.close, p), stream: (d, p) => run1(() => new RSI(p), d.close), ref: (d, p) => one(d, talib.rsi(d.close, { timePeriod: p })) },
  { name: 'stdev', batch: (d, p) => stdev(d.close, p), stream: (d, p) => run1(() => new STDEV(p), d.close), ref: (d, p) => one(d, talib.stddev(d.close, { timePeriod: p, nbDev: 1 })) },
  { name: 'variance', batch: (d, p) => variance(d.close, p), stream: (d, p) => run1(() => new Variance(p), d.close), ref: (d, p) => one(d, talib.var_(d.close, { timePeriod: p, nbDev: 1 })) },
  { name: 'dev', batch: (d, p) => dev(d.close, p), stream: (d, p) => run1(() => new DEV(p), d.close), ref: (d, p) => one(d, talib.avgdev(d.close, { timePeriod: p })) },
  { name: 'highest', batch: (d, p) => highest(d.high, p), stream: (d, p) => run1(() => new Highest(p), d.high), ref: (d, p) => one(d, talib.max(d.high, { timePeriod: p })) },
  { name: 'lowest', batch: (d, p) => lowest(d.low, p), stream: (d, p) => run1(() => new Lowest(p), d.low), ref: (d, p) => one(d, talib.min(d.low, { timePeriod: p })) },
  { name: 'median', batch: (d, p) => median(d.close, p), stream: (d, p) => run1(() => new Median(p), d.close), ref: (d, p) => one(d, talib.median(d.close, { timePeriod: p })) },
  {
    name: 'willr', batch: (d, p) => willr(d.close, d.high, d.low, p),
    stream: (d, p) => { const x = new WillR(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)); },
    ref: (d, p) => one(d, talib.willr(hlc(d), { timePeriod: p })),
  },
  {
    name: 'stoch', batch: (d, p) => stoch(d.close, d.high, d.low, p),
    stream: (d, p) => { const x = new Stoch(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)); },
    ref: (d, p) => { const r = talib.stochf(hlc(d), { fastKPeriod: p, fastDPeriod: 1 }); return aligned(d.close.length, r.begIdx, r.outFastK); },
  },
  {
    name: 'mfi', differs: windowHasTie, batch: (d, p) => mfi(d.high, d.low, d.close, d.volume, p),
    stream: (d, p) => { const x = new MFI(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c, d.volume[i])); },
    ref: (d, p) => one(d, talib.mfi({ ...hlc(d), volume: d.volume }, { timePeriod: p })),
  },
  {
    name: 'vwma', batch: (d, p) => vwma(d.close, d.volume, p),
    stream: (d, p) => { const x = new VWMA(p); return d.close.map((c, i) => x.update(c, d.volume[i])); },
    ref: (d, p) => one(d, talib.vwma(d.close, { volume: d.volume }, { timePeriod: p })),
  },
  {
    // Over two points the correlation is exactly +-1; this implementation lands within 1e-7 of it.
    name: 'correlation', tol: (p) => (p === 2 ? 1e-7 : 1e-9), differs: (d, p) => (p === 2 ? flatWindow(d.high, d.low, p) : undefined), batch: (d, p) => correlation(d.high, d.low, p),
    stream: (d, p) => { const x = new Correlation(p); return d.high.map((h, i) => x.update(h, d.low[i])); },
    ref: (d, p) => one(d, talib.correl(d.high, d.low, { timePeriod: p })),
  },
  {
    name: 'tr', batch: (d) => tr(d.high, d.low, d.close),
    stream: (d) => { const x = new TR(); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)); },
    ref: (d) => one(d, talib.trange(hlc(d))),
  },
  {
    name: 'atr', batch: (d, p) => atr(d.high, d.low, d.close, p),
    stream: (d, p) => { const x = new ATR(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)); },
    ref: (d, p) => one(d, talib.atr(hlc(d), { timePeriod: p })),
  },
  {
    name: 'obv', batch: (d) => obv(d.close, d.volume),
    stream: (d) => { const x = new OBV(); return d.close.map((c, i) => x.update(c, d.volume[i])); },
    ref: (d) => one(d, talib.obv(d.close, { volume: d.volume })),
  },
  {
    name: 'adx', batch: (d, p) => adx(d.high, d.low, d.close, p),
    stream: (d, p) => { const x = new ADX(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)[0]); },
    ref: (d, p) => one(d, talib.adx(hlc(d), { timePeriod: p })),
  },
  {
    name: 'plus_di (dmi +DI)', batch: (d, p) => dmi(d.high, d.low, d.close, p).plusDI,
    stream: (d, p) => { const x = new DMI(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)[0]); },
    ref: (d, p) => one(d, talib.plusDi(hlc(d), { timePeriod: p })),
  },
  {
    name: 'minus_di (dmi -DI)', batch: (d, p) => dmi(d.high, d.low, d.close, p).minusDI,
    stream: (d, p) => { const x = new DMI(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)[1]); },
    ref: (d, p) => one(d, talib.minusDi(hlc(d), { timePeriod: p })),
  },
  {
    name: 'cci', differs: windowHasTie, batch: (d, p) => cci(d.high, d.low, d.close, p),
    stream: (d, p) => { const x = new CCI(p); return d.close.map((c, i) => x.update(d.high[i], d.low[i], c)); },
    ref: (d, p) => one(d, talib.cci(hlc(d), { timePeriod: p })),
  },
];

describe.each(DATASETS)('TA-Lib reference (%s)', (_name, d) => {
  for (const c of CASES) {
    it.each(PERIODS)(`${c.name}, period %d: batch and stateful match TA-Lib`, (p) => {
      const ref = c.ref(d, p);
      const skip = c.differs?.(d, p);
      const tol = c.tol?.(p);
      expectMatches(`${c.name}(${p}) batch`, c.batch(d, p), ref, tol, skip);
      expectMatches(`${c.name}(${p}) stateful`, c.stream(d, p), ref, tol, skip);
    });
  }

  it('vwap: batch and stateful match TA-Lib', () => {
    const x = new VWAP();
    const ref = one(d, talib.vwap({ high: d.close, low: d.close, close: d.close, volume: d.volume }));
    expectMatches('vwap batch', vwap(d.close, d.volume), ref);
    expectMatches('vwap stateful', d.close.map((c, i) => x.update(c, d.volume[i])), ref);
  });

  it.each(PERIODS)('bbands, period %d: batch and stateful match TA-Lib', (p) => {
    const r = talib.bbands(d.close, { timePeriod: p, nbDevUp: 2, nbDevDn: 2, maType: talib.MAType.SMA });
    const n = d.close.length;
    const ref = { lower: aligned(n, r.begIdx, r.outLowerBand), middle: aligned(n, r.begIdx, r.outMiddleBand), upper: aligned(n, r.begIdx, r.outUpperBand) };
    const b = bbands(d.close, p, 2);
    const x = new BBands(p, 2);
    const s = d.close.map((v) => x.update(v));
    for (const [k, key] of (['lower', 'middle', 'upper'] as const).entries()) {
      expectMatches(`bbands(${p}) batch ${key}`, b[key], ref[key]);
      expectMatches(`bbands(${p}) stateful ${key}`, s.map((t) => t[k]), ref[key]);
    }
  });

  it.each([[0.02, 0.2], [0.02, 0.4], [0.01, 0.2]])('sar, acceleration %d max %d: batch and stateful match TA-Lib', (acc, max) => {
    const ref = one(d, talib.sar(hlc(d), { acceleration: acc, maximum: max }));
    expectMatches(`sar(${acc},${max}) batch`, sar(d.high, d.low, acc, acc, max), ref);
    const x = new SAR(acc, acc, max);
    expectMatches(`sar(${acc},${max}) stateful`, d.high.map((h, i) => x.update(h, d.low[i])), ref);
  });

  it.each([[12, 26, 9], [5, 10, 3], [8, 21, 5]])('macd, %d/%d/%d: batch and stateful match TA-Lib', (fast, slow, signal) => {
    const r = talib.macd(d.close, { fastPeriod: fast, slowPeriod: slow, signalPeriod: signal });
    const n = d.close.length;
    const ref = { macd: aligned(n, r.begIdx, r.outMacd), signal: aligned(n, r.begIdx, r.outMacdSignal), histogram: aligned(n, r.begIdx, r.outMacdHist) };
    const b = macd(d.close, fast, slow, signal);
    const x = new MACD(fast, slow, signal);
    const s = d.close.map((v) => x.update(v));
    for (const key of ['macd', 'signal', 'histogram'] as const) {
      expectMatches(`macd(${fast},${slow},${signal}) batch ${key}`, b[key], ref[key]);
      expectMatches(`macd(${fast},${slow},${signal}) stateful ${key}`, s.map((t) => t[key]), ref[key]);
    }
  });
});

// Current behaviour where it differs from TA-Lib. A change here is a decision, not a regression.
describe('known differences from TA-Lib', () => {
  const [, walkA] = DATASETS[0];

  it('mfi counts a rounding-residue change of the typical price as a move; TA-Lib counts none', () => {
    const tie = typicalTies(walkA)[0];
    expect(tie).toBeDefined();
    const ours = mfi(walkA.high, walkA.low, walkA.close, walkA.volume, 14)[tie];
    const ref = one(walkA, talib.mfi({ ...hlc(walkA), volume: walkA.volume }, { timePeriod: 14 }))[tie];
    expect(Math.abs(ours - ref)).toBeGreaterThan(1);
  });

  it('mfi on flat bars is 100 here; TA-Lib gives 0', () => {
    const flat = Array.from({ length: 10 }, () => 100);
    const vol = flat.map(() => 1000);
    expect(mfi(flat, flat, flat, vol, 3)[9]).toBe(100);
    expect(talib.mfi({ high: flat, low: flat, close: flat, volume: vol }, { timePeriod: 3 }).values.at(-1)).toBe(0);
  });

  it('correlation over two bars with a constant input is NaN here; TA-Lib gives 0', () => {
    const flat = flatWindow(walkA.high, walkA.low, 2);
    const ours = correlation(walkA.high, walkA.low, 2);
    const ref = one(walkA, talib.correl(walkA.high, walkA.low, { timePeriod: 2 }));
    const bars = ours.map((_, i) => i).filter(flat);
    expect(bars.length).toBeGreaterThan(0);
    for (const i of bars) {
      expect(ours[i]).toBeNaN();
      expect(ref[i]).toBe(0);
    }
  });

  it('cci on a rounding-residue tie of the typical price is spurious here; TA-Lib gives 0', () => {
    const tie = typicalTies(walkA).find((t) => {
      const ref = one(walkA, talib.cci(hlc(walkA), { timePeriod: 2 }));
      return ref[t] === 0 && Math.abs(cci(walkA.high, walkA.low, walkA.close, 2)[t]) > 1;
    });
    expect(tie).toBeDefined();
  });
});
