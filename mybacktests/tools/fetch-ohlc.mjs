#!/usr/bin/env node
// Fetch monthly OHLC candles from candles.demotrader.net (/ohlc) and write
// {SYMBOL}_{TF}_{YYYY-MM}.parquet files matching the mybacktests/ohlc dataset
// convention: timestamp INT64 + open/high/low/close DOUBLE (all OPTIONAL), no
// volume, footer key_value_metadata = symbol + timeframe only.
//
// Usage: node mybacktests/tools/fetch-ohlc.mjs --symbol XAUUSD --timeframe 15m --from 2026-09 --to 2026-11 [--out DIR] [--force]

import { writeFile, access, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { parquetMetadata } from 'hyparquet';

const BASE = 'https://candles.demotrader.net/ohlc';
const LIMIT = 5000; // server cap; also our page size in bar slots

function fail(msg) {
  console.error(`ERROR ${msg}`);
  process.exit(1);
}

// ── Args ────────────────────────────────────────────────────────────────────

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (!k.startsWith('--')) fail(`Unexpected argument '${k}'`);
  if (k === '--force') { args.force = true; continue; }
  const v = process.argv[++i];
  if (v === undefined) fail(`Missing value for ${k}`);
  args[k.slice(2)] = v;
}

const usage = 'Usage: node mybacktests/tools/fetch-ohlc.mjs --symbol XAUUSD --timeframe 15m --from YYYY-MM --to YYYY-MM [--out DIR] [--force]';
for (const req of ['symbol', 'timeframe', 'from', 'to']) {
  if (!args[req]) fail(`Missing --${req}\n${usage}`);
}

function slotSeconds(tf) {
  // Case-sensitive vocabulary of GET /ohlc: '1M' is the month, '1m' the minute.
  const slots = {
    '1m': 60, '5m': 300, '15m': 900, '30m': 1800,
    '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800, '1M': 2592000,
  };
  if (!(tf in slots)) fail(`Unsupported timeframe '${tf}' (use one of: ${Object.keys(slots).join(', ')})`);
  return slots[tf];
}

function monthRange(from, to) {
  const parse = (s) => {
    const m = /^(\d{4})-(\d{2})$/.exec(s);
    if (!m || +m[2] < 1 || +m[2] > 12) fail(`Expected YYYY-MM month, got '${s}'`);
    return +m[1] * 12 + (+m[2] - 1);
  };
  const [a, b] = [parse(from), parse(to)];
  if (b < a) fail('--to must not be before --from');
  const out = [];
  for (let k = a; k <= b; k++) {
    out.push(`${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

const slot = slotSeconds(args.timeframe);
const months = monthRange(args.from, args.to);
const outDir = resolve(args.out ?? 'mybacktests/ohlc');

// ── Fetch one month with backward paging ────────────────────────────────────
// Case (e) of the /ohlc case map (from+to+limit): the read is strict and
// span-limited — the window is `limit` bar-sized slots ending at `to`, floored
// at `from`, and weekend/session gaps are part of the span without producing
// bars. Each page therefore covers exactly `limit` slots, so the next page
// starts one slot below the previous window. Terminate on coverage, never on
// row count.

async function fetchMonth(mStart, mEnd) {
  const byTime = new Map();
  let to = mEnd;
  while (to >= mStart) {
    const url = `${BASE}?symbol=${encodeURIComponent(args.symbol)}&timeframe=${encodeURIComponent(args.timeframe)}&from=${mStart}&to=${to}&limit=${LIMIT}`;
    const res = await fetch(url);
    const body = await res.text();
    let json;
    try { json = JSON.parse(body); } catch {
      throw new Error(`Non-JSON response (HTTP ${res.status}): ${body.slice(0, 200)}`);
    }
    if (!res.ok || json.status === 'error') {
      throw new Error(json.error?.message ?? `HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    for (const b of json.values ?? []) byTime.set(b.t, b);
    to -= LIMIT * slot;
    if (to >= mStart) await new Promise(r => setTimeout(r, 150));
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

// ── Parquet write + conformance check ───────────────────────────────────────

function candlesToParquet(bars, symbol, tf) {
  const n = bars.length;
  const ts = new BigInt64Array(n);
  const open = new Float64Array(n);
  const high = new Float64Array(n);
  const low = new Float64Array(n);
  const close = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    ts[i] = BigInt(bars[i].t);
    open[i] = bars[i].o;
    high[i] = bars[i].h;
    low[i] = bars[i].l;
    close[i] = bars[i].c;
  }
  return parquetWriteBuffer({
    columnData: [
      { name: 'timestamp', data: ts, type: 'INT64' },
      { name: 'open', data: open, type: 'DOUBLE' },
      { name: 'high', data: high, type: 'DOUBLE' },
      { name: 'low', data: low, type: 'DOUBLE' },
      { name: 'close', data: close, type: 'DOUBLE' },
    ],
    kvMetadata: [{ key: 'symbol', value: symbol }, { key: 'timeframe', value: tf }],
    codec: 'SNAPPY',
  });
}

function verifyParquet(buf, symbol, tf, expectedRows) {
  const md = parquetMetadata(buf);
  const want = [
    ['timestamp', 'INT64'], ['open', 'DOUBLE'], ['high', 'DOUBLE'],
    ['low', 'DOUBLE'], ['close', 'DOUBLE'],
  ];
  const got = md.schema.slice(1).map(f => [f.name, f.type, f.repetition_type]);
  const schemaOk = got.length === want.length
    && got.every(([n, t, r], i) => n === want[i][0] && t === want[i][1] && r === 'OPTIONAL');
  const kv = Object.fromEntries((md.key_value_metadata ?? []).map(({ key, value }) => [key, value]));
  const kvOk = Object.keys(kv).length === 2 && kv.symbol === symbol && kv.timeframe === tf;
  const rowsOk = Number(md.num_rows) === expectedRows;
  if (!schemaOk || !kvOk || !rowsOk) {
    throw new Error(
      `Conformance check failed (schema ${schemaOk}, footer ${kvOk}, rows ${rowsOk}/${expectedRows}) — refusing to keep the file`
    );
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

async function exists(path) {
  try { await access(path); return true; } catch { return false; }
}

function iso(t) {
  return new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

let written = 0, skipped = 0, empty = 0;
try {
  await mkdir(outDir, { recursive: true });
  for (const month of months) {
    const file = `${args.symbol}_${args.timeframe}_${month}.parquet`;
    const path = join(outDir, file);
    if (!args.force && await exists(path)) {
      console.log(`SKIP   ${file}  (exists — use --force to refetch)`);
      skipped++;
      continue;
    }
    const mStart = Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1) / 1000;
    const mEnd = Date.UTC(+month.slice(0, 4), +month.slice(5, 7)) / 1000 - 1;
    const bars = await fetchMonth(mStart, mEnd);
    if (bars.length === 0) {
      console.log(`EMPTY  ${file}  (no bars from feed)`);
      empty++;
      continue;
    }
    for (const b of bars) {
      if (!Number.isInteger(b.t) || !Number.isFinite(b.o) || !Number.isFinite(b.h)
        || !Number.isFinite(b.l) || !Number.isFinite(b.c)) {
        throw new Error(`Malformed bar in ${month}: ${JSON.stringify(b)}`);
      }
    }
    const buf = candlesToParquet(bars, args.symbol, args.timeframe);
    verifyParquet(buf, args.symbol, args.timeframe, bars.length);
    await writeFile(path, new Uint8Array(buf));
    console.log(`WROTE  ${file}  ${bars.length} bars  ${iso(bars[0].t)} .. ${iso(bars.at(-1).t)}`);
    written++;
  }
  console.log(`Done: ${written} written, ${skipped} skipped, ${empty} empty`);
} catch (err) {
  fail(err.message);
}
