#!/usr/bin/env node
// ── Convert CSV candle files to Parquet ─────────────────────────────────────
// Reads monthly OHLC CSV files from temp/mybacktests/ohlc/ and writes compact
// parquet files to mybacktests/ohlc/. The CSV `# symbol` / `# timeframe` /
// `# source` comments are preserved as Parquet footer key_value metadata —
// the parquet adapter relies on them to stamp the series timeframe, which
// drives cross-timeframe feed alignment (a wrong/missing timeframe silently
// lags secondary feeds).
//
// Usage:
//   node mybacktests/tools/csv-to-parquet.mjs                    # all XAUUSD_5m CSVs
//   node mybacktests/tools/csv-to-parquet.mjs --dry-run          # preview only
//   node mybacktests/tools/csv-to-parquet.mjs --symbol BTCUSD    # specific symbol
//   node mybacktests/tools/csv-to-parquet.mjs --tf 15m           # specific timeframe
//   node mybacktests/tools/csv-to-parquet.mjs --src path/to/dir  # custom input dir
//   node mybacktests/tools/csv-to-parquet.mjs --dst path/to/dir  # custom output dir

import { readdir, readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';

// ── Args ────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};

const ROOT = resolve(import.meta.dirname, '..', '..');
const SRC_DIR = getArg('src', join(ROOT, 'temp', 'mybacktests', 'ohlc'));
const DST_DIR = getArg('dst', join(ROOT, 'mybacktests', 'ohlc'));
const SYMBOL = getArg('symbol', 'XAUUSD');
const TF = getArg('tf', '5m');
const DRY_RUN = args.includes('--dry-run');

// ── CSV Parsing ─────────────────────────────────────────────────────────────

function parseCsvCandles(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);

  // Extract `# key: value` metadata comments (symbol, timeframe, source)
  const meta = {};
  for (const line of lines) {
    const m = /^\s*#\s*(symbol|timeframe|source)\s*:\s*(.+?)\s*$/.exec(line);
    if (m) meta[m[1]] = m[2];
  }

  // Find header row (first non-comment, non-blank line)
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].trim();
    if (stripped === '' || stripped.startsWith('#')) continue;
    headerIdx = i;
    break;
  }
  if (headerIdx === -1) throw new Error('No header row found');

  const headers = lines[headerIdx].split(',').map(h => h.trim().toLowerCase());
  const col = {
    time:   headers.indexOf('timestamp') !== -1 ? headers.indexOf('timestamp') : headers.indexOf('time'),
    open:   headers.indexOf('open'),
    high:   headers.indexOf('high'),
    low:    headers.indexOf('low'),
    close:  headers.indexOf('close'),
    volume: headers.indexOf('volume'),
  };

  if (col.time === -1 || col.open === -1) {
    throw new Error(`Missing required columns. Found: [${headers.join(', ')}]`);
  }

  const candles = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const f = line.split(',');

    const time = Number(f[col.time]);
    const open = parseFloat(f[col.open]);
    const high = parseFloat(f[col.high]);
    const low = parseFloat(f[col.low]);
    const close = parseFloat(f[col.close]);
    if (!Number.isFinite(time) || !Number.isFinite(open)) continue;

    let volume = 0;
    if (col.volume !== -1 && f[col.volume]) {
      const v = parseFloat(f[col.volume]);
      if (Number.isFinite(v)) volume = v;
    }

    candles.push({ time, open, high, low, close, volume });
  }

  return { candles, meta };
}

// ── Parquet Writer ──────────────────────────────────────────────────────────

function candlesToParquetBuffer(candles, meta) {
  const n = candles.length;
  const times = new BigInt64Array(n);
  const opens = new Float64Array(n);
  const highs = new Float64Array(n);
  const lows = new Float64Array(n);
  const closes = new Float64Array(n);
  const volumes = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    times[i] = BigInt(candles[i].time);
    opens[i] = candles[i].open;
    highs[i] = candles[i].high;
    lows[i] = candles[i].low;
    closes[i] = candles[i].close;
    volumes[i] = candles[i].volume;
  }

  const kvMetadata = [
    { key: 'symbol', value: meta.symbol },
    { key: 'timeframe', value: meta.timeframe },
  ];
  if (meta.source) kvMetadata.push({ key: 'source', value: meta.source });

  return parquetWriteBuffer({
    columnData: [
      { name: 'timestamp', data: times, type: 'INT64' },
      { name: 'open', data: opens, type: 'DOUBLE' },
      { name: 'high', data: highs, type: 'DOUBLE' },
      { name: 'low', data: lows, type: 'DOUBLE' },
      { name: 'close', data: closes, type: 'DOUBLE' },
      { name: 'volume', data: volumes, type: 'DOUBLE' },
    ],
    schemaOverrides: {
      timestamp: { name: 'timestamp', type: 'INT64', repetition_type: 'REQUIRED' },
    },
    kvMetadata,
    codec: 'SNAPPY',
  });
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const pattern = new RegExp(`^${SYMBOL}_${TF}_\\d{4}-\\d{2}\\.csv$`);

  console.log(`CSV → Parquet converter (no metadata)`);
  console.log(`Source:  ${SRC_DIR}`);
  console.log(`Target:  ${DST_DIR}`);
  console.log(`Filter:  ${SYMBOL} ${TF}`);
  if (DRY_RUN) console.log(`Mode:    DRY RUN`);
  console.log('');

  const entries = await readdir(SRC_DIR);
  const csvFiles = entries.filter(e => pattern.test(e)).sort();

  if (csvFiles.length === 0) {
    console.log(`No CSV files matching ${pattern.source} in ${SRC_DIR}`);
    return;
  }

  console.log(`Found ${csvFiles.length} CSV files`);

  if (!DRY_RUN) {
    await mkdir(DST_DIR, { recursive: true });
  }

  let totalCsvBytes = 0;
  let totalParquetBytes = 0;
  let converted = 0;
  let errors = 0;

  for (const csvFile of csvFiles) {
    const csvPath = join(SRC_DIR, csvFile);
    const parquetFile = csvFile.replace(/\.csv$/i, '.parquet');
    const parquetPath = join(DST_DIR, parquetFile);

    try {
      const [csvText, csvStat] = await Promise.all([
        readFile(csvPath, 'utf-8'),
        stat(csvPath),
      ]);

      const { candles, meta: fileMeta } = parseCsvCandles(csvText);
      if (candles.length === 0) {
        console.log(`  SKIP ${csvFile} (no valid candles)`);
        continue;
      }

      // Footer metadata: CSV `# key:` comments win, CLI args fill gaps.
      // symbol + timeframe are mandatory — the parquet adapter cannot safely
      // guess the timeframe of a metadata-less file.
      const meta = {
        symbol: fileMeta.symbol || SYMBOL,
        timeframe: fileMeta.timeframe || TF,
        source: fileMeta.source,
      };
      if (!meta.symbol || !meta.timeframe) {
        throw new Error(`${csvFile}: cannot resolve symbol/timeframe metadata (no CSV comment, no --symbol/--tf)`);
      }

      const parquetBuf = candlesToParquetBuffer(candles, meta);
      const csvSize = csvStat.size;
      const parquetSize = parquetBuf.byteLength;
      const ratio = ((1 - parquetSize / csvSize) * 100).toFixed(1);

      if (!DRY_RUN) {
        await writeFile(parquetPath, new Uint8Array(parquetBuf));
      }

      totalCsvBytes += csvSize;
      totalParquetBytes += parquetSize;
      converted++;

      const action = DRY_RUN ? 'WOULD WRITE' : 'OK';
      console.log(`  ${action}  ${csvFile} → ${parquetFile}  (${candles.length} rows, ${formatBytes(csvSize)} → ${formatBytes(parquetSize)}, -${ratio}%)`);
    } catch (err) {
      errors++;
      console.error(`  ERROR  ${csvFile}: ${err.message}`);
    }
  }

  console.log('');
  console.log(`Done: ${converted} converted, ${errors} errors`);
  if (converted > 0) {
    const totalRatio = ((1 - totalParquetBytes / totalCsvBytes) * 100).toFixed(1);
    console.log(`Total: ${formatBytes(totalCsvBytes)} → ${formatBytes(totalParquetBytes)} (-${totalRatio}%)`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
