import { describe, it, expect } from 'vitest';
import { extractDeclaredCandles } from './declared-candles';

describe('extractDeclaredCandles', () => {
  it('returns null for unparseable code', () => {
    expect(extractDeclaredCandles('this is not valid (((')).toBeNull();
  });

  it('returns null when no candles() is declared', () => {
    expect(extractDeclaredCandles('event.onCandle((f) => { chart.plot(f.close, "C"); });')).toBeNull();
  });

  it('reads symbol and resolution from an object-literal declaration', () => {
    const d = extractDeclaredCandles('candles({ symbol: "BTCUSD", resolution: "1m", bars: 120, adapter: "demotrader.net" });');
    expect(d).toMatchObject({ symbol: 'BTCUSD', timeframe: '1m', bars: 120, provider: 'demotrader.net', multiple: false });
  });

  it('uses the first declaration when several exist', () => {
    const d = extractDeclaredCandles(`
      candles({ symbol: "FIRST", resolution: "1h" });
      candles({ symbol: "SECOND", resolution: "5m" });
    `);
    expect(d).toMatchObject({ symbol: 'FIRST', timeframe: '1h', multiple: true });
  });

  it('returns undefined fields for an empty declaration', () => {
    const d = extractDeclaredCandles('candles({});');
    expect(d).not.toBeNull();
    expect(d!.symbol).toBeUndefined();
    expect(d!.timeframe).toBeUndefined();
  });
});