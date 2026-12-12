#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// qs2mjs — QuantScript .qs → .mjs translator (v2)
// ─────────────────────────────────────────────────────────────────────────────
// Converts a QuantScript .qs strategy file into a standalone .mjs backtest
// using SimBroker (the same trading facade the CLI interpreter uses).
//
// The .qs body passes through almost unchanged. Only the QS-native builtin
// declarations (mode/broker/candles/ticks) are stripped. The onCandle parameter
// may be named anything ((candle), (c), ...): the generated loop binds the bar
// to `candle` and aliases the handler's own parameter name to it per iteration.
// Everything else —
// ta.*, trade.*, strategy.* (introspection + per-bar properties), const/let,
// functions, console.log — passes through as-is.
//
// Usage: node qsto.mjs <input.qs> [--output <output.mjs>] [--runs-dir <journal-dir>]
// Journals default to a `runs/` subfolder next to the input .qs; --runs-dir overrides.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname, extname, resolve, relative } from 'path';

// ── MT5 EnSwapMode normalization ────────────────────────────────────────────────
// Numeric symbol-config values (0-6) map to the mode names SimBroker accepts.
const SWAP_MODE_NAMES = ['disabled', 'points', 'money', 'interest', 'interest', 'interest', 'interest'];
function normalizeSwapMode(v) {
  if (v == null) return null;
  if (typeof v === 'number') return SWAP_MODE_NAMES[v] ?? 'points';
  return v;
}

// ── CLI Args ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const inputPath = args.find(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'));
const outputIdx = args.indexOf('--output');
const outputPath = outputIdx >= 0 ? args[outputIdx + 1] : null;
const runsDirIdx = args.indexOf('--runs-dir');
const runsDir = runsDirIdx >= 0 ? args[runsDirIdx + 1] : null;

if (!inputPath) {
  console.error('Usage: node qsto.mjs <input.qs> [--output <output.mjs>] [--runs-dir <dir>]');
  process.exit(1);
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 1: PARSER — extract .qs structure using regex
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Strip a top-level function call (e.g. broker(...), candles(...)) from source.
 * Uses depth-aware paren matching to handle multi-line calls with nested braces.
 */
function stripTopLevelCall(source, funcName) {
  const regex = new RegExp('^' + funcName + '\\s*\\(', 'm');
  const match = regex.exec(source);
  if (!match) return source;
  const start = match.index;
  const parenStart = source.indexOf('(', start);
  let depth = 1, pos = parenStart + 1;
  while (pos < source.length && depth > 0) {
    if (source[pos] === '(') depth++;
    else if (source[pos] === ')') depth--;
    if (depth > 0) pos++;
  }
  pos++;
  while (pos < source.length && (source[pos] === ';' || source[pos] === ' ' || source[pos] === '\t')) pos++;
  if (pos < source.length && source[pos] === '\r' && source[pos + 1] === '\n') pos += 2;
  else if (pos < source.length && source[pos] === '\n') pos++;
  // Also remove a leading single-line comment on the same line
  let lineStart = start;
  while (lineStart > 0 && source[lineStart - 1] !== '\n') lineStart--;
  const prefix = source.substring(lineStart, start);
  if (/^\s*\/\//.test(prefix)) {
    return source.substring(0, lineStart) + source.substring(pos);
  }
  return source.substring(0, start) + source.substring(pos);
}

/**
 * Check for unsupported QuantScript builtins and fail loudly.
 * These features have no .mjs equivalent and require the full interpreter.
 * Returns { usesStrategy } so the generator can emit the strategy.* shim
 * only for strategies that actually use it.
 */
// strategy.* members the shim supports. Calls mirror getStrategyIntrospectionBuiltins
// (packages/lang/src/builtins/strategy.ts); properties mirror getStrategyConstants /
// syncStrategyProperties. Anything else (e.g. strategy.setStatus, live-only) is refused.
const STRATEGY_CALL_MEMBERS = new Set(['account', 'positions', 'orders', 'fills']);
const STRATEGY_PROP_MEMBERS = new Set([
  'position_size', 'position_avg_price', 'position_side',
  'equity', 'cash', 'openprofit', 'netprofit',
  'opentrades', 'closedtrades', 'wintrades', 'losstrades', 'eventrades',
  'initial_capital',
]);

// Multi-output ta.* builtins return an array of lines; single-output ones
// return a number. The interpreter supports [n] lookback on both via history
// buffers; the .mjs port has no such machinery, so lookback shapes must be
// refused loudly instead of silently emitting undefined.
const MULTI_OUTPUT_TA = new Set(['macd', 'bbands', 'kc', 'supertrend', 'adx', 'dmi']);

/** Index just past the ')' matching the '(' at openIdx (-1 if unbalanced). */
function matchingParenEnd(src, openIdx) {
  let depth = 1;
  for (let i = openIdx + 1; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}

/**
 * Find series-lookback usage: [n] on a number-valued base (candle columns,
 * single-output ta results, saved aliases, multi-output elements). Plain
 * array element selection (mc[1] on a multi-output result, positions[0]) is
 * NOT lookback and must keep converting. Returns example snippets.
 */
function findLookbackUsage(src) {
  const examples = new Set();
  const numVars = new Set();
  const arrayVars = new Set();
  const snippet = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 60);

  for (const m of src.matchAll(/\bta\.(\w+)\s*\(/g)) {
    const multi = MULTI_OUTPUT_TA.has(m[1]);
    const open = m.index + m[0].length - 1;
    const end = matchingParenEnd(src, open);
    if (end < 0) continue;
    let after = end;
    while (after < src.length && /\s/.test(src[after])) after++;
    if (src[after] === '[') {
      if (!multi) {
        examples.add(snippet(src.slice(m.index, after + 1)) + '…]');
      } else {
        // [k] selects an output line; a second [n] is lookback on that number.
        const closeBracket = src.indexOf(']', after);
        let after2 = closeBracket + 1;
        while (after2 < src.length && /\s/.test(src[after2])) after2++;
        if (closeBracket >= 0 && src[after2] === '[') {
          examples.add(snippet(src.slice(m.index, after2 + 1)) + '…]');
        }
      }
    }
    // Assignment whose RHS is exactly this call: taint the target variable.
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const assign = src.slice(lineStart, m.index).match(/^\s*(?:let\s+|const\s+|var\s+)?(\w+)\s*=\s*$/);
    if (assign) (multi ? arrayVars : numVars).add(assign[1]);
  }

  // Candle/frame columns are numbers; direct lookback or saved aliases count.
  // The onCandle parameter is a candle whatever it is named, so (c) => joins
  // candle as a base too — c.close[1] is the same unsupported lookback.
  const candleParam = src.match(/\bevent\.onCandle\s*\(\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/)?.[1];
  const colBase = '(?:candle|frame' + (candleParam && candleParam !== 'candle' ? '|' + candleParam : '') + ')';
  for (const m of src.matchAll(new RegExp('\\b' + colBase + '\\.\\w+\\s*\\[', 'g'))) {
    examples.add(snippet(m[0]) + '…]');
  }
  for (const m of src.matchAll(new RegExp('(?:^|[;\\n{}])\\s*(?:let\\s+|const\\s+|var\\s+)?(\\w+)\\s*=\\s*' + colBase + '\\.\\w+\\s*(?=[;\\n,}])', 'g'))) {
    numVars.add(m[1]);
  }

  // Propagate taint through simple aliases and multi-output element saves.
  const assignRe = /(?:^|[;\n{}])\s*(?:let\s+|const\s+|var\s+)?(\w+)\s*=(?!=)\s*([^;\n]+)/g;
  for (let pass = 0; pass < 10; pass++) {
    let changed = false;
    for (const m of src.matchAll(assignRe)) {
      const lhs = m[1], rhs = m[2].trim();
      let target = null;
      if (numVars.has(rhs)) target = numVars;
      else if (arrayVars.has(rhs)) target = arrayVars;
      else {
        const el = rhs.match(/^(\w+)\s*\[[^\[\]]*\]$/);
        if (el && arrayVars.has(el[1])) target = numVars;
      }
      if (target && !target.has(lhs)) { target.add(lhs); changed = true; }
    }
    if (!changed) break;
  }

  for (const name of numVars) {
    if (new RegExp('\\b' + name + '\\s*\\[').test(src)) examples.add(`${name}[…]`);
  }
  for (const name of arrayVars) {
    if (new RegExp('\\b' + name + '\\s*\\[[^\\[\\]]*\\]\\s*\\[').test(src)) examples.add(`${name}[k][…]`);
  }
  return [...examples];
}

/** Skip a quoted literal; `start` is the opening quote. Returns the closing quote index. */
function skipQuoted(text, start) {
  const quote = text[start];
  let pos = start + 1;
  while (pos < text.length) {
    if (text[pos] === '\\') { pos += 2; continue; }
    if (text[pos] === quote) return pos;
    pos++;
  }
  return text.length;
}

/**
 * Same-length copy of `src` where comments and string/template literal contents
 * are blanked to spaces (newlines preserved, indices map 1:1 to the original).
 * Detection logic runs on the mask so code mentioned inside a comment or string
 * can never trigger a refusal.
 *
 * Limitations by design: regex literals are not recognised, and template
 * `${...}` contents are blanked along with the template.
 */
function maskNonCode(src) {
  const out = src.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      let nl = src.indexOf('\n', i); if (nl < 0) nl = src.length;
      blank(i, nl); i = nl; continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      let end = src.indexOf('*/', i + 2); end = end < 0 ? src.length : end + 2;
      blank(i, end); i = end; continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipQuoted(src, i);
      blank(i, Math.min(end + 1, src.length)); i = end + 1; continue;
    }
    if (ch === '`') {
      let pos = i + 1;
      while (pos < src.length) {
        if (src[pos] === '\\') { pos += 2; continue; }
        if (src[pos] === '`') break;
        pos++;
      }
      blank(i, Math.min(pos + 1, src.length)); i = pos + 1; continue;
    }
    i++;
  }
  return out.join('');
}

function checkUnsupportedBuiltins(source) {
  const unsupported = [];

  // risk() top-level declaration
  if (/^risk\s*\(/m.test(source)) {
    unsupported.push('risk() declaration');
  }

  // risk.* namespace calls
  if (/\brisk\.\w+\s*\(/.test(source)) {
    unsupported.push('risk.* calls');
  }

  // strategy.* namespace — member-level allowlist (shim covers introspection
  // calls and per-bar properties; unknown members fail loudly). Scanned on the
  // comment/string-masked copy so prose can never trigger the check.
  const code = maskNonCode(source);
  let usesStrategy = false;
  const unknownMembers = new Set();
  for (const m of code.matchAll(/\bstrategy\.(\w+)/g)) {
    const name = m[1];
    if (STRATEGY_CALL_MEMBERS.has(name) || STRATEGY_PROP_MEMBERS.has(name)) {
      usesStrategy = true;
    } else {
      unknownMembers.add(name);
    }
  }
  for (const name of unknownMembers) {
    unsupported.push(`strategy.${name} (no .mjs shim for this member)`);
  }

  // data.* namespace (cross-timeframe data loading)
  if (/\bdata\.\w+\s*\(/.test(source)) {
    unsupported.push('data.* calls');
  }

  // Series lookback — the port has no history buffers for [n] on numbers.
  const lookbacks = findLookbackUsage(code);
  if (lookbacks.length > 0) {
    unsupported.push(`series lookback (${lookbacks.slice(0, 3).join(', ')}) — .mjs ports have no history buffers`);
  }

  // event.* handlers (except event.onCandle)
  const unsupportedEvents = [
    'event.onTick', 'event.onNewCandle', 'event.onTimer',
    'event.onFill', 'event.onReject', 'event.onCancel',
    'event.onPositionOpened', 'event.onPositionChanged', 'event.onPositionClosed'
  ];
  for (const evt of unsupportedEvents) {
    if (source.includes(evt)) {
      unsupported.push(`${evt}() handler`);
    }
  }

  if (unsupported.length > 0) {
    console.error('ERROR: Strategy uses unsupported QuantScript builtins:');
    for (const feature of unsupported) {
      console.error(`  - ${feature}`);
    }
    console.error('\nThese features require the full QuantScript interpreter and cannot be converted to standalone .mjs.');
    process.exit(1);
  }

  return { usesStrategy };
}

function parseQs(source) {
  // Check for unsupported builtins first (fail loudly)
  const { usesStrategy } = checkUnsupportedBuiltins(source);

  const result = {
    scriptName: 'Strategy',
    broker: {},
    candles: {},
    topLevel: '',     // pass-through top-level statements (after stripping QS builtins)
    loopBody: '',     // event.onCandle body
    headerComment: '',
    usesStrategy,     // emit the strategy.* shim only when the strategy uses it
  };

  // ── Header comment ─────────────────────────────────────────────────────
  const headerMatch = source.match(/^(\/\/[^\n]*\n)+/);
  if (headerMatch) result.headerComment = headerMatch[0].trimEnd();

  // ── mode() declaration ─────────────────────────────────────────────────
  const modeMatch = source.match(/mode\s*\([^)]*(?:script_name|name):\s*"([^"]+)"/);
  if (modeMatch) result.scriptName = modeMatch[1];

  // ── broker() declaration ───────────────────────────────────────────────
  // Accepts both syntaxes: broker(adapter: "sim", config: {...}) and
  // broker({ adapter: "sim", config: {...} }).
  const brokerMatch = source.match(/broker\s*\(\s*\{?\s*adapter:\s*"sim"\s*,\s*config:\s*\{([^}]+)\}/);
  if (!brokerMatch && /\bbroker\s*\(/.test(source.replace(/^\/\/.*$/gm, ''))) {
    console.error('ERROR: broker() declaration found but could not be parsed (expected adapter: "sim" with a config object).');
    console.error('Refusing to fall back to default broker settings — capital/spread/fees would silently differ from the .qs run.');
    process.exit(1);
  }
  if (brokerMatch) {
    const config = brokerMatch[1];
    const extract = (key) => {
      const m = config.match(new RegExp(`${key}:\\s*(-?[\\d.]+|"[^"]+")`));
      if (!m) return undefined;
      const v = m[1];
      return v.startsWith('"') ? v.slice(1, -1) : parseFloat(v);
    };
    // swap_rates: [1,1,1,3,1,1,1] (Sun..Sat) — MT5 SwapRate{Sunday..Saturday}.
    const extractArray = (key) => {
      const m = config.match(new RegExp(key + '\\s*:\\s*\\[([^\\]]*)\\]'));
      if (!m) return undefined;
      const nums = m[1].split(',').map(x => parseFloat(x.trim())).filter(n => !Number.isNaN(n));
      return nums.length === 7 ? nums : undefined;
    };
    result.broker = {
      initial_capital: extract('initial_capital') ?? 100000,
      spread: extract('spread') ?? 0,
      per_lot_fee: extract('per_lot_fee') ?? 0,
      swap_long: extract('swap_long') ?? 0,
      swap_short: extract('swap_short') ?? 0,
      swap_mode: normalizeSwapMode(extract('swap_mode')),
      swap_year_days: extract('swap_year_days') ?? null,
      swap_rates: extractArray('swap_rates'),
      execution_strategy: extract('execution_strategy') ?? 'bar-match-hedging',
      candle_price: extract('candle_price') ?? 'mid',
      fee_model: extract('fee_model') ?? null,
      fill_timeframe: extract('fill_timeframe') ?? null,
    };
  }

  // ── candles() declaration (skip commented-out lines) ───────────────────
  const sourceNoComments = source.replace(/^\/\/.*$/gm, '');
  const candlesMatch = sourceNoComments.match(/candles\s*\(([^)]+)\)/);
  if (candlesMatch) {
    const decl = candlesMatch[1];
    const extract = (key) => {
      const m = decl.match(new RegExp(`${key}:\\s*"([^"]+)"`));
      return m ? m[1] : undefined;
    };
    result.candles = {
      adapter: extract('adapter') ?? 'parquet',
      symbol: extract('symbol') ?? 'XAUUSD',
      resolution_type: extract('resolution_type') ?? extract('resolution') ?? '15m',
    };
  }

  // ── Split source at event.onCandle ─────────────────────────────────────
  const onCandleIdx = source.indexOf('event.onCandle');
  if (onCandleIdx < 0) {
    console.error('ERROR: No event.onCandle found in .qs source');
    process.exit(1);
  }

  const preLoop = source.substring(0, onCandleIdx);
  const loopAndBeyond = source.substring(onCandleIdx);

  // ── Top-level pass-through ────────────────────────────────────────────
  // Strip QuantScript-native builtin declarations (mode/broker/candles/ticks)
  // and pass everything else through unchanged. This handles ALL valid JS:
  // const/let/var, destructuring, functions, console.log, etc.
  let topLevel = preLoop;
  // Remove QS builtin declarations using depth-aware paren matching
  for (const builtin of ['mode', 'broker', 'candles', 'ticks']) {
    topLevel = stripTopLevelCall(topLevel, builtin);
  }
  // Convert input.* declarations to CLI-overridable vars — inputs are tunable
  // by design, so the port keeps that via --<name>:
  //   `const x = input.int(50, "Label", ...)`     → `var x = parseInt(getArg('x', '50'), 10);`
  //   `const y = input.float(2.0, "Label", ...)`  → `var y = parseFloat(getArg('y', '2.0'));`
  //   `const b = input.bool(true, "Label")`       → `var b = String(getArg('b', true)).toLowerCase() === 'true';`
  //   `const s = input.string("AUTO", ...)`       → `var s = getArg('s', "AUTO");`
  // Non-literal defaults (expressions) fall back to a plain var assignment.
  // Also collects input metadata for the run manifest and report inputs section.
  const inputs = [];
  topLevel = topLevel.replace(
    /^(\s*)(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*input\.(int|float|bool|string)\(\s*((?:"[^"]*"|'[^']*'|[^,)]+))(?:\s*,\s*("[^"]*"|'[^']*'))?.*$/gm,
    (_m, indent, name, type, defval, labelRaw) => {
      const label = labelRaw ? labelRaw.replace(/^["']|["']$/g, '') : name;
      const literal = /^-?\d*\.?\d+$/.test(defval) || /^["']/.test(defval) || /^(true|false)$/i.test(defval);
      inputs.push({ name, defval, label, type });
      if (!literal) return `${indent}var ${name} = ${defval};`;
      const arg = `getArg('${name.toLowerCase()}', ${defval})`;
      switch (type) {
        case 'int':   return `${indent}var ${name} = parseInt(${arg}, 10);`;
        case 'float': return `${indent}var ${name} = parseFloat(${arg});`;
        case 'bool':  return `${indent}var ${name} = String(${arg}).toLowerCase() === 'true';`;
        default:      return `${indent}var ${name} = ${arg};`;
      }
    }
  );
  result.inputs = inputs;
  // Drop chart.* calls silently (no chart in standalone)
  topLevel = topLevel.replace(/^\s*chart\.\w+\(.+\)\s*;\s*$/gm, '');
  // Clean up excessive blank lines left by stripping
  topLevel = topLevel.replace(/\n{3,}/g, '\n\n').trim();
  result.topLevel = topLevel;

  // ── Main loop body ─────────────────────────────────────────────────────
  // The handler must take a single named parameter; any valid identifier is
  // accepted and aliased to the loop's `candle` binding per iteration.
  const loopBodyMatch = loopAndBeyond.match(/event\.onCandle\s*\(\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*\{([\s\S]*)\}\s*\)\s*;?\s*$/);
  if (!loopBodyMatch) {
    console.error('ERROR: Could not extract event.onCandle body');
    console.error('The handler must take a single named parameter, e.g. event.onCandle((candle) => { ... }) or event.onCandle((c) => { ... }).');
    process.exit(1);
  }
  const paramName = loopBodyMatch[1];
  // The generated per-bar statements (setBarTime / beginBar / syncStrategyProps)
  // and the loop header read these names in the same block, so a parameter
  // alias with one of these names would TDZ-break or shadow the loop itself.
  const PORT_LOOP_NAMES = new Set(['candles', 'i', 'logger', 'simBroker', 'getIntrabars', 'syncStrategyProps']);
  if (PORT_LOOP_NAMES.has(paramName)) {
    console.error(`ERROR: the onCandle parameter is named \`${paramName}\`, which the generated bar loop owns`);
    console.error('Rename the parameter (e.g. "c" or "candle") in the .qs and re-convert.');
    process.exit(1);
  }
  result.candleParam = paramName;
  result.loopBody = loopBodyMatch[2];

  return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 2: TRANSFORM — minimal mechanical transforms on loop body
// ═════════════════════════════════════════════════════════════════════════════

// Mark positions that are executable code (not string/comment/template text).
// Template-literal `${...}` expressions are scanned as code, so ta.* calls inside
// them (rare) still get slots.
function markCode(src) {
  const mask = new Uint8Array(src.length);
  function scan(pos, inTemplateExpr) {
    let braceDepth = 0;
    while (pos < src.length) {
      const ch = src[pos];
      const two = src.slice(pos, pos + 2);
      if (two === '//') {
        pos += 2;
        while (pos < src.length && src[pos] !== '\n') pos++;
        continue;
      }
      if (two === '/*') {
        pos += 2;
        while (pos < src.length && src.slice(pos, pos + 2) !== '*/') pos++;
        if (pos < src.length) pos += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        pos++;
        while (pos < src.length && src[pos] !== ch) {
          if (src[pos] === '\\') pos++;
          pos++;
        }
        if (pos < src.length) pos++;
        continue;
      }
      if (ch === '`') {
        pos++;
        while (pos < src.length) {
          if (src[pos] === '\\') { pos += 2; continue; }
          if (src[pos] === '`') { pos++; break; }
          if (src[pos] === '$' && src[pos + 1] === '{') {
            pos = scan(pos + 2, true);
            continue;
          }
          pos++;
        }
        continue;
      }
      if (inTemplateExpr) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          if (braceDepth === 0) return pos + 1;
          braceDepth--;
        }
      }
      mask[pos] = 1;
      pos++;
    }
    return pos;
  }
  scan(0, false);
  return mask;
}

// Append a unique slot string to every ta.* call in the loop body, e.g.
//   ta.sma(close, 14)  →  ta.sma(close, 14, "__qs0")
// createStreamingTA keys indicator state per call site; the explicit slot keeps
// two same-parameter calls independent without paying caller-stack inspection.
function injectTaSlots(code) {
  const mask = markCode(code);
  const insertions = [];
  let n = 0;
  for (let i = 0; i < code.length; i++) {
    if (!mask[i] || code[i] !== 't') continue;
    if (i > 0 && /[\w$.]/.test(code[i - 1])) continue;
    const m = /^ta\.[A-Za-z_$][\w$]*\s*\(/.exec(code.slice(i, i + 200));
    if (!m) continue;
    let pos = i + m[0].length;
    let depth = 1;
    while (pos < code.length && depth > 0) {
      if (mask[pos]) {
        if (code[pos] === '(') depth++;
        else if (code[pos] === ')') depth--;
      }
      if (depth > 0) pos++;
    }
    if (depth !== 0) break; // unbalanced parens — leave the remainder untouched
    insertions.push({ at: pos, text: `, "__qs${n++}"` });
    // Keep scanning so ta.* calls nested in arguments also get a slot.
  }
  insertions.sort((a, b) => a.at - b.at);
  let out = '';
  let last = 0;
  for (const ins of insertions) {
    out += code.slice(last, ins.at) + ins.text;
    last = ins.at;
  }
  return out + code.slice(last);
}

function transformLoopBody(body) {
  let out = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // ── Structural renames ─────────────────────────────────────────────────
  out = out.replace(/\bcandleIndex\b/g, 'i');           // loop variable
  out = out.replace(/\breturn\s*;/g, 'continue;');       // for-loop semantics

  // ── ta.* calls: keep signatures, add per-call-site slot ────────────────
  // The streaming TA wrapper (createStreamingTA) mirrors the QuantScript
  // interpreter's ta.* API. An explicit trailing slot string keys each call
  // site's indicator state, matching the interpreter's per-series state.
  out = injectTaSlots(out);

  // ── chart.* → drop silently (no chart in standalone) ────────────────────
  out = out.replace(/^\s*chart\.\w+\(.+\)\s*;\s*$/gm, '');

  // ── console.journal → emitJournal (QS builtin → standalone helper) ─────
  out = out.replace(/\bconsole\.journal\(/g, 'emitJournal(');

  // ── Clean up blank lines left by chart.* deletions ────────────────────
  out = out.replace(/\n{3,}/g, '\n\n');

  // Everything else passes through UNCHANGED:
  // - trade.* stays as-is (SimBroker provides the same API)
  // - Parameter names stay camelCase (no UPPER_CASE conversion)
  // - let close = candle.close stays (harmless)
  // - trade.symbolInfo() stays (SimBroker returns proper QS shapes)
  // - Warmup guards stay (converted from return to continue above)

  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 3: GENERATOR — assemble .mjs using SimBroker
// ═════════════════════════════════════════════════════════════════════════════

// ── strategy.* shim ───────────────────────────────────────────────────────────
// Emitted only when the source strategy uses strategy.*. Mirrors the
// interpreter's strategy namespace (packages/lang/src/builtins/strategy.ts):
// - Introspection calls delegate to SimBroker's trade namespace. SimBroker is
//   single-strategy in backtest, so broker entities ARE the strategy's own
//   entities, and its native filter (tag comment-prefix, symbol, side, type,
//   terminal-order exclusion) matches the interpreter's filterPositions /
//   filterOrders semantics.
// - parseStrategyFilter mirrors parseEntityFilter (builtins/trade.ts) for
//   plain JS values: null/undefined → no filter; non-object → throw; null
//   fields skipped; only string tag/symbol/side/type and boolean
//   includeTerminal are honored.
// - Per-bar properties start at the getStrategyConstants() defaults and are
//   overwritten every bar by syncStrategyProps(), called right after
//   beginBar — the same order the interpreter uses (beginBar → sync → body).
const STRATEGY_SHIM_TEMPLATE = `  // ── strategy.* shim (mirrors interpreter builtins/strategy.ts) ──────────
  function parseStrategyFilter(v, op) {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) {
      throw new Error(\`strategy.\${op}() filter must be an object, e.g. strategy.\${op}({ tag: "MyStrat|" })\`);
    }
    const f = {};
    for (const [k, fv] of Object.entries(v)) {
      if (fv === null || fv === undefined) continue;
      if (k === 'includeTerminal') { f.includeTerminal = Boolean(fv); continue; }
      if (typeof fv !== 'string') continue;
      if (k === 'tag' || k === 'symbol' || k === 'side' || k === 'type') f[k] = fv;
    }
    return f;
  }
  const strategy = {
    account: () => trade.account(),
    positions: (filter) => trade.positions(parseStrategyFilter(filter, 'positions')),
    orders: (filter) => trade.orders(parseStrategyFilter(filter, 'orders')),
    fills: () => trade.fills(),
    // Per-bar property defaults (getStrategyConstants)
    position_size: 0,
    position_avg_price: 0,
    position_side: 'flat',
    equity: 100000,
    cash: 0,
    openprofit: 0,
    netprofit: 0,
    opentrades: 0,
    closedtrades: 0,
    wintrades: 0,
    losstrades: 0,
    eventrades: 0,
    initial_capital: 100000,
  };
  const strategyEngine = simBroker.engine_;
  function syncStrategyProps(bar) {
    strategy.position_size = strategyEngine.getPositionSize();
    strategy.position_avg_price = strategyEngine.getPositionAvgPrice();
    strategy.equity = strategyEngine.getEquity(bar);
    strategy.cash = strategyEngine.getCash();
    strategy.openprofit = strategyEngine.getOpenProfit(bar);
    strategy.netprofit = strategyEngine.getNetProfit();
    strategy.opentrades = strategyEngine.getOpenTradeCount();
    strategy.closedtrades = strategyEngine.getClosedTradeCount();
    strategy.wintrades = strategyEngine.getWinTradeCount();
    strategy.losstrades = strategyEngine.getLossTradeCount();
    strategy.initial_capital = strategyEngine.getInitialCapital();
    strategy.position_side = strategyEngine.getPositionSide();
    strategy.eventrades = strategyEngine.getEvenTradeCount();
  }
`;

function generateMjs(parsed, runsDir) {
  const { scriptName, broker, candles, topLevel, loopBody, inputs } = parsed;
  const isParquet = candles.adapter === 'parquet';
  const symbol = candles.symbol;
  const timeframe = candles.resolution_type;

  // Transform the loop body (minimal transforms only)
  const transformedBody = transformLoopBody(loopBody);

  // ── Build ta.* import ──────────────────────────────────────────────────
  // Use the streaming TA wrapper that mirrors the QuantScript interpreter's API
  const taImport = `import { createStreamingTA } from '@quantscript/ta';`;

  // ── Streaming TA instance ─────────────────────────────────────────────
  // The ta.* wrapper mirrors the QuantScript interpreter's API
  const taInstance = `const ta = createStreamingTA();`;

  // ── Build SimBroker fee config ─────────────────────────────────────────
  let feeConfig = '';
  if (broker.fee_model === 'per-lot' || broker.per_lot_fee > 0) {
    feeConfig = `new PerLotFee({ perLot: ${broker.per_lot_fee} })`;
  } else {
    feeConfig = 'new NoFee()';
  }

  // ── Source strategy identity (embedded in the run.manifest journal event) ──
  const sourcePath = inputPath.replace(/\\/g, '/');
  const portPath = (outputPath || inputPath.replace(extname(inputPath), '.mjs')).replace(/\\/g, '/');
  // Default journal dir: a `runs/` subfolder next to the input .qs (overridable via --runs-dir)
  const defaultRunsDir = join(dirname(inputPath), 'runs').replace(/\\/g, '/');
  const brokerManifest = {
    spread: broker.spread,
    perLotFee: broker.per_lot_fee,
    capital: broker.initial_capital,
    fillTimeframe: broker.fill_timeframe || null,
    candlePrice: broker.candle_price,
    swapLong: broker.swap_long,
    swapShort: broker.swap_short,
    swapMode: broker.swap_mode ?? undefined,
    swapYearDays: broker.swap_year_days ?? undefined,
    swapWeekdayMultipliers: broker.swap_rates ?? undefined,
  };
  const brokerManifestJson = JSON.stringify(brokerManifest);

  // ── Assemble the .mjs ─────────────────────────────────────────────────
  const parts = [];

  // 1. Header
  parts.push(`// ─────────────────────────────────────────────────────────────────────────────`);
  parts.push(`// ${scriptName} — .mjs port (auto-generated by qs2mjs)`);
  parts.push(`// ─────────────────────────────────────────────────────────────────────────────`);
  parts.push(``);

  // 2. Imports
  parts.push(`import { join, dirname, isAbsolute } from 'path';`);
  parts.push(`import { fileURLToPath } from 'url';`);
  parts.push(`import { existsSync } from 'fs';`);
  if (isParquet) {
    parts.push(`import { fetchCandlesFromParquet, getSymbolDefaults } from '@quantscript/data';`);
  } else {
    parts.push(`import { fetchCandlesFromCsv, getSymbolDefaults } from '@quantscript/data';`);
  }
  parts.push(taImport);
  parts.push(`import { SimBroker, BarMatchHedging, PerLotFee, NoFee, buildReport } from '@quantscript/sim-broker';`);
  parts.push(`import { RunLogger, JsonlSink } from '@quantscript/journal';`);
  parts.push(``);
  // Project root: nearest ancestor of this script containing package.json —
  // resolves to the project root (nearest ancestor with a package.json) regardless of the CWD at run time,
  // so relative --runs-dir/--data-dir paths always land inside the project.
  parts.push(`const __scriptDir = dirname(fileURLToPath(import.meta.url));`);
  parts.push(`const ROOT = (() => {`);
  parts.push(`  let d = __scriptDir;`);
  parts.push(`  while (d !== dirname(d)) {`);
  parts.push(`    if (existsSync(join(d, 'package.json'))) return d;`);
  parts.push(`    d = dirname(d);`);
  parts.push(`  }`);
  parts.push(`  return __scriptDir;`);
  parts.push(`})();`);
  parts.push(``);

  // 3. CLI Args
  parts.push(CLI_ARGS_TEMPLATE
    .replace(/__SYMBOL__/g, symbol)
    .replace(/__TF__/g, timeframe)
    .replace(/__RUNS_DIR__/g, () => runsDir || defaultRunsDir));
  parts.push(``);

  // 4. Helpers
  parts.push(HELPERS_TEMPLATE);
  parts.push(``);

  // 5. Top-level statements (pass-through from .qs, QS builtins stripped)
  parts.push(`// ── Top-level statements (from .qs) ─────────────────────────────────────────────`);
  parts.push(`const STRATEGY_NAME = '${scriptName}';`);
  parts.push(`const SOURCE_STRATEGY = '${sourcePath}';`);
  parts.push(`const PORT_FILE = '${portPath}';`);
  const sanitizedName = scriptName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const hash = Math.random().toString(16).slice(2, 8).padStart(6, '0');
  parts.push(`const JOURNAL_NAME = getArg('journal-name', '${sanitizedName}_${hash}.jsonl');`);
  if (topLevel.trim()) {
    parts.push(topLevel);
  }
  parts.push(``);

  // 6. Journal setup
  parts.push(JOURNAL_TEMPLATE.replace(/__TF__/g, timeframe));
  parts.push(``);

  // 7. Streaming TA instance
  parts.push(`// ── Streaming TA (mirrors QuantScript interpreter's ta.* API) ─────────────────`);
  parts.push(taInstance);
  parts.push(`const chart = { plot() {} };  // no-op chart stub for .mjs port`);
  parts.push(``);

  // 8. Main function
  parts.push(`// ── Main ────────────────────────────────────────────────────────────────────`);
  parts.push(`async function main() {`);
  parts.push(`  const startTime = performance.now();`);
  parts.push(``);

  // 9. Data loading
  const fillTf = broker.fill_timeframe;
  const hasIntrabar = fillTf && fillTf !== timeframe;
  if (hasIntrabar) {
    parts.push(DATA_LOAD_INTRABAR_TEMPLATE
      .replace(/__SYMBOL__/g, symbol)
      .replace(/__TF__/g, timeframe)
      .replace(/__FILL_TF__/g, fillTf)
      .replace(/__LOADER__/g, isParquet ? 'fetchCandlesFromParquet' : 'fetchCandlesFromCsv'));
  } else if (isParquet) {
    parts.push(DATA_LOAD_TEMPLATE.replace(/__SYMBOL__/g, symbol).replace(/__TF__/g, timeframe).replace(/__LOADER__/g, 'fetchCandlesFromParquet'));
  } else {
    parts.push(DATA_LOAD_TEMPLATE.replace(/__SYMBOL__/g, symbol).replace(/__TF__/g, timeframe).replace(/__LOADER__/g, 'fetchCandlesFromCsv'));
  }
  parts.push(``);

  // 11. SimBroker setup (replaces BrokerView + SimEngine + spread model)
  parts.push(`  // ── SimBroker Setup ─────────────────────────────────────────────────────`);
  parts.push(`  const simBroker = new SimBroker({`);
  parts.push(`    symbol: SYMBOL,`);
  parts.push(`    initialCapital: ${broker.initial_capital},`);
  parts.push(`    spread: ${broker.spread},`);
  parts.push(`    candlePrice: '${broker.candle_price}',`);
  parts.push(`    swapLong: ${broker.swap_long},`);
  parts.push(`    swapShort: ${broker.swap_short},`);
  if (broker.swap_mode) parts.push(`    swapMode: '${broker.swap_mode}',`);
  if (broker.swap_year_days != null) parts.push(`    swapYearDays: ${broker.swap_year_days},`);
  if (broker.swap_rates) parts.push(`    swapWeekdayMultipliers: ${JSON.stringify(broker.swap_rates)},`);
  if (broker.fill_timeframe && broker.fill_timeframe !== timeframe) {
    parts.push(`    fillTimeframe: '${broker.fill_timeframe}',`);
  }
  parts.push(`    strategy: {`);
  parts.push(`      ...BarMatchHedging,`);
  parts.push(`      fee: ${feeConfig},`);
  parts.push(`    },`);
  parts.push(`  });`);
  parts.push(`  simBroker.setRunLogger(logger);`);
  parts.push(`  const trade = simBroker.trade;`);
  if (parsed.usesStrategy) {
    parts.push(STRATEGY_SHIM_TEMPLATE);
  }
  parts.push(``);

  // 12. Main loop
  parts.push(`  // ── Main Loop ───────────────────────────────────────────────────────────`);
  parts.push(`  let realizedPnl = 0;`);
  parts.push(``);
  parts.push(`  for (let i = 0; i < candles.length; i++) {`);
  parts.push(`    const candle = candles[i];`);
  parts.push(`    logger.setBarTime(candle.time);`);
  if (hasIntrabar) {
    parts.push(`    simBroker.beginBar(candle, i, getIntrabars(candle));`);
  } else {
    parts.push(`    simBroker.beginBar(candle, i);`);
  }
  if (parsed.usesStrategy) {
    parts.push(`    syncStrategyProps(candle);`);
  }
  // The interpreter binds the bar to the handler's parameter name only. `let`
  // (not const/var): reassignable like a param, and fresh per iteration so a
  // closure created in the body captures this bar, not the last one.
  if (parsed.candleParam && parsed.candleParam !== 'candle') {
    parts.push(`    let ${parsed.candleParam} = candle;`);
  }
  parts.push(``);

  // Indent the transformed body
  const indentedBody = transformedBody
    .split('\n')
    .map(line => line.trim() ? `    ${line}` : '')
    .join('\n');
  parts.push(indentedBody);
  parts.push(`  }`);
  parts.push(``);

  // 13. Output section
  const inputsMetaJson = JSON.stringify(inputs || []);
  parts.push(OUTPUT_TEMPLATE.replace(/__SYMBOL__/g, symbol).replace(/__TF__/g, timeframe).replace(/__INPUTS_META__/g, inputsMetaJson));
  parts.push(``);

  // 14. JSONL output
  parts.push(JSONL_TEMPLATE
    .replace(/__TF__/g, timeframe)
    .replace(/__BROKER_MANIFEST__/g, () => brokerManifestJson)
    .replace(/__INPUTS_META__/g, inputsMetaJson));

  parts.push(`}`);
  parts.push(``);
  parts.push(`main().catch(err => {`);
  parts.push(`  console.error('Fatal error:', err);`);
  parts.push(`  process.exit(1);`);
  parts.push(`});`);
  parts.push(``);

  return parts.join('\n');
}

// TEMPLATES
// ═════════════════════════════════════════════════════════════════════════════

const CLI_ARGS_TEMPLATE = `// ── CLI Args ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function getArg(name, defaultVal) {
  const idx = args.indexOf(\`--\${name}\`);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : defaultVal;
}
const hasFlag = (name) => args.includes(\`--\${name}\`);
const SYMBOL     = getArg('symbol', '__SYMBOL__');
const TIMEFRAME  = getArg('timeframe', '__TF__');
const FROM_MONTH = getArg('from', null);
const TO_MONTH   = getArg('to', null);
const DATA_DIR   = getArg('data-dir', join(ROOT, 'mybacktests/ohlc'));
// Journal runs dir — relative paths resolve against ROOT, absolute paths are used as-is.
const RUNS_DIR_RAW = getArg('runs-dir', '__RUNS_DIR__');
const RUNS_DIR = isAbsolute(RUNS_DIR_RAW) ? RUNS_DIR_RAW : join(ROOT, RUNS_DIR_RAW);
const QUIET      = hasFlag('quiet');
const WRITE_JSONL = hasFlag('jsonl');
const JSONL_LEVEL = getArg('jsonl-level', hasFlag('jsonl-full') ? 'full' : hasFlag('jsonl-trades') ? 'trades' : 'summary');
const SNAPSHOT_FREQ = getArg('snapshot-freq', 'monthly');  // 'daily' or 'month'`;

const HELPERS_TEMPLATE = `// ── Helpers ─────────────────────────────────────────────────────────────────
function monthToUnix(ym) {
  const [y, m] = ym.split('-');
  return Math.floor(new Date(\`\${y}-\${m}-01T00:00:00Z\`).getTime() / 1000);
}`;

const JOURNAL_TEMPLATE = `// ── Journal ─────────────────────────────────────────────────────────────────
const logger = new RunLogger({ level: 'INFO', snapshotFrequency: SNAPSHOT_FREQ }, 'backtest', SYMBOL, TIMEFRAME);
if (WRITE_JSONL) {
  logger.addSink(new JsonlSink({
    mode: 'file',
    runDir: RUNS_DIR,
    filename: JOURNAL_NAME,
    symbol: SYMBOL,
    timeframe: TIMEFRAME,
  }));
}
// Override console.log: journal only at 'full' level, conditionally print to stdout.
const _origLog = console.log;
console.log = (...args) => {
  if (!QUIET) _origLog.apply(console, args);
  if (JSONL_LEVEL === 'full') logger.emit('console.journal', 'INFO', 'strategy', { message: args.join(' ') });
};
function emitJournal(msg, data) {
  logger.emit('console.journal', 'INFO', 'strategy', { message: String(msg), ...(data || {}) });
}`;

const DATA_LOAD_TEMPLATE = `  // ── Data Loading ──────────────────────────────────────────────────────
  const fromTime = FROM_MONTH ? monthToUnix(FROM_MONTH) : 0;
  const toTime = TO_MONTH ? monthToUnix(TO_MONTH) : Math.floor(Date.now() / 1000);

  const series = await __LOADER__({
    filePath: DATA_DIR, symbol: SYMBOL, timeframe: TIMEFRAME, from: fromTime, to: toTime,
  });
  const candles = series.candles;

  if (candles.length === 0) {
    console.error('No candles loaded');
    process.exit(1);
  }`;

const DATA_LOAD_INTRABAR_TEMPLATE = `  // ── Data Loading (dual-timeframe: __TF__ main + __FILL_TF__ fills) ────
  const fromTime = FROM_MONTH ? monthToUnix(FROM_MONTH) : 0;
  const toTime = TO_MONTH ? monthToUnix(TO_MONTH) : Math.floor(Date.now() / 1000);

  // Load fill-timeframe candles (used for both aggregation and intrabar fills)
  const fillSeries = await __LOADER__({
    filePath: DATA_DIR, symbol: SYMBOL, timeframe: '__FILL_TF__', from: fromTime, to: toTime,
  });
  const fillCandles = fillSeries.candles;

  if (fillCandles.length === 0) {
    console.error('No candles loaded');
    process.exit(1);
  }

  // Aggregate fill bars into main-timeframe bars
  const TF_SECONDS = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400 };
  const MAIN_BAR_SECONDS = TF_SECONDS[TIMEFRAME] || 300;
  const FILL_BAR_SECONDS = TF_SECONDS['__FILL_TF__'] || 60;
  const candles = [];
  let aggBar = null;
  for (const bar of fillCandles) {
    const barStart = Math.floor(bar.time / MAIN_BAR_SECONDS) * MAIN_BAR_SECONDS;
    if (!aggBar || aggBar.time !== barStart) {
      if (aggBar) candles.push(aggBar);
      aggBar = { time: barStart, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };
    } else {
      aggBar.high = Math.max(aggBar.high, bar.high);
      aggBar.low = Math.min(aggBar.low, bar.low);
      aggBar.close = bar.close;
      aggBar.volume += bar.volume;
    }
  }
  if (aggBar) candles.push(aggBar);

  // Intrabar mapping: for each main bar, find the fill bars within its time range
  let fillPtr = 0;
  function getIntrabars(mainBar) {
    const start = mainBar.time;
    const end = start + MAIN_BAR_SECONDS;
    while (fillPtr < fillCandles.length && fillCandles[fillPtr].time < start) fillPtr++;
    const subs = [];
    let j = fillPtr;
    while (j < fillCandles.length && fillCandles[j].time < end) {
      subs.push(fillCandles[j]);
      j++;
    }
    return subs.length > 0 ? subs : undefined;
  }`;

const OUTPUT_TEMPLATE = `  // ── Output ──────────────────────────────────────────────────────────────
  const elapsed = performance.now() - startTime;
  const result = simBroker.finalize();
  // Build input labels from resolved runtime values (after CLI overrides)
  const __inputLabels__ = __INPUTS_META__.map(inp => inp.label + '=' + String(eval(inp.name)));
  const report = buildReport(result, {
    symbol: SYMBOL, timeframe: TIMEFRAME, barCount: candles.length,
    startDate: candles[0].time, endDate: candles[candles.length - 1].time,
    scriptName: STRATEGY_NAME, mode: 'strategy',
    chartSummary: candles.length + ' bars (' + elapsed.toFixed(0) + 'ms)',
    inputs: __inputLabels__,
  });
  // Splice Backtest Inputs section before Backtest Results (matches CLI pipeline)
  if (__inputLabels__.length > 0) {
    const resultsIdx = report.lines.findIndex(l => l.includes('Backtest Results'));
    const insertIdx = resultsIdx >= 0 ? resultsIdx : report.lines.length;
    report.lines.splice(insertIdx, 0, '\\u2501'.repeat(48), 'Inputs: ' + __inputLabels__.join(', '));
  }
  for (const line of report.lines) console.log(line);`;

const JSONL_TEMPLATE = `  // ── JSONL Output ────────────────────────────────────────────────────────
  // run.manifest — source strategy identity (path + broker config + inputs) for report linking
  const __manifestInputs__ = {};
  for (const inp of __INPUTS_META__) { try { __manifestInputs__[inp.name] = eval(inp.name); } catch {} }
  logger.emit('run.manifest', 'INFO', 'engine', {
    strategyFile: SOURCE_STRATEGY,
    portFile: PORT_FILE,
    scriptName: STRATEGY_NAME,
    symbol: SYMBOL,
    timeframe: TIMEFRAME,
    broker: __BROKER_MANIFEST__,
    inputs: __manifestInputs__,
  });
  // run.report — shared buildReport() from @quantscript/sim-broker
  logger.emit('run.report', 'INFO', 'engine', {
    lines: report.lines, metrics: report.metrics,
    risk: report.risk, account: report.account, inputs: report.inputLabels,
  });
  logger.close();
  if (WRITE_JSONL) {
    console.log('Journal written to: ' + join(RUNS_DIR, JOURNAL_NAME));
  }`;

// ═════════════════════════════════════════════════════════════════════════════
// MAIN
// ═════════════════════════════════════════════════════════════════════════════

console.log(`qs2mjs: Converting ${inputPath}...`);
const source = readFileSync(inputPath, 'utf8');
const parsed = parseQs(source);

console.log(`  Script: ${parsed.scriptName}`);
console.log(`  Symbol: ${parsed.candles.symbol} ${parsed.candles.resolution_type}`);
console.log(`  Broker: spread=${parsed.broker.spread}, fee=${parsed.broker.per_lot_fee}, capital=${parsed.broker.initial_capital}${parsed.broker.fill_timeframe ? ', fillTf=' + parsed.broker.fill_timeframe : ''}`);
console.log(`  Top-level: ${parsed.topLevel.split('\n').filter(l => l.trim()).length} non-blank lines`);

const mjs = generateMjs(parsed, runsDir);

// Determine output path
const resolvedOutput = outputPath || inputPath.replace(extname(inputPath), '.mjs');

// The generated port imports @quantscript/* as bare specifiers, so it must sit
// inside a project tree that resolves those packages (nearest package.json
// ancestor of the input). A port written outside the repo fails at run time
// with ERR_MODULE_NOT_FOUND — reject that here instead.
function findProjectRoot(start) {
  let d = resolve(start);
  for (;;) {
    if (existsSync(join(d, 'package.json'))) return d;
    const parent = dirname(d);
    if (parent === d) return null;
    d = parent;
  }
}
const projectRoot = findProjectRoot(dirname(inputPath));
if (projectRoot) {
  const rel = relative(projectRoot, resolve(resolvedOutput));
  if (rel.startsWith('..') || (rel !== '' && /^[A-Za-z]:/.test(rel))) {
    console.error(`ERROR: --output ${resolvedOutput} is outside the project root (${projectRoot}).`);
    console.error('The generated port imports @quantscript/* packages and would fail to resolve them from there.');
    process.exit(1);
  }
}

writeFileSync(resolvedOutput, mjs);
console.log(`  Output: ${resolvedOutput} (${mjs.split('\n').length} lines)`);
console.log(`qs2mjs: Done.`);
