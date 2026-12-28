// ── QuantScript — CSV Candles Adapter Tests ─────────────────────────────────

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  parseCsvText,
  parseCommentMetadata,
  inferMetadataFromFilename,
  resolveMetadata,
  detectColumns,
  splitCsvRow,
  parseTimestamp,
  fetchCandlesFromCsv,
  streamCandlesFromCsv,
  CsvAdapterError,
  CsvCandlesAdapter,
} from '@quantscript/data';
import { LogLevel } from '@quantscript/data';

// ── Group A: Column Detection and Alias Resolution ──────────────────────────

describe('Column detection and alias resolution', () => {
  it('A1: standard column names (time,open,high,low,close,volume)', () => {
    const cols = detectColumns('time,open,high,low,close,volume');
    expect(cols.time).toBe(0);
    expect(cols.open).toBe(1);
    expect(cols.high).toBe(2);
    expect(cols.low).toBe(3);
    expect(cols.close).toBe(4);
    expect(cols.volume).toBe(5);
  });

  it('A2: short aliases (t,o,h,l,c,v)', () => {
    const cols = detectColumns('t,o,h,l,c,v');
    expect(cols.time).toBe(0);
    expect(cols.open).toBe(1);
    expect(cols.high).toBe(2);
    expect(cols.low).toBe(3);
    expect(cols.close).toBe(4);
    expect(cols.volume).toBe(5);
  });

  it('A3: mixed case (Time,Open,HIGH,Low,CLOSE,VOL)', () => {
    const cols = detectColumns('Time,Open,HIGH,Low,CLOSE,VOL');
    expect(cols.time).toBe(0);
    expect(cols.open).toBe(1);
    expect(cols.high).toBe(2);
    expect(cols.low).toBe(3);
    expect(cols.close).toBe(4);
    expect(cols.volume).toBe(5);
  });

  it('A4: timestamp alias for time column', () => {
    const cols = detectColumns('timestamp,open,high,low,close');
    expect(cols.time).toBe(0);
    expect(cols.volume).toBe(-1);
  });

  it('A5: datetime alias for time column', () => {
    const cols = detectColumns('datetime,open,high,low,close');
    expect(cols.time).toBe(0);
  });

  it('A6: date alias for time column', () => {
    const cols = detectColumns('date,open,high,low,close');
    expect(cols.time).toBe(0);
  });

  it('A7: vol alias for volume column', () => {
    const cols = detectColumns('time,open,high,low,close,vol');
    expect(cols.volume).toBe(5);
  });

  it('A8: custom columnMap overrides aliases', () => {
    const cols = detectColumns('TradeDate,PriceOpen,PriceHigh,PriceLow,PriceClose,Qty', {
      time: 'TradeDate',
      open: 'PriceOpen',
      high: 'PriceHigh',
      low: 'PriceLow',
      close: 'PriceClose',
      volume: 'Qty',
    });
    expect(cols.time).toBe(0);
    expect(cols.open).toBe(1);
    expect(cols.high).toBe(2);
    expect(cols.low).toBe(3);
    expect(cols.close).toBe(4);
    expect(cols.volume).toBe(5);
  });

  it('throws CsvAdapterError when required column is missing', () => {
    expect(() => detectColumns('time,open,high,low')).toThrow(CsvAdapterError);
    expect(() => detectColumns('time,open,high,low')).toThrow(/close/);
  });
});

// ── Group B: Timestamp Parsing ──────────────────────────────────────────────

describe('Timestamp parsing', () => {
  it('B1: Unix seconds', () => {
    expect(parseTimestamp('1700000000')).toBe(1700000000);
  });

  it('B2: Unix milliseconds (auto-divided by 1000)', () => {
    expect(parseTimestamp('1700000000000')).toBe(1700000000);
  });

  it('B3: ISO 8601 with Z', () => {
    const result = parseTimestamp('2024-01-15T09:30:00Z');
    expect(result).toBe(Math.floor(new Date('2024-01-15T09:30:00Z').getTime() / 1000));
  });

  it('B4: ISO 8601 naive (no Z), treated as UTC', () => {
    const result = parseTimestamp('2024-01-15T09:30:00');
    // Should parse successfully
    expect(result).not.toBeNull();
  });

  it('B5: Date only (treated as midnight UTC)', () => {
    const result = parseTimestamp('2024-01-15');
    expect(result).toBe(Math.floor(new Date('2024-01-15T00:00:00Z').getTime() / 1000));
  });

  it('B6: Space-separated datetime', () => {
    const result = parseTimestamp('2024-01-15 09:30:00');
    expect(result).not.toBeNull();
  });

  it('returns null for empty string', () => {
    expect(parseTimestamp('')).toBeNull();
  });

  it('returns null for unparseable string', () => {
    expect(parseTimestamp('not-a-date')).toBeNull();
  });
});

// ── Group C: Metadata Resolution ────────────────────────────────────────────

describe('Metadata resolution', () => {
  it('C1: comment metadata — all fields parsed', () => {
    const text = [
      '# symbol: BTCUSD',
      '# timeframe: 1h',
      '# asset_class: CRYPTO',
      '# currency: USD',
      '# display_name: Bitcoin',
      '# exchange: Binance',
      'time,open,high,low,close',
    ].join('\n');

    const meta = parseCommentMetadata(text);
    expect(meta.symbol).toBe('BTCUSD');
    expect(meta.timeframe).toBe('1h');
    expect(meta.assetClass).toBe('crypto'); // legacy uppercase header normalised
    expect(meta.currency).toBe('USD');
    expect(meta.displayName).toBe('Bitcoin');
    expect(meta.exchange).toBe('Binance');
  });

  it('C2: filename inference — BTCUSD_1h.csv', () => {
    const meta = inferMetadataFromFilename('/data/BTCUSD_1h.csv');
    expect(meta.symbol).toBe('BTCUSD');
    expect(meta.timeframe).toBe('1h');
  });

  it('C3: filename inference — AAPL.csv (no timeframe)', () => {
    const meta = inferMetadataFromFilename('AAPL.csv');
    expect(meta.symbol).toBe('AAPL');
    expect(meta.timeframe).toBeUndefined();
  });

  it('C4: explicit metadata overrides comment metadata', () => {
    const result = resolveMetadata(
      { symbol: 'ETHUSD', timeframe: '4h' },
      { symbol: 'BTCUSD', timeframe: '1h' },
      { symbol: 'XAUUSD', timeframe: '1d' },
    );
    expect(result.symbol).toBe('ETHUSD');
    expect(result.timeframe).toBe('4h');
  });

  it('C5: comment metadata overrides filename inference', () => {
    const result = resolveMetadata(
      undefined,
      { symbol: 'BTCUSD', timeframe: '1h' },
      { symbol: 'AAPL', timeframe: '1d' },
    );
    expect(result.symbol).toBe('BTCUSD');
    expect(result.timeframe).toBe('1h');
  });

  it('C6: partial override — explicit symbol only, others fall through', () => {
    const result = resolveMetadata(
      { symbol: 'ETHUSD' },
      { timeframe: '1h', currency: 'EUR' },
      { assetClass: 'COMMODITIES' },
    );
    expect(result.symbol).toBe('ETHUSD');
    expect(result.timeframe).toBe('1h');
    expect(result.currency).toBe('EUR');
    expect(result.assetClass).toBe('commodity');
  });

  it('C7: defaults when no metadata anywhere', () => {
    const result = resolveMetadata(undefined, {}, {});
    expect(result.symbol).toBe('UNKNOWN');
    expect(result.timeframe).toBe('1d');
    expect(result.source).toBe('csv');
    expect(result.assetClass).toBe('unknown'); // not in the catalog, not declared
    expect(result.currency).toBe('USD');
  });

  it('C8: undeclared asset class comes from the catalog for a known symbol', () => {
    expect(resolveMetadata(undefined, {}, { symbol: 'XAUUSD' }).assetClass).toBe('commodity');
    expect(resolveMetadata(undefined, {}, { symbol: 'BTC/USD' }).assetClass).toBe('crypto');
  });
});

// ── Group D: CSV Parsing Edge Cases ─────────────────────────────────────────

describe('CSV parsing edge cases', () => {
  it('deduplicates repeated timestamps in eager and streaming CSV loads', async () => {
    const csv = [
      'time,open,high,low,close,volume',
      '1793577600,4000,4005,3995,4001,10',
      '1793578500,4001,4006,3996,4002,10',
      '1793578500,4001,4006,3996,4002,10',
      '1793579400,4002,4007,3997,4003,10',
    ].join('\n');
    const logs: string[] = [];
    const candles = parseCsvText(csv, { log: message => logs.push(message) }).candles;
    expect(candles.map(c => c.close)).toEqual([4001, 4002, 4003]);
    expect(logs.some(message => message.includes('Duplicate CSV timestamp 1793578500'))).toBe(true);
    const streamed = [];
    for await (const candle of streamCandlesFromCsv({ textContent: csv })) streamed.push(candle);
    expect(streamed).toEqual(candles);
  });
  it('D1: comment lines parsed for metadata, not as data', () => {
    const csv = [
      '# symbol: TEST',
      '# timeframe: 1h',
      'time,open,high,low,close',
      '1700000000,100,105,95,102',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.instrument.symbol).toBe('TEST');
    expect(result.candles).toHaveLength(1);
  });

  it('D2: blank lines between comments and header skipped', () => {
    const csv = [
      '# symbol: TEST',
      '',
      '',
      'time,open,high,low,close',
      '1700000000,100,105,95,102',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.candles).toHaveLength(1);
  });

  it('D3: missing volume column produces volume: null', () => {
    const csv = [
      'time,open,high,low,close',
      '1700000000,100,105,95,102',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.candles[0].volume).toBeNull();
  });

  it('D4: empty volume cells produce volume: null', () => {
    const csv = [
      'time,open,high,low,close,volume',
      '1700000000,100,105,95,102,',
      '1700003600,102,108,100,105,500',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.candles[0].volume).toBeNull();
    expect(result.candles[1].volume).toBe(500);
  });

  it('D5: quoted fields with commas in extra columns', () => {
    const csv = [
      'time,open,high,low,close,notes',
      '1700000000,100,105,95,102,"New York, NY"',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.candles).toHaveLength(1);
    expect(result.candles[0].close).toBe(102);
  });

  it('D6: BOM character stripped', () => {
    const csv = '\uFEFFtime,open,high,low,close\n1700000000,100,105,95,102';
    const result = parseCsvText(csv, {});
    expect(result.candles).toHaveLength(1);
  });

  it('D7: Windows line endings (\\r\\n) handled', () => {
    const csv = 'time,open,high,low,close\r\n1700000000,100,105,95,102\r\n1700003600,102,108,100,105';
    const result = parseCsvText(csv, {});
    expect(result.candles).toHaveLength(2);
  });
});

// ── Group E: Error Cases ────────────────────────────────────────────────────

describe('Error cases', () => {
  it('E1: empty input throws CsvAdapterError', () => {
    expect(() => parseCsvText('', {})).toThrow(CsvAdapterError);
    expect(() => parseCsvText('', {})).toThrow(/empty/);
  });

  it('E2: missing required column lists found columns', () => {
    const csv = 'time,open,high,low\n1700000000,100,105,95';
    expect(() => parseCsvText(csv, {})).toThrow(CsvAdapterError);
    expect(() => parseCsvText(csv, {})).toThrow(/close/);
    expect(() => parseCsvText(csv, {})).toThrow(/time, open, high, low/);
  });

  it('E3: no parseable data rows throws CsvAdapterError', () => {
    const csv = 'time,open,high,low,close\nnot-a-date,abc,def,ghi,jkl';
    expect(() => parseCsvText(csv, {})).toThrow(CsvAdapterError);
    expect(() => parseCsvText(csv, {})).toThrow(/no valid candle rows/);
  });

  it('E4: neither filePath nor textContent throws CsvAdapterError', async () => {
    await expect(fetchCandlesFromCsv({})).rejects.toThrow(CsvAdapterError);
    await expect(fetchCandlesFromCsv({})).rejects.toThrow(/filePath or textContent/);
  });

  it('E5: row with unparseable timestamp skipped, others succeed', () => {
    const logs: string[] = [];
    const csv = [
      'time,open,high,low,close',
      'bad-timestamp,100,105,95,102',
      '1700000000,100,105,95,102',
      '1700003600,102,108,100,105',
    ].join('\n');

    const result = parseCsvText(csv, {
      log: (msg: string) => logs.push(msg),
    });
    expect(result.candles).toHaveLength(2);
    expect(logs.some(l => l.includes('skipped'))).toBe(true);
  });

  it('E6: row with NaN in OHLC field skipped, others succeed', () => {
    const csv = [
      'time,open,high,low,close',
      '1700000000,abc,105,95,102',
      '1700003600,102,108,100,105',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.candles).toHaveLength(1);
    expect(result.candles[0].open).toBe(102);
  });
});

// ── Group F: Output Validation ──────────────────────────────────────────────

describe('Output validation', () => {
  it('F1: candles sorted chronologically (out-of-order input)', () => {
    const csv = [
      'time,open,high,low,close',
      '1700007200,110,115,108,112',
      '1700000000,100,105,95,102',
      '1700003600,102,108,100,105',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.candles[0].time).toBe(1700000000);
    expect(result.candles[1].time).toBe(1700003600);
    expect(result.candles[2].time).toBe(1700007200);
  });

  it('F2: source defaults to csv', () => {
    const csv = 'time,open,high,low,close\n1700000000,100,105,95,102';
    const result = parseCsvText(csv, {});
    expect(result.source).toBe('csv');
  });

  it('F3: instrument fields match resolved metadata', () => {
    const csv = [
      '# symbol: AAPL',
      '# asset_class: STOCKS',
      '# currency: USD',
      '# display_name: Apple Inc.',
      '# exchange: NASDAQ',
      'time,open,high,low,close',
      '1700000000,100,105,95,102',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.instrument.symbol).toBe('AAPL');
    expect(result.instrument.assetClass).toBe('equity'); // legacy 'STOCKS' header normalised
    expect(result.instrument.currency).toBe('USD');
    expect(result.instrument.displayName).toBe('Apple Inc.');
    expect(result.instrument.exchange).toBe('NASDAQ');
  });

  it('F4: timeframe matches resolved metadata', () => {
    const csv = [
      '# timeframe: 4h',
      'time,open,high,low,close',
      '1700000000,100,105,95,102',
    ].join('\n');

    const result = parseCsvText(csv, {});
    expect(result.timeframe).toBe('4h');
  });
});

// ── Group G: Adapter Class Integration ──────────────────────────────────────

describe('Adapter class integration', () => {
  it('G1: id is csv', () => {
    const adapter = new CsvCandlesAdapter();
    expect(adapter.id).toBe('csv');
  });

  it('G2: capabilities contains both file and candles', () => {
    const adapter = new CsvCandlesAdapter();
    expect(adapter.capabilities.has('file')).toBe(true);
    expect(adapter.capabilities.has('candles')).toBe(true);
  });

  it('G3: fetchCandlesFromFile delegates correctly', async () => {
    // We can't easily test file reading without a real file,
    // but we can verify the method exists and accepts the interface
    const adapter = new CsvCandlesAdapter();
    // Should reject because the file doesn't exist
    await expect(
      adapter.fetchCandlesFromFile({ filePath: '/nonexistent/file.csv' }),
    ).rejects.toThrow();
  });

  it('G4: adapter registers in registry and is found by capability', async () => {
    const { AdapterRegistry } = await import('@quantscript/data');
    const registry = new AdapterRegistry();
    const adapter = new CsvCandlesAdapter();
    registry.register(adapter);

    expect(registry.has('csv')).toBe(true);
    expect(registry.get('csv')).toBe(adapter);

    const fileAdapters = registry.findByCapability('file');
    expect(fileAdapters).toContain(adapter);

    const candleAdapters = registry.findByCapability('candles');
    expect(candleAdapters).toContain(adapter);
  });
});

// ── Group H: Browser / textContent Path ─────────────────────────────────────

describe('textContent (browser) path', () => {
  it('H1: textContent parses correctly without filePath', async () => {
    const csv = 'time,open,high,low,close\n1700000000,100,105,95,102';
    const result = await fetchCandlesFromCsv({ textContent: csv });
    expect(result.candles).toHaveLength(1);
    expect(result.candles[0].close).toBe(102);
  });

  it('H2: textContent takes precedence over filePath', async () => {
    const csv = 'time,open,high,low,close\n1700000000,100,105,95,102';
    // Even with a bad filePath, textContent should win
    const result = await fetchCandlesFromCsv({
      filePath: '/nonexistent/file.csv',
      textContent: csv,
    });
    expect(result.candles).toHaveLength(1);
  });
});

// ── Group I: splitCsvRow ────────────────────────────────────────────────────

describe('splitCsvRow', () => {
  it('handles simple comma-separated values', () => {
    expect(splitCsvRow('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('handles quoted fields', () => {
    expect(splitCsvRow('"hello","world"')).toEqual(['hello', 'world']);
  });

  it('handles commas within quoted fields', () => {
    expect(splitCsvRow('"New York, NY",100,200')).toEqual(['New York, NY', '100', '200']);
  });

  it('handles escaped quotes within quoted fields', () => {
    expect(splitCsvRow('"say ""hello""",100')).toEqual(['say "hello"', '100']);
  });

  it('handles empty fields', () => {
    expect(splitCsvRow('a,,c')).toEqual(['a', '', 'c']);
  });
});

// ── Group J: Full Integration ───────────────────────────────────────────────

describe('Full integration', () => {
  it('parses a realistic BTCUSD_1h CSV', async () => {
    const csv = [
      '# symbol: BTCUSD',
      '# timeframe: 1h',
      '# asset_class: CRYPTO',
      '# currency: USD',
      '# display_name: Bitcoin',
      '# exchange: Binance',
      'time,open,high,low,close,volume',
      '1700000000,42100.50,42350.00,42050.00,42300.00,1523.45',
      '1700003600,42300.00,42500.00,42250.00,42480.00,1891.22',
      '1700007200,42480.00,42600.00,42400.00,42550.00,1102.80',
    ].join('\n');

    const result = await fetchCandlesFromCsv({ textContent: csv });

    expect(result.instrument.symbol).toBe('BTCUSD');
    expect(result.instrument.assetClass).toBe('crypto');
    expect(result.instrument.currency).toBe('USD');
    expect(result.instrument.displayName).toBe('Bitcoin');
    expect(result.instrument.exchange).toBe('Binance');
    expect(result.timeframe).toBe('1h');
    expect(result.source).toBe('csv');
    expect(result.candles).toHaveLength(3);

    // First candle
    expect(result.candles[0].time).toBe(1700000000);
    expect(result.candles[0].open).toBe(42100.50);
    expect(result.candles[0].high).toBe(42350.00);
    expect(result.candles[0].low).toBe(42050.00);
    expect(result.candles[0].close).toBe(42300.00);
    expect(result.candles[0].volume).toBe(1523.45);

    // Last candle
    expect(result.candles[2].close).toBe(42550.00);
  });

  it('parses minimal daily stock CSV with ISO dates', async () => {
    const csv = [
      'date,open,high,low,close',
      '2024-01-15,185.50,186.20,185.10,185.90',
      '2024-01-16,185.90,187.00,185.80,186.75',
      '2024-01-17,186.75,186.90,184.50,185.00',
    ].join('\n');

    const result = await fetchCandlesFromCsv({
      textContent: csv,
      metadata: {
        symbol: 'AAPL',
        assetClass: 'STOCKS',
        displayName: 'Apple Inc.',
        timeframe: '1d',
      },
    });

    expect(result.instrument.symbol).toBe('AAPL');
    expect(result.instrument.assetClass).toBe('equity');
    expect(result.timeframe).toBe('1d');
    expect(result.candles).toHaveLength(3);
    expect(result.candles[0].volume).toBeNull();
  });

  it('parses with custom columnMap', async () => {
    const csv = [
      'TradeDate,PriceOpen,PriceHigh,PriceLow,PriceClose,Qty',
      '2024-03-01,100.00,102.50,99.80,101.20,50000',
      '2024-03-04,101.20,103.00,100.50,102.80,62000',
    ].join('\n');

    const result = await fetchCandlesFromCsv({
      textContent: csv,
      columnMap: {
        time: 'TradeDate',
        open: 'PriceOpen',
        high: 'PriceHigh',
        low: 'PriceLow',
        close: 'PriceClose',
        volume: 'Qty',
      },
      metadata: { symbol: 'CUSTOM', timeframe: '1d' },
    });

    expect(result.candles).toHaveLength(2);
    expect(result.candles[0].volume).toBe(50000);
    expect(result.candles[1].close).toBe(102.80);
  });
});

// ── Group G: Directory-Based Multi-File Loading ─────────────────────────────

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';

/** Helper: create a monthly chunk CSV file in a directory. */
async function writeChunk(
  dir: string,
  symbol: string,
  timeframe: string,
  yearMonth: string,
  bars: { time: number; open: number; high: number; low: number; close: number; volume: number }[],
): Promise<void> {
  const header = `# symbol: ${symbol}\n# timeframe: ${timeframe}\n# source: test\ntimestamp,open,high,low,close,volume\n`;
  const rows = bars.map(b => `${b.time},${b.open},${b.high},${b.low},${b.close},${b.volume}`).join('\n');
  await fs.writeFile(path.join(dir, `${symbol}_${timeframe}_${yearMonth}.csv`), header + rows + '\n');
}

describe('Directory-based multi-file loading', () => {
  let tmpDir: string;

  // Three monthly files: Jan 2026 (3 bars), Feb 2026 (3 bars), Mar 2026 (3 bars)
  // Bars use daily timestamps (86400s apart) for simplicity.
  const JAN_START = Math.floor(Date.UTC(2026, 0, 1) / 1000); // 2026-01-01
  const FEB_START = Math.floor(Date.UTC(2026, 1, 1) / 1000); // 2026-02-01
  const MAR_START = Math.floor(Date.UTC(2026, 2, 1) / 1000); // 2026-03-01
  const DAY = 86400;

  const janBars = [
    { time: JAN_START, open: 100, high: 105, low: 99, close: 103, volume: 10 },
    { time: JAN_START + DAY, open: 103, high: 107, low: 102, close: 106, volume: 11 },
    { time: JAN_START + 2 * DAY, open: 106, high: 110, low: 105, close: 109, volume: 12 },
  ];
  const febBars = [
    { time: FEB_START, open: 109, high: 112, low: 108, close: 111, volume: 20 },
    { time: FEB_START + DAY, open: 111, high: 115, low: 110, close: 114, volume: 21 },
    { time: FEB_START + 2 * DAY, open: 114, high: 118, low: 113, close: 117, volume: 22 },
  ];
  const marBars = [
    { time: MAR_START, open: 117, high: 120, low: 116, close: 119, volume: 30 },
    { time: MAR_START + DAY, open: 119, high: 122, low: 118, close: 121, volume: 31 },
    { time: MAR_START + 2 * DAY, open: 121, high: 125, low: 120, close: 124, volume: 32 },
  ];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csv-adapter-test-'));
    await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-01', janBars);
    await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-02', febBars);
    await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-03', marBars);
    // Also add a different symbol to test filtering
    await writeChunk(tmpDir, 'XAUUSD', '15m', '2026-01', janBars);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('D1: range within a single file loads only that file', async () => {
    const from = JAN_START + DAY;
    const to = JAN_START + 2 * DAY;
    const result = await fetchCandlesFromCsv({
      filePath: tmpDir,
      symbol: 'BTCUSD',
      timeframe: '15m',
      from,
      to,
    });
    expect(result.candles).toHaveLength(2);
    expect(result.candles[0].time).toBe(JAN_START + DAY);
    expect(result.candles[1].time).toBe(JAN_START + 2 * DAY);
    expect(result.instrument.symbol).toBe('BTCUSD');
  });

  it('D2: range across 2 files merges chronologically with dedup', async () => {
    const from = JAN_START + 2 * DAY; // last bar of Jan
    const to = FEB_START + DAY; // second bar of Feb
    const result = await fetchCandlesFromCsv({
      filePath: tmpDir,
      symbol: 'BTCUSD',
      timeframe: '15m',
      from,
      to,
    });
    // Expected: Jan bar 3, Feb bar 1, Feb bar 2 = 3 candles
    expect(result.candles).toHaveLength(3);
    // Verify chronological order
    for (let i = 1; i < result.candles.length; i++) {
      expect(result.candles[i].time).toBeGreaterThan(result.candles[i - 1].time);
    }
    expect(result.candles[0].close).toBe(109); // Jan last bar
    expect(result.candles[1].close).toBe(111); // Feb first bar
  });

  it('D3: range across all 3 files returns full merged series', async () => {
    const from = JAN_START;
    const to = MAR_START + 2 * DAY;
    const result = await fetchCandlesFromCsv({
      filePath: tmpDir,
      symbol: 'BTCUSD',
      timeframe: '15m',
      from,
      to,
    });
    expect(result.candles).toHaveLength(9); // 3 files x 3 bars
    expect(result.candles[0].time).toBe(JAN_START);
    expect(result.candles[8].time).toBe(MAR_START + 2 * DAY);
  });

  it('D4: no from/to loads all matching files', async () => {
    const result = await fetchCandlesFromCsv({
      filePath: tmpDir,
      symbol: 'BTCUSD',
      timeframe: '15m',
    });
    expect(result.candles).toHaveLength(9);
    expect(result.timeframe).toBe('15m');
  });

  it('D5: wrong symbol throws CsvAdapterError with diagnostic', async () => {
    await expect(
      fetchCandlesFromCsv({
        filePath: tmpDir,
        symbol: 'ETHUSD',
        timeframe: '15m',
      }),
    ).rejects.toThrow(CsvAdapterError);
    await expect(
      fetchCandlesFromCsv({
        filePath: tmpDir,
        symbol: 'ETHUSD',
        timeframe: '15m',
      }),
    ).rejects.toThrow(/no chunk files matching/);
  });

  it('D6: single file path still works (backward compat)', async () => {
    const singleFile = path.join(tmpDir, 'BTCUSD_15m_2026-01.csv');
    const result = await fetchCandlesFromCsv({ filePath: singleFile });
    expect(result.candles).toHaveLength(3);
    expect(result.instrument.symbol).toBe('BTCUSD');
    expect(result.timeframe).toBe('15m');
  });
});

// ── Single-file metadata overrides and range filtering ─────────────────────

describe('Single-file CSV metadata and range options', () => {
  let tmpDir: string;
  const HOUR = 3600;
  const T0 = Math.floor(Date.UTC(2026, 7, 2, 0) / 1000);
  const PLAIN_ROWS = [
    'time,open,high,low,close,volume',
    `${T0},1,2,0.5,1.5,10`,
    `${T0 + HOUR},1.5,2.5,1,2,11`,
    `${T0 + 2 * HOUR},2,3,1.5,2.5,12`,
    `${T0 + 3 * HOUR},2.5,3.5,2,3,13`,
  ].join('\n');

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csv-single-test-'));
    await fs.writeFile(path.join(tmpDir, 'XAUUSD_1h.csv'), PLAIN_ROWS + '\n');
    await fs.writeFile(path.join(tmpDir, 'XAUUSD_1h_2026-08_12.csv'), PLAIN_ROWS + '\n');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('D7: explicit symbol/timeframe override dated filename', async () => {
    const plain = await fetchCandlesFromCsv({
      filePath: path.join(tmpDir, 'XAUUSD_1h.csv'),
      symbol: 'XAUUSD',
      timeframe: '1h',
    });
    const dated = await fetchCandlesFromCsv({
      filePath: path.join(tmpDir, 'XAUUSD_1h_2026-08_12.csv'),
      symbol: 'XAUUSD',
      timeframe: '1h',
    });
    for (const result of [plain, dated]) {
      expect(result.instrument.symbol).toBe('XAUUSD');
      expect(result.timeframe).toBe('1h');
      expect(result.candles).toHaveLength(4);
    }
    expect(dated.candles).toEqual(plain.candles);
  });

  it('D8: filename inference strips dated suffixes', () => {
    const plain = inferMetadataFromFilename('/data/XAUUSD_1h.csv');
    expect(plain.symbol).toBe('XAUUSD');
    expect(plain.timeframe).toBe('1h');
    const monthly = inferMetadataFromFilename('/data/XAUUSD_1h_2026-08.csv');
    expect(monthly.symbol).toBe('XAUUSD');
    expect(monthly.timeframe).toBe('1h');
    const dated = inferMetadataFromFilename('/data/XAUUSD_1h_2026-08_12.csv');
    expect(dated.symbol).toBe('XAUUSD');
    expect(dated.timeframe).toBe('1h');
  });

  it('D9: single file honors from/to range filtering', async () => {
    const result = await fetchCandlesFromCsv({
      filePath: path.join(tmpDir, 'XAUUSD_1h_2026-08_12.csv'),
      symbol: 'XAUUSD',
      timeframe: '1h',
      from: T0 + HOUR,
      to: T0 + 2 * HOUR,
    });
    expect(result.candles.map(c => c.time)).toEqual([T0 + HOUR, T0 + 2 * HOUR]);
  });

  it('D10: textContent honors symbol/timeframe and from/to', async () => {
    const result = await fetchCandlesFromCsv({
      textContent: PLAIN_ROWS,
      symbol: 'XAUUSD',
      timeframe: '1h',
      from: T0 + HOUR,
      to: T0 + 3 * HOUR,
    });
    expect(result.instrument.symbol).toBe('XAUUSD');
    expect(result.timeframe).toBe('1h');
    expect(result.candles).toHaveLength(3);
  });

  it('D11: streaming single file honors from/to', async () => {
    const times: number[] = [];
    for await (const c of streamCandlesFromCsv({
      filePath: path.join(tmpDir, 'XAUUSD_1h_2026-08_12.csv'),
      from: T0 + HOUR,
      to: T0 + 2 * HOUR,
    })) {
      times.push(c.time);
    }
    expect(times).toEqual([T0 + HOUR, T0 + 2 * HOUR]);
  });
});

// ── Group H: Streaming Fetch (streamCandlesFromCsv) ─────────────────────────

describe('streamCandlesFromCsv', () => {
  it('H1: streams candles from text content in file order', async () => {
    const csv = 'timestamp,open,high,low,close,volume\n'
      + '100,1,2,0.5,1.5,10\n'
      + '200,1.5,2.5,1,2,11\n';
    const times: number[] = [];
    for await (const c of streamCandlesFromCsv({ textContent: csv })) {
      times.push(c.time);
    }
    expect(times).toEqual([100, 200]);
  });

  it('H2: yields same candles as fetchCandlesFromCsv for a single file', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csv-stream-test-'));
    try {
      const JAN_START = Math.floor(Date.UTC(2026, 0, 1) / 1000);
      const DAY = 86400;
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-01', [
        { time: JAN_START, open: 100, high: 105, low: 99, close: 103, volume: 10 },
        { time: JAN_START + DAY, open: 103, high: 107, low: 102, close: 106, volume: 11 },
      ]);
      const file = path.join(tmpDir, 'BTCUSD_15m_2026-01.csv');
      const eager = await fetchCandlesFromCsv({ filePath: file });
      const streamed: number[] = [];
      for await (const c of streamCandlesFromCsv({ filePath: file })) {
        streamed.push(c.time);
      }
      expect(streamed).toEqual(eager.candles.map(c => c.time));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('H3: directory mode streams across chunks with range filter', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csv-stream-test-'));
    try {
      const JAN_START = Math.floor(Date.UTC(2026, 0, 1) / 1000);
      const FEB_START = Math.floor(Date.UTC(2026, 1, 1) / 1000);
      const MAR_START = Math.floor(Date.UTC(2026, 2, 1) / 1000);
      const DAY = 86400;
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-01', [
        { time: JAN_START, open: 100, high: 105, low: 99, close: 103, volume: 10 },
        { time: JAN_START + DAY, open: 103, high: 107, low: 102, close: 106, volume: 11 },
        { time: JAN_START + 2 * DAY, open: 106, high: 110, low: 105, close: 109, volume: 12 },
      ]);
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-02', [
        { time: FEB_START, open: 109, high: 112, low: 108, close: 111, volume: 20 },
        { time: FEB_START + DAY, open: 111, high: 115, low: 110, close: 114, volume: 21 },
      ]);
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-03', [
        { time: MAR_START, open: 117, high: 120, low: 116, close: 119, volume: 30 },
      ]);

      const times: number[] = [];
      for await (const c of streamCandlesFromCsv({
        filePath: tmpDir,
        symbol: 'BTCUSD',
        timeframe: '15m',
        from: JAN_START + DAY,
        to: MAR_START,
      })) {
        times.push(c.time);
      }
      expect(times).toEqual([
        JAN_START + DAY, JAN_START + 2 * DAY,
        FEB_START, FEB_START + DAY,
        MAR_START,
      ]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('H4: stops early once candles exceed `to` (ascending rows)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csv-stream-test-'));
    try {
      const JAN_START = Math.floor(Date.UTC(2026, 0, 1) / 1000);
      const FEB_START = Math.floor(Date.UTC(2026, 1, 1) / 1000);
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-01', [
        { time: JAN_START, open: 100, high: 105, low: 99, close: 103, volume: 10 },
      ]);
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-02', [
        { time: FEB_START, open: 109, high: 112, low: 108, close: 111, volume: 20 },
      ]);
      const times: number[] = [];
      for await (const c of streamCandlesFromCsv({
        filePath: tmpDir,
        symbol: 'BTCUSD',
        timeframe: '15m',
        to: JAN_START + 1, // only the Jan bar qualifies
      })) {
        times.push(c.time);
      }
      expect(times).toEqual([JAN_START]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('H5: throws CsvAdapterError when no candles remain after range filtering', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'csv-stream-test-'));
    try {
      const JAN_START = Math.floor(Date.UTC(2026, 0, 1) / 1000);
      await writeChunk(tmpDir, 'BTCUSD', '15m', '2026-01', [
        { time: JAN_START, open: 100, high: 105, low: 99, close: 103, volume: 10 },
      ]);
      // Request a window entirely after the file's data
      await expect(async () => {
        for await (const _ of streamCandlesFromCsv({
          filePath: tmpDir,
          symbol: 'BTCUSD',
          timeframe: '15m',
          from: JAN_START + 100000,
          to: JAN_START + 200000,
        })) { /* noop */ }
      }).rejects.toThrow(CsvAdapterError);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
