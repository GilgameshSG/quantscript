// ── QuantScript — CSV Adapter Tests ─────────────────────────────────────────
// Focused on the browser path (textContent) and filename metadata inference.

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';

import { fetchCandlesFromCsv, streamCandlesFromCsv, CsvAdapterError } from '../src/csv/csv-adapter.ts';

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

describe('streamCandlesFromCsv (overlapping directory chunks, #150)', () => {
  it('drops multi-bar overlaps and never replays time backwards', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qs-csv-overlap-'));
    try {
      const t0 = 1704067200;
      const row = (i: number) => `${t0 + i * 3600},100,102,99,101,1000`;
      const csv = (idx: number[]) =>
        'time,open,high,low,close,volume\n' + idx.map(row).join('\n') + '\n';
      // Two chunks sharing bars 5 and 6: an equality-only dedup let the second
      // chunk replay bars 5-6 backwards into the fill stream.
      await fs.writeFile(path.join(dir, 'TEST_1h_2024-01.csv'), csv([0, 1, 2, 3, 4, 5, 6]));
      await fs.writeFile(path.join(dir, 'TEST_1h_2024-02.csv'), csv([5, 6, 7, 8, 9]));

      const times: number[] = [];
      for await (const c of streamCandlesFromCsv({ filePath: dir, symbol: 'TEST', timeframe: '1h' })) {
        times.push(c.time);
      }
      expect(times).toEqual(Array.from({ length: 10 }, (_, i) => t0 + i * 3600));

      const eager = await fetchCandlesFromCsv({ filePath: dir, symbol: 'TEST', timeframe: '1h' });
      expect(eager.candles.map(c => c.time)).toEqual(times);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});