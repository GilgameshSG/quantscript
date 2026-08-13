import { describe, it, expect } from 'vitest';
import { DataFrame, FrameProxy } from '../src/dataframe.ts';
import type { Candle } from '../src/types.ts';

function makeBars(count: number): Candle[] {
  const bars: Candle[] = [];
  for (let i = 0; i < count; i++) {
    bars.push({
      time: 1700000000 + i * 3600,
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100.5 + i,
      volume: 1000 + i * 10,
    });
  }
  return bars;
}

describe('DataFrame', () => {
  it('creates columns from OHLCV bars', () => {
    const bars = makeBars(5);
    const df = new DataFrame(bars);
    expect(df.length).toBe(5);
    expect(df.columnNames).toContain('open');
    expect(df.columnNames).toContain('high');
    expect(df.columnNames).toContain('low');
    expect(df.columnNames).toContain('close');
    expect(df.columnNames).toContain('volume');
    expect(df.columnNames).toContain('time');
  });

  it('getValue returns correct column value at frame index', () => {
    const bars = makeBars(5);
    const df = new DataFrame(bars);
    expect(df.getValue('close', 0)).toBe(100.5);
    expect(df.getValue('close', 4)).toBe(104.5);
    expect(df.getValue('open', 2)).toBe(102);
  });

  it('getValue returns undefined for out-of-range index', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    expect(df.getValue('close', -1)).toBeUndefined();
    expect(df.getValue('close', 3)).toBeUndefined();
    expect(df.getValue('nonexistent', 0)).toBeUndefined();
  });

  it('getHistorical returns correct historical value', () => {
    const bars = makeBars(5);
    const df = new DataFrame(bars);
    // At frame 3, close[1] = close at frame 2 = 102.5
    expect(df.getHistorical('close', 3, 1)).toBe(102.5);
    // At frame 4, close[2] = close at frame 2 = 102.5
    expect(df.getHistorical('close', 4, 2)).toBe(102.5);
  });

  it('getHistorical returns undefined for out-of-range', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    // At frame 0, close[1] = close at frame -1 = undefined
    expect(df.getHistorical('close', 0, 1)).toBeUndefined();
  });

  it('setColumn adds a new column', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    df.setColumn('ema', [10, 20, 30]);
    expect(df.getValue('ema', 0)).toBe(10);
    expect(df.getValue('ema', 2)).toBe(30);
  });

  it('setColumn throws on length mismatch', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    expect(() => df.setColumn('bad', [1, 2])).toThrow();
  });

  it('advanceFrame updates currentFrame', () => {
    const bars = makeBars(5);
    const df = new DataFrame(bars);
    expect(df.currentFrame).toBe(-1);
    df.advanceFrame(2);
    expect(df.currentFrame).toBe(2);
  });

  it('Symbol.iterator works for for...of', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    const frames: FrameProxy[] = [];
    for (const frame of df) {
      frames.push(frame);
    }
    expect(frames.length).toBe(3);
    expect(frames[0]).toBeInstanceOf(FrameProxy);
    expect(frames[0].frameIndex).toBe(0);
    expect(frames[2].frameIndex).toBe(2);
  });
});

describe('FrameProxy', () => {
  it('get returns QSValue for a column', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    df.advanceFrame(1);
    const proxy = df.proxy();
    const val = proxy.get('close');
    expect(val.kind).toBe('number');
    if (val.kind === 'number') {
      expect(val.value).toBe(101.5);
    }
  });

  it('get returns null QSValue for nonexistent column', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    df.advanceFrame(0);
    const proxy = df.proxy();
    const val = proxy.get('nonexistent');
    expect(val.kind).toBe('null');
  });

  it('getHistorical returns historical QSValue', () => {
    const bars = makeBars(5);
    const df = new DataFrame(bars);
    df.advanceFrame(3);
    const proxy = df.proxy();
    // close[1] at frame 3 = close at frame 2 = 102.5
    const val = proxy.getHistorical('close', 1);
    expect(val.kind).toBe('number');
    if (val.kind === 'number') {
      expect(val.value).toBe(102.5);
    }
  });

  it('getHistorical returns null for out-of-range offset', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    df.advanceFrame(0);
    const proxy = df.proxy();
    const val = proxy.getHistorical('close', 1);
    expect(val.kind).toBe('null');
  });

  it('frameIndex returns the current index', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    df.advanceFrame(2);
    const proxy = df.proxy();
    expect(proxy.frameIndex).toBe(2);
  });

  it('toQSObject returns object with all columns', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    df.advanceFrame(1);
    const proxy = df.proxy();
    const obj = proxy.toQSObject();
    expect(obj.kind).toBe('object');
    if (obj.kind === 'object') {
      const closeVal = obj.fields.get('close');
      expect(closeVal?.kind).toBe('number');
      if (closeVal?.kind === 'number') {
        expect(closeVal.value).toBe(101.5);
      }
    }
  });
});

describe('DataFrame with null volume', () => {
  function makeNullVolumeBars(count: number): Candle[] {
    const bars: Candle[] = [];
    for (let i = 0; i < count; i++) {
      bars.push({
        time: 1700000000 + i * 3600,
        open: 100 + i,
        high: 101 + i,
        low: 99 + i,
        close: 100.5 + i,
        volume: null,
      });
    }
    return bars;
  }

  it('constructor stores NaN for null volume in column', () => {
    const bars = makeNullVolumeBars(3);
    const df = new DataFrame(bars);
    const volCol = df.getColumn('volume');
    expect(volCol).toBeDefined();
    expect(volCol!.length).toBe(3);
    // All values should be NaN
    for (const v of volCol!) {
      expect(isNaN(v)).toBe(true);
    }
  });

  it('FrameProxy.get returns null QSValue for null-volume bars', () => {
    const bars = makeNullVolumeBars(3);
    const df = new DataFrame(bars);
    df.advanceFrame(0);
    const proxy = df.proxy();
    const val = proxy.get('volume');
    expect(val.kind).toBe('null');
  });

  it('extend handles null volume correctly', () => {
    const bars = makeNullVolumeBars(2);
    const df = new DataFrame(bars);
    const newBars: Candle[] = [
      { time: 1700007200, open: 102, high: 103, low: 101, close: 102.5, volume: 500 },
      { time: 1700010800, open: 103, high: 104, low: 102, close: 103.5, volume: null },
    ];
    df.extend(newBars);
    expect(df.length).toBe(4);
    const volCol = df.getColumn('volume')!;
    expect(isNaN(volCol[0])).toBe(true);  // null → NaN
    expect(isNaN(volCol[1])).toBe(true);  // null → NaN
    expect(volCol[2]).toBe(500);           // real volume
    expect(isNaN(volCol[3])).toBe(true);  // null → NaN
  });

  it('resample sums non-null volumes and propagates all-null', () => {
    // Use a time aligned to 300s (5min) boundary: 1700000100 = 5666667 * 300
    const baseTime = 1700000100;
    const bars: Candle[] = [];
    for (let i = 0; i < 5; i++) {
      bars.push({
        time: baseTime + i * 60,
        open: 100, high: 101, low: 99, close: 100,
        volume: i < 3 ? 100 : null,  // first 3 have volume, last 2 don't
      });
    }
    const df = new DataFrame(bars);
    const resampled = df.resample('5m');

    // All 5 bars (offsets 0-240s) fall in the same 5-min bucket (0-299s)
    expect(resampled.length).toBe(1);
    const volCol = resampled.getColumn('volume')!;
    // Should sum only non-null values (3 * 100 = 300)
    expect(volCol[0]).toBe(300);
  });

  it('resample returns NaN when all volumes in group are null', () => {
    // Use a time aligned to 300s (5min) boundary
    const baseTime = 1700000100;
    const bars: Candle[] = [];
    for (let i = 0; i < 3; i++) {
      bars.push({
        time: baseTime + i * 60,
        open: 100, high: 101, low: 99, close: 100,
        volume: null,
      });
    }
    const df = new DataFrame(bars);
    const resampled = df.resample('5m');
    expect(resampled.length).toBe(1);
    const volCol = resampled.getColumn('volume')!;
    expect(isNaN(volCol[0])).toBe(true);
  });

  it('resampled candles have null volume when all source bars are null', () => {
    // Use a time aligned to 300s (5min) boundary
    const baseTime = 1700000100;
    const bars: Candle[] = [];
    for (let i = 0; i < 3; i++) {
      bars.push({
        time: baseTime + i * 60,
        open: 100, high: 101, low: 99, close: 100,
        volume: null,
      });
    }
    const df = new DataFrame(bars);
    const resampled = df.resample('5m');
    // Access through FrameProxy to verify null propagation
    resampled.advanceFrame(0);
    const proxy = resampled.proxy();
    const vol = proxy.get('volume');
    expect(vol.kind).toBe('null');
  });
});

// ── Incomplete column ───────────────────────────────────────────────────────

describe('DataFrame incomplete column', () => {
  it('has an incomplete column (0/1)', () => {
    const bars: Candle[] = [
      { time: 1000, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
      { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 20 },
      { time: 3000, open: 2, high: 3, low: 1.5, close: 2.5, volume: 30, incomplete: true },
    ];
    const df = new DataFrame(bars);
    expect(df.columnNames).toContain('incomplete');
    const col = df.getColumn('incomplete')!;
    expect(col[0]).toBe(0);
    expect(col[1]).toBe(0);
    expect(col[2]).toBe(1);
  });

  it('defaults incomplete to 0 when no bars have the flag', () => {
    const bars = makeBars(3);
    const df = new DataFrame(bars);
    const col = df.getColumn('incomplete')!;
    expect(col.every(v => v === 0)).toBe(true);
  });

  it('extend propagates incomplete flag', () => {
    const bars = makeBars(2);
    const df = new DataFrame(bars);
    df.extend([{ time: 3000, open: 1, high: 2, low: 0, close: 1.5, volume: 10, incomplete: true }]);
    const col = df.getColumn('incomplete')!;
    expect(col[0]).toBe(0);
    expect(col[1]).toBe(0);
    expect(col[2]).toBe(1);
  });
});
