// ── Streaming TA wrapper — state isolation and interpreter signature parity ──
// The .mjs ports call createStreamingTA().ta.* with the same argument order as
// the QuantScript interpreter. These tests pin that order and the per-call-site
// state keying (same params on different series must not share state).

import { describe, it, expect } from 'vitest';
import { createStreamingTA } from '../src/streaming-ta.ts';
import {
  SMA, EMA, Stoch, VWMA, WillR, Fisher, SAR, Supertrend, MACD, KC, Valuewhen,
} from '../src/index.ts';

const N = 30;
const highs = Array.from({ length: N }, (_, i) => 110 + Math.sin(i * 0.4) * 10 + i * 0.5);
const lows = Array.from({ length: N }, (_, i) => 90 + Math.sin(i * 0.4) * 10 + i * 0.5);
const closes = Array.from({ length: N }, (_, i) => 100 + Math.sin(i * 0.7) * 8 + i * 0.3);
const volumes = Array.from({ length: N }, (_, i) => 1000 + (i % 7) * 250);

/** NaN marks "not ready yet" — treat NaN == NaN as equal. */
function expectClose(actual: number, expected: number) {
  if (isNaN(expected)) expect(isNaN(actual)).toBe(true);
  else expect(actual).toBeCloseTo(expected, 10);
}

describe('createStreamingTA', () => {
  it('keeps same-parameter calls on different series independent (explicit slots)', () => {
    const ta = createStreamingTA();
    const refH = new SMA(3);
    const refL = new SMA(3);
    for (let i = 0; i < N; i++) {
      const h = ta.sma(highs[i], 3, 'slot_h');
      const l = ta.sma(lows[i], 3, 'slot_l');
      expectClose(h, refH.update(highs[i]));
      expectClose(l, refL.update(lows[i]));
    }
    // Sanity: the two series genuinely differ at the end
    const hEnd = ta.sma(highs[N - 1], 3, 'slot_h');
    const lEnd = ta.sma(lows[N - 1], 3, 'slot_l');
    expect(Math.abs(hEnd - lEnd)).toBeGreaterThan(1);
  });

  it('derives distinct slots for separate call sites without explicit slots', () => {
    const ta = createStreamingTA();
    const smaHigh = (v: number) => ta.sma(v, 3);
    const smaLow = (v: number) => ta.sma(v, 3);
    const refH = new SMA(3);
    const refL = new SMA(3);
    for (let i = 0; i < N; i++) {
      expectClose(smaHigh(highs[i]), refH.update(highs[i]));
      expectClose(smaLow(lows[i]), refL.update(lows[i]));
    }
  });

  it('keeps two crossover call sites independent', () => {
    const ta = createStreamingTA();
    const fast = [0, 1, 2, 3];
    const slow = [1, 1, 1, 1];
    const r1 = fast.map((v, i) => ta.crossover(v, slow[i], 'a'));
    const r2 = fast.map((v, i) => ta.crossover(slow[i], v, 'b'));
    expect(r1).toEqual([false, false, true, false]);
    expect(r2).toEqual([false, false, false, false]);
  });

  it('matches the interpreter argument order for stoch / vwma / willr / fisher', () => {
    const ta = createStreamingTA();
    const refStoch = new Stoch(5);
    const refVwma = new VWMA(5);
    const refWillr = new WillR(5);
    const refFisher = new Fisher(5);
    for (let i = 0; i < N; i++) {
      expectClose(ta.stoch(closes[i], highs[i], lows[i], 5, 'stoch'),
        refStoch.update(highs[i], lows[i], closes[i]));
      expectClose(ta.vwma(closes[i], 5, volumes[i], 'vwma'),
        refVwma.update(closes[i], volumes[i]));
      expectClose(ta.willr(closes[i], highs[i], lows[i], 5, 'willr'),
        refWillr.update(highs[i], lows[i], closes[i]));
      expectClose(ta.fisher(closes[i], 5, 'fisher'),
        refFisher.update(closes[i]));
    }
  });

  it('matches the interpreter argument order for sar / supertrend / macd', () => {
    const ta = createStreamingTA();
    const refSar = new SAR(0.02, 0.03, 0.3);
    const refSt = new Supertrend(3, 10);
    const refMacd = new MACD(3, 6, 4);
    for (let i = 0; i < N; i++) {
      expectClose(ta.sar(highs[i], lows[i], 0.02, 0.03, 0.3, 'sar'),
        refSar.update(highs[i], lows[i]));
      const st = ta.supertrend(3, 10, highs[i], lows[i], closes[i], 'st');
      const stRef = refSt.update(highs[i], lows[i], closes[i]);
      expectClose(st[0], stRef[0]);
      expectClose(st[1], stRef[1]);
      const macd = ta.macd(closes[i], 3, 6, 4, 'macd');
      const macdRef = refMacd.update(closes[i]);
      expectClose(macd[0], macdRef.macd);
      expectClose(macd[1], macdRef.signal);
      expectClose(macd[2], macdRef.histogram);
    }
  });

  it('kc returns lower/middle/upper from EMA ± mult * ATR', () => {
    const ta = createStreamingTA();
    const ref = new KC(10, 2);
    for (let i = 0; i < N; i++) {
      const [lo, mid, up] = ta.kc(highs[i], lows[i], closes[i], 10, 2, 'kc');
      const expected = ref.update(highs[i], lows[i], closes[i]);
      expectClose(lo, expected[0]);
      expectClose(mid, expected[1]);
      expectClose(up, expected[2]);
    }
  });

  it('exposes nz() and ewma() with interpreter parity (QS-029)', () => {
    const ta = createStreamingTA();
    const refEma = new EMA(14);
    for (let i = 0; i < N; i++) {
      expectClose(ta.ewma(closes[i], 14, 'ewma'), refEma.update(closes[i]));
    }
    // Null, undefined and NaN fall back to the replacement (default 0); a real
    // 0 passes through untouched, matching the interpreter's nz().
    expect(ta.nz(NaN)).toBe(0);
    expect(ta.nz(NaN, 7)).toBe(7);
    expect(ta.nz(null, 7)).toBe(7);
    expect(ta.nz(undefined, 7)).toBe(7);
    expect(ta.nz(0, 7)).toBe(0);
    expect(ta.nz(4042.7, 0)).toBe(4042.7);
  });

  it('Valuewhen clamps occurrence below 1 to the most recent match (QS-027)', () => {
    const latest = new Valuewhen(0);
    expect(latest.update(true, 10)).toBe(10);
    expect(latest.update(true, 20)).toBe(20);
    expect(latest.update(false, 30)).toBe(20);

    const second = new Valuewhen(2);
    expect(second.update(true, 10)).toBe(NaN);
    expect(second.update(true, 20)).toBe(10);
    expect(second.update(false, 0)).toBe(10);
  });

  it('reset() clears all indicator and slot state', () => {
    const ta = createStreamingTA();
    const first = closes.map(v => ta.sma(v, 5, 'r'));
    ta.reset();
    const second = closes.map(v => ta.sma(v, 5, 'r'));
    expect(second).toEqual(first);
  });
});
