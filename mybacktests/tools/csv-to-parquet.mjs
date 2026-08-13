#!/usr/bin/env node
// ── Convert CSV candle files to Parquet ─────────────────────────────────────
// Reads all .csv files in this directory and writes corresponding .parquet
// files alongside them. Preserves metadata in Parquet footer.
//
// Usage:  node csv-to-parquet.mjs [dir]   (optional target dir; default: this script's folder)
//         node csv-to-parquet.mjs --dry-run     (preview only, no writes)
//         node csv-to-parquet.mjs --remove-csv   (delete CSVs after conversion)

import { readdir, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';

// ── Config ──────────────────────────────────────────────────────────────────

const dirArg = process.argv.slice(2).find(a => !a.startsWith('--'));
const OHLC_DIR = dirArg ? resolve(dirArg) : import.meta.dirname;
const DRY_RUN = process.argv.includes('--dry-run');
const REMOVE_CSV = process.argv.includes('--remove-csv');

// ── CSV Parsing (lightweight, self-contained) ───────────────────────────────

function parseCommentMetadata(text) {
  const result = {};
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const stripped = line.trim();
    if (stripped === '') continue;
    if (!stripped.startsWith('#')) break;
    const content = stripped.slice(1).trim();
    const colonIdx = content.indexOf(':');
    if (colonIdx === -1) continue;
    const key = content.slice(0, colonIdx).trim().toLowerCase();
    const value = content.slice(colonIdx + 1).trim();
    if (value) result[key] = value;
  }
  return result;
}

function parseCsvCandles(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);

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
  const colIdx = {
    time: headers.indexOf('timestamp') !== -1 ? headers.indexOf('timestamp') : headers.indexOf('time'),
    open: headers.indexOf('open'),
    high: headers.indexOf('high'),
    low: headers.indexOf('low'),
    close: headers.indexOf('close'),
    volume: headers.indexOf('volume'),
  };

  if (colIdx.time === -1 || colIdx.open === -1) {
    throw new Error(`Missing required columns. Found: [${headers.join(', ')}]`);
  }

  const candles = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const fields = line.split(',');

    const time = Number(fields[colIdx.time]);
    const open = parseFloat(fields[colIdx.open]);
    const high = parseFloat(fields[colIdx.high]);
    const low = parseFloat(fields[colIdx.low]);
    const close = parseFloat(fields[colIdx.close]);
    if (!Number.isFinite(time) || !Number.isFinite(open)) continue;

    let volume = 0;
    if (colIdx.volume !== -1 && fields[colIdx.volume]) {
      const v = parseFloat(fields[colIdx.volume]);
      if (Number.isFinite(v)) volume = v;
    }

    candles.push({ time, open, high, low, close, volume });
  }

  return candles;
}

// ── Parquet Writer ──────────────────────────────────────────────────────────

function candlesToParquetBuffer(candles, metadata) {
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

  const columnData = [
    { name: 'timestamp', data: times, type: 'INT64' },
    { name: 'open', data: opens, type: 'DOUBLE' },
    { name: 'high', data: highs, type: 'DOUBLE' },
    { name: 'low', data: lows, type: 'DOUBLE' },
    { name: 'close', data: closes, type: 'DOUBLE' },
    { name: 'volume', data: volumes, type: 'DOUBLE' },
  ];

  const schemaOverrides = {
    timestamp: { name: 'timestamp', type: 'INT64', repetition_type: 'REQUIRED' },
  };

  // Build key_value_metadata from CSV comments
  const kvMetadata = [];
  for (const [key, value] of Object.entries(metadata)) {
    kvMetadata.push({ key, value });
  }

  return parquetWriteBuffer({
    columnData,
    schemaOverrides,
    kvMetadata: kvMetadata.length > 0 ? kvMetadata : undefined,
    codec: 'SNAPPY',
  });
}

// ── Format bytes ────────────────────────────────────────────────────────────

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`CSV → Parquet converter`);
  console.log(`Directory: ${OHLC_DIR}`);
  if (DRY_RUN) console.log(`Mode: DRY RUN (no files written)`);
  if (REMOVE_CSV) console.log(`Mode: CSVs will be REMOVED after conversion`);
  console.log('');

  const entries = await readdir(OHLC_DIR);
  const csvFiles = entries.filter(e => e.endsWith('.csv')).sort();

  if (csvFiles.length === 0) {
    console.log('No CSV files found.');
    return;
  }

  console.log(`Found ${csvFiles.length} CSV files`);
  let totalCsvBytes = 0;
  let totalParquetBytes = 0;
  let converted = 0;
  let errors = 0;

  for (const csvFile of csvFiles) {
    const csvPath = join(OHLC_DIR, csvFile);
    const parquetFile = csvFile.replace(/\.csv$/i, '.parquet');
    const parquetPath = join(OHLC_DIR, parquetFile);

    try {
      const csvText = await readFile(csvPath, 'utf-8');
      const csvStat = await stat(csvPath);
      const csvSize = csvStat.size;

      const metadata = parseCommentMetadata(csvText);
      const candles = parseCsvCandles(csvText);

      if (candles.length === 0) {
        console.log(`  SKIP ${csvFile} (no valid candles)`);
        continue;
      }

      const parquetBuf = candlesToParquetBuffer(candles, metadata);
      const parquetSize = parquetBuf.byteLength;

      const ratio = ((1 - parquetSize / csvSize) * 100).toFixed(1);

      if (!DRY_RUN) {
        await writeFile(parquetPath, new Uint8Array(parquetBuf));
        if (REMOVE_CSV) {
          await rm(csvPath);
        }
      }

      totalCsvBytes += csvSize;
      totalParquetBytes += parquetSize;
      converted++;

      const action = DRY_RUN ? 'WOULD WRITE' : (REMOVE_CSV ? 'CONVERTED+DELETED' : 'CONVERTED');
      console.log(`  ${action} ${csvFile} → ${parquetFile}  (${candles.length} rows, ${formatBytes(csvSize)} → ${formatBytes(parquetSize)}, -${ratio}%)`);
    } catch (err) {
      errors++;
      console.error(`  ERROR ${csvFile}: ${err.message}`);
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
