// ── ta.* numerical correctness tests ─────────────────────────────────────────
//
// Every indicator is checked against an independent, textbook reference
// implementation computed over the FULL history (properly seeded Wilder /
// EMA recursions). This is the test class that was missing when ta.rsi
// shipped with a 14-bar lookback and a single-change Wilder seed, which
// produced RSI swings of 20↔85 on a flat market (live incident, 2026-07-26).

import { describe, it, expect } from 'vitest';
import type { QSValue } from '../src/environment.ts';
import { qsNumber, toNumber, isNull } from '../src/environment.ts';
import type { Series } from '../src/series.ts';
import {
  computeSMA,
  computeWMAFromSeries,
  computeRMAFromSeries,
  computeEMAAtOffset,
  computeRSIAtOffset,
  computeATRAtOffset,
  computeADXAtOffset,
  computeDMIAtOffset,
  computeMACDAtOffset,
  computeBBandsAtOffset,
  computeStdevAtOffset,
  computeStochAtOffset,
  computeCMOAtOffset,
  computeWillRAtOffset,
  computeCCIAtOffset,
  computeMFIAtOffset,
  computeOBVAtOffset,
  computeSWMAAtOffset,
  computeHMAAtOffset,
  computeALMAAtOffset,
  computeLinRegAtOffset,
  computeVWMAAtOffset,
  computeDEMAAtOffset,
  computeTEMAAtOffset,
} from '../src/builtins/ta.ts';

// ── Test fixtures ─────────────────────────────────────────────────────────────

/** Wrap a chronological number array as a QS Series (offset 0 = newest bar). */
function makeSeries(values: number[]): Series<QSValue> {
  return {
    get(offset: number = 0): QSValue | undefined {
      const idx = values.length - 1 - offset;
      return idx >= 0 && idx < values.length ? qsNumber(values[idx]) : undefined;
    },
    length: values.length,
    currentFrame: values.length - 1,
  } as unknown as Series<QSValue>;
}

/** Deterministic PRNG so fixture data never changes between runs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Bar { o: number; h: number; l: number; c: number; v: number }

/** 400-bar random walk with a trending tail segment. */
function genBars(n = 400): Bar[] {
  const rand = mulberry32(42);
  const bars: Bar[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const drift = i >= 300 ? 0.12 : 0;
    const o = price;
    const c = price + (rand() - 0.5) * 1.2 + drift;
    const h = Math.max(o, c) + rand() * 0.4;
    const l = Math.min(o, c) - rand() * 0.4;
    const v = 500 + rand() * 1000;
    bars.push({ o, h, l, c, v });
    price = c;
  }
  return bars;
}

const BARS = genBars();
const CLOSES = BARS.map(b => b.c);
const HIGHS = BARS.map(b => b.h);
const LOWS = BARS.map(b => b.l);
const VOLS = BARS.map(b => b.v);

const closeS = makeSeries(CLOSES);
const highS = makeSeries(HIGHS);
const lowS = makeSeries(LOWS);
const volS = makeSeries(VOLS);

/** end = index of the "current" bar in chronological arrays. */
const endIdx = (offset: number) => CLOSES.length - 1 - offset;

// ── Reference implementations (textbook, full-history) ───────────────────────

function refSMA(vals: number[], end: number, len: number): number {
  let s = 0;
  for (let i = end - len + 1; i <= end; i++) s += vals[i];
  return s / len;
}

function refWMA(vals: number[], end: number, len: number): number {
  let ws = 0, wt = 0;
  for (let k = 0; k < len; k++) {
    const w = len - k;
    ws += vals[end - k] * w;
    wt += w;
  }
  return ws / wt;
}

/** EMA over full history, SMA-seeded. */
function refEMA(vals: number[], end: number, len: number): number {
  const mult = 2 / (len + 1);
  let ema = 0;
  for (let i = 0; i <= end; i++) {
    if (i < len) {
      ema += vals[i] / len;
    } else {
      ema = (vals[i] - ema) * mult + ema;
    }
  }
  return ema;
}

/** Wilder RMA over full history, SMA-seeded. */
function refRMA(vals: number[], end: number, len: number): number {
  const alpha = 1 / len;
  let rma = 0;
  for (let i = 0; i <= end; i++) {
    if (i < len) rma += vals[i] / len;
    else rma = alpha * vals[i] + (1 - alpha) * rma;
  }
  return rma;
}

/** Wilder RSI over full history, SMA-seeded. */
function refRSI(closes: number[], end: number, len: number): number {
  let avgG = 0, avgL = 0;
  for (let i = 1; i <= end; i++) {
    const ch = closes[i] - closes[i - 1];
    const g = Math.max(ch, 0), lo = Math.max(-ch, 0);
    if (i <= len) { avgG += g / len; avgL += lo / len; }
    else {
      avgG = (avgG * (len - 1) + g) / len;
      avgL = (avgL * (len - 1) + lo) / len;
    }
  }
  return avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
}

function trAt(i: number): number {
  if (i === 0) return HIGHS[0] - LOWS[0];
  return Math.max(
    HIGHS[i] - LOWS[i],
    Math.abs(HIGHS[i] - CLOSES[i - 1]),
    Math.abs(LOWS[i] - CLOSES[i - 1])
  );
}

function refATR(end: number, len: number): number {
  const trs: number[] = [];
  for (let i = 0; i <= end; i++) trs.push(trAt(i));
  return refRMA(trs, end, len);
}

/** Wilder DMI/ADX over full history, SMA-seeded at both levels. */
function refDMIADX(end: number, len: number): { plusDI: number; minusDI: number; adx: number } {
  const alpha = 1 / len;
  let sTR = 0, sP = 0, sM = 0;
  const dx: number[] = [];
  let count = 0;
  let plusDI = NaN, minusDI = NaN;
  for (let i = 1; i <= end; i++) {
    const up = HIGHS[i] - HIGHS[i - 1];
    const dn = LOWS[i - 1] - LOWS[i];
    const pdm = up > dn && up > 0 ? up : 0;
    const mdm = dn > up && dn > 0 ? dn : 0;
    const tr = trAt(i);
    count++;
    if (count <= len) { sTR += tr / len; sP += pdm / len; sM += mdm / len; }
    else {
      sTR = alpha * tr + (1 - alpha) * sTR;
      sP = alpha * pdm + (1 - alpha) * sP;
      sM = alpha * mdm + (1 - alpha) * sM;
    }
    if (count >= len && sTR > 0) {
      plusDI = 100 * sP / sTR;
      minusDI = 100 * sM / sTR;
      const sum = plusDI + minusDI;
      dx.push(sum > 0 ? 100 * Math.abs(plusDI - minusDI) / sum : 0);
    }
  }
  let adx = 0;
  for (let i = 0; i < dx.length; i++) {
    if (i < len) adx += dx[i] / len;
    else adx = alpha * dx[i] + (1 - alpha) * adx;
  }
  return { plusDI, minusDI, adx };
}

function refStoch(end: number, len: number): number {
  let hh = -Infinity, ll = Infinity;
  for (let i = end - len + 1; i <= end; i++) {
    hh = Math.max(hh, HIGHS[i]);
    ll = Math.min(ll, LOWS[i]);
  }
  return 100 * (CLOSES[end] - ll) / (hh - ll);
}

function refWillR(end: number, len: number): number {
  let hh = -Infinity, ll = Infinity;
  for (let i = end - len + 1; i <= end; i++) {
    hh = Math.max(hh, HIGHS[i]);
    ll = Math.min(ll, LOWS[i]);
  }
  return ((hh - CLOSES[end]) / (hh - ll)) * -100;
}

function refCMO(closes: number[], end: number, len: number): number {
  let g = 0, l = 0;
  for (let i = end - len + 1; i <= end; i++) {
    const ch = closes[i] - closes[i - 1];
    if (ch > 0) g += ch; else l += -ch;
  }
  const total = g + l;
  return total === 0 ? 0 : 100 * (g - l) / total;
}

function refCCI(end: number, len: number): number {
  const tps: number[] = [];
  for (let i = end - len + 1; i <= end; i++) tps.push((HIGHS[i] + LOWS[i] + CLOSES[i]) / 3);
  const sma = tps.reduce((a, b) => a + b, 0) / len;
  const dev = tps.reduce((a, b) => a + Math.abs(b - sma), 0) / len;
  return (tps[tps.length - 1] - sma) / (0.015 * dev);
}

function refMFI(end: number, len: number): number {
  let pos = 0, neg = 0;
  for (let i = end - len + 1; i <= end; i++) {
    const tp = (HIGHS[i] + LOWS[i] + CLOSES[i]) / 3;
    const ptp = (HIGHS[i - 1] + LOWS[i - 1] + CLOSES[i - 1]) / 3;
    const mf = tp * VOLS[i];
    if (tp > ptp) pos += mf;
    else if (tp < ptp) neg += mf;
  }
  return neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
}

function refOBV(end: number): number {
  let obv = 0;
  for (let i = 1; i <= end; i++) {
    if (CLOSES[i] > CLOSES[i - 1]) obv += VOLS[i];
    else if (CLOSES[i] < CLOSES[i - 1]) obv -= VOLS[i];
  }
  return obv;
}

function refStdev(vals: number[], end: number, len: number): number {
  const window = vals.slice(end - len + 1, end + 1);
  const mean = window.reduce((a, b) => a + b, 0) / len;
  const varPop = window.reduce((a, b) => a + (b - mean) ** 2, 0) / len;
  return Math.sqrt(varPop);
}

function refMACD(closes: number[], end: number, fast: number, slow: number, sig: number): [number, number, number] {
  const macdLine: number[] = [];
  for (let i = slow - 1; i <= end; i++) {
    macdLine.push(refEMA(closes, i, fast) - refEMA(closes, i, slow));
  }
  const m = macdLine[macdLine.length - 1];
  const s = refEMA(macdLine, macdLine.length - 1, sig);
  return [m, s, m - s];
}

/** Arnaud Legoux MA: Gaussian weights peak near the newest bar (offset·(len−1)). */
function refALMA(vals: number[], end: number, len: number, aOff: number, sigma: number): number {
  const m = aOff * (len - 1);
  const s = len / sigma;
  let ws = 0, wt = 0;
  for (let j = 0; j < len; j++) {
    // j = chronological position within the window (0 = oldest)
    const w = Math.exp(-((j - m) ** 2) / (2 * s * s));
    ws += vals[end - (len - 1) + j] * w;
    wt += w;
  }
  return ws / wt;
}

/** Symmetric sine-weighted MA over the window (newest bar gets weight sin(1·π/(len+1))). */
function refSWMA(vals: number[], end: number, len: number): number {
  let ws = 0, wt = 0;
  for (let k = 0; k < len; k++) {
    const w = Math.sin((k + 1) * Math.PI / (len + 1));
    ws += vals[end - k] * w;
    wt += w;
  }
  return ws / wt;
}

/** Hull MA: WMA(2·WMA(len/2) − WMA(len), √len). */
function refHMA(vals: number[], end: number, len: number): number {
  const half = Math.max(1, Math.floor(len / 2));
  const sq = Math.max(1, Math.round(Math.sqrt(len)));
  const raws: number[] = [];
  for (let i = end - sq + 1; i <= end; i++) {
    raws.push(2 * refWMA(vals, i, half) - refWMA(vals, i, len));
  }
  return refWMA(raws, raws.length - 1, sq);
}

/** Least-squares linear regression value at the current bar. */
function refLinReg(vals: number[], end: number, len: number): number {
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
  for (let k = 0; k < len; k++) {
    const x = k; // 0 = oldest in window
    const y = vals[end - (len - 1) + k];
    sumX += x; sumY += y; sumXY += x * y; sumX2 += x * x;
  }
  const slope = (len * sumXY - sumX * sumY) / (len * sumX2 - sumX * sumX);
  const intercept = (sumY - slope * sumX) / len;
  return slope * (len - 1) + intercept;
}

function refVWMA(end: number, len: number): number {
  let pv = 0, v = 0;
  for (let i = end - len + 1; i <= end; i++) {
    pv += CLOSES[i] * VOLS[i];
    v += VOLS[i];
  }
  return pv / v;
}

/** DEMA over full history: 2·EMA1 − EMA(EMA1). */
function refDEMA(vals: number[], end: number, len: number): number {
  const ema1s: number[] = [];
  for (let i = len - 1; i <= end; i++) ema1s.push(refEMA(vals, i, len));
  const ema1 = ema1s[ema1s.length - 1];
  const ema2 = refEMA(ema1s, ema1s.length - 1, len);
  return 2 * ema1 - ema2;
}

/** TEMA over full history: 3·EMA1 − 3·EMA2 + EMA3. */
function refTEMA(vals: number[], end: number, len: number): number {
  const ema1s: number[] = [];
  for (let i = len - 1; i <= end; i++) ema1s.push(refEMA(vals, i, len));
  const ema2s: number[] = [];
  for (let i = len - 1; i < ema1s.length; i++) ema2s.push(refEMA(ema1s, i, len));
  const ema1 = ema1s[ema1s.length - 1];
  const ema2 = ema2s[ema2s.length - 1];
  const ema3 = refEMA(ema2s, ema2s.length - 1, len);
  return 3 * ema1 - 3 * ema2 + ema3;
}

const val = (v: QSValue): number => toNumber(v);

// ── Recursive (Wilder / EMA family) indicators vs reference ─────────────────

describe('ta recursive indicators match textbook reference values', () => {
  it('RSI matches full-history Wilder RSI at multiple offsets', () => {
    for (const offset of [0, 1, 5, 20, 50]) {
      const got = val(computeRSIAtOffset(closeS, 14, offset));
      const want = refRSI(CLOSES, endIdx(offset), 14);
      expect(got, `rsi@offset ${offset}`).toBeCloseTo(want, 1);
    }
  });

  it('RSI with other lengths matches reference', () => {
    for (const len of [2, 7, 28]) {
      const got = val(computeRSIAtOffset(closeS, len, 0));
      const want = refRSI(CLOSES, endIdx(0), len);
      expect(got, `rsi len ${len}`).toBeCloseTo(want, 1);
    }
  });

  it('RSI is stable on a flat market with one old spike (live-incident regression)', () => {
    // Old implementation: a single spike 14 bars back kept ~38% weight and
    // whipped RSI to extremes bar after bar. Correct RSI stays mid-range.
    const flat: number[] = [];
    for (let i = 0; i < 200; i++) flat.push(100 + Math.sin(i * 0.7) * 0.05);
    flat[180] = 103; // isolated spike, 19 bars before the end
    const s = makeSeries(flat);
    for (const offset of [0, 1, 2, 3, 4]) {
      const got = val(computeRSIAtOffset(s, 14, offset));
      expect(got, `flat-market rsi@offset ${offset}`).toBeGreaterThan(30);
      expect(got, `flat-market rsi@offset ${offset}`).toBeLessThan(70);
    }
  });

  it('EMA matches full-history SMA-seeded EMA', () => {
    for (const len of [9, 20, 50]) {
      const got = computeEMAAtOffset(closeS, len, 0);
      const want = refEMA(CLOSES, endIdx(0), len);
      expect(got, `ema len ${len}`).toBeCloseTo(want, 1);
    }
  });

  it('RMA matches full-history Wilder RMA', () => {
    for (const len of [7, 14]) {
      const got = val(computeRMAFromSeries(closeS, len, 0));
      const want = refRMA(CLOSES, endIdx(0), len);
      expect(got, `rma len ${len}`).toBeCloseTo(want, 1);
    }
  });

  it('ATR matches full-history Wilder ATR', () => {
    for (const offset of [0, 3, 10]) {
      const got = val(computeATRAtOffset(highS, lowS, closeS, 14, offset));
      const want = refATR(endIdx(offset), 14);
      expect(got, `atr@offset ${offset}`).toBeCloseTo(want, 1);
    }
  });

  it('ADX matches full-history Wilder ADX', () => {
    for (const offset of [0, 5]) {
      const got = val(computeADXAtOffset(highS, lowS, closeS, 14, offset));
      const want = refDMIADX(endIdx(offset), 14).adx;
      expect(Math.abs(got - want), `adx@offset ${offset}: got ${got}, want ${want}`).toBeLessThan(1);
    }
  });

  it('DMI matches full-history Wilder +DI/-DI', () => {
    const [plusDI, minusDI] = computeDMIAtOffset(highS, lowS, closeS, 14, 0);
    const want = refDMIADX(endIdx(0), 14);
    expect(plusDI).toBeCloseTo(want.plusDI, 1);
    expect(minusDI).toBeCloseTo(want.minusDI, 1);
  });

  it('MACD line/signal/histogram match reference', () => {
    const [m, s, h] = computeMACDAtOffset(closeS, 12, 26, 9, 0);
    const [wm, ws, wh] = refMACD(CLOSES, endIdx(0), 12, 26, 9);
    expect(m).toBeCloseTo(wm, 2);
    expect(s).toBeCloseTo(ws, 2);
    expect(h).toBeCloseTo(wh, 2);
  });

  it('DEMA matches full-history reference (outer EMA runs forward in time)', () => {
    for (const len of [9, 20]) {
      const got = val(computeDEMAAtOffset(closeS, len, 0));
      const want = refDEMA(CLOSES, endIdx(0), len);
      expect(got, `dema len ${len}`).toBeCloseTo(want, 1);
    }
  });

  it('TEMA matches full-history reference (3·EMA1 − 3·EMA2 + EMA3)', () => {
    for (const len of [9, 20]) {
      const got = val(computeTEMAAtOffset(closeS, len, 0));
      const want = refTEMA(CLOSES, endIdx(0), len);
      expect(got, `tema len ${len}`).toBeCloseTo(want, 1);
    }
  });
});

// ── Directional correctness (catches the reversed prev-bar bug) ─────────────

describe('ta directional-movement indicators point the right way', () => {
  const n = 120;
  const upC: number[] = [], upH: number[] = [], upL: number[] = [];
  const dnC: number[] = [], dnH: number[] = [], dnL: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = 100 + i * 0.5;
    upC.push(u); upH.push(u + 0.3); upL.push(u - 0.3);
    const d = 200 - i * 0.5;
    dnC.push(d); dnH.push(d + 0.3); dnL.push(d - 0.3);
  }

  it('+DI dominates in a steady uptrend', () => {
    const [plusDI, minusDI] = computeDMIAtOffset(
      makeSeries(upH), makeSeries(upL), makeSeries(upC), 14, 0
    );
    expect(plusDI).toBeGreaterThan(50);
    expect(minusDI).toBeLessThan(5);
  });

  it('-DI dominates in a steady downtrend', () => {
    const [plusDI, minusDI] = computeDMIAtOffset(
      makeSeries(dnH), makeSeries(dnL), makeSeries(dnC), 14, 0
    );
    expect(minusDI).toBeGreaterThan(50);
    expect(plusDI).toBeLessThan(5);
  });

  it('ADX is high in a steady trend and low in a whipsaw', () => {
    const trending = val(computeADXAtOffset(
      makeSeries(upH), makeSeries(upL), makeSeries(upC), 14, 0
    ));
    expect(trending).toBeGreaterThan(60);

    const zzC: number[] = [], zzH: number[] = [], zzL: number[] = [];
    for (let i = 0; i < n; i++) {
      const z = 100 + (i % 2 === 0 ? 1 : -1);
      zzC.push(z); zzH.push(z + 1.5); zzL.push(z - 1.5);
    }
    const choppy = val(computeADXAtOffset(
      makeSeries(zzH), makeSeries(zzL), makeSeries(zzC), 14, 0
    ));
    expect(choppy).toBeLessThan(25);
  });

  it('RSI is 100 in a pure uptrend and 0 in a pure downtrend', () => {
    expect(val(computeRSIAtOffset(makeSeries(upC), 14, 0))).toBeCloseTo(100, 5);
    expect(val(computeRSIAtOffset(makeSeries(dnC), 14, 0))).toBeCloseTo(0, 5);
  });
});

// ── Windowed indicators vs reference ─────────────────────────────────────────

describe('ta windowed indicators match reference values', () => {
  it('SMA', () => {
    for (const len of [5, 14, 50]) {
      expect(val(computeSMA(closeS, len, 0))).toBeCloseTo(refSMA(CLOSES, endIdx(0), len), 6);
    }
    expect(val(computeSMA(closeS, 14, 7))).toBeCloseTo(refSMA(CLOSES, endIdx(7), 14), 6);
  });

  it('WMA', () => {
    expect(val(computeWMAFromSeries(closeS, 14, 0))).toBeCloseTo(refWMA(CLOSES, endIdx(0), 14), 6);
  });

  it('SWMA', () => {
    expect(val(computeSWMAAtOffset(closeS, 4, 0))).toBeCloseTo(refSWMA(CLOSES, endIdx(0), 4), 6);
  });

  it('HMA (includes final WMA(√len) smoothing)', () => {
    for (const len of [9, 16]) {
      expect(val(computeHMAAtOffset(closeS, len, 0)), `hma len ${len}`)
        .toBeCloseTo(refHMA(CLOSES, endIdx(0), len), 6);
    }
  });

  it('ALMA weights the newest bars (Gaussian peak at offset·(len−1))', () => {
    expect(val(computeALMAAtOffset(closeS, 21, 0.85, 6, 0)))
      .toBeCloseTo(refALMA(CLOSES, endIdx(0), 21, 0.85, 6), 6);

    // On a rising ramp, a responsive ALMA (0.85) must sit above the SMA.
    const ramp = Array.from({ length: 60 }, (_, i) => 100 + i);
    const alma = val(computeALMAAtOffset(makeSeries(ramp), 21, 0.85, 6, 0));
    const sma = refSMA(ramp, ramp.length - 1, 21);
    expect(alma).toBeGreaterThan(sma);
  });

  it('LinReg', () => {
    expect(val(computeLinRegAtOffset(closeS, 14, 0))).toBeCloseTo(refLinReg(CLOSES, endIdx(0), 14), 6);
  });

  it('VWMA', () => {
    expect(val(computeVWMAAtOffset(closeS, volS, 20, 0))).toBeCloseTo(refVWMA(endIdx(0), 20), 6);
  });

  it('Stochastic %K', () => {
    expect(val(computeStochAtOffset(closeS, highS, lowS, 14, 0))).toBeCloseTo(refStoch(endIdx(0), 14), 6);
  });

  it('Williams %R', () => {
    expect(val(computeWillRAtOffset(closeS, highS, lowS, 14, 0))).toBeCloseTo(refWillR(endIdx(0), 14), 6);
  });

  it('CMO', () => {
    expect(val(computeCMOAtOffset(closeS, 14, 0))).toBeCloseTo(refCMO(CLOSES, endIdx(0), 14), 6);
  });

  it('CCI', () => {
    expect(val(computeCCIAtOffset(highS, lowS, closeS, 20, 0))).toBeCloseTo(refCCI(endIdx(0), 20), 6);
  });

  it('MFI (flat typical-price bars contribute nothing)', () => {
    expect(val(computeMFIAtOffset(highS, lowS, closeS, volS, 14, 0))).toBeCloseTo(refMFI(endIdx(0), 14), 6);

    // Hand-built: one up bar, one flat bar, one down bar.
    const h = [10, 11, 11, 10.5], l = [9, 10, 10, 9.5], c = [9.5, 10.5, 10.5, 10];
    const v = [100, 100, 100, 100];
    // TPs: 9.5, 10.5, 10.5, 10 → up(+1050), flat(0), down(-1000)
    const got = val(computeMFIAtOffset(makeSeries(h), makeSeries(l), makeSeries(c), makeSeries(v), 3, 0));
    const want = 100 - 100 / (1 + 1050 / 1000);
    expect(got).toBeCloseTo(want, 6);
  });

  it('stdev (population)', () => {
    expect(val(computeStdevAtOffset(closeS, 20, 0))).toBeCloseTo(refStdev(CLOSES, endIdx(0), 20), 6);
  });

  it('Bollinger Bands', () => {
    const [lower, middle, upper] = computeBBandsAtOffset(closeS, 20, 2, 0);
    const mean = refSMA(CLOSES, endIdx(0), 20);
    const sd = refStdev(CLOSES, endIdx(0), 20);
    expect(middle).toBeCloseTo(mean, 6);
    expect(lower).toBeCloseTo(mean - 2 * sd, 6);
    expect(upper).toBeCloseTo(mean + 2 * sd, 6);
  });

  it('OBV includes the current bar', () => {
    expect(val(computeOBVAtOffset(closeS, volS, 0))).toBeCloseTo(refOBV(endIdx(0)), 6);

    // Hand-built: closes 1,2,3 vols 10,20,30 → OBV = +20 +30 = 50.
    const got = val(computeOBVAtOffset(makeSeries([1, 2, 3]), makeSeries([10, 20, 30]), 0));
    expect(got).toBe(50);
  });
});

// ── Warmup / na semantics ─────────────────────────────────────────────────────

describe('ta warmup semantics', () => {
  it('RSI returns null with fewer than len+1 bars, a value at exactly len+1', () => {
    const vals = CLOSES.slice(0, 15); // 15 bars → 14 changes
    expect(isNull(computeRSIAtOffset(makeSeries(vals.slice(0, 14)), 14, 0))).toBe(true);
    expect(isNull(computeRSIAtOffset(makeSeries(vals), 14, 0))).toBe(false);
  });

  it('EMA returns NaN with insufficient bars', () => {
    expect(isNaN(computeEMAAtOffset(makeSeries(CLOSES.slice(0, 10)), 20, 0))).toBe(true);
    expect(isNaN(computeEMAAtOffset(makeSeries(CLOSES.slice(0, 20)), 20, 0))).toBe(false);
  });

  it('ATR returns NaN with insufficient bars', () => {
    const s = (a: number[]) => makeSeries(a);
    const result = computeATRAtOffset(s(HIGHS.slice(0, 5)), s(LOWS.slice(0, 5)), s(CLOSES.slice(0, 5)), 14, 0);
    expect(result.kind === 'number' && isNaN((result as any).value)).toBe(true);
  });
});
