// ── CSV Data Source — script-level integration ──────────────────────────────
// Covers the .qs-facing surface of the CSV candles adapter:
//   1. Parse-time extraction of data.loadCandles({ adapter: "csv", file: ... })
//   2. CLI run1 end-to-end: primary candles() from CSV with windowing,
//      secondary csv feeds, and fail-fast on a missing file.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../src/parser.ts';

const execFileP = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const langDir = path.resolve(testDir, '..');
// Fixtures live in the gitignored repo temp/ folder
const fixtureDir = path.resolve(testDir, '../../../temp/csv-data-source-test');

// ── Parser: data.loadCandles csv form ────────────────────────────────────────

describe('parser: data.loadCandles csv extraction', () => {
  it('extracts csv call with file and no symbol/timeframe', () => {
    const source = `let btc = data.loadCandles({ adapter: "csv", file: "./data/BTCUSD_1h.csv" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.dataLoadCalls).toHaveLength(1);
    const dlc = ast!.dataLoadCalls[0];
    expect(dlc.varName).toBe('btc');
    expect(dlc.provider).toBe('csv');
    expect(dlc.file).toBe('./data/BTCUSD_1h.csv');
    expect(dlc.symbol).toBe('');
    expect(dlc.timeframe).toBe('');
    // Extracted statements are removed from the body
    expect(ast!.body).toHaveLength(0);
  });

  it('extracts csv call with windowing fields', () => {
    const source = `let vix = data.loadCandles({ adapter: "csv", file: "./VIX_1h.csv", bars: 50, from_timestamp: 1700000000, to_timestamp: 1700100000 });`;
    const { ast } = parse(source);
    const dlc = ast!.dataLoadCalls[0];
    expect(dlc.file).toBe('./VIX_1h.csv');
    expect(dlc.bars).toBe(50);
    expect(dlc.from).toBe(1700000000);
    expect(dlc.to).toBe(1700100000);
  });

  it('csv call keeps declared symbol/timeframe as overrides', () => {
    const source = `let btc = data.loadCandles({ adapter: "csv", file: "./x.csv", symbol: "BTCUSD", resolution: "1h" });`;
    const { ast } = parse(source);
    const dlc = ast!.dataLoadCalls[0];
    expect(dlc.provider).toBe('csv');
    expect(dlc.file).toBe('./x.csv');
    expect(dlc.symbol).toBe('BTCUSD');
    expect(dlc.timeframe).toBe('1h');
  });

  it('csv call without file is not extracted', () => {
    const source = `let btc = data.loadCandles({ adapter: "csv" });`;
    const { ast } = parse(source);
    expect(ast!.dataLoadCalls).toHaveLength(0);
    expect(ast!.body).toHaveLength(1);
  });

  it('non-csv call still requires symbol and timeframe', () => {
    const source = `let btc = data.loadCandles({ adapter: "twelvedata", symbol: "BTC/USD" });`;
    const { ast } = parse(source);
    expect(ast!.dataLoadCalls).toHaveLength(0);
  });

  it('non-csv call with symbol and timeframe still extracts', () => {
    const source = `let btc = data.loadCandles({ adapter: "twelvedata", symbol: "BTC/USD", resolution: "1h" });`;
    const { ast } = parse(source);
    expect(ast!.dataLoadCalls).toHaveLength(1);
    expect(ast!.dataLoadCalls[0].symbol).toBe('BTC/USD');
    expect(ast!.dataLoadCalls[0].file).toBeUndefined();
  });
});

// ── CLI run1 end-to-end against fixture CSVs ─────────────────────────────────

// Hourly candles: 1700000000 .. 1700018000 (6 bars)
const PRIMARY_CSV = `# symbol: BTCUSD
# timeframe: 1h
time,open,high,low,close,volume
1700000000,100,110,95,105,10
1700003600,105,115,100,110,11
1700007200,110,120,105,115,12
1700010800,115,125,110,120,13
1700014400,120,130,115,125,14
1700018000,125,135,120,130,15
`;

// Windowed script: from/to keeps the last 5 bars, bars: 3 trims to the last 3
const WINDOWED_SCRIPT = `candles({ adapter: "csv", file: "./BTCUSD_1h.csv", from_timestamp: 1700003600, to_timestamp: 1700018000, bars: 3 });
let btc = data.loadCandles({ adapter: "csv", file: "./BTCUSD_1h.csv" });
event.onCandle((candle) => {
  chart.plot(candle.close);
});
`;

const MISSING_FILE_SCRIPT = `candles({ adapter: "csv", file: "./does-not-exist.csv" });
event.onCandle((candle) => {
  chart.plot(candle.close);
});
`;

// The core CLI registers only csv/parquet — an online provider must fail fast
// instead of producing a 0-bar, 0-trade report.
const ONLINE_PROVIDER_SCRIPT = `mode({ type: "backtest", script_name: "Online Provider" });
candles({ symbol: "BTCUSD", resolution: "1h", bars: 20, adapter: "demotrader.net" });
`;

// No comment metadata in this CSV and a dated filename: the declaration's
// symbol + resolution_type must label the loaded feed (QS-034).
const PLAIN_SECONDARY_CSV = `time,open,high,low,close,volume
1700000000,2000,2010,1990,2005,5
1700003600,2005,2015,1995,2010,6
1700007200,2010,2020,2000,2015,7
1700010800,2015,2025,2005,2020,8
1700014400,2020,2030,2010,2025,9
1700018000,2025,2035,2015,2030,10
`;

const DATED_FEED_SCRIPT = `candles({ adapter: "csv", file: "./BTCUSD_1h.csv" });
let h1 = data.loadCandles({
  adapter: "csv",
  file: "./XAUUSD_1h_2026-08_12.csv",
  symbol: "XAUUSD",
  resolution_type: "1h",
  callback: (c) => ({ e: ta.ema(c.close, 2) }),
});
event.onCandle((candle) => {
  chart.plot(candle.close);
});
`;

async function runCli(scriptPath: string): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      ['--import', 'tsx', 'src/cli/index.ts', 'run1', scriptPath, '--log-level', 'info'],
      { cwd: langDir, timeout: 120_000 },
    );
    return { code: 0, output: stdout + stderr };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

describe('CLI run1: csv data source', () => {
  beforeAll(() => {
    fs.mkdirSync(fixtureDir, { recursive: true });
    fs.writeFileSync(path.join(fixtureDir, 'BTCUSD_1h.csv'), PRIMARY_CSV);
    fs.writeFileSync(path.join(fixtureDir, 'XAUUSD_1h_2026-08_12.csv'), PLAIN_SECONDARY_CSV);
    fs.writeFileSync(path.join(fixtureDir, 'windowed.qs'), WINDOWED_SCRIPT);
    fs.writeFileSync(path.join(fixtureDir, 'dated-feed.qs'), DATED_FEED_SCRIPT);
    fs.writeFileSync(path.join(fixtureDir, 'missing-file.qs'), MISSING_FILE_SCRIPT);
    fs.writeFileSync(path.join(fixtureDir, 'online-provider.qs'), ONLINE_PROVIDER_SCRIPT);
  });

  afterAll(() => {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  it('loads primary candles from CSV with from/to/bars windowing and a csv secondary feed', async () => {
    const { code, output } = await runCli(path.join(fixtureDir, 'windowed.qs'));
    expect(output).toContain('Loading candles from CSV');
    // 6 file bars → 5 after from/to filter → 3 after bars trim
    expect(output).toContain('Loaded 3 candles for BTCUSD (1h) from CSV');
    // Secondary feed has no declared window: it inherits the primary range
    // (3 bars), same as a directory/chunked file feed.
    expect(output).toContain("Loaded secondary feed 'btc': 3 bars (BTCUSD, 1h) from CSV");
    expect(code).toBe(0);
  }, 180_000);

  it('honors declared symbol and resolution_type for a dated single-file CSV feed', async () => {
    const { code, output } = await runCli(path.join(fixtureDir, 'dated-feed.qs'));
    expect(output).toContain("Loaded secondary feed 'h1': 6 bars (XAUUSD, 1h) from CSV");
    expect(code).toBe(0);
  }, 180_000);

  it('exits with an error when the CSV file is missing', async () => {
    const { code, output } = await runCli(path.join(fixtureDir, 'missing-file.qs'));
    expect(code).not.toBe(0);
    expect(output).toContain('Failed to load CSV data');
  }, 180_000);

  it('exits with an actionable error when an online provider is declared on the local CLI', async () => {
    const { code, output } = await runCli(path.join(fixtureDir, 'online-provider.qs'));
    expect(code).not.toBe(0);
    expect(output).toContain('"demotrader.net" is not available in the local CLI');
    expect(output).toContain('--adapter csv --file');
  }, 180_000);
});
