// ── QuantScript — CSV Adapter Tests ─────────────────────────────────────────
// Focused on the browser path (textContent) and filename metadata inference.

import { describe, it, expect } from 'vitest';

import { fetchCandlesFromCsv, CsvAdapterError } from '../src/csv/csv-adapter.ts';

const CSV_TEXT =
  'timestamp,open,high,low,close,volume\n' +
  '1700000000,100,102,99,101,1000\n' +
  '1700003600,101,103,100,102,1100\n';

describe('fetchCandlesFromCsv (textContent, browser path)', () => {
  it('parses candles from raw text', async () => {
    const series = await fetchCandlesFromCsv({ textContent: CSV_TEXT });
    expect(series.candles).toHaveLength(2);
    expect(series.candles[0].time).toBe(1700000000);
    expect(series.candles[0].close).toBe(101);
  });

  it('infers symbol and timeframe from a canonical filename', async () => {
    const series = await fetchCandlesFromCsv({
      textContent: CSV_TEXT,
      filename: 'XAUUSD_15m_2025-01.csv',
    });
    expect(series.instrument.symbol).toBe('XAUUSD');
    expect(series.timeframe).toBe('15m');
  });

  it('comment metadata wins over filename', async () => {
    const series = await fetchCandlesFromCsv({
      textContent: `# symbol: BTCUSD\n# timeframe: 1h\n${CSV_TEXT}`,
      filename: 'XAUUSD_15m.csv',
    });
    expect(series.instrument.symbol).toBe('BTCUSD');
    expect(series.timeframe).toBe('1h');
  });

  it('explicit metadata wins over comments and filename', async () => {
    const series = await fetchCandlesFromCsv({
      textContent: `# symbol: BTCUSD\n${CSV_TEXT}`,
      filename: 'XAUUSD_15m.csv',
      metadata: { symbol: 'EURUSD', timeframe: '5m' },
    });
    expect(series.instrument.symbol).toBe('EURUSD');
    expect(series.timeframe).toBe('5m');
  });

  it('falls back to defaults with no filename or comments', async () => {
    const series = await fetchCandlesFromCsv({ textContent: CSV_TEXT });
    expect(series.instrument.symbol).toBe('UNKNOWN');
    expect(series.timeframe).toBe('1d');
  });

  it('throws on empty text', async () => {
    await expect(fetchCandlesFromCsv({ textContent: '   ' })).rejects.toThrow(CsvAdapterError);
  });
});