#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// qs2mjs — QuantScript .qs → .mjs translator (v2)
// ─────────────────────────────────────────────────────────────────────────────
// Converts a QuantScript .qs strategy file into a standalone .mjs backtest
// using SimBroker (the same trading facade the CLI interpreter uses).
//
// The .qs body passes through unchanged apart from a few mechanical rewrites:
// candleIndex becomes __bar (the generated bar-loop index), a bar-level
// `return;` becomes `continue __barLoop;` (returns inside nested functions are
// left alone), and console.journal becomes emitJournal. The onCandle parameter
// may be named anything ((candle), (c), ...): the generated loop binds the bar
// to `candle` and aliases the handler's own parameter name to it per iteration.
// Everything else —
// ta.*, trade.*, chart.*, strategy.setStatus(), Math.*, const/let, functions,
// console.log — passes through as-is and is served by a stub the generated
// file defines (Math.* by a shim that reproduces the interpreter's builtins). The onCandle handler is located on a comment/string-masked copy of
// the source and its body is brace-matched, so neither can shift the extraction.
//
// mode(), broker() and candles() must each be called with a SINGLE OBJECT LITERAL.
// Named-arg and positional spellings are refused outright rather than rewritten:
// QuantScript's parser rejects them the same way (packages/lang/src/parser.ts),
// and they are not valid JavaScript either, so porting one would mean editing
// strategy source, which this converter does not do.
//
// The interpreter's implicit per-frame candle predicates (candle.isLive,
// .isFirst, .isLast, .isHistory, .isConfirmed, .isForming, .isNew) are rebuilt
// on each bar of the generated loop from @quantscript/data's confirmedCandleCount
// — the same function the interpreter itself uses — because `candle` is a plain
// data object in a port and a missing flag reads as undefined rather than
// failing. chart.* calls and strategy.setStatus() are likewise no longer
// textually dropped: chart is a catch-all no-op stub and setStatus routes its
// text to the journal at full level.
//
// mode(), broker() and candles() pass through too: each is a plain JavaScript
// object literal, so the generated file defines a shim for it and runs the
// source's own statement. Script identity, the "this is a backtest"
// precondition, the sim config and the data window therefore come from the
// declaration itself, never from a copy of it. ticks() and risk() have no .mjs
// equivalent and refuse to convert.
//
// data.loadCandles({...}) declarations are ported, not stripped: the generated
// file re-reads the secondary feed with the same @quantscript/data loader and
// aligns it with the interpreter's own closed-bar visibility rule, so a ported
// HTF feed goes stale at exactly the bar the .qs does. Its symbol and resolution
// are optional in the .qs, as they are to the loader: when omitted they are read
// back from the {SYMBOL}_{TF}_{YYYY-MM}.parquet names the feed points at, and the
// conversion still refuses when that path resolves to more than one instrument.
//
// A name the generated file already owns is never allowed to collide silently:
// the port's own bindings are harvested from the assembled text (not a hand-
// kept list) to reject a clashing top-level or feed declaration up front, and the
// rest goes through `node --check` before anything is written to the output path.
//
// Usage: node qsto.mjs <input.qs> [--output <output.mjs>] [--runs-dir <journal-dir>]
// Journals default to a `runs/` subfolder next to the input .qs; --runs-dir overrides.
// Ports import @quantscript/* as bare specifiers, so --output must resolve inside a
// tree where those packages are installed (the repo, by default) or conversion refuses.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, statSync } from 'fs';
import { join, dirname, basename, extname, resolve, isAbsolute } from 'path';
import { execFileSync } from 'child_process';
// The converter borrows the platform's own filename parser rather than writing a
// second one, so the {SYMBOL}_{TF}_{YYYY-MM}.parquet discovery convention is read
// by exactly the code that enforces it at load time.
import { inferMetadataFromParquetFilename } from '@quantscript/data';

// ── CLI Args ────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const inputPath = args.find(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'));
const outputIdx = args.indexOf('--output');
const outputPath = outputIdx >= 0 ? args[outputIdx + 1] : null;
const runsDirIdx = args.indexOf('--runs-dir');
const runsDir = runsDirIdx >= 0 ? args[runsDirIdx + 1] : null;

if (!inputPath) {
  console.error('Usage: node qsto.mjs <input.qs> [--output <output.mjs>] [--runs-dir <dir>]');
  console.error('  --output must resolve inside the workspace so @quantscript/* imports resolve.');
  process.exit(1);
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 1: PARSER — extract .qs structure using regex
// ═════════════════════════════════════════════════════════════════════════════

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
 * Find series-lookback usage: [n] on a number-valued base (candle/frame
 * columns, ported feed columns, single-output ta results, saved aliases,
 * multi-output elements). Plain array element selection (mc[1] on a
 * multi-output result, positions[0]) is NOT lookback and must keep
 * converting. Runs on masked code; returns example snippets.
 */
function findLookbackUsage(src) {
  const examples = new Set();
  const numVars = new Set();
  const arrayVars = new Set();
  const snippet = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 60);

  // Feed columns are Series-backed in the interpreter (feed-accessor.ts) but
  // plain numbers in the port, so feed variables join candle/frame as bases.
  // The onCandle parameter is a candle whatever it is named, so (c) => joins
  // candle as a base too — c.close[1] is the same unsupported lookback.
  const feedVars = [...src.matchAll(/\b(?:let|const|var)\s+(\w+)\s*=\s*data\.loadCandles\s*\(/g)].map(m => m[1]);
  const candleParam = src.match(/\bevent\.onCandle\s*\(\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/)?.[1];
  const colBase = '(?:candle|frame' + (candleParam && candleParam !== 'candle' ? '|' + candleParam : '') + feedVars.map(v => '|' + v).join('') + ')';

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

  // Candle/frame/feed columns are numbers; direct lookback or saved aliases count.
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

/**
 * Check for unsupported QuantScript builtins and fail loudly.
 * These features have no .mjs equivalent and require the full interpreter.
 *
 * Scanned on the comment/string-masked copy, not the raw source: every detector
 * below is a substring or regex match, so a strategy that merely *mentions*
 * `risk(` or `data.request(` in a header comment would be refused for prose it
 * never calls. Offsets and newlines survive masking, so the `^\s*risk\s*\(`
 * line-anchored forms still behave.
 */
function checkUnsupportedBuiltins(source) {
  const unsupported = [];
  const code = maskNonCode(source);

  // risk() top-level declaration
  if (/^\s*risk\s*\(/m.test(code)) {
    unsupported.push('risk() declaration');
  }

  // risk.* namespace calls — any depth, because the Pine-parity surface is nested
  // (risk.portfolio.maxDrawdown(...)). Matching only one segment let those through.
  if (/\brisk(?:\.\w+)+\s*\(/.test(code)) {
    unsupported.push('risk.* calls');
  }

  // ticks() declaration — no tick feed in the .mjs harness, and a port that ran
  // without one would silently backtest a different strategy than the .qs.
  if (/^\s*ticks\s*\(/m.test(code)) {
    unsupported.push('ticks() declaration');
  }

  // ticks.* namespace calls — same nested form as risk.*
  if (/\bticks(?:\.\w+)+\s*\(/.test(code)) {
    unsupported.push('ticks.* calls');
  }

  // strategy.* namespace — per-bar properties are unsupported.
  // strategy.setStatus() passes through to the shim; the four strategy-scoped
  // introspection getters (account/positions/orders/fills) are served by the same
  // shim, emitted at module scope beside `trade`.
  const stratMatches = code.match(/\bstrategy\.\w+/g) || [];
  const allowedStrat = [
    'strategy.setStatus',
    'strategy.account', 'strategy.positions', 'strategy.orders', 'strategy.fills',
  ];
  const disallowedStrat = stratMatches.filter(m => !allowedStrat.includes(m));
  if (disallowedStrat.length > 0) {
    unsupported.push('strategy.* properties');
  }

  // data.* namespace — data.loadCandles() IS ported (see extractDataLoadCalls).
  // Any other data.* function needs the live interpreter's data layer.
  const otherDataFns = new Set([...code.matchAll(/\bdata\.([A-Za-z_$][\w$]*)\s*\(/g)]
    .map(m => m[1])
    .filter(fn => fn !== 'loadCandles'));

  // data.request() gets its own message because the refusal is architectural, not
  // unfinished work: the generated bar loop is synchronous and the live runtime
  // replays from bar 0, so one in-loop fetch per bar is impossible and pointless.
  // The offline equivalent already exists and is the honest port.
  if (otherDataFns.has('request')) {
    unsupported.push('data.request() is a live/forwardtest builtin with no .mjs equivalent — '
      + 'for backtests, dump the window with mybacktests/tools/cv-prefetch.mjs and read it via '
      + 'data.loadCandles({ adapter: "csv", file: "..." })');
    otherDataFns.delete('request');
  }

  if (otherDataFns.size > 0) {
    unsupported.push(`data.${[...otherDataFns].join(', data.')}() — only data.loadCandles() can be ported`);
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
    if (code.includes(evt)) {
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
}

// ── data.loadCandles() extraction ────────────────────────────────────────────
// A .qs declaration
//   var htfFeed = data.loadCandles({
//     adapter: "parquet", file: "../ohlc", symbol: "XAUUSD", resolution_type: "1h",
//     callback: (c) => ({ fastEma: ta.ema(c.close, htfFastEmaLen) }),
//   });
// ports to: one more @quantscript/data loader call (the same loader the primary
// candles() uses), the callback evaluated once per secondary bar with its own
// streaming TA instance, and the result aligned onto the primary timeline with
// the interpreter's own visibility rule (matchSecondaryIndices + buildFillMask).
//
// Every value the port depends on must be a literal in the declaration. A
// guessed adapter, path, symbol or bar size silently changes WHICH data the run
// consumes — the same class of bug that made a stale HTF feed look like a
// strategy regression — so anything unrecognised fails at conversion time.

const FEED_ADAPTERS = { parquet: 'fetchCandlesFromParquet', csv: 'fetchCandlesFromCsv' };
const OPEN_BRACKETS = { '(': ')', '{': '}', '[': ']' };
const CLOSE_BRACKETS = { ')': '(', '}': '{', ']': '[' };
const QUOTE_CHARS = { '"': 1, "'": 1, '`': 1 };

/**
 * Which names the generated .mjs owns is a property of the generated text, so it
 * is read from there (see assertNoNameCollisions) rather than kept in a list that
 * has to be remembered against the templates. The patterns below are what makes
 * that harvest scope-accurate without an AST: the templates emit their top-level
 * bindings at column 0 and their main() bindings at two spaces, so indentation
 * identifies the scope for scaffolding the converter itself wrote.
 *
 * It deliberately does NOT cover the bar handler. User body lines keep their own
 * .qs indentation under the generator's +4 prefix, so their column says nothing
 * about whether a declaration shares the for-block (a duplicate, a SyntaxError)
 * or sits in a nested scope (a legal shadow). Those cases belong to the syntax
 * gate at the write site, which asks V8 instead of guessing.
 */
const MODULE_DECL_RE = /^(?:const|let|var|function|async function)\s+([A-Za-z_$][\w$]*)/;
const MAIN_DECL_RE = /^  (?:const|let|var)\s+([A-Za-z_$][\w$]*)/;

/** name → true, for every declaration a pattern matches, first line wins. */
function harvestDeclNames(text, pattern) {
  const found = new Map();
  for (const line of text.split('\n')) {
    const m = pattern.exec(line);
    if (m && !found.has(m[1])) found.set(m[1], true);
  }
  return found;
}

/**
 * Local names introduced by `import` statements. They bind at module scope just
 * like the declarations above and are re-declaring them is an early error, so
 * they belong in the owned set — but they are not `const`s, which is why the
 * declaration pattern alone would miss `existsSync`, `confirmedCandleCount` and
 * every builtin the port imports. Assumes one specifier list per line, which is
 * how the generator emits them.
 */
function harvestImportNames(text) {
  const found = new Map();
  for (const line of text.split('\n')) {
    if (!/^import\s/.test(line)) continue;
    for (const part of (line.match(/\{([\s\S]*?)\}/)?.[1] ?? '').split(',')) {
      const spec = part.trim();
      if (!spec) continue;
      const name = spec.match(/\bas\s+([A-Za-z_$][\w$]*)$/)?.[1] ?? spec.split(/\s+/)[0];
      if (/^[A-Za-z_$][\w$]*$/.test(name)) found.set(name, true);
    }
    const bound = line.match(/^import\s+(?:\*\s+as|([A-Za-z_$][\w$]*))\s+from/);
    if (bound?.[1]) found.set(bound[1], true);
  }
  return found;
}

/**
 * A strategy declaration that collides with a name the port already owns is a
 * duplicate-declaration SyntaxError — but one that surfaces when the port is
 * *run*, buried in ~1200 lines of scaffolding the strategy author never wrote.
 * Catch it here, at conversion, and say which identifier is the problem.
 */
function assertNoNameCollisions({ mjs, topLevel, feeds }) {
  // Blank out the two places user source is spliced in; what remains is pure
  // scaffolding, so every name harvested from it is one the port owns.
  let scaffolding = mjs;
  if (topLevel.trim()) scaffolding = scaffolding.replace(topLevel, '\n');
  const mainAt = scaffolding.indexOf('async function main() {');
  const moduleOwned = new Map([
    ...harvestImportNames(scaffolding),
    ...harvestDeclNames(scaffolding, MODULE_DECL_RE),
  ]);
  const mainOwned = mainAt < 0 ? new Map() : harvestDeclNames(scaffolding.slice(mainAt), MAIN_DECL_RE);
  // Each feed emits `const <varName> = { ... }` of its own. That binding is derived
  // from the strategy's chosen variable rather than being scaffolding the strategy
  // has to dodge, so it must not count as owned — otherwise every feed collides
  // with itself. Its __<varName>_* helpers stay, since those are scaffolding.
  for (const feed of feeds) {
    moduleOwned.delete(feed.varName);
    mainOwned.delete(feed.varName);
  }
  harnessOwnedNames = new Set([...moduleOwned.keys(), ...mainOwned.keys()]);

  const problems = [];
  // 1. Top-level user statements land at module scope, beside the harness ones.
  for (const name of harvestDeclNames(topLevel, MODULE_DECL_RE).keys()) {
    if (moduleOwned.has(name)) problems.push(`top-level declaration '${name}'`);
  }
  // 2. Feed objects and their callback parameters are declared inside main().
  for (const feed of feeds) {
    for (const name of [feed.varName, feed.paramName]) {
      if (name && (moduleOwned.has(name) || mainOwned.has(name))) {
        problems.push(`feed declaration '${name}' (data.loadCandles variable or callback parameter)`);
      }
    }
  }

  if (problems.length === 0) return;
  console.error('ERROR: the strategy declares names the generated port already owns:');
  for (const p of problems) console.error('  - ' + p);
  console.error('\nThe port cannot re-declare them, and the collision would only have shown up as');
  console.error('a SyntaxError when the .mjs ran. Rename the declaration in the .qs.');
  process.exit(1);
}

/** Filled in by assertNoNameCollisions; used to explain a syntax-gate failure. */
let harnessOwnedNames = new Set();

/**
 * Recover the symbol / timeframe a parquet feed omits, from the files it points
 * at. Returns null fields when the path cannot be read or the files disagree —
 * a folder holding two instruments genuinely is ambiguous, and quietly trading
 * the wrong one is the failure the declaration exists to prevent.
 *
 * csv is deliberately not covered: inferMetadataFromFilename only matches
 * `{SYMBOL}_{TF}.csv`, so a monthly-chunk name like `XAUUSD_5m_2026-09.csv`
 * yields nothing at all — not even the symbol. Inventing a parser for it here
 * would leave the .qs and the port disagreeing about what the data is called.
 */
function inferFeedMetadata(adapter, file) {
  const out = { symbol: null, timeframe: null, candidates: [] };
  if (adapter !== 'parquet') return out;
  const abs = isAbsolute(file) ? file : resolve(dirname(inputPath), file);
  let names = [];
  try {
    if (statSync(abs).isDirectory()) {
      names = readdirSync(abs).filter(n => /\.parquet$/i.test(n)).map(n => join(abs, n));
    } else if (/\.parquet$/i.test(abs)) {
      names = [abs];
    }
  } catch {
    return out; // Unreadable now, maybe present at run time — stay a refusal, not a crash.
  }
  const metas = names.map(n => inferMetadataFromParquetFilename(n));
  const symbols = [...new Set(metas.map(m => m.symbol).filter(Boolean))];
  const timeframes = [...new Set(metas.map(m => m.timeframe).filter(Boolean))];
  if (symbols.length === 1) out.symbol = symbols[0];
  if (timeframes.length === 1) out.timeframe = timeframes[0];
  out.candidates = [...new Set(metas
    .filter(m => m.symbol && m.timeframe)
    .map(m => `${m.symbol} ${m.timeframe}`))];
  return out;
}

/** Fail the conversion with the reason, a fix hint, and how to run the .qs instead. */
function failConversion(message, hint, subject = 'data.loadCandles()') {
  console.error(`ERROR: cannot port ${subject} — ${message}`);
  if (hint) console.error(`  ${hint}`);
  console.error('\nqs2mjs refuses to guess these values. If this declaration shape is intentional,');
  console.error('run the .qs through the CLI (node packages/lang/dist/cli/index.js run1 ...).');
  process.exit(1);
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

/** Index of the bracket closing the one at `openIdx` (-1 if unbalanced). */
function findClosingPair(text, openIdx) {
  const stack = [];
  let pos = openIdx;
  while (pos < text.length) {
    const ch = text[pos];
    if (QUOTE_CHARS[ch]) { pos = skipQuoted(text, pos) + 1; continue; }
    if (ch === '/' && text[pos + 1] === '/') {
      const nl = text.indexOf('\n', pos);
      pos = nl < 0 ? text.length : nl + 1;
      continue;
    }
    if (OPEN_BRACKETS[ch]) stack.push(ch);
    else if (CLOSE_BRACKETS[ch]) {
      if (OPEN_BRACKETS[stack[stack.length - 1]] !== ch) return -1;
      stack.pop();
      if (stack.length === 0) return pos;
    }
    pos++;
  }
  return -1;
}

/**
 * Same-length copy of `src` where comments and string/template literal contents
 * are blanked to spaces (newlines preserved, indices map 1:1 to the original).
 * Detection logic — split points, token scans, brace matching — runs on the mask
 * so code mentioned inside a comment or string can never shift a result.
 *
 * Limitations by design: regex literals are not recognised (no .qs in the corpus
 * uses one — a `/` that starts a regex would confuse the mask, and extraction
 * would then refuse loudly instead of guessing), and template `${...}` contents
 * are blanked along with the template.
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

/** True when the `{` at `braceIdx` in masked source opens a function scope. */
function isFunctionBrace(masked, braceIdx) {
  let j = braceIdx - 1;
  while (j >= 0 && /\s/.test(masked[j])) j--;
  if (j < 0) return false;
  if (masked[j] === '>') return j > 0 && masked[j - 1] === '='; // `=> {`
  if (masked[j] === ')') {
    let depth = 1, k = j - 1;
    while (k >= 0 && depth > 0) {
      if (masked[k] === ')') depth++;
      else if (masked[k] === '(') depth--;
      k--;
    }
    let p = k; // matching '(' is at k + 1
    while (p >= 0 && /\s/.test(masked[p])) p--;
    let word = '';
    while (p >= 0 && /[\w$]/.test(masked[p])) { word = masked[p] + word; p--; }
    if (word === 'function') return true;
    if (['if', 'for', 'while', 'switch', 'catch', 'with'].includes(word)) return false;
    return word !== ''; // method shorthand `name() {`; wordless `) {` is not valid code
  }
  let p = j, word = '';
  while (p >= 0 && /[\w$]/.test(masked[p])) { word = masked[p] + word; p--; }
  return word === 'function'; // else/do/try/labels/object literals are blocks
}

/**
 * Brace ranges that open function scopes in masked source (block-body arrows and
 * function expressions/declarations). Lets callers decide whether a position sits
 * inside a nested function — where `return` belongs to that function, not the bar.
 */
function functionScopes(masked) {
  const stack = [];
  const scopes = [];
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '{') stack.push({ fn: isFunctionBrace(masked, i), open: i });
    else if (ch === '}') {
      const top = stack.pop();
      if (top && top.fn) scopes.push({ open: top.open, close: i });
    }
  }
  return scopes;
}

/** What kind of block does the `{` at `braceIdx` open? */
function blockKind(masked, braceIdx) {
  if (isFunctionBrace(masked, braceIdx)) return 'function';
  let j = braceIdx - 1;
  while (j >= 0 && /\s/.test(masked[j])) j--;
  if (j >= 0 && masked[j] === ')') {
    let depth = 1, k = j - 1;
    while (k >= 0 && depth > 0) {
      if (masked[k] === ')') depth++;
      else if (masked[k] === '(') depth--;
      k--;
    }
    let p = k;
    while (p >= 0 && /\s/.test(masked[p])) p--;
    let word = '';
    while (p >= 0 && /[\w$]/.test(masked[p])) { word = masked[p] + word; p--; }
    if (['if', 'for', 'while', 'switch', 'catch'].includes(word)) return 'conditional';
    return 'plain';
  }
  let p = j, word = '';
  while (p >= 0 && /[\w$]/.test(masked[p])) { word = masked[p] + word; p--; }
  if (word === 'else' || word === 'do') return 'conditional';
  return 'plain';
}

/** End index (exclusive) of the brace-less statement starting at `start`. */
function statementEnd(masked, start) {
  let depth = 0;
  for (let i = start; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return i;
      depth--;
      continue;
    }
    if (ch === ';' && depth === 0) return i + 1;
  }
  return masked.length;
}

/**
 * ta.* builtins with no cross-bar state: the result depends only on the current
 * arguments, so calling one conditionally cannot diverge between pipelines.
 */
const STATELESS_TA = new Set(['nz']);

/**
 * True when a `?`, `&&` or `||` directly precedes `pos` within the same
 * statement — the call sits on the conditional side of that operator.
 */
function conditionalOperatorBefore(masked, pos) {
  let depth = 0;
  for (let p = pos - 1; p >= 0; p--) {
    const ch = masked[p];
    if (ch === ')' || ch === ']' || ch === '}') { depth++; continue; }
    if (ch === '(' || ch === '[' || ch === '{') {
      if (depth === 0) return false;
      depth--;
      continue;
    }
    if (depth !== 0) continue;
    if (ch === ';') return false;
    if (ch === '?') return true;
    if ((ch === '&' || ch === '|') && masked[p - 1] === ch) return true;
  }
  return false;
}

/**
 * Stateful ta.* call sites in the bar handler that may not execute on every bar.
 *
 * The interpreter replay-seeds an indicator the first time its call site runs
 * (feeding bars 0..N through the instance) and catches up across skipped bars —
 * see classBasedIndicator in packages/lang/src/builtins/ta.ts. The port's
 * createStreamingTA only advances on the bars where the call actually runs, so a
 * call inside an if/ternary/loop body, or after a conditional `return;`, yields
 * silently different indicator values. Calls inside nested functions are left
 * alone: proving when a helper runs needs its call sites, not its body.
 *
 * Returns [{ name, pos }] with positions in `masked`.
 */
function replayDivergentTaCalls(masked) {
  const frames = [];
  const ranges = [];
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === '{') frames.push({ open: i, kind: blockKind(masked, i) });
    else if (masked[i] === '}') {
      const f = frames.pop();
      if (f) ranges.push({ from: f.open, to: i, kind: f.kind });
    }
  }

  // Brace-less bodies: `if (cond) ta.ema(...);`, `else return;`, `while (x) y;`.
  for (const m of masked.matchAll(/\b(if|for|while|else)\b/g)) {
    const kw = m[1];
    let p = m.index + kw.length;
    while (p < masked.length && /\s/.test(masked[p])) p++;
    if (kw === 'else') {
      if (masked.startsWith('if', p)) continue; // `else if` body is the inner if's
    } else {
      if (masked[p] !== '(') continue;
      const close = findClosingPair(masked, p);
      if (close < 0) continue;
      p = close + 1;
      while (p < masked.length && /\s/.test(masked[p])) p++;
    }
    if (masked[p] === '{') continue; // braced bodies are in `ranges`
    ranges.push({ from: p, to: statementEnd(masked, p), kind: 'conditional' });
  }

  const inKind = (pos, kind) => ranges.some(r => r.kind === kind && pos > r.from && pos < r.to);
  const isFn = (pos) => inKind(pos, 'function');
  const isConditional = (pos) => inKind(pos, 'conditional');

  // A `return;` outside a nested function can skip the rest of the bar.
  const earlyReturns = [...masked.matchAll(/\breturn\b/g)]
    .map(m => m.index)
    .filter(pos => !isFn(pos));

  const out = [];
  for (const m of masked.matchAll(/\bta\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1];
    if (STATELESS_TA.has(name)) continue;
    const pos = m.index;
    if (isFn(pos)) continue;
    if (isConditional(pos) || conditionalOperatorBefore(masked, pos) || earlyReturns.some(r => r < pos)) {
      out.push({ name, pos });
    }
  }
  return out;
}

/** Split an object-literal body at top-level commas (nested brackets/strings ignored). */
function splitTopLevelCommas(body) {
  const parts = [];
  let buf = '';
  let depth = 0;
  let pos = 0;
  while (pos < body.length) {
    const ch = body[pos];
    if (QUOTE_CHARS[ch]) {
      const end = skipQuoted(body, pos);
      buf += body.slice(pos, end + 1);
      pos = end + 1;
      continue;
    }
    if (OPEN_BRACKETS[ch]) depth++;
    else if (CLOSE_BRACKETS[ch]) depth--;
    if (ch === ',' && depth === 0) { parts.push(buf); buf = ''; pos++; continue; }
    buf += ch;
    pos++;
  }
  if (buf.trim()) parts.push(buf);
  return parts;
}

/** Split one `key: value` entry at its first top-level colon. */
function splitKeyValue(entry) {
  let depth = 0;
  let pos = 0;
  while (pos < entry.length) {
    const ch = entry[pos];
    if (QUOTE_CHARS[ch]) { pos = skipQuoted(entry, pos) + 1; continue; }
    if (OPEN_BRACKETS[ch]) depth++;
    else if (CLOSE_BRACKETS[ch]) depth--;
    else if (ch === ':' && depth === 0) return [entry.slice(0, pos).trim(), entry.slice(pos + 1).trim()];
    pos++;
  }
  return null;
}

/** Read a declaration value that must be a string/number/boolean literal. */
function literalOption(text, varName, key) {
  const t = String(text).trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^"[^"]*"$/.test(t) || /^'[^']*'$/.test(t)) return t.slice(1, -1);
  if (t === 'true' || t === 'false') return t === 'true';
  return failConversion(
    `${key} of feed '${varName}' is not a literal (${key}: ${t})`,
    `Only literals are resolved at conversion time — an expression here cannot be checked against the data actually loaded.`
  );
}

/**
 * Parse `callback: (c) => ({ field: expr, … })` into { paramName, fields }.
 * Block bodies, scalar results and series lookbacks (c.close[1]) are rejected:
 * the .mjs pre-pass hands the callback a plain secondary candle, so those forms
 * would read `undefined` instead of failing.
 */
function parseFeedCallback(varName, text) {
  const arrow = text.match(/^\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*\(\s*\{([\s\S]*)\}\s*\)\s*$/)
    ?? text.match(/^([A-Za-z_$][\w$]*)\s*=>\s*\(\s*\{([\s\S]*)\}\s*\)$/);
  if (!arrow) {
    return failConversion(
      `callback of feed '${varName}' is not an object-literal arrow`,
      `Supported shape: callback: (c) => ({ fieldName: expr, ... }). Scalar results, block bodies and series lookbacks (c.close[1]) need the interpreter.`
    );
  }
  const [, paramName, body] = arrow;
  const fields = [];
  for (const entry of splitTopLevelCommas(body)) {
    if (!entry.trim()) continue;
    const kv = splitKeyValue(entry);
    if (!kv || !/^[A-Za-z_$][\w$]*$/.test(kv[0])) {
      return failConversion(
        `callback of feed '${varName}' has an entry that is not \`field: expression\` (${entry.trim()})`,
        `Each callback entry becomes one aligned column the strategy reads as ${varName}.<field>.`
      );
    }
    fields.push({ name: kv[0], expr: kv[1].trim() });
  }
  if (fields.length === 0) {
    return failConversion(`callback of feed '${varName}' returns no fields`, null);
  }
  const lookback = new RegExp(`\\b${paramName}\\.\\w+\\s*\\[`);
  const names = new Set();
  for (const f of fields) {
    if (names.has(f.name)) {
      return failConversion(`callback of feed '${varName}' returns field "${f.name}" twice`, null);
    }
    names.add(f.name);
    // `paramName` is a plain candle in the port — subscripting it is a series
    // lookback only the interpreter's Series-backed callback argument supports.
    if (lookback.test(f.expr)) {
      return failConversion(
        `callback of feed '${varName}' reads ${f.name} with a series lookback (${f.expr})`,
        `The port evaluates the callback once per secondary bar — offsetting into "${paramName}" needs the interpreter.`
      );
    }
  }
  return { paramName, fields };
}

/** End index just past `);` including its trailing semicolon and newline. */
function consumeStatementEnd(source, closeIdx) {
  let pos = closeIdx + 1;
  while (pos < source.length && (source[pos] === ';' || source[pos] === ' ' || source[pos] === '\t')) pos++;
  if (pos < source.length && source[pos] === '\r' && source[pos + 1] === '\n') pos += 2;
  else if (pos < source.length && source[pos] === '\n') pos++;
  return pos;
}

/** Validate and describe one data.loadCandles() call's argument list. */
function parseFeedDeclaration(varName, argText, source) {
  const argTrimmed = argText.trim();
  if (!(argTrimmed.startsWith('{') && argTrimmed.endsWith('}'))) {
    return failConversion(
      `feed '${varName}' is not called with a single object literal`,
      `Supported shape: data.loadCandles({ adapter: "parquet", file: "...", symbol: "...", resolution_type: "1h", callback: (c) => ({ ... }) })`
    );
  }
  const raw = {};
  for (const entry of splitTopLevelCommas(argTrimmed.slice(1, -1))) {
    if (!entry.trim()) continue;
    const kv = splitKeyValue(entry);
    if (!kv || !/^[A-Za-z_$][\w$]*$/.test(kv[0])) {
      return failConversion(`feed '${varName}' has an option that is not \`key: value\` (${entry.trim()})`, null);
    }
    if (kv[0] in raw) {
      return failConversion(`feed '${varName}' repeats the option "${kv[0]}"`, null);
    }
    raw[kv[0]] = kv[1];
  }

  const known = ['adapter', 'file', 'symbol', 'resolution', 'resolution_type', 'callback', 'bars',
    'from', 'to', 'from_timestamp', 'to_timestamp', 'fill', 'fill_limit', 'fillLimit', 'lookahead', 'gaps'];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) {
      return failConversion(`feed '${varName}' uses unknown option "${key}"`,
        `Options data.loadCandles() accepts: ${known.slice().sort().join(', ')}.`);
    }
  }
  if (varName.startsWith('__')) {
    return failConversion(`feed variable name "${varName}" is reserved by the generated .mjs`,
      `Rename it — the port emits __${varName}_* helpers beside the feed object.`);
  }

  if (!Object.hasOwn(raw, 'adapter')) {
    return failConversion(`feed '${varName}' declares no adapter`,
      `A standalone .mjs can only replay a feed it can re-read from disk: adapter: "parquet" or "csv".`);
  }
  const adapter = literalOption(raw.adapter, varName, 'adapter');
  if (typeof adapter !== 'string' || !FEED_ADAPTERS[adapter]) {
    return failConversion(`feed '${varName}' declares adapter "${adapter}"`,
      `Only local files can be replayed offline — use adapter: "parquet" or "csv". For a live provider (demotrader.net, twelvedata, …) run the .qs through the CLI.`);
  }
  if (!Object.hasOwn(raw, 'file')) {
    return failConversion(`feed '${varName}' declares no file`,
      `Relative paths resolve against the strategy's own folder, exactly as in the .qs.`);
  }
  const file = literalOption(raw.file, varName, 'file');
  if (typeof file !== 'string' || file.length === 0) {
    return failConversion(`feed '${varName}' has an empty file`, null);
  }
  // symbol and resolution_type are optional on data.loadCandles(), exactly as they
  // are optional to the loader (both are discovery filters). When the .qs omits
  // one it is recovered from the files named by `file:`; the requirement only
  // stays where the data itself cannot answer.
  const declaredSymbol = Object.hasOwn(raw, 'symbol') ? literalOption(raw.symbol, varName, 'symbol') : undefined;
  // `resolution_type` is the canonical loadCandles key; the parser accepts
  // `resolution` as a synonym.
  const resolutionKey = Object.hasOwn(raw, 'resolution_type') ? 'resolution_type' : 'resolution';
  const declaredResolution = Object.hasOwn(raw, 'resolution_type') || Object.hasOwn(raw, 'resolution')
    ? literalOption(raw[resolutionKey], varName, resolutionKey)
    : undefined;

  let symbol = declaredSymbol;
  let resolution = declaredResolution;
  if (symbol === undefined || resolution === undefined) {
    const inferred = inferFeedMetadata(adapter, file);
    const ambiguous = inferred.candidates.length > 1
      ? `That path resolves to several series (${inferred.candidates.slice(0, 4).join(', ')}); name one.`
      : null;
    if (symbol === undefined) {
      if (!inferred.symbol) {
        return failConversion(`feed '${varName}' declares no symbol and none can be read back from file: "${file}"`,
          ambiguous ?? `Only parquet names of the form {SYMBOL}_{TF}[_{YYYY-MM}].parquet carry a recoverable symbol — otherwise pass symbol: "…".`);
      }
      symbol = inferred.symbol;
    }
    if (resolution === undefined) {
      if (!inferred.timeframe) {
        return failConversion(`feed '${varName}' declares no resolution_type and none can be read back from file: "${file}"`,
          ambiguous ?? `The bar size decides when each secondary bar becomes visible on the primary timeline — pass resolution_type: "…".`);
      }
      resolution = inferred.timeframe;
    }
  }

  let paramName = null;
  let fields;
  let rawColumns = false;
  if (Object.hasOwn(raw, 'callback')) {
    ({ paramName, fields } = parseFeedCallback(varName, raw.callback));
    if (paramName.startsWith('__')) {
      failConversion(`callback parameter name "${paramName}" of feed '${varName}' is reserved by the generated .mjs`,
        `Rename it (e.g. "c") — the port binds this name to one secondary candle per iteration.`);
    }
  } else {
    // No callback → the interpreter exposes the feed's raw OHLCV columns, which
    // the port reads straight off each secondary bar (no expression to evaluate).
    rawColumns = true;
    fields = ['open', 'high', 'low', 'close', 'volume'].map(col => ({ name: col, expr: null, column: col }));
  }

  const from = raw.from_timestamp ?? raw.from;
  const to = raw.to_timestamp ?? raw.to;
  const alignOptions = {};
  for (const key of ['fill', 'fill_limit', 'fillLimit', 'lookahead', 'gaps']) {
    if (Object.hasOwn(raw, key)) alignOptions[key] = literalOption(raw[key], varName, key);
  }

  const feed = {
    varName,
    adapter,
    loader: FEED_ADAPTERS[adapter],
    file,
    symbol,
    resolution,
    resolutionKey,
    // Recorded so the conversion log can say which values came from the files
    // rather than from the declaration.
    inferred: { symbol: declaredSymbol === undefined, resolution: declaredResolution === undefined },
    paramName,
    fields,
    rawColumns,
    bars: Object.hasOwn(raw, 'bars') ? literalOption(raw.bars, varName, 'bars') : undefined,
    from: from !== undefined ? literalOption(from, varName, 'from') : undefined,
    to: to !== undefined ? literalOption(to, varName, 'to') : undefined,
    alignOptions,
  };

  // Reads of the feed variable must resolve to a column the port actually aligns —
  // a typo would otherwise surface as a silent NaN inside the strategy logic.
  const sourceNoComments = source.replace(/^\/\/.*$/gm, '');
  const accessed = new Set(
    [...sourceNoComments.matchAll(new RegExp(`\\b${varName}\\.([A-Za-z_$][\\w$]*)`, 'g'))].map(m => m[1])
  );
  const exposed = new Set(feed.fields.map(f => f.name));
  const unknown = [...accessed].filter(name => !exposed.has(name));
  if (unknown.length > 0) {
    return failConversion(
      `feed '${varName}' is read as ${unknown.map(n => `${varName}.${n}`).join(', ')} but exposes ${feed.fields.map(f => f.name).join(', ')}`,
      `Only callback fields are aligned onto the primary timeline (the .qs resolves any other read to null).`
    );
  }

  return feed;
}

/**
 * Lift every top-level `var NAME = data.loadCandles({...});` out of the pre-loop
 * text. Returns { feeds, source } with those statements removed — the generated
 * .mjs re-creates each feed as an aligned object before the bar loop. Feed
 * variable reads are validated against the whole script (`fullSource`), since
 * the body that consumes them is not part of `preLoop`.
 */
function extractDataLoadCalls(preLoop, fullSource) {
  const feeds = [];
  const ranges = [];
  const declRegex = /^(var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*data\.loadCandles\s*\(/gm;
  let match;
  while ((match = declRegex.exec(preLoop)) !== null) {
    const varName = match[2];
    if (feeds.some(f => f.varName === varName)) {
      failConversion(`two feeds are both declared as '${varName}'`,
        `Each data.loadCandles() needs its own variable — the port binds one aligned object per name.`);
    }
    const openIdx = match.index + match[0].length - 1;
    const closeIdx = findClosingPair(preLoop, openIdx);
    if (closeIdx < 0) failConversion(`feed '${varName}' has unbalanced parentheses`, null);
    feeds.push(parseFeedDeclaration(varName, preLoop.slice(openIdx + 1, closeIdx), fullSource));
    ranges.push({ start: match.index, end: consumeStatementEnd(preLoop, closeIdx) });
  }

  let stripped = preLoop;
  for (const r of ranges.sort((a, b) => b.start - a.start)) {
    stripped = stripped.slice(0, r.start) + stripped.slice(r.end);
  }
  return { feeds, stripped };
}

// ── Harness Declarations: mode() / broker() / candles() ─────────────────────
// A QuantScript harness declaration — mode({ type: "backtest" }), broker({...}),
// candles({...}) — is a call with an object literal, which is exactly what
// JavaScript accepts. So the port passes the statement through and the generated
// file runs it through a shim of the same name (MODE_SHIM_TEMPLATE,
// HARNESS_DECL_SHIM_TEMPLATE). What happens here is only the JS-shape safety net:
// the statement has to survive as JavaScript. Field semantics — which keys exist,
// what a value means, which adapters a standalone run can serve — live in the
// shims, so the converter never holds a second copy of those rules.
//
// The deprecated spellings — mode(mode_type: "backtest"), mode("live") — are
// therefore not ported at all. QuantScript still parses some of them, but they are
// on their way out and none of them is JavaScript, so a strategy that wants a .mjs
// port must already declare its harness with a single object literal.

/**
 * Does this text mean the same thing to QuantScript and to JavaScript?
 * Mirrors the platform's evalLiteralExpr (packages/lang/src/strategy-config.ts):
 * numbers, strings, booleans, null, object literals and arrays — nested. Anything
 * else (an identifier, a call, arithmetic) the interpreter drops in silence, so
 * the port refuses it instead of honouring what the .qs never saw.
 */
function isLiteralDeclarationValue(text) {
  const t = String(text).trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return true;
  if (/^"[^"]*"$/.test(t) || /^'[^']*'$/.test(t)) return true;
  if (t === 'true' || t === 'false' || t === 'null') return true;

  if (t.startsWith('{')) {
    if (findClosingPair(t, 0) !== t.length - 1) return false;
    for (const entry of splitTopLevelCommas(t.slice(1, -1))) {
      if (!entry.trim()) continue;
      const kv = splitKeyValue(entry);
      if (!kv || !isLiteralDeclarationValue(kv[1])) return false;
      if (!/^([A-Za-z_$][\w$]*)$|^"([^"]*)"$|^'([^']*)'$/.test(kv[0].trim())) return false;
    }
    return true;
  }

  if (t.startsWith('[')) {
    if (findClosingPair(t, 0) !== t.length - 1) return false;
    return splitTopLevelCommas(t.slice(1, -1)).every(e => !e.trim() || isLiteralDeclarationValue(e));
  }

  return false;
}

/**
 * Read one top-level harness declaration from the .qs source.
 * Returns its verbatim text, whether a `;` follows it, and its literal fields.
 */
function extractHarnessDeclaration(source, keyword, shape) {
  const label = `${keyword}()`;
  const stmt = new RegExp(`^\\s*${keyword}\\s*\\(`, 'm').exec(source);
  if (!stmt) {
    return failConversion(
      `no ${label} declaration found`,
      `The port reads these values from the declaration itself; there is no default. Shape: ${shape}`,
      label
    );
  }
  const open = source.indexOf('(', stmt.index + stmt[0].indexOf('('));
  const close = findClosingPair(source, open);
  if (close < 0) {
    return failConversion(`the ${label} call is unbalanced`, 'Check the parentheses in the declaration.', label);
  }
  const argsText = source.slice(open + 1, close).trim();
  if (!argsText.startsWith('{')) {
    return failConversion(
      `${label} must be called with an object literal`,
      `Supported: ${shape}. Named-arg and positional spellings are not ported — QuantScript rejects them at parse time too, so the declaration has to be a single object literal already.`,
      label
    );
  }
  if (findClosingPair(argsText, 0) !== argsText.length - 1) {
    return failConversion(
      `${label} must be called with exactly one object literal`,
      `Supported: ${shape}. Two arguments — ${keyword}({ ... }, { ... }) — has no meaning in either language.`,
      label
    );
  }
  const values = {};
  for (const entry of splitTopLevelCommas(argsText.slice(1, -1))) {
    if (!entry.trim()) continue;
    const kv = splitKeyValue(entry);
    const keyMatch = kv && /^([A-Za-z_$][\w$]*)$|^"([^"]*)"$/.exec(kv[0].trim());
    if (!keyMatch || !isLiteralDeclarationValue(kv[1])) {
      return failConversion(
        `${label} entry "${entry.trim()}" is not a literal key: value pair`,
        `QuantScript reads only literals from ${label} — it drops an expression there in silence, so the port refuses it too. Shape: ${shape}`,
        label
      );
    }
    values[keyMatch[1] ?? keyMatch[2]] = kv[1].trim();
  }
  return {
    statement: source.slice(stmt.index + stmt[0].indexOf(keyword), close + 1),
    terminated: /^\s*;/.test(source.slice(close + 1)),
    fields: values,
  };
}

/**
 * The .qs mode() declaration. The declared name is read off here only for the
 * generated header and the conversion log — STRATEGY_NAME comes from running the
 * statement. `name` is the alias of `script_name` (strategy-config.ts).
 */

function extractModeDeclaration(source) {
  const decl = extractHarnessDeclaration(
    source, 'mode', 'mode({ type: "backtest", name: "..." });'
  );
  const raw = decl.fields.script_name ?? decl.fields.name;
  decl.scriptName = raw === undefined ? null : raw.replace(/^["']|["']$/g, '');
  return decl;
}

function parseQs(source) {
  // Check for unsupported builtins first (fail loudly).
  // Runs on the comment/string mask, like every other detection in this file: a
  // doc comment that merely names `event.onFill` or `risk(` is not a use of it,
  // and refusing to convert on one would be a false positive.
  checkUnsupportedBuiltins(maskNonCode(source));

  const result = {
    scriptName: 'Strategy',
    decls: {},        // mode()/broker()/candles() declarations, passed through verbatim
    topLevel: '',     // pass-through top-level statements (after stripping QS builtins)
    loopBody: '',     // event.onCandle body
    headerComment: '',
    feeds: [],        // data.loadCandles() declarations lifted out of the top level
  };

  // ── Header comment ─────────────────────────────────────────────────────
  const headerMatch = source.match(/^(\/\/[^\n]*\n)+/);
  if (headerMatch) result.headerComment = headerMatch[0].trimEnd();

  // ── mode() declaration ─────────────────────────────────────────────────
  // Passed through to the generated file, not consumed here. The only thing
  // read off it is the name shown in the header comment and the conversion log
  // — STRATEGY_NAME itself comes from running the declaration (see the shim).
  const modeInfo = extractModeDeclaration(source);
  result.scriptName = modeInfo.scriptName ?? basename(inputPath, extname(inputPath));

  // ── broker() / candles() declarations ──────────────────────────────────
  // Both pass through, like mode(): the generated file executes them and builds
  // the harness from what they recorded. Nothing is scraped here, so a value the
  // .qs never declared can never be invented by a default — and a nested config
  // object can no longer truncate, because JavaScript parses it.
  const brokerInfo = extractHarnessDeclaration(
    source, 'broker', 'broker({ adapter: "sim", config: { initial_capital: 10000, spread: 0.35 } });'
  );
  const candlesInfo = extractHarnessDeclaration(
    source, 'candles', 'candles({ adapter: "parquet", symbol: "XAUUSD", resolution: "5m" });'
  );
  result.decls = { mode: modeInfo, broker: brokerInfo, candles: candlesInfo };

  // ── Split source at event.onCandle ─────────────────────────────────────
  // Detection runs on a masked copy (comments and strings blanked, same length)
  // so a comment or string that merely mentions event.onCandle cannot shift the
  // split point; indices map 1:1 back to the original source.
  const maskedSource = maskNonCode(source);
  if (/\b__(bar|barLoop|lastConfirmed|strategyStatus|feedFrame)\b/.test(maskedSource)) {
    failConversion(
      'the source uses a __-prefixed identifier the generated file owns',
      'Rename it: the port binds __bar (loop index), the __barLoop label, __lastConfirmed (the live edge), __strategyStatus and __feedFrame.',
      'this strategy'
    );
  }
  const onCandleIdx = maskedSource.indexOf('event.onCandle');
  if (onCandleIdx < 0) {
    console.error('ERROR: No event.onCandle found in .qs source');
    process.exit(1);
  }
  if (maskedSource.indexOf('event.onCandle', onCandleIdx + 1) >= 0) {
    failConversion(
      'event.onCandle is registered more than once',
      'One bar handler per strategy is the portable shape; merge the handlers and re-convert.',
      'this strategy'
    );
  }

  const preLoop = source.substring(0, onCandleIdx);

  // ── Top-level pass-through ────────────────────────────────────────────
  // Everything that is valid JavaScript passes through unchanged — including the
  // mode/broker/candles declarations, which the generated file executes. This
  // handles const/let/var, destructuring, functions, console.log, etc. without
  // a per-construct rule.
  let topLevel = preLoop;
  // Cross-timeframe feeds first: data.loadCandles() declarations are lifted out
  // and re-emitted by the generator as aligned secondary series.
  const extracted = extractDataLoadCalls(preLoop, source);
  result.feeds = extracted.feeds;
  topLevel = extracted.stripped;
  // The only rewrite a declaration can still need is a terminator: QuantScript
  // allows semicolons to be optional, and JavaScript's ASI would otherwise glue the
  // call onto a following line starting with ( [ ` / + -.
  for (const decl of Object.values(result.decls)) {
    if (!decl.terminated) {
      topLevel = topLevel.replace(decl.statement, () => `${decl.statement};`);
    }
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
  // chart.* is NOT stripped any more: the generated file binds `chart` to a
  // catch-all no-op stub, so the calls pass through and simply do nothing.
  // Clean up excessive blank lines left by lifting out feed declarations
  topLevel = topLevel.replace(/\n{3,}/g, '\n\n').trim();
  result.topLevel = topLevel;

  // ── Main loop body ─────────────────────────────────────────────────────
  // Structural extraction on the mask: find event.onCandle's call parens,
  // verify the single (name) => { ... } argument, brace-match the body.
  // A greedy regex-to-EOF would swallow any code after the registration.
  const skipWs = (s, i) => { while (i < s.length && /\s/.test(s[i])) i++; return i; };
  const callParen = skipWs(maskedSource, onCandleIdx + 'event.onCandle'.length);
  if (maskedSource[callParen] !== '(') {
    failConversion('event.onCandle is not a call', 'Expected the shape: event.onCandle((candle) => { ... });', 'this strategy');
  }
  const callClose = findClosingPair(maskedSource, callParen);
  if (callClose < 0) {
    failConversion('the event.onCandle(...) call never closes', 'Check the parentheses around the handler registration.', 'this strategy');
  }
  if (!/^\s*;?\s*$/.test(maskedSource.slice(callClose + 1))) {
    const firstTrailing = source.slice(callClose + 1).replace(/^\s*;/, '').split('\n').find(l => l.trim()) || '';
    failConversion(
      `code follows the event.onCandle(...) registration: \`${firstTrailing.trim().slice(0, 60)}\``,
      'The ported bar loop ends at the handler. Move that code above the registration (or inside the handler) and re-convert.',
      'this strategy'
    );
  }
  let p = skipWs(maskedSource, callParen + 1);
  if (maskedSource[p] !== '(') {
    failConversion(
      'event.onCandle takes a single arrow function',
      'Expected the shape: event.onCandle((candle) => { ... });',
      'this strategy'
    );
  }
  const paramClose = findClosingPair(maskedSource, p);
  if (paramClose < 0) {
    failConversion('the handler parameter list never closes', 'Check the parentheses of (candle).', 'this strategy');
  }
  const paramName = maskedSource.slice(p + 1, paramClose).trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(paramName)) {
    failConversion(
      `the onCandle parameter list is \`${paramName || '(empty)'}\``,
      'The handler must take a single named parameter, e.g. event.onCandle((candle) => { ... }) or event.onCandle((c) => { ... }).',
      'this strategy'
    );
  }
  // The generated per-bar statements (Object.assign / setBarTime / beginBar)
  // and the loop header read these names in the same block, so a parameter
  // alias with one of these names would TDZ-break or shadow the loop itself.
  const PORT_LOOP_NAMES = new Set(['candles', '__bar', '__lastConfirmed', '__feedFrame', 'logger', 'simBroker', 'getIntrabars']);
  if (PORT_LOOP_NAMES.has(paramName)) {
    failConversion(
      `the onCandle parameter is named \`${paramName}\`, which the generated bar loop owns`,
      'Rename the parameter (e.g. "c" or "candle") in the .qs and re-convert.',
      'this strategy'
    );
  }
  result.candleParam = paramName;
  p = skipWs(maskedSource, paramClose + 1);
  if (maskedSource.slice(p, p + 2) !== '=>') {
    failConversion('expected `=>` after (candle)', 'The handler must be an arrow function.', 'this strategy');
  }
  p = skipWs(maskedSource, p + 2);
  if (maskedSource[p] !== '{') {
    failConversion('the onCandle handler needs a block body', 'Expected (candle) => { ... } — expression bodies are not portable.', 'this strategy');
  }
  const bodyClose = findClosingPair(maskedSource, p);
  if (bodyClose < 0) {
    failConversion('the onCandle body braces never balance', 'Check the braces inside the handler.', 'this strategy');
  }
  if (maskedSource.slice(bodyClose + 1, callClose).trim() !== '') {
    failConversion(
      'unexpected content between the handler body and the closing paren of event.onCandle',
      'Expected the shape: event.onCandle((candle) => { ... });',
      'this strategy'
    );
  }
  result.loopBody = source.slice(p + 1, bodyClose);
  // Line number in the .qs of the line the body starts on, so diagnostics can
  // report source-absolute lines instead of offsets into the extracted handler.
  result.loopBodyLineOffset = source.slice(0, p + 1).split('\n').length;

  // A data.* call that survived extraction isn't the portable shape (nested in a
  // function, or declared after event.onCandle) — passing it through verbatim
  // would only fail at run time, with no hint of what the .qs meant.
  const residual = maskNonCode(result.topLevel + '\n' + result.loopBody);
  if (/\bdata\.[A-Za-z_$]/.test(residual)) {
    failConversion(
      'a data.loadCandles() declaration was not recognised',
      `Only a top-level, column-0 declaration is portable:  var NAME = data.loadCandles({ ... });  before event.onCandle.`
    );
  }

  return result;
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 2: TRANSFORM — minimal mechanical transforms on loop body
// ═════════════════════════════════════════════════════════════════════════════

function transformLoopBody(body, bodyLineOffset = 1, candleParam = 'candle') {
  let out = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // ── Scope-aware structural edits ───────────────────────────────────────
  // Edit positions come from the masked copy, so identifiers inside strings
  // and comments are never touched. Edits apply right-to-left so indices
  // stay valid. A bare `return;` at bar scope means "skip to the next bar",
  // so it becomes a labeled continue that reaches the bar loop even from
  // inside nested for/while loops. A `return` inside a nested function
  // (callback, helper) belongs to that function and stays untouched — the
  // old blind replace produced a SyntaxError there, or continued the wrong
  // loop. Returning a VALUE at bar scope has no for-loop meaning: refuse.
  const masked = maskNonCode(out);
  const fnScopes = functionScopes(masked);
  const inFunction = (pos) => fnScopes.some(s => pos > s.open && pos < s.close);

  const edits = [];
  for (const m of masked.matchAll(/\breturn\b/g)) {
    const pos = m.index;
    if (inFunction(pos)) continue;
    let j = pos + 6;
    while (j < masked.length && (masked[j] === ' ' || masked[j] === '\t')) j++;
    const bare = j >= masked.length || masked[j] === ';' || masked[j] === '\n';
    if (!bare) {
      failConversion(
        `the bar handler returns a value: \`${out.slice(pos, pos + 50).split('\n')[0].trim()}\``,
        'A bare `return;` ports to `continue __barLoop;`, but returning a value from the bar handler has no .mjs meaning. Run this .qs through the CLI instead.',
        'this strategy'
      );
    }
    edits.push({ start: pos, end: pos + 6, text: 'continue __barLoop' });
  }
  for (const m of masked.matchAll(/\bcandleIndex\b/g)) {
    edits.push({ start: m.index, end: m.index + 11, text: '__bar' });
  }
  edits.sort((a, b) => b.start - a.start);
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

  // ── ta.* calls pass through UNCHANGED ───────────────────────────────────
  // The streaming TA wrapper (createStreamingTA) mirrors the QuantScript
  // interpreter's ta.* API, so no transformation is needed.

  // ── chart.* passes through to the no-op chart stub ───────────────────
  // Nothing is removed: `chart` is a Proxy-backed stub, so every chart.* name
  // exists, accepts any arguments and returns null like the interpreter's own.

  // ── strategy.setStatus() passes through to the strategy shim ─────────
  // The call itself is left in place; `strategy.setStatus()` routes the text to
  // the journal at full level. Stripping was unreliable anyway — it only matched a
  // call that occupied one whole line — and it deleted strategy-authored code.

  // Warn when the handler gates on a predicate a backtest cannot exercise. The
  // generated loop rebuilds candle.is* faithfully (see __lastConfirmed), and in a
  // backtest every bar is confirmed — so isLive holds only on the FINAL bar and
  // isHistory on all the others. That matches what the .qs does, but a gate on it
  // silently stops a port from trading at all. Runs on the mask, so commented-out
  // occurrences cannot trigger it.
  const degenerate = [...masked.matchAll(new RegExp('\\b(?:candle' + (candleParam !== 'candle' ? '|' + candleParam : '') + ')\\.is(Live|History|Forming|New)\\b', 'g'))];
  if (degenerate.length > 0) {
    const flags = [...new Set(degenerate.map(m => m[0]))].join(', ');
    const at = [...new Set(degenerate.map(m => bodyLineOffset + out.slice(0, m.index).split('\n').length - 1))];
    console.warn(`qs2mjs: WARNING — ${basename(inputPath)}:${at.length > 1 ? `lines ${at.join(', ')}` : `line ${at[0]}`} uses ${flags}.`);
    console.warn('  In a backtest no bar is forming: candle.isLive is true only on the FINAL bar and');
    console.warn('  candle.isHistory on all the others. A gate like `if (!candle.isLive) return;` therefore');
    console.warn('  skips every bar — identically in the .qs. These predicates are live/forwardtest');
    console.warn('  constructs; the port reproduces them for parity, not to enable trading.');
  }

  // A stateful ta.* call that may not run on every bar silently diverges: the
  // interpreter replays bars 0..N into the indicator when its call site first
  // runs and catches up across skipped bars, while createStreamingTA only
  // advances on the bars where the call executes. Warn on the mask so comments
  // cannot trigger it, and skip calls inside nested functions (when a helper
  // runs is decided by its call sites, not its body).
  const divergentTa = replayDivergentTaCalls(masked);
  if (divergentTa.length > 0) {
    const names = [...new Set(divergentTa.map(c => c.name))].map(n => `ta.${n}`).join(', ');
    const at = [...new Set(divergentTa.map(c => bodyLineOffset + masked.slice(0, c.pos).split('\n').length - 1))];
    console.warn(`qs2mjs: WARNING — ${basename(inputPath)}:${at.length > 1 ? `lines ${at.join(', ')}` : `line ${at[0]}`} calls ${names} on bars the port may skip.`);
    console.warn('  The interpreter replay-seeds a ta.* indicator from bar 0 the first time its call site');
    console.warn('  runs and catches up across skipped bars; createStreamingTA only advances on bars where');
    console.warn('  the call runs. A ta.* call inside an if/ternary/loop, or after a conditional `return;`,');
    console.warn('  therefore prints different values in the .mjs port. For parity, call ta.* above the');
    console.warn('  gate/branch so it runs on every bar.');
  }

  // ── console.journal → emitJournal (QS builtin → standalone helper) ─────
  out = out.replace(/\bconsole\.journal\(/g, 'emitJournal(');

  // ── Clean up blank lines left by feed decl lifting ─────────────────────
  out = out.replace(/\n{3,}/g, '\n\n');

  // Everything else passes through UNCHANGED:
  // - trade.* stays as-is (SimBroker's trade namespace mirrors the builtin API)
  // - trade.symbolInfo() stays (it returns the canonical QS shapes)
  // - let close = candle.close stays (harmless shadow of a field name)
  // - The bar loop is labeled __barLoop with index __bar, so user code keeps its
  //   own loop variables without colliding with the bar index

  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 3: GENERATOR — assemble .mjs using SimBroker
// ═════════════════════════════════════════════════════════════════════════════

function generateMjs(parsed, runsDir) {
  const { scriptName, topLevel, loopBody, inputs, feeds = [] } = parsed;

  // Transform the loop body (minimal transforms only)
  const transformedBody = transformLoopBody(loopBody, parsed.loopBodyLineOffset ?? 1, parsed.candleParam ?? 'candle');

  // ── Build ta.* import ──────────────────────────────────────────────────
  // Use the streaming TA wrapper that mirrors the QuantScript interpreter's API
  const taImport = `import { createStreamingTA } from '@quantscript/ta';`;

  // ── Streaming TA instance ─────────────────────────────────────────────
  // The ta.* wrapper mirrors the QuantScript interpreter's API
  const taInstance = `const ta = createStreamingTA();`;

  // Nothing about the harness is baked in here: the candles() declaration decides
  // which loader, symbol, resolution and data dir the run uses, and broker()
  // decides the whole SimEngine config. Both are executed by the generated file
  // (see HARNESS_DECL_SHIM_TEMPLATE), so a port can never run a config its .qs
  // never declared, and never silently invent a default for one it omitted.

  // ── Source strategy identity (embedded in the run.manifest journal event) ──
  const sourcePath = inputPath.replace(/\\/g, '/');
  const portPath = (outputPath || inputPath.replace(extname(inputPath), '.mjs')).replace(/\\/g, '/');
  // Default journal dir: a `runs/` subfolder next to the input .qs (overridable via --runs-dir)
  const defaultRunsDir = join(dirname(inputPath), 'runs').replace(/\\/g, '/');

  // ── Assemble the .mjs ─────────────────────────────────────────────────
  const parts = [];

  // 1. Header
  parts.push(`// ─────────────────────────────────────────────────────────────────────────────`);
  parts.push(`// ${scriptName} — .mjs port (auto-generated by qs2mjs)`);
  parts.push(`// ─────────────────────────────────────────────────────────────────────────────`);
  parts.push(``);

  // 2. Imports
  // Both file loaders are always imported: candles() picks the adapter at run
  // time, so the port cannot know which one it needs any earlier than that.
  // confirmedCandleCount is the same function the interpreter uses to place the
  // live edge (interpreter.ts advanceFrameState), so the ported candle.is* flags
  // agree with the .qs by construction rather than by a second implementation.
  const dataFunctions = ['fetchCandlesFromParquet', 'fetchCandlesFromCsv', 'confirmedCandleCount', 'resolveSymbol'];
  for (const feed of feeds) {
    if (!dataFunctions.includes(feed.loader)) dataFunctions.push(feed.loader);
  }
  parts.push(`import { join, dirname, isAbsolute } from 'path';`);
  parts.push(`import { fileURLToPath } from 'url';`);
  parts.push(`import { existsSync, readdirSync } from 'fs';`);
  parts.push(`import { ${dataFunctions.join(', ')} } from '@quantscript/data';`);
  // The harness shims reuse the interpreter's own declaration rules — the alias
  // map, the key sets it reads, and its field mappers — so a port resolves symbol,
  // resolution and broker config exactly the way the .qs does. No second copy.
  const langImports = [
    'applyDeclAliases', 'dataConfigFromFields', 'simEngineConfigFromFields',
    'CANDLES_DECL_KEYS', 'BROKER_DECL_KEYS', 'BROKER_CONFIG_KEYS',
    'parseTimeframeToSeconds',
    'prepareSymbolInstruments', 'assertRunSymbolsKnown',
  ];
  if (feeds.length > 0) {
    // Feed alignment comes from the same functions the interpreter calls — a
    // ported feed must go stale or become visible at exactly the bar the .qs does.
    langImports.push('matchSecondaryIndices', 'buildFillMask', 'normalizeFeedOptions');
  }
  parts.push(`import { ${langImports.join(', ')} } from '@quantscript/lang';`);
  parts.push(taImport);
  parts.push(`import { SimBroker, buildReport } from '@quantscript/sim-broker';`);
  parts.push(`import { RunLogger, JsonlSink } from '@quantscript/journal';`);
  parts.push(``);
  // Project root: nearest ancestor of this script containing package.json —
  // resolves to the quantscript-lang repo root regardless of the CWD at run time,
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
    .replace(/__RUNS_DIR__/g, () => runsDir || defaultRunsDir));
  parts.push(``);

  // 4. Helpers
  parts.push(HELPERS_TEMPLATE);
  parts.push(``);

  // 4b. Runtime services the .qs can reach from anywhere, so they must exist
  // before the top-level statements below run: in .qs those statements execute
  // after builtins are registered, and ta.* / chart.* / Math.* are builtins.
  // All three are dependency-free, unlike `logger`/`SYMBOL`/`TIMEFRAME`, which
  // cannot move up here because they read what the declarations below record.
  parts.push(`// ── Streaming TA (mirrors QuantScript interpreter's ta.* API) ─────────────────`);
  parts.push(taInstance);
  // Catch-all stub: any chart.* (and chart.label.*) name exists, takes any
  // arguments and returns null — matching the interpreter, whose chart.plot and
  // chart.fill handlers return qsNull(). This is why chart.* needs no textual
  // strip, which only ever worked on single-line calls.
  parts.push(`const chart = new Proxy({}, { get: () => () => null });  // no-op chart stub for .mjs port`);
  parts.push(``);
  parts.push(MATH_SHIM_TEMPLATE);
  parts.push(``);

  // 5. Declaration shims + top-level statements (pass-through from .qs)
  parts.push(MODE_SHIM_TEMPLATE);
  parts.push(``);
  parts.push(HARNESS_DECL_SHIM_TEMPLATE);
  parts.push(``);
  parts.push(`// ── Top-level statements (from .qs) ─────────────────────────────────────────────`);
  parts.push(`// trade and strategy are bound in main() once SimBroker exists; module scope lets`);
  parts.push(`// top-level helper functions reach them the same way event.onCandle does.`);
  parts.push(`let trade = null;`);
  parts.push(`// strategy.* introspection — strategy-scoped view of the strategy's own`);
  parts.push(`// entities/account. SimBroker is single-strategy, so it coincides with trade.*.`);
  parts.push(`// setStatus is the .qs live status line: no chart exists here, so the text`);
  parts.push(`// goes to the journal instead of being dropped. Consecutive duplicates are`);
  parts.push(`// skipped because unguarded per-bar calls would otherwise dominate a full journal,`);
  parts.push(`// and it is gated on JSONL_LEVEL the same way the console.log hook above is.`);
  parts.push(`let __strategyStatus = null;`);
  parts.push(`const strategy = {`);
  parts.push(`  account: () => trade.account(),`);
  parts.push(`  positions: (filter) => trade.positions(filter),`);
  parts.push(`  orders: (filter) => trade.orders(filter),`);
  parts.push(`  fills: () => trade.fills(),`);
  parts.push(`  setStatus(msg) {`);
  parts.push(`    const s = String(msg);`);
  parts.push(`    if (__strategyStatus === s) return;`);
  parts.push(`    __strategyStatus = s;`);
  parts.push(`    if (JSONL_LEVEL === 'full') logger.emit('strategy.status', 'INFO', 'strategy', { message: s });`);
  parts.push(`  },`);
  parts.push(`};`);
  parts.push(`const SOURCE_STRATEGY = '${sourcePath}';`);
  parts.push(`const PORT_FILE = '${portPath}';`);
  if (topLevel.trim()) {
    parts.push(topLevel);
  }
  parts.push(``);
  parts.push(`// ── What the declarations above recorded ────────────────────────────────────────`);
  parts.push(`if (__modeDecl === null) throw new Error('no mode() statement ran — the port needs mode({ type: "backtest", name: "..." }) at top level, before event.onCandle');`);
  parts.push(`if (__brokerCfg === null) throw new Error('no broker() statement ran — the port needs broker({ adapter: "sim", config: { ... } }) at top level, before event.onCandle');`);
  parts.push(`if (__candlesCfg === null) throw new Error('no candles() statement ran — the port needs candles({ adapter: "parquet", symbol: "...", resolution: "..." }) at top level, before event.onCandle');`);
  // Identity read back from the mode() declaration that just executed above.
  parts.push(`const STRATEGY_NAME = __modeDecl.script_name;`);
  parts.push(`const _runHash = Date.now().toString(36).slice(-6).padStart(6, '0');`);
  parts.push(`const JOURNAL_NAME = getArg('journal-name', STRATEGY_NAME.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '_' + _runHash + '.jsonl');`);
  parts.push(``);
  parts.push(HARNESS_CONFIG_TEMPLATE);
  parts.push(``);

  // 6. Journal setup
  parts.push(JOURNAL_TEMPLATE);
  parts.push(``);

  // 7. (Streaming TA and the chart stub moved up to step 4b, ahead of the
  // pass-through statements that may call them.)

  // 8. Main function
  parts.push(`// ── Main ────────────────────────────────────────────────────────────────────`);
  parts.push(`async function main() {`);
  parts.push(`  const startTime = performance.now();`);
  // Canonical symbol boundary — the same validation the CLI/interpreter runs:
  // install candles({ instruments }) definitions, then refuse an unknown
  // tradable symbol before any data load or broker call.
  parts.push(`  prepareSymbolInstruments(__candlesCfg.instruments);`);
  parts.push(`  assertRunSymbolsKnown({ mode: 'backtest', primarySymbol: SYMBOL });`);
  parts.push(``);

  // 9. Data loading — one block, configured by candles() + broker fill_timeframe
  parts.push(DATA_LOAD_TEMPLATE);
  parts.push(``);

  // 10. Secondary feeds (data.loadCandles) — loaded and aligned once, before the loop
  if (feeds.length > 0) {
    parts.push(`  // Current primary bar index — the feed getters below read their aligned`);
    parts.push(`  // columns at this frame, mirroring the interpreter's per-frame advance.`);
    parts.push(`  let __feedFrame = -1;`);
    parts.push(`  const __secondaryFeedsManifest = [];`);
    parts.push(``);
    for (const feed of feeds) {
      parts.push(generateFeedBlock(feed));
      parts.push(``);
    }
  }

  // 11. SimBroker setup (replaces BrokerView + SimEngine + spread model)
  parts.push(`  // ── SimBroker Setup ─────────────────────────────────────────────────────`);
  parts.push(`  // config comes straight from broker(): SimEngine spreads the platform defaults`);
  parts.push(`  // under it and resolves execution_strategy plus the fee/fill/margin overrides`);
  parts.push(`  // itself — the same path a .qs run through the CLI takes.`);
  parts.push(`  const simBroker = new SimBroker({ symbol: SYMBOL, config: __brokerCfg });`);
  parts.push(`  simBroker.setRunLogger(logger);`);
  parts.push(`  trade = simBroker.trade;`);
  parts.push(``);

  // 12. Main loop
  parts.push(`  // ── Main Loop ───────────────────────────────────────────────────────────`);
  // The interpreter's live edge, computed the same way it computes it. A file
  // adapter never marks a bar incomplete, so this is the last bar: candle.isLive
  // holds once, and isHistory on every bar before it.
  parts.push(`  const __lastConfirmed = confirmedCandleCount(candles) - 1;`);
  parts.push(``);
  parts.push(`  __barLoop: for (let __bar = 0; __bar < candles.length; __bar++) {`);
  parts.push(`    const candle = candles[__bar];`);
  // Rebuild the per-frame predicates the interpreter injects onto `candle`
  // (interpreter.ts advanceFrameState). Without these a port reads a plain
  // data object and `candle.isLive` is silently undefined, which inverts any
  // gate written on it. Assigned in place so the loop allocates nothing extra.
  parts.push(`    Object.assign(candle, {`);
  parts.push(`      isFirst: __bar === 0,`);
  parts.push(`      isLast: __bar === candles.length - 1,`);
  parts.push(`      isConfirmed: true,`);
  parts.push(`      isForming: false,`);
  parts.push(`      isNew: false,`);
  parts.push(`      isHistory: __bar < __lastConfirmed,`);
  parts.push(`      isLive: __bar === __lastConfirmed,`);
  parts.push(`    });`);
  parts.push(`    logger.setBarTime(candle.time);`);
  if (feeds.length > 0) parts.push(`    __feedFrame = __bar;`);
  parts.push(`    simBroker.beginBar(candle, __bar, getIntrabars ? getIntrabars(candle) : undefined);`);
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
  parts.push(OUTPUT_TEMPLATE.replace(/__INPUTS_META__/g, () => inputsMetaJson));
  parts.push(``);

  // 14. JSONL output
  parts.push(JSONL_TEMPLATE
    .replace(/__INPUTS_META__/g, () => inputsMetaJson)
    .replace(/[ \t]*__SECONDARY_FEEDS__\n/, feeds.length > 0
      ? `    secondaryFeeds: __secondaryFeedsManifest,\n`
      : ''));

  parts.push(`}`);
  parts.push(``);
  parts.push(`main().catch(err => {`);
  parts.push(`  console.error('Fatal error:', err);`);
  parts.push(`  process.exit(1);`);
  parts.push(`});`);
  parts.push(``);

  const mjs = parts.join('\n');
  // Proved against the assembled text, so nothing about the port's own names is
  // hard-coded here.
  assertNoNameCollisions({ mjs, topLevel, feeds });
  return mjs;
}

// ═════════════════════════════════════════════════════════════════════════════
// SECONDARY FEED CODEGEN — one data.loadCandles() declaration
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Emit the generated .mjs code for one secondary feed, placed inside main()
 * after the primary candles have loaded:
 *
 *   1. Load the feed with the same @quantscript/data loader the primary candles()
 *      uses, resolving `file` against this script's folder (the .qs semantics).
 *   2. Evaluate the declaration's callback once per secondary bar with its OWN
 *      streaming TA instance — ta.* keys state by (function, length), so sharing
 *      the primary `ta` would collide (ta.ema(close, 25) on 1h vs on 5m).
 *   3. Align the result onto the primary timeline with the interpreter's own
 *      functions (matchSecondaryIndices + buildFillMask + normalizeFeedOptions).
 *   4. Expose the feed as an object whose getters read the aligned column at the
 *      primary bar currently being processed.
 *
 * @param {object} feed Descriptor from parseFeedDeclaration()
 */
function generateFeedBlock(feed) {
  const v = feed.varName;
  const P = `__${v}`;
  const L = [];
  const fromExpr = feed.from !== undefined ? String(feed.from) : 'fromTime';
  const toExpr = feed.to !== undefined ? String(feed.to) : 'toTime';

  L.push(`  // ── Secondary feed '${v}': ${feed.symbol} ${feed.resolution} (${feed.adapter}) ────`);
  L.push(`  // Declared in the .qs as data.loadCandles(). A relative "file" path resolves`);
  L.push(`  // against this script's own folder, like it does in the .qs — not the run's CWD.`);
  L.push(`  const ${P}_file = (() => { const f = ${JSON.stringify(feed.file)}; return isAbsolute(f) ? f : join(__scriptDir, f); })();`);
  L.push(`  const ${P}_series = await ${feed.loader}({`);
  L.push(`    filePath: ${P}_file, symbol: ${JSON.stringify(feed.symbol)}, timeframe: ${JSON.stringify(feed.resolution)},`);
  L.push(`    from: ${fromExpr}, to: ${toExpr},`);
  L.push(`  });`);
  L.push(`  let ${P}_bars = ${P}_series.candles;`);
  L.push(`  if (${P}_series.timeframe !== ${JSON.stringify(feed.resolution)}) {`);
  L.push(`    throw new Error(\`Secondary feed '${v}': declared ${feed.resolutionKey}: "${feed.resolution}" but \${${P}_file} delivered \${${P}_series.timeframe} bars\`);`);
  L.push(`  }`);
  if (feed.bars !== undefined) {
    L.push(`  if (${P}_bars.length > ${feed.bars}) ${P}_bars = ${P}_bars.slice(${P}_bars.length - ${feed.bars});`);
  }
  L.push(`  if (${P}_bars.length === 0) {`);
  L.push(`    throw new Error(\`Secondary feed '${v}': no ${feed.symbol} ${feed.resolution} bars in \${${P}_file} for this window\`);`);
  L.push(`  }`);
  L.push(``);

  for (const f of feed.fields) {
    L.push(`  const ${P}_${f.name} = new Array(${P}_bars.length);`);
  }
  if (feed.rawColumns) {
    L.push(`  for (let __n = 0; __n < ${P}_bars.length; __n++) {`);
    for (const f of feed.fields) {
      L.push(`    ${P}_${f.name}[__n] = ${P}_bars[__n].${f.column};`);
    }
    L.push(`  }`);
  } else {
    L.push(`  const ${P}_ta = createStreamingTA();  // separate state: ta.* keys must not collide with the primary series`);
    L.push(`  for (let __n = 0; __n < ${P}_bars.length; __n++) {`);
    L.push(`    const ${feed.paramName} = ${P}_bars[__n];`);
    L.push(`    const ta = ${P}_ta;`);
    for (const f of feed.fields) {
      L.push(`    ${P}_${f.name}[__n] = ${f.expr};`);
    }
    L.push(`  }`);
  }
  L.push(``);

  L.push(`  // Closed-bar visibility + fill semantics, computed once for the whole window`);
  L.push(`  // with the same functions the interpreter uses (feed-accessor.ts).`);
  L.push(`  const ${P}_opts = normalizeFeedOptions(${JSON.stringify(feed.alignOptions)});`);
  L.push(`  const ${P}_matched = matchSecondaryIndices(`);
  L.push(`    ${P}_bars.map(__b => __b.time), parseTimeframeToSeconds(${JSON.stringify(feed.resolution)}),`);
  L.push(`    candles.map(__b => __b.time), parseTimeframeToSeconds(TIMEFRAME),`);
  L.push(`    ${P}_opts.lookahead,`);
  L.push(`  );`);
  L.push(`  const ${P}_visible = buildFillMask(${P}_matched, ${P}_opts);`);
  for (const f of feed.fields) {
    L.push(`  const __aligned_${v}_${f.name} = new Array(candles.length).fill(NaN);`);
    L.push(`  for (let __k = 0; __k < candles.length; __k++) {`);
    L.push(`    if (${P}_visible[__k]) __aligned_${v}_${f.name}[__k] = ${P}_${f.name}[${P}_matched[__k]];`);
    L.push(`  }`);
  }
  L.push(`  const ${v} = {`);
  for (const f of feed.fields) {
    L.push(`    get ${f.name}() { return __aligned_${v}_${f.name}[__feedFrame]; },`);
  }
  L.push(`  };`);
  L.push(`  __secondaryFeedsManifest.push({`);
  L.push(`    varName: ${JSON.stringify(v)}, adapter: ${JSON.stringify(feed.adapter)}, file: ${P}_file,`);
  L.push(`    symbol: ${JSON.stringify(feed.symbol)}, timeframe: ${JSON.stringify(feed.resolution)},`);
  L.push(`    bars: ${P}_bars.length, fields: ${JSON.stringify(feed.fields.map(f => f.name))},`);
  L.push(`  });`);
  L.push(`  console.log(\`  Secondary feed '${v}': \${${P}_bars.length} ${feed.resolution} bars (${feed.symbol}) from \${${P}_file}\`);`);

  return L.join('\n');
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
// symbol / timeframe / data dir are resolved further down: candles() declares them
// and --symbol / --timeframe / --data-dir / --fill-dir override them per run.
// Backtest window: both ends are required. A half-invented window would make two
// runs of the same port incomparable, so neither end has a default.
const FROM_MONTH = getArg('from', null);
const TO_MONTH   = getArg('to', null);
// Journal runs dir — relative paths resolve against ROOT, absolute paths are used as-is.
const RUNS_DIR_RAW = getArg('runs-dir', '__RUNS_DIR__');
const RUNS_DIR = isAbsolute(RUNS_DIR_RAW) ? RUNS_DIR_RAW : join(ROOT, RUNS_DIR_RAW);
const QUIET      = hasFlag('quiet');
const WRITE_JSONL = hasFlag('jsonl');
const JSONL_LEVEL = getArg('jsonl-level', hasFlag('jsonl-full') ? 'full' : hasFlag('jsonl-trades') ? 'trades' : 'summary');
const SNAPSHOT_FREQ = getArg('snapshot-freq', 'monthly');  // 'daily' or 'month'`;

const MODE_SHIM_TEMPLATE = `// ── mode() declaration ──────────────────────────────────────────────────────
// The .qs mode({...}) statement below is ordinary JavaScript, so the port runs
// it instead of a scraped copy: script identity comes from the source. mode is
// a reserved QuantScript keyword, so no strategy code can shadow this binding.
let __modeDecl = null;
function mode(decl) {
  if (__modeDecl !== null) throw new Error('mode() declared twice — the port accepts exactly one mode() statement');
  if (decl === null || typeof decl !== 'object' || Array.isArray(decl)) {
    throw new Error('mode() must take a single object literal: mode({ type: "backtest", name: "..." })');
  }
  // Aliases come from @quantscript/lang — the same table the CLI resolves
  // declarations through. Restating it here is how the port came to reject
  // mode({ mode_type: ... }), which the platform accepts (mode_type -> type).
  const fields = applyDeclAliases(decl);
  if (Object.keys(fields).length !== Object.keys(decl).length) {
    throw new Error('mode() declares two spellings of the same field (e.g. both "name" and "script_name")');
  }
  for (const key of Object.keys(fields)) {
    if (key !== 'type' && key !== 'script_name') {
      throw new Error('mode() field "' + key + '" is not supported by the .mjs port (known: type, script_name)');
    }
  }
  // This file IS a backtest harness: forwardtest/live need the interpreter's
  // broker wiring, so honouring the declaration means refusing the others.
  const type = typeof fields.type === 'string' ? fields.type.toLowerCase() : fields.type;
  if (type !== 'backtest') {
    throw new Error('mode({ type: ' + JSON.stringify(type === undefined ? null : type) + ' }) — a .mjs port only runs type: "backtest". ' +
      'Run the .qs through the CLI (node packages/lang/dist/cli/index.js run1 ...) for live/forwardtest.');
  }
  if (typeof fields.script_name !== 'string' || fields.script_name.trim() === '') {
    throw new Error('mode() must declare a non-empty script_name (or name) — the run journal is named from it');
  }
  __modeDecl = { type: type, script_name: fields.script_name };
}`;

// The broker()/candles() shims. Which keys exist and what they mean is the
// platform's business — the alias map, the key sets and the field mappers are
// imported from @quantscript/lang — so the port holds no second copy of those
// rules. What is ours is which of the declared knobs a standalone run can serve.
const HARNESS_DECL_SHIM_TEMPLATE = `// ── broker() / candles() declarations ───────────────────────────────────────
// The .qs broker({...}) and candles({...}) statements below are ordinary
// JavaScript, so the port runs them instead of a scraped copy: the harness is
// built from the declaration itself. broker and candles are reserved QuantScript
// keywords, so no strategy code can shadow these bindings.

// Canonical field name for one spelling, via the interpreter's own alias map.
function __canonicalField(spelling) {
  const keys = Object.keys(applyDeclAliases({ [spelling]: 0 }));
  return keys.length === 1 ? keys[0] : spelling;
}
// Alias the declared fields, and refuse two spellings of the same field — keeping
// whichever came last would pick a bar size or a capital figure at random.
function __aliasedFields(decl, label) {
  const fields = {};
  const seen = {};
  for (const [spelling, value] of Object.entries(decl)) {
    const key = __canonicalField(spelling);
    if (seen[key] !== undefined && seen[key] !== spelling) {
      throw new Error(label + ' declares "' + spelling + '" and "' + seen[key] + '" — two spellings of the same field');
    }
    seen[key] = spelling;
    fields[key] = value;
  }
  return fields;
}
function __plainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

let __brokerCfg = null;      // SimEngine config resolved from broker()
let __candlesCfg = null;     // data config resolved from candles()
let __fillTimeframe = null;  // broker fill_timeframe — a data-loading axis, not an engine one

function broker(decl) {
  if (__brokerCfg !== null) throw new Error('broker() declared twice — the port accepts exactly one broker() statement');
  if (!__plainObject(decl)) {
    throw new Error('broker() must take a single object literal: broker({ adapter: "sim", config: { initial_capital: 10000, spread: 0.35 } })');
  }
  const fields = __aliasedFields(decl, 'broker()');
  for (const key of Object.keys(fields)) {
    if (!BROKER_DECL_KEYS.includes(key)) {
      throw new Error('broker() field "' + key + '" is not one the platform reads (known: ' + BROKER_DECL_KEYS.join(', ') + ')');
    }
  }
  // A .mjs port is a self-contained simulation: no live account to open into.
  if (fields.saved !== undefined) {
    throw new Error('broker({ saved: ... }) selects a stored live-broker account — a .mjs port runs broker({ adapter: "sim", ... }) only');
  }
  for (const cred of ['email', 'password', 'token', 'login']) {
    if (fields[cred] !== undefined) {
      throw new Error('broker() "' + cred + '" is a live-broker credential — a .mjs port runs broker({ adapter: "sim", ... }) only');
    }
  }
  if (fields.position_mode !== undefined) {
    throw new Error('broker() "position_mode" is an account constraint checked against a live broker; a .mjs port nets or hedges according to config.execution_strategy');
  }
  if (fields.adapter !== 'sim') {
    throw new Error('broker({ adapter: ' + JSON.stringify(fields.adapter ?? null) + ' }) — a .mjs port simulates, so it runs adapter: "sim" only. Use the .qs CLI for a live broker.');
  }
  if (decl.config !== undefined && !__plainObject(decl.config)) {
    throw new Error('broker() "config" must be an object literal: broker({ adapter: "sim", config: { initial_capital: 10000 } })');
  }
  // simEngineConfigFromFields is the interpreter's own mapper, so every axis it
  // reads reaches SimEngine here too (and it throws on the removed commission keys).
  __brokerCfg = simEngineConfigFromFields(fields);
  for (const key of Object.keys(decl.config ?? {})) {
    if (!BROKER_CONFIG_KEYS.includes(key)) {
      throw new Error('broker config key "' + key + '" is not one the platform reads (known: ' + BROKER_CONFIG_KEYS.join(', ') + ')');
    }
    if (key === 'allocated_capital') {
      throw new Error('broker config "allocated_capital" opens a virtual account in the interpreter; a .mjs port runs one strategy over the whole account — set config.initial_capital');
    }
  }
  // fill_timeframe decides which bars the run loads, not how the engine fills them:
  // the CLI reads it off the same config and fetches the fill series itself.
  __fillTimeframe = __brokerCfg.fillTimeframe ?? null;
  delete __brokerCfg.fillTimeframe;
}

function candles(decl) {
  if (__candlesCfg !== null) throw new Error('candles() declared twice — the port accepts exactly one candles() statement');
  if (!__plainObject(decl)) {
    throw new Error('candles() must take a single object literal: candles({ adapter: "parquet", symbol: "XAUUSD", resolution: "5m" })');
  }
  const fields = __aliasedFields(decl, 'candles()');
  for (const key of Object.keys(fields)) {
    if (!CANDLES_DECL_KEYS.includes(key)) {
      throw new Error('candles() field "' + key + '" is not one the platform reads (known: ' + CANDLES_DECL_KEYS.join(', ') + ')');
    }
  }
  // A standalone run gets its window from --from/--to months and its warmup from
  // the data on disk; a stream, poll or bar-count setting has nothing to mean here.
  for (const key of ['bars', 'from', 'from_timestamp', 'to', 'to_timestamp', 'stream', 'poll']) {
    if (fields[key] !== undefined) {
      throw new Error('candles() field "' + key + '" is a stream-warmup or CLI-range parameter — a .mjs port sets its window with --from/--to months');
    }
  }
  // dataConfigFromFields is the interpreter's own mapper (adapter → provider,
  // resolution → timeframe), so the port reads exactly the fields the .qs does.
  __candlesCfg = dataConfigFromFields(fields);
  if (__candlesCfg.provider === undefined) {
    throw new Error('candles() declares no adapter — a .mjs port reads local files: adapter: "parquet" or "csv"');
  }
  if (__candlesCfg.provider !== 'parquet' && __candlesCfg.provider !== 'csv') {
    throw new Error('candles({ adapter: ' + JSON.stringify(__candlesCfg.provider) + ' }) — a .mjs port reads local files only: adapter "parquet" or "csv". Use the .qs CLI for a network adapter.');
  }
}`;

// Everything the run needs from the two declarations above. CLI flags win over
// the declaration, which wins over the platform default — the same precedence the
// .qs CLI applies.
const HARNESS_CONFIG_TEMPLATE = `// ── Harness, read back from the declarations that just ran ──────────────────
const ADAPTER   = __candlesCfg.provider;
const SYMBOL    = getArg('symbol', __candlesCfg.symbol);
const TIMEFRAME = getArg('timeframe', __candlesCfg.timeframe);
if (typeof SYMBOL !== 'string' || SYMBOL === '') {
  throw new Error('candles() declares no symbol — pass --symbol <SYMBOL>');
}
if (typeof TIMEFRAME !== 'string' || TIMEFRAME === '') {
  throw new Error('candles() declares no resolution — pass --timeframe <TF>, e.g. 5m');
}
// candles() file / fill_file point at the data for this run; a relative path
// resolves against this script's folder, like it does in the .qs — not the CWD.
function __dataPath(p) { return isAbsolute(p) ? p : join(__scriptDir, p); }
// ── Which parquet store the OHLC comes from ──────────────────────────────────
// Two stores may exist. mybacktests/ohlc-dt is the demotrader broker feed — the tape a
// live deployment actually trades, including its ~1h daily maintenance break. It
// holds only XAUUSD 5m and BTCUSD 5m. mybacktests/ohlc is the longer-history store
// (XAUUSD back to 2020, plus 15m/1h and VIXY) on a continuous tape; the OSS repo
// ships it from the DemoTrader feed.
// Preference: explicit --data-dir, then candles() file, then ohlc-dt when it covers
// this symbol/timeframe/window, else ohlc. The winner is printed and recorded in
// run.manifest, because which store ran is part of a result's provenance — the
// stores can disagree on session boundaries and bar counts, which is enough to
// move a grid's intrabar touch behavior.
function __monthsBetween(fromYm, toYm) {
  const out = [];
  let y = parseInt(fromYm.slice(0, 4), 10), m = parseInt(fromYm.slice(5, 7), 10);
  const ty = parseInt(toYm.slice(0, 4), 10), tm = parseInt(toYm.slice(5, 7), 10);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(y + '-' + (m < 10 ? '0' + m : '' + m));
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}
function __storeCovers(dir, sym, tf, fromYm, toYm) {
  if (!existsSync(dir)) return false;
  const names = new Set(readdirSync(dir));
  const prefix = sym + '_' + tf + '_';
  let found = 0;
  names.forEach(n => { if (n.indexOf(prefix) === 0) found += 1; });
  if (found === 0) return false;
  if (!fromYm || !toYm) return true;   // no window declared: presence is all we can test
  const need = __monthsBetween(fromYm, toYm);
  for (const ym of need) { if (!names.has(prefix + ym + '.parquet')) return false; }
  return true;
}
function __pickParquetStore() {
  const dt = join(ROOT, 'mybacktests/ohlc-dt');
  const td = join(ROOT, 'mybacktests/ohlc');
  if (__storeCovers(dt, SYMBOL, TIMEFRAME, FROM_MONTH, TO_MONTH)) return dt;
  if (__storeCovers(td, SYMBOL, TIMEFRAME, FROM_MONTH, TO_MONTH)) return td;
  if (!QUIET) console.log('DATA: neither ohlc-dt nor ohlc covers ' + SYMBOL + ' ' + TIMEFRAME + ' '
    + (FROM_MONTH || '?') + '..' + (TO_MONTH || '?') + ' — using ohlc; expect missing months');
  return td;
}
const __dataDirArg = getArg('data-dir', null);
// A relative --data-dir resolves against ROOT, like --runs-dir does, so it means the
// same thing from any CWD.
const DATA_DIR = __dataDirArg !== null
  ? (isAbsolute(__dataDirArg) ? __dataDirArg : join(ROOT, __dataDirArg))
  : (__candlesCfg.file !== undefined ? __dataPath(__candlesCfg.file) : __pickParquetStore());
if (!QUIET) console.log('DATA: ' + DATA_DIR + ' | ' + SYMBOL + ' ' + TIMEFRAME + ' | ' + (FROM_MONTH || '?') + '..' + (TO_MONTH || '?'));
const FILL_TIMEFRAME = __fillTimeframe;
const FILL_DIR = getArg('fill-dir', __candlesCfg.fillFile !== undefined ? __dataPath(__candlesCfg.fillFile) : DATA_DIR);
const LOAD_CANDLES = ADAPTER === 'parquet' ? fetchCandlesFromParquet : fetchCandlesFromCsv;

// fill_timeframe must subdivide the primary resolution — the same check the
// interpreter makes, made here before any data is read.
const MAIN_BAR_SECONDS = parseTimeframeToSeconds(TIMEFRAME);
const FILL_BAR_SECONDS = FILL_TIMEFRAME ? parseTimeframeToSeconds(FILL_TIMEFRAME) : MAIN_BAR_SECONDS;
if (FILL_TIMEFRAME && (FILL_BAR_SECONDS >= MAIN_BAR_SECONDS || MAIN_BAR_SECONDS % FILL_BAR_SECONDS !== 0)) {
  throw new Error('broker fill_timeframe "' + FILL_TIMEFRAME + '" must be finer than and evenly divide the primary timeframe "' + TIMEFRAME + '"');
}`;

const MATH_SHIM_TEMPLATE = `// ── Math shim (mirrors QuantScript's Math.* builtins) ───────────────────────
// .qs code evaluates Math.* against the interpreter's builtins (packages/lang/
// src/builtins/math.ts), not against native JavaScript Math: round() takes a
// precision, log() takes a base, sqrt/log/log10/log2 return null off-domain,
// NaN/Infinity become null, and avg/sum/todegrees/toradians are QS-only. The
// shim shadows global Math at module scope and inherits the untouched native
// methods through its prototype.
const Math = (() => {
  const __native = globalThis.Math;
  const __m = Object.create(__native);
  const __toNum = (v) => {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v === null) return 0;
    return NaN;
  };
  // Native passthroughs: null-propagate and turn non-finite results into null.
  const __pass = (fn, args) => {
    const nativeArgs = [];
    for (const a of args) {
      if (a === null || a === undefined) return null;
      const t = typeof a;
      if (t !== 'number' && t !== 'string' && t !== 'boolean') return null;
      nativeArgs.push(a);
    }
    const r = fn.apply(null, nativeArgs);
    if (r === null || r === undefined) return null;
    if (typeof r === 'number') return Number.isFinite(r) ? r : null;
    return typeof r === 'string' || typeof r === 'boolean' ? r : null;
  };
  for (const name of [
    'abs', 'ceil', 'floor', 'sign',
    'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
    'exp', 'trunc', 'cbrt',
    'pow', 'atan2', 'min', 'max', 'hypot', 'random',
  ]) {
    __m[name] = (...args) => __pass(__native[name], args);
  }
  __m.sqrt = (x) => {
    if (x === null || x === undefined) return null;
    const v = __toNum(x);
    return v >= 0 ? __native.sqrt(v) : null;
  };
  __m.log = (x, base) => {
    if (x === null || x === undefined) return null;
    const v = __toNum(x);
    if (v <= 0) return null;
    if (base !== undefined && base !== null) {
      return __native.log(v) / __native.log(__toNum(base));
    }
    return __native.log(v);
  };
  __m.log10 = (x) => {
    if (x === null || x === undefined) return null;
    const v = __toNum(x);
    return v > 0 ? __native.log10(v) : null;
  };
  __m.log2 = (x) => {
    if (x === null || x === undefined) return null;
    const v = __toNum(x);
    return v > 0 ? __native.log2(v) : null;
  };
  __m.round = (x, precision) => {
    if (x === null || x === undefined) return null;
    const v = __toNum(x);
    const p = precision !== undefined ? __toNum(precision) : 0;
    const factor = __native.pow(10, p);
    return __native.round(v * factor) / factor;
  };
  __m.avg = (...args) => {
    let sum = 0;
    let count = 0;
    for (const a of args) {
      if (a !== null && a !== undefined) { sum += __toNum(a); count++; }
    }
    return count > 0 ? sum / count : null;
  };
  const __sumSlots = new Map();
  const __sumBufs = new Map();
  let __sumSerial = 0;
  const __sumSlot = (caller) => {
    const holder = {};
    if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(holder, caller);
    else holder.stack = new Error().stack;
    const frame = String(holder.stack || '').split('\\n')[1] || 'unknown';
    let slot = __sumSlots.get(frame);
    if (slot === undefined) { slot = 's' + (__sumSerial++); __sumSlots.set(frame, slot); }
    return slot;
  };
  const __sum = function (source, length) {
    const len = length ? __toNum(length) : 0;
    if (len <= 0) return source ?? null;
    const series = source && source.series;
    if (series) {
      let sum = 0;
      for (let i = 0; i < len; i++) {
        const v = series.get(i);
        if (v !== null && v !== undefined) sum += __toNum(v);
      }
      return sum;
    }
    // The port only has the current scalar per bar; a series source becomes a
    // rolling window keyed by call site (stack-frame slot, like streaming TA).
    const key = __sumSlot(__sum) + ':' + len;
    let buf = __sumBufs.get(key);
    if (!buf) { buf = []; __sumBufs.set(key, buf); }
    buf.push(source);
    if (buf.length > len) buf.shift();
    let sum = 0;
    for (const v of buf) {
      if (v !== null && v !== undefined) sum += __toNum(v);
    }
    return sum;
  };
  __m.sum = __sum;
  __m.todegrees = (x) => (x === null || x === undefined ? null : __toNum(x) * (180 / __native.PI));
  __m.toradians = (x) => (x === null || x === undefined ? null : __toNum(x) * (__native.PI / 180));
  Object.defineProperty(__m, 'PHI', { value: 1.618033988749895, enumerable: true });
  return __m;
})();`;

const HELPERS_TEMPLATE = `// ── Helpers ─────────────────────────────────────────────────────────────────
function monthToUnix(ym) {
  const [y, m] = ym.split('-');
  return Math.floor(new Date(\`\${y}-\${m}-01T00:00:00Z\`).getTime() / 1000);
}
// --to is inclusive: --to 2026-07 covers all of July (up to 2026-08-01 00:00 UTC)
function monthToEndUnix(ym) {
  const [y, m] = ym.split('-').map(Number);
  const next = m === 12 ? \`\${y + 1}-01\` : \`\${y}-\${String(m + 1).padStart(2, '0')}\`;
  return monthToUnix(next);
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
  const __monthRe = /^\\d{4}-(0[1-9]|1[0-2])$/;
  const __windowProblems = [];
  if (!FROM_MONTH) __windowProblems.push('--from is missing');
  else if (!__monthRe.test(FROM_MONTH)) __windowProblems.push('--from must be YYYY-MM (got ' + FROM_MONTH + ')');
  if (!TO_MONTH) __windowProblems.push('--to is missing');
  else if (!__monthRe.test(TO_MONTH)) __windowProblems.push('--to must be YYYY-MM (got ' + TO_MONTH + ')');
  if (__windowProblems.length > 0) {
    console.error('ERROR: bad backtest window: ' + __windowProblems.join('; '));
    console.error('  usage: node <port>.mjs --from 2025-01 --to 2026-07   (--to is inclusive: covers all of that month)');
    console.error('  Ports never invent a window: no default start month and no "up to now" end.');
    process.exit(1);
  }
  const fromTime = monthToUnix(FROM_MONTH);
  const toTime = monthToEndUnix(TO_MONTH);
  // getIntrabars stays null unless broker() declared a fill_timeframe: the loop
  // then hands SimEngine the sub-bars that touched this bar, for intrabar fills.
  let getIntrabars = null;
  let candles;

  if (FILL_TIMEFRAME) {
    // ── Dual-timeframe (broker fill_timeframe): fill bars aggregated up ──
    const fillSeries = await LOAD_CANDLES({
      filePath: FILL_DIR, symbol: SYMBOL, timeframe: FILL_TIMEFRAME, from: fromTime, to: toTime,
    });
    const fillCandles = fillSeries.candles;

    if (fillCandles.length === 0) {
      console.error('No candles loaded');
      process.exit(1);
    }

    candles = [];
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
    getIntrabars = function (mainBar) {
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
    };
  } else {
    const series = await LOAD_CANDLES({
      filePath: DATA_DIR, symbol: SYMBOL, timeframe: TIMEFRAME, from: fromTime, to: toTime,
    });
    candles = series.candles;

    if (candles.length === 0) {
      console.error('No candles loaded');
      process.exit(1);
    }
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
  // run.manifest — source strategy identity (path + broker config + inputs) for report linking.
  // The broker block is read off the live engine config, so it reports what the run
  // actually simulated, including whatever the platform defaulted.
  const __manifestInputs__ = {};
  for (const inp of __INPUTS_META__) { try { __manifestInputs__[inp.name] = eval(inp.name); } catch {} }
  const __engineCfg = simBroker.config;
  const __brokerManifest = {
    spread: __engineCfg.spread,
    perLotFee: __engineCfg.executionOverrides ? (__engineCfg.executionOverrides.per_lot_fee ?? null) : null,
    capital: __engineCfg.initialCapital,
    fillTimeframe: FILL_TIMEFRAME,
    candlePrice: __engineCfg.candlePrice,
    swapLong: __engineCfg.swapLong,
    swapShort: __engineCfg.swapShort,
  };
  // Effective mechanics for the traded symbol (catalog, script or host
  // definition) so report tools never re-derive them without the same catalog.
  const __manifestResolved = resolveSymbol(SYMBOL);
  const __symbolMechanics = {
    symbol: __manifestResolved.symbol,
    contractSize: __manifestResolved.mechanics.contractSize,
    point: __manifestResolved.mechanics.point,
    digits: __manifestResolved.mechanics.digits,
    lotStep: __manifestResolved.mechanics.lotStep,
    minLot: __manifestResolved.mechanics.minLot,
    maxLot: __manifestResolved.mechanics.maxLot,
    assetClass: __manifestResolved.identity.assetClass,
    isCfd: __manifestResolved.identity.isCfd,
    provenance: __manifestResolved.provenance,
  };
  logger.emit('run.manifest', 'INFO', 'engine', {
    strategyFile: SOURCE_STRATEGY,
    portFile: PORT_FILE,
    endOfDataPolicy: 'keep_open',
    scriptName: STRATEGY_NAME,
    symbol: SYMBOL,
    timeframe: TIMEFRAME,
    symbolMechanics: __symbolMechanics,
    adapter: ADAPTER,
    dataDir: DATA_DIR,
    window: { from: FROM_MONTH, to: TO_MONTH },
    broker: __brokerManifest,
    inputs: __manifestInputs__,
    __SECONDARY_FEEDS__
  });
  // run.report — shared buildReport() from @quantscript/sim-broker
  logger.emit('run.report', 'INFO', 'engine', {
    lines: report.lines, metrics: report.metrics,
    open: report.open, activity: report.activity,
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

const oneLine = (s) => s.replace(/\s+/g, ' ').trim();
console.log(`  Script:    ${parsed.scriptName}`);
console.log(`  mode():    ${oneLine(parsed.decls.mode.statement)}`);
console.log(`  broker():  ${oneLine(parsed.decls.broker.statement)}`);
console.log(`  candles(): ${oneLine(parsed.decls.candles.statement)}`);
for (const feed of parsed.feeds) {
  const shown = `${feed.symbol}${feed.inferred.symbol ? ' (from filename)' : ''} ${feed.resolution}${feed.inferred.resolution ? ' (from filename)' : ''}`;
  console.log(`  Feed: ${feed.varName} = ${shown} (${feed.adapter}:${feed.file}) → ${feed.fields.map(f => f.name).join(', ')}`);
}
console.log(`  Top-level: ${parsed.topLevel.split('\n').filter(l => l.trim()).length} non-blank lines`);

const mjs = generateMjs(parsed, runsDir);

// Determine output path
const resolvedOutput = outputPath || inputPath.replace(extname(inputPath), '.mjs');
// A port imports @quantscript/* as bare specifiers, so Node resolves them from
// the port file's own folder upward. An --output outside every node_modules
// tree that provides them converts fine and then dies at runtime with
// ERR_MODULE_NOT_FOUND, so refuse here — before anything is written.
const portPackages = ['data', 'lang', 'sim-broker', 'journal', 'ta'];
const resolvedOutputAbs = resolve(resolvedOutput);
const unresolvedPackages = portPackages.filter(name => {
  let d = dirname(resolvedOutputAbs);
  for (;;) {
    if (existsSync(join(d, 'node_modules', '@quantscript', name))) return false;
    const parent = dirname(d);
    if (parent === d) return true;
    d = parent;
  }
});
if (unresolvedPackages.length > 0) {
  console.error('ERROR: the --output path is outside any workspace that provides ' +
    unresolvedPackages.map(n => `@quantscript/${n}`).join(', ') + ' — conversion stopped.');
  console.error(`  Target: ${resolvedOutputAbs}`);
  console.error('  A port imports @quantscript/* as bare ESM specifiers, which Node resolves');
  console.error('  from the port file\'s own folder. Write it inside the repo (e.g.');
  console.error('  mybacktests/qs/), or place it where those packages are installed.');
  process.exit(1);
}
// A strategy that declares a name the harness already owns (TIMEFRAME, ADAPTER,
// DATA_DIR, ta, chart, trade, strategy, main, ...) is a duplicate declaration —
// a SyntaxError. Until now it only surfaced when someone ran the port, inside
// ~1200 lines of generated scaffolding they never wrote. Check the assembled
// text here so conversion is the failure point instead.
const tmpCheck = `${resolvedOutput}.qsto-check.mjs`;
writeFileSync(tmpCheck, mjs);
try {
  execFileSync(process.execPath, ['--check', tmpCheck], { stdio: ['ignore', 'ignore', 'pipe'] });
} catch (e) {
  const stderr = String(e.stderr || e.message);
  console.error('ERROR: the generated port is not valid JavaScript — conversion stopped.');
  console.error(stderr.trim().split('\n').slice(0, 8).map(l => '  ' + l).join('\n'));
  // assertNoNameCollisions proves the collisions it can; this names the ones that
  // only V8 can see (a handler body sharing the for-block, for instance).
  const dup = stderr.match(/Identifier '([A-Za-z_$][\w$]*)' has already been declared/);
  if (dup && harnessOwnedNames.has(dup[1])) {
    console.error(`  '${dup[1]}' is a name the generated port owns — rename that declaration in the .qs.`);
  }
  console.error(`  The generated text is kept for inspection at: ${tmpCheck}`);
  process.exit(1);
}
writeFileSync(resolvedOutput, mjs);
// Only the failure path leaves the scratch file behind.
try { rmSync(tmpCheck); } catch {}
console.log(`  Output: ${resolvedOutput} (${mjs.split('\n').length} lines)`);
console.log(`qs2mjs: Done.`);
