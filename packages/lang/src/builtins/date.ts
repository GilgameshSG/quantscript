// ── QuantScript — Date Namespace ──────────────────────────────────────────────

import { type BuiltinDef, createNativePassthrough } from './types.ts';

// ── Passthrough: 1:1 delegates to native Date.* static methods ───────────────
//
// All three ES6 Date static methods are simple 1:1 mappings:
//   Date.now()   → current timestamp in ms (number)
//   Date.parse() → parse date string → timestamp (NaN → qsNull via passthrough)
//   Date.UTC()   → UTC timestamp from components (number)

const DATE_METHODS: { name: string; params: string[] }[] = [
  { name: 'now',   params: [] },
  { name: 'parse', params: ['dateString'] },
  { name: 'UTC',   params: ['year', 'month', 'day', 'hours', 'minutes', 'seconds', 'ms'] },
];

const passthroughBuiltins = createNativePassthrough('Date', Date, DATE_METHODS);

// ── Public API ────────────────────────────────────────────────────────────────

export function getDateBuiltins(): BuiltinDef[] {
  return [...passthroughBuiltins];
}
