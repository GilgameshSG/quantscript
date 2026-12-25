// ── QuantScript — Parquet Adapter Tests ─────────────────────────────────────
// Tests for the Parquet candles adapter: column detection, metadata resolution,
// single-file read, directory chunking, streaming, and error handling.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parquetWriteBuffer } from 'hyparquet-writer';
import type { KeyValue, SchemaElement } from 'hyparquet';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  fetchCandlesFromParquet,
  streamCandlesFromParquet,
  detectColumnsFromSchema,
  parseParquetKeyValueMetadata,
  inferMetadataFromParquetFilename,
  resolveParquetMetadata,
  ParquetAdapterError,
  ParquetCandlesAdapter,
} from '../src/parquet/parquet-adapter.ts';

// ── Test Helpers ────────────────────────────────────────────────────────────

/** Create a Parquet ArrayBuffer with OHLCV data for testing. */
function createTestParquet(opts: {
  times?: number[];
  opens?: number[];
  highs?: number[];
  lows?: number[];
  closes?: number[];
  volumes?: (number | null)[];
  kvMetadata?: KeyValue[];
  columnNames?: {
    time?: string;
    open?: string;
    high?: string;
    low?: string;
    close?: string;
    volume?: string;
  };
} = {}): ArrayBuffer {
  // Determine length from whichever array is provided
  const n = opts.times?.length ?? opts.opens?.length ?? opts.closes?.length ?? 3;
  const times = opts.times ?? Array.from({ length: n }, (_, i) => 1700000000 + i * 3600);
  const opens = opts.opens ?? Array.from({ length: n }, (_, i) => 100.0 + i);
  const highs = opts.highs ?? Array.from({ length: n }, (_, i) => 102.0 + i);
  const lows = opts.lows ?? Array.from({ length: n }, (_, i) => 99.0 + i);
  const closes = opts.closes ?? Array.from({ length: n }, (_, i) => 101.0 + i * 0.5);
  const volumes = opts.volumes ?? Array.from({ length: n }, (_, i) => 1000 + i * 100);

  const colNames = {
    time: opts.columnNames?.time ?? 'time',
    open: opts.columnNames?.open ?? 'open',
    high: opts.columnNames?.high ?? 'high',
    low: opts.columnNames?.low ?? 'low',
    close: opts.columnNames?.close ?? 'close',
    volume: opts.columnNames?.volume ?? 'volume',
  };

  const columnData = [
    { name: colNames.time, data: new BigInt64Array(times.map(t => BigInt(t))), type: 'INT64' as const },
    { name: colNames.open, data: new Float64Array(opens), type: 'DOUBLE' as const },
    { name: colNames.high, data: new Float64Array(highs), type: 'DOUBLE' as const },
    { name: colNames.low, data: new Float64Array(lows), type: 'DOUBLE' as const },
    { name: colNames.close, data: new Float64Array(closes), type: 'DOUBLE' as const },
    { name: colNames.volume, data: new Float64Array(volumes.map(v => v ?? 0)), type: 'DOUBLE' as const, nullable: true },
  ];

  // Schema overrides to name the time column properly
  const schemaOverrides: Record<string, SchemaElement> = {};
  schemaOverrides[colNames.time] = {
    name: colNames.time,
    type: 'INT64',
    repetition_type: 'REQUIRED',
  };

  return parquetWriteBuffer({
    columnData,
    schemaOverrides,
    kvMetadata: opts.kvMetadata,
    codec: 'SNAPPY',
  });
}

/** Write an ArrayBuffer to a temp file and return the path. */
async function writeTempParquet(buf: ArrayBuffer, name: string): Promise<string> {
  const tmpDir = path.join(os.tmpdir(), 'qs-parquet-test');
  await fs.mkdir(tmpDir, { recursive: true });
  const filePath = path.join(tmpDir, name);
  await fs.writeFile(filePath, new Uint8Array(buf));
  return filePath;
}

/** Clean up temp directory. */
async function cleanupTempDir(): Promise<void> {
  const tmpDir = path.join(os.tmpdir(), 'qs-parquet-test');
  await fs.rm(tmpDir, { recursive: true, force: true });
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('detectColumnsFromSchema', () => {
  it('detects standard column names', () => {
    const cols = detectColumnsFromSchema(['time', 'open', 'high', 'low', 'close', 'volume']);
    expect(cols.time).toBe('time');
    expect(cols.open).toBe('open');
    expect(cols.high).toBe('high');
    expect(cols.low).toBe('low');
    expect(cols.close).toBe('close');
    expect(cols.volume).toBe('volume');
  });

  it('detects column aliases (case-insensitive)', () => {
    const cols = detectColumnsFromSchema(['Timestamp', 'O', 'H', 'L', 'C', 'Vol']);
    expect(cols.time).toBe('Timestamp');
    expect(cols.open).toBe('O');
    expect(cols.high).toBe('H');
    expect(cols.low).toBe('L');
    expect(cols.close).toBe('C');
    expect(cols.volume).toBe('Vol');
  });

  it('respects columnMap overrides', () => {
    const cols = detectColumnsFromSchema(
      ['ts', 'bid_open', 'bid_high', 'bid_low', 'bid_close'],
      { time: 'ts', open: 'bid_open', high: 'bid_high', low: 'bid_low', close: 'bid_close' },
    );
    expect(cols.time).toBe('ts');
    expect(cols.open).toBe('bid_open');
    expect(cols.volume).toBe('');
  });

  it('throws on missing required columns', () => {
    expect(() => detectColumnsFromSchema(['time', 'open', 'high']))
      .toThrow(ParquetAdapterError);
  });

  it('handles missing volume column gracefully', () => {
    const cols = detectColumnsFromSchema(['time', 'open', 'high', 'low', 'close']);
    expect(cols.volume).toBe('');
  });
});

describe('parseParquetKeyValueMetadata', () => {
  it('extracts known metadata keys and normalises a legacy uppercase asset_class', () => {
    const meta = parseParquetKeyValueMetadata([
      { key: 'symbol', value: 'BTCUSD' },
      { key: 'timeframe', value: '1h' },
      { key: 'asset_class', value: 'CRYPTO' },
      { key: 'currency', value: 'USD' },
    ]);
    expect(meta.symbol).toBe('BTCUSD');
    expect(meta.timeframe).toBe('1h');
    expect(meta.assetClass).toBe('crypto');
    expect(meta.currency).toBe('USD');
  });

  it('accepts a canonical lowercase asset_class value too', () => {
    const meta = parseParquetKeyValueMetadata([{ key: 'asset_class', value: 'commodity' }]);
    expect(meta.assetClass).toBe('commodity');
  });

  it('returns empty metadata for undefined input', () => {
    const meta = parseParquetKeyValueMetadata(undefined);
    expect(meta.symbol).toBeUndefined();
  });

  it('ignores unknown keys', () => {
    const meta = parseParquetKeyValueMetadata([
      { key: 'unknown_key', value: 'some_value' },
    ]);
    expect(meta.symbol).toBeUndefined();
  });
});

describe('inferMetadataFromParquetFilename', () => {
  it('extracts symbol and timeframe from filename', () => {
    const meta = inferMetadataFromParquetFilename('/data/BTCUSD_1h.parquet');
    expect(meta.symbol).toBe('BTCUSD');
    expect(meta.timeframe).toBe('1h');
  });

  it('handles symbol-only filenames', () => {
    const meta = inferMetadataFromParquetFilename('AAPL.parquet');
    expect(meta.symbol).toBe('AAPL');
    expect(meta.timeframe).toBeUndefined();
  });

  it('handles various timeframe formats', () => {
    expect(inferMetadataFromParquetFilename('X_15m.parquet').timeframe).toBe('15m');
    expect(inferMetadataFromParquetFilename('X_4h.parquet').timeframe).toBe('4h');
    expect(inferMetadataFromParquetFilename('X_1d.parquet').timeframe).toBe('1d');
  });

  it('strips monthly chunk suffix (_YYYY-MM) before matching', () => {
    const meta = inferMetadataFromParquetFilename('/ohlc/XAUUSD_1h_2025-04.parquet');
    expect(meta.symbol).toBe('XAUUSD');
    expect(meta.timeframe).toBe('1h');
    expect(inferMetadataFromParquetFilename('BTCUSD_15m_2024-12.parquet').timeframe).toBe('15m');
  });
});

describe('resolveParquetMetadata', () => {
  it('prioritizes explicit > footer > filename > defaults', () => {
    const result = resolveParquetMetadata(
      { symbol: 'EXPLICIT' },
      { symbol: 'FOOTER', timeframe: '1h' },
      { symbol: 'FILENAME', timeframe: '5m' },
    );
    expect(result.symbol).toBe('EXPLICIT');
    expect(result.timeframe).toBe('1h'); // footer wins over filename
    expect(result.source).toBe('parquet');
    expect(result.assetClass).toBe('unknown'); // not in the catalog, not declared
  });

  it('defaults assetClass from the catalog for a known symbol and to unknown otherwise', () => {
    expect(resolveParquetMetadata({ symbol: 'XAUUSD', timeframe: '15m' }, {}, {}).assetClass)
      .toBe('commodity');
    expect(resolveParquetMetadata({ symbol: 'XNOUSD', timeframe: '15m' }, {}, {}).assetClass)
      .toBe('unknown');
  });

  it('throws when no timeframe can be resolved (no silent default)', () => {
    expect(() => resolveParquetMetadata(undefined, {}, {}))
      .toThrow(ParquetAdapterError);
    expect(() => resolveParquetMetadata({ symbol: 'X' }, {}, { symbol: 'Y' }))
      .toThrow(/Cannot determine timeframe/);
  });

  it('falls through to defaults for non-critical fields', () => {
    const result = resolveParquetMetadata(undefined, {}, { timeframe: '5m' });
    expect(result.symbol).toBe('UNKNOWN');
    expect(result.timeframe).toBe('5m');
    expect(result.source).toBe('parquet');
  });
});

describe('fetchCandlesFromParquet (single file)', () => {
  it('reads candles from an ArrayBuffer', async () => {
    const buf = createTestParquet();
    const series = await fetchCandlesFromParquet({
      arrayBuffer: buf,
      metadata: { symbol: 'TEST', timeframe: '1h' },
    });

    expect(series.instrument.symbol).toBe('TEST');
    expect(series.timeframe).toBe('1h');
    expect(series.source).toBe('parquet');
    expect(series.candles).toHaveLength(3);
    expect(series.candles[0].time).toBe(1700000000);
    expect(series.candles[0].open).toBe(100.0);
    expect(series.candles[0].high).toBe(102.0);
    expect(series.candles[0].low).toBe(99.0);
    expect(series.candles[0].close).toBe(101.0);
    expect(series.candles[0].volume).toBe(1000);
  });

  it('reads candles from a file path', async () => {
    const buf = createTestParquet();
    const filePath = await writeTempParquet(buf, 'single_test.parquet');

    try {
      const series = await fetchCandlesFromParquet({
        filePath,
        metadata: { symbol: 'FILE', timeframe: '5m' },
      });
      expect(series.candles).toHaveLength(3);
      expect(series.instrument.symbol).toBe('FILE');
    } finally {
      await cleanupTempDir();
    }
  });

  it('reads metadata from Parquet footer', async () => {
    const buf = createTestParquet({
      kvMetadata: [
        { key: 'symbol', value: 'XAUUSD' },
        { key: 'timeframe', value: '15m' },
        { key: 'asset_class', value: 'COMMODITIES' },
      ],
    });

    const series = await fetchCandlesFromParquet({ arrayBuffer: buf });
    expect(series.instrument.symbol).toBe('XAUUSD');
    expect(series.timeframe).toBe('15m');
    expect(series.instrument.assetClass).toBe('commodity'); // legacy 'COMMODITIES' normalised
  });

  it('applies from/to range filtering', async () => {
    const buf = createTestParquet();
    const series = await fetchCandlesFromParquet({
      arrayBuffer: buf,
      from: 1700003600,
      to: 1700003600,
      metadata: { symbol: 'TEST', timeframe: '1h' },
    });
    expect(series.candles).toHaveLength(1);
    expect(series.candles[0].time).toBe(1700003600);
  });

  it('sorts candles chronologically', async () => {
    const buf = createTestParquet({
      times: [1700007200, 1700000000, 1700003600],
      opens: [99.8, 100.0, 101.5],
      highs: [101.0, 102.0, 103.0],
      lows: [98.5, 99.0, 100.5],
      closes: [100.5, 101.0, 100.0],
    });

    const series = await fetchCandlesFromParquet({
      arrayBuffer: buf,
      metadata: { symbol: 'TEST', timeframe: '1h' },
    });
    expect(series.candles[0].time).toBe(1700000000);
    expect(series.candles[1].time).toBe(1700003600);
    expect(series.candles[2].time).toBe(1700007200);
  });

  it('handles custom column names via columnMap', async () => {
    const buf = createTestParquet({
      columnNames: {
        time: 'ts',
        open: 'o',
        high: 'h',
        low: 'l',
        close: 'c',
        volume: 'v',
      },
    });

    const series = await fetchCandlesFromParquet({
      arrayBuffer: buf,
      columnMap: {
        time: 'ts',
        open: 'o',
        high: 'h',
        low: 'l',
        close: 'c',
        volume: 'v',
      },
      metadata: { symbol: 'TEST', timeframe: '1h' },
    });
    expect(series.candles).toHaveLength(3);
    expect(series.candles[0].open).toBe(100.0);
  });

  it('throws on missing required columns', async () => {
    // Create a parquet with only time and open (missing high, low, close)
    const columnData = [
      { name: 'time', data: new BigInt64Array([BigInt(1700000000)]), type: 'INT64' as const },
      { name: 'open', data: new Float64Array([100.0]), type: 'DOUBLE' as const },
    ];
    const buf = parquetWriteBuffer({
      columnData,
      schemaOverrides: {
        time: { name: 'time', type: 'INT64', repetition_type: 'REQUIRED' },
      },
    });

    await expect(fetchCandlesFromParquet({ arrayBuffer: buf }))
      .rejects.toThrow(ParquetAdapterError);
  });

  it('throws when neither filePath nor arrayBuffer provided', async () => {
    await expect(fetchCandlesFromParquet({}))
      .rejects.toThrow('Must provide filePath or arrayBuffer');
  });
});

describe('fetchCandlesFromParquet (filename inference, browser path)', () => {
  it('infers symbol and timeframe from filename when given arrayBuffer', async () => {
    const series = await fetchCandlesFromParquet({
      arrayBuffer: createTestParquet(),
      filename: 'XAUUSD_1h_2025-01.parquet',
    });
    expect(series.instrument.symbol).toBe('XAUUSD');
    expect(series.timeframe).toBe('1h');
  });

  it('footer metadata wins over filename', async () => {
    const series = await fetchCandlesFromParquet({
      arrayBuffer: createTestParquet({
        kvMetadata: [
          { key: 'symbol', value: 'BTCUSD' },
          { key: 'timeframe', value: '15m' },
        ],
      }),
      filename: 'XAUUSD_1h.parquet',
    });
    expect(series.instrument.symbol).toBe('BTCUSD');
    expect(series.timeframe).toBe('15m');
  });

  it('explicit metadata wins over filename', async () => {
    const series = await fetchCandlesFromParquet({
      arrayBuffer: createTestParquet(),
      filename: 'XAUUSD_1h.parquet',
      metadata: { symbol: 'EURUSD', timeframe: '5m' },
    });
    expect(series.instrument.symbol).toBe('EURUSD');
    expect(series.timeframe).toBe('5m');
  });

  it('still throws when a non-canonical filename resolves no timeframe', async () => {
    await expect(fetchCandlesFromParquet({
      arrayBuffer: createTestParquet(),
      filename: 'my-candles.parquet',
    })).rejects.toThrow(ParquetAdapterError);
  });
});

describe('fetchCandlesFromParquet (directory chunks)', () => {
  const tmpDir = path.join(os.tmpdir(), 'qs-parquet-dir-test');

  beforeAll(async () => {
    await fs.mkdir(tmpDir, { recursive: true });

    // Create two monthly chunk files
    const jan = createTestParquet({
      times: [1704067200, 1704070800], // 2024-01-01 00:00, 01:00
      opens: [100, 101],
      highs: [102, 103],
      lows: [99, 100],
      closes: [101, 102],
      kvMetadata: [{ key: 'symbol', value: 'TEST' }, { key: 'timeframe', value: '1h' }],
    });
    const feb = createTestParquet({
      times: [1706745600, 1706749200], // 2024-02-01 00:00, 01:00
      opens: [200, 201],
      highs: [202, 203],
      lows: [199, 200],
      closes: [201, 202],
      kvMetadata: [{ key: 'symbol', value: 'TEST' }, { key: 'timeframe', value: '1h' }],
    });

    await fs.writeFile(path.join(tmpDir, 'TEST_1h_2024-01.parquet'), new Uint8Array(jan));
    await fs.writeFile(path.join(tmpDir, 'TEST_1h_2024-02.parquet'), new Uint8Array(feb));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('discovers and merges monthly chunks', async () => {
    const series = await fetchCandlesFromParquet({
      filePath: tmpDir,
      symbol: 'TEST',
      timeframe: '1h',
    });
    expect(series.candles).toHaveLength(4);
    expect(series.instrument.symbol).toBe('TEST');
  });

  it('filters chunks by date range', async () => {
    const series = await fetchCandlesFromParquet({
      filePath: tmpDir,
      symbol: 'TEST',
      timeframe: '1h',
      from: 1706745600, // 2024-02-01
    });
    expect(series.candles).toHaveLength(2);
    expect(series.candles[0].open).toBe(200);
  });

  it('throws when no matching chunks found', async () => {
    await expect(fetchCandlesFromParquet({
      filePath: tmpDir,
      symbol: 'NONEXISTENT',
      timeframe: '1h',
    })).rejects.toThrow(ParquetAdapterError);
  });

  it('stamps requested symbol/timeframe onto metadata-less chunks', async () => {
    // Regression: chunk files without footer metadata used to resolve the
    // series timeframe via a silent '1d' default, which lagged cross-timeframe
    // secondary feeds by ~24h and corrupted HTF indicators without any error.
    const dir = path.join(os.tmpdir(), 'qs-parquet-dir-nometa');
    await fs.mkdir(dir, { recursive: true });
    try {
      const jan = createTestParquet({
        times: [1704067200, 1704070800],
        opens: [100, 101],
        highs: [102, 103],
        lows: [99, 100],
        closes: [101, 102],
      });
      await fs.writeFile(path.join(dir, 'NOMETA_1h_2024-01.parquet'), new Uint8Array(jan));
      const series = await fetchCandlesFromParquet({
        filePath: dir,
        symbol: 'NOMETA',
        timeframe: '1h',
      });
      expect(series.timeframe).toBe('1h');
      expect(series.instrument.symbol).toBe('NOMETA');
      expect(series.candles).toHaveLength(2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('streamCandlesFromParquet', () => {
  it('yields candles one at a time from ArrayBuffer', async () => {
    const buf = createTestParquet();
    const candles = [];
    for await (const candle of streamCandlesFromParquet({
      arrayBuffer: buf,
      metadata: { symbol: 'TEST' },
    })) {
      candles.push(candle);
    }
    expect(candles).toHaveLength(3);
    expect(candles[0].time).toBe(1700000000);
    expect(candles[0].open).toBe(100.0);
  });

  it('yields candles from a file path', async () => {
    const buf = createTestParquet();
    const filePath = await writeTempParquet(buf, 'stream_test.parquet');

    try {
      const candles = [];
      for await (const candle of streamCandlesFromParquet({
        filePath,
        metadata: { symbol: 'STREAM' },
      })) {
        candles.push(candle);
      }
      expect(candles).toHaveLength(3);
    } finally {
      await cleanupTempDir();
    }
  });

  it('respects from/to filtering', async () => {
    const buf = createTestParquet();
    const candles = [];
    for await (const candle of streamCandlesFromParquet({
      arrayBuffer: buf,
      from: 1700003600,
      to: 1700007200,
      metadata: { symbol: 'TEST' },
    })) {
      candles.push(candle);
    }
    expect(candles).toHaveLength(2);
    expect(candles[0].time).toBe(1700003600);
    expect(candles[1].time).toBe(1700007200);
  });
});

describe('streamCandlesFromParquet (overlapping directory chunks, #150)', () => {
  it('drops multi-bar overlaps and never replays time backwards', async () => {
    const dir = path.join(os.tmpdir(), 'qs-parquet-overlap-test');
    await fs.mkdir(dir, { recursive: true });
    try {
      const t0 = 1704067200;
      const mk = (idx: number[]) => createTestParquet({
        times: idx.map(i => t0 + i * 3600),
        opens: idx.map(() => 100),
        highs: idx.map(() => 102),
        lows: idx.map(() => 99),
        closes: idx.map(() => 101),
        kvMetadata: [{ key: 'symbol', value: 'TEST' }, { key: 'timeframe', value: '1h' }],
      });
      // Two chunks sharing bars 5 and 6: an equality-only dedup let the second
      // chunk replay bars 5-6 backwards into the fill stream.
      await fs.writeFile(path.join(dir, 'TEST_1h_2024-01.parquet'), new Uint8Array(mk([0, 1, 2, 3, 4, 5, 6])));
      await fs.writeFile(path.join(dir, 'TEST_1h_2024-02.parquet'), new Uint8Array(mk([5, 6, 7, 8, 9])));

      const times: number[] = [];
      for await (const c of streamCandlesFromParquet({ filePath: dir, symbol: 'TEST', timeframe: '1h' })) {
        times.push(c.time);
      }
      expect(times).toEqual(Array.from({ length: 10 }, (_, i) => t0 + i * 3600));

      const eager = await fetchCandlesFromParquet({ filePath: dir, symbol: 'TEST', timeframe: '1h' });
      expect(eager.candles.map(c => c.time)).toEqual(times);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('ParquetCandlesAdapter', () => {
  it('has correct id and capabilities', () => {
    const adapter = new ParquetCandlesAdapter();
    expect(adapter.id).toBe('parquet');
    expect(adapter.name).toBe('Parquet Import');
    expect(adapter.capabilities.has('file')).toBe(true);
    expect(adapter.capabilities.has('candles')).toBe(true);
  });

  it('returns empty symbols and timeframes', () => {
    const adapter = new ParquetCandlesAdapter();
    expect(adapter.getAvailableSymbols()).toEqual([]);
    expect(adapter.getAvailableTimeframes()).toEqual([]);
  });

  it('fetchCandlesFromFile loads from ArrayBuffer via filePath', async () => {
    const buf = createTestParquet();
    const filePath = await writeTempParquet(buf, 'adapter_test.parquet');

    try {
      const adapter = new ParquetCandlesAdapter();
      const series = await adapter.fetchCandlesFromFile({
        filePath,
        symbol: 'ADAPTER',
        timeframe: '1h',
      });
      expect(series.candles).toHaveLength(3);
    } finally {
      await cleanupTempDir();
    }
  });

  it('fetchCandles interprets symbol as file path', async () => {
    const buf = createTestParquet();
    const filePath = await writeTempParquet(buf, 'candle_adapter_test.parquet');

    try {
      const adapter = new ParquetCandlesAdapter();
      const series = await adapter.fetchCandles({
        symbol: filePath,
        timeframe: '1h',
        range: { from: 0, to: 0 },
      });
      expect(series.candles).toHaveLength(3);
    } finally {
      await cleanupTempDir();
    }
  });
});
