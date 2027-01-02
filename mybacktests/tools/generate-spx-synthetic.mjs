import { writeFileSync } from 'node:fs';

const output = new URL('../../data/spx-reference/', import.meta.url);
const header = 'timestamp,open,high,low,close,volume';
const dayMs = 86_400_000;
const months = new Map();
let session = 0;
let previousClose = 4800;

for (let time = Date.UTC(2021, 0, 1); time < Date.UTC(2026, 0, 1); time += dayMs) {
  const date = new Date(time);
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) continue;

  // A linear trend and two cycles create both prolonged and brief pullbacks.
  const jitter = (Math.imul(session, 2654435761) >>> 0) / 2 ** 32;
  const close = Number((4800 + 0.85 * session + 260 * Math.sin(session / 43)
    + 70 * Math.sin(session / 9) + 10 * jitter).toFixed(2));
  const open = previousClose;
  const wick = 4 + 8 * jitter;
  const high = Math.max(open, close) + wick;
  const low = Math.min(open, close) - wick;

  const month = date.toISOString().slice(0, 7);
  if (!months.has(month)) months.set(month, [header]);
  const prices = [open, high, low, close].map(price => price.toFixed(2));
  months.get(month).push([time / 1000, ...prices, 0].join(','));
  previousClose = close;
  session++;
}

for (const [month, rows] of months) {
  writeFileSync(new URL(`SPX_1d_${month}.csv`, output), rows.join('\n') + '\n');
}
