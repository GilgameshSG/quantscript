// General-purpose QuantScript backtest journal parser.
// Usage:
//   node mybacktests/tools/parse-results.mjs [--runs-dir <dir>]                   # latest journal in <dir> (default mybacktests/qs/runs/)
//   node mybacktests/tools/parse-results.mjs path/to/journal.jsonl                 # specific journal
//   node mybacktests/tools/parse-results.mjs --prefix sword-02c3 [--runs-dir <dir>] # latest matching prefix
//
// Outputs:
//   - Console: human-readable report
//   - Markdown: same content written to <journal-basename>.md alongside the journal
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { join, dirname, basename } from 'path';
import { fileURLToPath } from 'url';
import { getSymbolDefaults } from '@quantscript/data';
import {
  ANNUALISATION_FOOTNOTE,
  FULL_YEAR_ANNUALISATION_DAYS,
  classifyAnnualisation,
  formatAnnualised,
} from '@quantscript/analytics/annualisation';

const args = process.argv.slice(2);
const runsDirIdx = args.indexOf('--runs-dir');
const outDir = runsDirIdx >= 0 ? args[runsDirIdx + 1] : 'mybacktests/qs/runs';

// ── Resolve journal path ────────────────────────────────────────────────────
// First positional arg is a journal path (flags and their values are skipped).
const journalPathArg = args.find((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--')));
let journalPath;
if (journalPathArg) {
  journalPath = journalPathArg;
} else {
  const prefixIdx = args.indexOf('--prefix');
  const prefix = prefixIdx >= 0 ? args[prefixIdx + 1] : '';
  const journals = readdirSync(outDir)
    .filter(f => f.endsWith('.jsonl') && f.startsWith(prefix))
    .map(f => ({ name: f, path: join(outDir, f), mtime: statSync(join(outDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!journals.length) { console.error('No journals found' + (prefix ? ` with prefix "${prefix}"` : '') + ` in ${outDir}`); process.exit(1); }
  journalPath = journals[0].path;
}

console.log('Journal:', journalPath.split('/').pop());
const lines = readFileSync(journalPath, 'utf8').split('\n').filter(l => l.trim());

// ── Output collector (console + markdown) ───────────────────────────────────
const mdLines = [];
function out(s = '') { console.log(s); mdLines.push(s); }

// ── Sanitize text for markdown (replace Unicode special chars with ASCII) ───
function sanitizeForMarkdown(text) {
  if (!text) return text;
  return text
    .replace(/\u2212/g, '-')    // minus sign → hyphen
    .replace(/\u2014/g, '--')   // em-dash → double hyphen
    .replace(/\u2013/g, '-')    // en-dash → hyphen
    .replace(/\u00D7/g, 'x')    // multiplication sign → x
    .replace(/\u2192/g, '->')   // right arrow → ->
    .replace(/\u2500/g, '-')    // box drawing horizontal → hyphen
    .replace(/\u2501/g, '=')    // box drawing heavy horizontal → =
    .replace(/\u2503/g, '|')    // box drawing vertical → pipe
    .replace(/\u2523/g, '+')    // box drawing vertical and right → +
    .replace(/\u252B/g, '+')    // box drawing vertical and left → +
    .replace(/\u2517/g, '+')    // box drawing up and right → +
    .replace(/\u251B/g, '+')    // box drawing up and left → +
    .replace(/\u250F/g, '+')    // box drawing down and right → +
    .replace(/\u2513/g, '+');   // box drawing down and left → +
}

// ── Extract events ──────────────────────────────────────────────────────────
let report = null;
let summary = null;
let manifest = null;
const snapshots = [];
const basketCloses = [];
const fold3Closes = [];
const tradeFills = [];
const tradeRejections = [];

// Journals are append-mode: a file may contain several stacked runs.
// Keep only the latest run (identified by the run_id of the last run.summary).
const allEvents = [];
let latestRunId = null;
for (const line of lines) {
  try {
    const o = JSON.parse(line);
    allEvents.push(o);
    if (o.type === 'run.summary') latestRunId = o.run_id;
  } catch {}
}
if (!latestRunId && allEvents.length) latestRunId = allEvents[allEvents.length - 1].run_id;
const kept = allEvents.filter(o => !o.run_id || o.run_id === latestRunId);
if (allEvents.length !== kept.length) {
  console.log(`(journal contains stacked runs — keeping latest run_id=${latestRunId})`);
}

for (const o of kept) {
  if (o.type === 'run.report') report = o.data;
  else if (o.type === 'run.summary') summary = o.data;
  else if (o.type === 'run.manifest') manifest = o.data;
  else if (o.type === 'account.snapshot') snapshots.push(o.data);
  else if (o.type === 'console.journal' && o.data?.message === 'BASKET_CLOSE') {
    basketCloses.push({ barTime: o.bar_time, ...o.data });
  }
  else if (o.type === 'console.journal' && o.data?.message === 'FOLD3_CLOSE') {
    fold3Closes.push({ barTime: o.bar_time, ...o.data });
  }
  else if (o.type === 'trade.filled') {
    tradeFills.push({ barTime: o.bar_time, ...o.data });
  }
  else if (o.type === 'trade.rejected') {
    tradeRejections.push({ barTime: o.bar_time, ...o.data });
  }
}

// A CLI journal written without --jsonl-trades (the CLI default: summary only)
// carries no trade.* / position.* / order.* events. The summary still knows
// totalTrades, so the monthly Trades closed / Lots columns and the Trade Fill
// Analysis sections cannot be derived — flag them as unavailable instead of
// printing a silent 0 that contradicts the headline.
const journalHasTradeEvents = kept.some(
  (o) => typeof o.type === 'string' && /^(trade\.|position\.|order\.)/.test(o.type)
);
const tradeColumnsUnavailable = !journalHasTradeEvents && (summary?.metrics?.totalTrades ?? 0) > 0;

// ── Regime context (dynamic loading based on journal's symbol/timeframe) ────
// Loads regime data from mybacktests/ohlc/ for the symbol/timeframe in the manifest.
// Two sources:
// 1. OHLC summary markdown: {SYMBOL}_ohlc_summary.md → manual regime labels (STRONG_UP, DRIFT_DN, etc.)
// 2. Regime index JSON: regime-index-{sym}-{tf}.json → labeler output (OSCI, GRIN, SPIK)
const OHLC_DIR = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'backtests', 'ohlc');

function loadOhlcRegime(symbol, timeframe) {
  const tf = timeframe.toLowerCase();
  const summaryPath = join(OHLC_DIR, `${symbol}_ohlc_summary_${tf}.md`);
  try {
    const content = readFileSync(summaryPath, 'utf8');
    const regime = {};
    // Parse the Monthly Profile table: | Month | Regime | Ret% | ...
    const lines = content.split('\n');
    for (const line of lines) {
      if (!line.startsWith('|')) continue;
      const cells = line.split('|').map(c => c.trim()).filter(Boolean);
      if (cells.length < 2) continue;
      const month = cells[0];
      if (!/^\d{4}-\d{2}$/.test(month)) continue;
      regime[month] = cells[1];
    }
    return regime;
  } catch {
    return {};
  }
}

function loadLabelerRegime(symbol, timeframe) {
  const sym = symbol.toLowerCase();
  const tf = timeframe.toLowerCase();
  const indexPath = join(OHLC_DIR, `regime-index-${sym}-${tf}.json`);
  try {
    const data = JSON.parse(readFileSync(indexPath, 'utf8'));
    const segments = data.segments || [];
    const regime = {};
    // Compute dominant regime per month from segments
    for (const seg of segments) {
      const start = new Date(seg.start);
      const end = new Date(seg.end);
      // Iterate through each month in the segment
      let cur = new Date(start.getFullYear(), start.getMonth(), 1);
      while (cur <= end) {
        const month = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`;
        // Count days in this month that fall within the segment
        const monthStart = new Date(cur.getFullYear(), cur.getMonth(), 1);
        const monthEnd = new Date(cur.getFullYear(), cur.getMonth() + 1, 0);
        const segStart = start > monthStart ? start : monthStart;
        const segEnd = end < monthEnd ? end : monthEnd;
        const days = Math.floor((segEnd - segStart) / (24 * 3600 * 1000)) + 1;
        if (!regime[month]) regime[month] = {};
        regime[month][seg.regime] = (regime[month][seg.regime] || 0) + days;
        cur.setMonth(cur.getMonth() + 1);
      }
    }
    // Convert to dominant regime per month (abbreviated)
    const result = {};
    for (const [month, counts] of Object.entries(regime)) {
      const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
      result[month] = dominant.slice(0, 4).toUpperCase();
    }
    return result;
  } catch {
    return {};
  }
}

// Load regime data based on manifest's symbol/timeframe
const MANIFEST_SYMBOL = manifest?.symbol || null;
const MANIFEST_TIMEFRAME = manifest?.timeframe || '5m';
const OHLC_REGIME = MANIFEST_SYMBOL ? loadOhlcRegime(MANIFEST_SYMBOL, MANIFEST_TIMEFRAME) : {};
const LABELER_REGIME = MANIFEST_SYMBOL ? loadLabelerRegime(MANIFEST_SYMBOL, MANIFEST_TIMEFRAME) : {};

// ── Parse summary from run.report if run.summary is missing ─────────────────
// The run.report contains a human-readable summary with all the key metrics.
// Parse it to extract the data for the Summary table.
if (!summary && report?.lines) {
  const lines = report.lines;
  const get = (key) => {
    const line = lines.find(l => l.startsWith(key + ':'));
    if (!line) return null;
    return line.split(':').slice(1).join(':').trim();
  };
  const getNum = (key) => {
    const v = get(key);
    if (!v) return 0;
    // Handle values like "-22410.52 (-22.41%)" — extract first number
    const m = v.match(/-?[\d,]+(\.\d+)?/);
    return m ? parseFloat(m[0].replace(/,/g, '')) : 0;
  };
  const parseMetricNumber = (v) => {
    if (v == null) return null;
    const cleaned = String(v).trim().replace(/\*$/, '');
    if (!cleaned || /^[—–-]+$/.test(cleaned) || /^N\/A$/i.test(cleaned)) return null;
    const m = cleaned.match(/-?[\d,]+(\.\d+)?/);
    if (!m) return null;
    const n = parseFloat(m[0].replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  const getPct = (key) => {
    const v = get(key);
    if (!v) return 0;
    // Handle values like "192300.52 (84.70% of peak equity)" — extract percentage
    const m = v.match(/([\d.]+)%/);
    return m ? parseFloat(m[1]) : 0;
  };
  
  const netProfit = getNum('Net Profit');
  const netProfitPct = (() => {
    const v = get('Net Profit');
    if (!v) return 0;
    const m = v.match(/\((-?[\d.]+)%\)/);
    return m ? parseFloat(m[1]) : 0;
  })();
  const initialCapital = getNum('Initial Capital');
  const finalEquity = getNum('Final Equity');
  const maxDdOpenPct = getPct('Max Drawdown (open)');
  const maxDdOpenDollars = getNum('Max Drawdown (open)');
  const maxDdClosedPct = getPct('Max Drawdown (closed)');
  
  // Parse period from "Period: 2020-05-01 -> 2026-07-01 (646768 bars)"
  let startTime = null, endTime = null;
  const periodLine = lines.find(l => l.startsWith('Period:'));
  if (periodLine) {
    const m = periodLine.match(/([\d-]+)\s+[^\d]+\s+([\d-]+)/);
    if (m) {
      // Parse as UTC: "2020-05-01" -> "2020-05-01T00:00:00Z"
      startTime = new Date(m[1] + 'T00:00:00Z').toISOString();
      endTime = new Date(m[2] + 'T00:00:00Z').toISOString();
    }
  }
  
  const sharpeText = get('Sharpe Ratio');
  const sortinoText = get('Sortino Ratio');
  const calmarText = get('Calmar (ann.)');
  const ratioTexts = [sharpeText, sortinoText, calmarText];
  const anyExtrapolatedMarker = ratioTexts.some(v => typeof v === 'string' && v.trim().endsWith('*'));
  const allRatiosMissing = ratioTexts.every(v => parseMetricNumber(v) == null);
  const spanWindow = startTime && endTime
    ? classifyAnnualisation(new Date(startTime).getTime(), new Date(endTime).getTime())
    : null;

  summary = {
    initialCapital,
    finalEquity,
    startTime,
    endTime,
    endOfDataAutoCloseCount: 0,
    stopOutCount: 0,
    metrics: {
      netProfit,
      netProfitPercent: netProfitPct,
      maxDrawdownOpenPercent: maxDdOpenPct,
      maxDrawdownOpen: maxDdOpenDollars,
      maxDrawdownClosedPercent: maxDdClosedPct,
      winRate: getNum('Win Rate'),
      winningTrades: getNum('Winning Trades'),
      losingTrades: getNum('Losing Trades'),
      totalTrades: getNum('Total Trades'),
      profitFactor: getNum('Profit Factor') || null,
      avgWin: getNum('Avg Win'),
      avgLoss: getNum('Avg Loss'),
      largestWin: getNum('Largest Win'),
      largestLoss: getNum('Largest Loss'),
      sharpeRatio: parseMetricNumber(sharpeText),
      sortinoRatio: parseMetricNumber(sortinoText),
      calmarRatio: parseMetricNumber(calmarText),
      annualisationStatus: spanWindow?.status ?? (anyExtrapolatedMarker ? 'extrapolated' : allRatiosMissing ? 'insufficient' : 'full'),
      annualisationDays: spanWindow?.calendarDays ?? 0,
      minimumBalance: getNum('Minimum Balance'),
    }
  };

  const rejectedLine = get('Rejected');
  if (rejectedLine) {
    const totalMatch = rejectedLine.match(/^(\d+)/);
    const reasonMatch = rejectedLine.match(/top reason: "([^"]*)"/);
    summary.activity = {
      rejected: {
        total: totalMatch ? parseInt(totalMatch[1], 10) : 0,
        topReason: reasonMatch ? reasonMatch[1] : null,
      },
    };
  }

  // The .mjs pipeline emits run.report but no run.summary, so recover the
  // daily/monthly granularity sub-metrics from the report's own granularity block.
  const gIdx = report.lines.findIndex(l => l.includes('Risk Metrics by Granularity'));
  if (gIdx >= 0 && summary.metrics.annualisationStatus !== 'insufficient') {
    const rows = report.lines.slice(gIdx, gIdx + 12);
    const parseCell = (v) => {
      const text = String(v ?? '').trim();
      const extrapolated = text.endsWith('*');
      const cleaned = text.replace(/\*$/, '');
      if (!cleaned || cleaned === '--' || cleaned === '—' || cleaned === '-' || /^N\/A$/i.test(cleaned)) {
        return { value: null, extrapolated };
      }
      const n = parseFloat(cleaned.replace(/[%,dm]/g, ''));
      return { value: Number.isFinite(n) ? n : null, extrapolated };
    };
    const cell = (label) => {
      const line = rows.find(l => l.trim().startsWith(label));
      if (!line) return null;
      const parts = line.split(/\s{2,}/).map(s => s.trim());
      return { bar: parseCell(parts[1]), daily: parseCell(parts[2]), monthly: parseCell(parts[3]) };
    };
    const dd = cell('Max DD');
    const sharpe = cell('Sharpe');
    const sortino = cell('Sortino');
    const calmar = cell('Calmar');
    const vol = cell('Volatility');
    const periods = cell('Periods');
    if (dd) {
      const statusFor = (cells) =>
        cells.some((c) => c?.extrapolated)
          ? 'extrapolated'
          : summary.metrics.annualisationStatus;
      summary.metrics.daily = {
        maxDrawdown: dd.daily.value, maxDrawdownPercent: dd.daily.value,
        sharpeRatio: sharpe?.daily.value ?? null, sortinoRatio: sortino?.daily.value ?? null,
        calmarRatio: calmar?.daily.value ?? null,
        volatility: vol?.daily.value != null ? vol.daily.value / 100 : null,
        periodsCount: periods?.daily.value ?? 0,
        annualisationStatus: statusFor([sharpe?.daily, sortino?.daily, calmar?.daily, vol?.daily]),
        annualisationDays: summary.metrics.annualisationDays,
      };
      summary.metrics.monthly = {
        maxDrawdown: dd.monthly.value, maxDrawdownPercent: dd.monthly.value,
        sharpeRatio: sharpe?.monthly.value ?? null, sortinoRatio: sortino?.monthly.value ?? null,
        calmarRatio: calmar?.monthly.value ?? null,
        volatility: vol?.monthly.value != null ? vol.monthly.value / 100 : null,
        periodsCount: periods?.monthly.value ?? 0,
        annualisationStatus: statusFor([sharpe?.monthly, sortino?.monthly, calmar?.monthly, vol?.monthly]),
        annualisationDays: summary.metrics.annualisationDays,
      };
    }
  }
  // end_of_data fills are positions auto-closed at data end
  summary.endOfDataAutoCloseCount = tradeFills.filter(f => f.kind === 'end_of_data').length;
}

// ── Open-position summary (positions stay open at end of data) ──────────────
// New runs keep positions open: open P&L / swap / entry-fee scalars live on
// run.summary (CLI) or run.report.open (.mjs). Legacy journals force-closed at
// data end — their open* figures are zero and end_of_data fills mark the old
// behaviour (still parsed above for compatibility).
const reportOpen = report?.open ?? null;
const lastSnapshot = snapshots.length ? snapshots[snapshots.length - 1] : null;
const reportLines = report?.lines ?? [];
const reportLineNum = (key) => {
  const line = reportLines.find(l => l.startsWith(key + ':'));
  if (!line) return null;
  const m = line.split(':').slice(1).join(':').match(/-?[\d,]+(\.\d+)?/);
  return m ? parseFloat(m[0].replace(/,/g, '')) : null;
};
const reportOpenPositionsLine = reportLines.find(l => l.startsWith('Open Positions:'));
const reportOpenPositionsCount = reportOpenPositionsLine
  ? parseInt((reportOpenPositionsLine.match(/Open Positions:\s*(\d+)/) ?? [])[1] ?? '', 10)
  : NaN;
const openPnl =
  reportOpen?.openPnl ??
  summary?.openPnl ??
  reportLineNum('Open P&L') ??
  (lastSnapshot?.openProfit ?? 0);
const openSwap =
  reportOpen?.openSwap ??
  summary?.openSwap ??
  reportLineNum('Open Swap') ??
  0;
const openCommission =
  reportOpen?.openCommission ??
  summary?.openCommission ??
  reportLineNum('Open Commission') ??
  0;
const openPositionCount =
  reportOpen?.openPositionCount ??
  summary?.openPositionCount ??
  (Number.isFinite(reportOpenPositionsCount) ? reportOpenPositionsCount : 0);
const openPositions = Array.isArray(reportOpen?.positions) ? reportOpen.positions : [];
const endOfDataPolicy =
  manifest?.endOfDataPolicy ??
  (reportOpen || summary?.openPnl != null
    ? 'keep_open'
    : (summary?.endOfDataAutoCloseCount ?? 0) > 0 ? 'auto_close' : 'unknown');
if (summary) {
  summary.openPnl = openPnl;
  summary.openSwap = openSwap;
  summary.openCommission = openCommission;
  summary.openPositionCount = openPositionCount;
  summary.openPositions = openPositions;
  summary.endOfDataPolicy = endOfDataPolicy;
  if (summary.endOfDataAutoCloseCount == null) {
    summary.endOfDataAutoCloseCount = tradeFills.filter(f => f.kind === 'end_of_data').length;
  }
}

// ── Format date as "1st Jan 2021" ───────────────────────────────────────────
function formatDate(isoStr) {
  const d = new Date(isoStr);
  const day = d.getUTCDate();
  const suffix = ['th', 'st', 'nd', 'rd'][day % 10] || 'th';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${day}${suffix} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

let periodStr = '';
if (summary) {
  periodStr = `Period: ${formatDate(summary.startTime)} - ${formatDate(summary.endTime)}`;
}

function summaryWindow(s) {
  const status = s?.metrics?.annualisationStatus;
  const days = s?.metrics?.annualisationDays;
  if (
    (status === 'insufficient' || status === 'extrapolated' || status === 'full') &&
    Number.isFinite(days)
  ) {
    return { calendarDays: days, status };
  }
  const start = s?.startTime ? new Date(s.startTime).getTime() : NaN;
  const end = s?.endTime ? new Date(s.endTime).getTime() : NaN;
  if (Number.isFinite(start) && Number.isFinite(end)) {
    return classifyAnnualisation(start, end);
  }
  return { calendarDays: 0, status: 'insufficient' };
}

function fmtAnnualisedValue(v, status, decimals = 2) {
  if (v == null || Number.isNaN(v) || status === 'insufficient') return '—';
  const text = Number.isFinite(v) ? v.toFixed(decimals) : (v > 0 ? '∞' : '-');
  return formatAnnualised(text, status);
}

function fmtAnnualisedPercent(fraction, status, decimals = 1) {
  if (fraction == null || !Number.isFinite(fraction) || status === 'insufficient') return '—';
  return formatAnnualised(`${(fraction * 100).toFixed(decimals)}%`, status);
}

function annualisedReturnForSummary(s) {
  const m = s?.metrics;
  if (!m || !Number.isFinite(m.netProfitPercent) || (m.totalTrades ?? 0) <= 0) return null;
  const w = summaryWindow(s);
  if (w.status === 'insufficient' || w.calendarDays <= 0) return null;
  return m.netProfitPercent * (FULL_YEAR_ANNUALISATION_DAYS / w.calendarDays);
}

function fmtAnnualisedPctValue(v, window, decimals = 2) {
  if (v == null || !Number.isFinite(v) || window.status === 'insufficient') return '—';
  return formatAnnualised(`${v.toFixed(decimals)}%`, window.status);
}

// ── Resolve the two authoritative drawdowns ─────────────────────────────────
// Both are first-class and answer different questions; never drop either one.
//   bar   = mark-to-market at every 5m bar → the OPERATIONAL number: the depth a
//           basket float can reach between closes, i.e. what can trigger a broker
//           margin stop-out. Also the only granularity that sees the float at all.
//   daily = period-end sampled → the REPORTING number, comparable to how funds
//           publish end-of-day / end-of-month drawdown snapshots.
// A strategy that holds deep floats briefly (grid/martingale) can show daily DD far
// below its bar DD — measured up to 7.0× apart in augrid (Strategy_AuGrid_9.md §10.10).
const barMaxDD = summary?.metrics?.maxDrawdownOpenPercent ?? 0;
const barMaxDDDollars = summary?.metrics?.maxDrawdownOpen ?? null;
const dailyMaxDD = summary?.metrics?.daily?.maxDrawdownPercent ?? barMaxDD;
const barCalmar = summary?.metrics?.calmarRatio ?? null;
const ddSamplingRatio = dailyMaxDD > 0 ? barMaxDD / dailyMaxDD : 0;
const overallWindow = summaryWindow(summary);

function getRejectedStats() {
  const eventCount = tradeRejections.length;
  const summaryRejected = summary?.activity?.rejected;
  const total = Math.max(eventCount, summaryRejected?.total ?? 0);
  const reasons = {};
  for (const r of tradeRejections) {
    const reason = r.reason || 'unknown';
    reasons[reason] = (reasons[reason] || 0) + 1;
  }
  if (Object.keys(reasons).length === 0 && total > 0) {
    reasons[summaryRejected?.topReason || 'unknown'] = total;
  }
  const ranked = Object.entries(reasons).sort((a, b) => b[1] - a[1]);
  return {
    total,
    eventCount,
    summaryTotal: summaryRejected?.total ?? 0,
    reasons,
    topReason: ranked[0]?.[0] ?? null,
    topCount: ranked[0]?.[1] ?? 0,
  };
}

// ── Summary Table (at-a-glance) ──────────────────────────────────────────────
if (summary) {
  const m = summary.metrics;
  const netPnl = m.netProfit;
  const netPnlPct = m.netProfitPercent;
  const finalEq = summary.finalEquity;
  const pf = m.profitFactor;
  const wr = m.winRate;
  const totalTr = m.totalTrades;
  const pnlPerDD = dailyMaxDD > 0 ? (netPnlPct / dailyMaxDD) : 0;

  // Annualized return under the shared inclusive-calendar-date convention.
  const annPct = annualisedReturnForSummary(summary);

  out('\n═══ SUMMARY ═══');
  out('| Metric | Value | Metric | Value |');
  out('|--------|-------|--------|-------|');
  out(`| Initial Capital | $${summary.initialCapital.toFixed(0)} | Final Equity | $${finalEq.toFixed(0)} |`);
  out(`| Net P&L | $${netPnl.toFixed(0)} (${netPnlPct.toFixed(2)}%) | Net P&L (ann.) | ${fmtAnnualisedPctValue(annPct, overallWindow)} |`);
  out(`| Max Drawdown | ${dailyMaxDD.toFixed(2)}% | Profit Factor | ${pf == null ? 'inf' : pf.toFixed(2)} |`);
  out(`| Max DD (bar, MTM) | ${barMaxDD.toFixed(2)}%${barMaxDDDollars != null ? ' = $' + barMaxDDDollars.toFixed(0) : ''} | daily→bar sampling | ${ddSamplingRatio.toFixed(1)}× |`);
  out(`| Win Rate | ${wr.toFixed(1)}% | Total Trades | ${totalTr} |`);
  if (openPositionCount > 0) {
    out(`| Open P&L | $${openPnl.toFixed(2)} (${openPositionCount} open) | Open Swap / Entry Fees | $${openSwap.toFixed(2)} / $${openCommission.toFixed(2)} |`);
  }
  out('');
  out('> "Max Drawdown" is daily (period-end sampling, standard fund reporting); "Max DD (bar, MTM)" is');
  out('> mark-to-market at every bar — the operational depth that can trigger a stop-out. Quote both.');
  if (overallWindow.status === 'extrapolated') out(`> ${ANNUALISATION_FOOTNOTE}`);
}

// ── Overall metrics from run.summary (4-column layout) ──────────────────────
if (summary) {
  const m = summary.metrics;
  const calmarDaily = m.daily?.calmarRatio ?? m.calmarRatio ?? null;
  const sharpeDaily = m.daily?.sharpeRatio ?? m.sharpeRatio;
  const sortinoDaily = m.daily?.sortinoRatio ?? m.sortinoRatio;
  const dailyRatioStatus = m.daily?.annualisationStatus ?? overallWindow.status;
  out('\n═══ OVERALL METRICS ═══');
  out('| Metric | Value | Metric | Value |');
  out('|--------|-------|--------|-------|');
  out(`| Net P&L | $${m.netProfit.toFixed(0)} (${m.netProfitPercent.toFixed(2)}%) | Max DD (closed) | ${m.maxDrawdownClosedPercent.toFixed(2)}% |`);
  out(`| Max Drawdown | ${dailyMaxDD.toFixed(2)}% (daily) / ${barMaxDD.toFixed(2)}% (bar) | Win Rate | ${m.winRate.toFixed(1)}% (${m.winningTrades}W / ${m.losingTrades}L) |`);
  out(`| Profit Factor | ${m.profitFactor == null ? 'inf' : m.profitFactor.toFixed(2)} | Avg Win / Avg Loss | $${m.avgWin.toFixed(0)} / $${m.avgLoss.toFixed(0)} |`);
  out(`| Largest Win / Loss | $${m.largestWin.toFixed(0)} / $${m.largestLoss.toFixed(0)} | Sharpe / Sortino (daily) | ${fmtAnnualisedValue(sharpeDaily, dailyRatioStatus)} / ${fmtAnnualisedValue(sortinoDaily, dailyRatioStatus)} |`);
  out(`| Calmar (ann.) | ${fmtAnnualisedValue(calmarDaily, dailyRatioStatus)} (daily) / ${fmtAnnualisedValue(barCalmar, overallWindow.status)} (bar) | Total Trades | ${m.totalTrades} |`);
  out(`| Legacy auto-close / Stop-outs | ${summary.endOfDataAutoCloseCount} / ${summary.stopOutCount} | Initial Capital | $${summary.initialCapital.toFixed(0)} |`);
  out(`| Open P&L (price-only) | $${openPnl.toFixed(2)} | Open Positions | ${openPositionCount} |`);
  out(`| Open Swap / Entry Fees | $${openSwap.toFixed(2)} / $${openCommission.toFixed(2)} | End-of-data policy | ${summary.endOfDataPolicy} |`);
  out(`| Final Equity | $${summary.finalEquity.toFixed(0)} | Minimum Balance | $${(m.minimumBalance ?? summary.initialCapital).toFixed(0)} |`);
  out('');
  out('> Sharpe/Sortino/Calmar use daily period-end returns, annualized (× √365). Max Drawdown is mark-to-market (open),');
  out('> sampled daily for the headline and at every bar in parentheses — see RISK METRICS BY GRANULARITY.');
  if (m.totalTrades === 0) out('> Annualised ratios need at least one closed trade.');
  else if (overallWindow.status === 'insufficient') out('> Annualised ratios are omitted until the backtest covers at least 30 calendar days.');
  else if (overallWindow.status === 'extrapolated') out(`> ${ANNUALISATION_FOOTNOTE}`);
}

// ── Multi-granularity risk metrics comparison ───────────────────────────────
if (summary && (summary.metrics.daily || summary.metrics.monthly)) {
  const m = summary.metrics;
  const d = m.daily;
  const mo = m.monthly;
  const dStatus = d?.annualisationStatus ?? overallWindow.status;
  const moStatus = mo?.annualisationStatus ?? overallWindow.status;
  out('\n═══ RISK METRICS BY GRANULARITY ═══');
  out('| Metric | Bar | Daily | Monthly |');
  out('|--------|-----|-------|---------|');
  const fmtPct = (v, dec = 2) => v != null ? v.toFixed(dec) + '%' : '—';
  out(`| Max DD (%) | ${m.maxDrawdownOpenPercent.toFixed(2)}% | ${fmtPct(d?.maxDrawdownPercent)} | ${fmtPct(mo?.maxDrawdownPercent)} |`);
  out(`| Sharpe | ${fmtAnnualisedValue(m.sharpeRatio, overallWindow.status)} | ${fmtAnnualisedValue(d?.sharpeRatio, dStatus)} | ${fmtAnnualisedValue(mo?.sharpeRatio, moStatus)} |`);
  out(`| Sortino | ${fmtAnnualisedValue(m.sortinoRatio, overallWindow.status)} | ${fmtAnnualisedValue(d?.sortinoRatio, dStatus)} | ${fmtAnnualisedValue(mo?.sortinoRatio, moStatus)} |`);
  out(`| Calmar | ${fmtAnnualisedValue(m.calmarRatio, overallWindow.status)} | ${fmtAnnualisedValue(d?.calmarRatio, dStatus)} | ${fmtAnnualisedValue(mo?.calmarRatio, moStatus)} |`);
  out(`| Volatility (ann.) | — | ${fmtAnnualisedPercent(d?.volatility, dStatus)} | ${fmtAnnualisedPercent(mo?.volatility, moStatus)} |`);
  out(`| Periods | every bar | ${d ? d.periodsCount + 'd' : '—'} | ${mo ? mo.periodsCount + 'm' : '—'} |`);
  out('');
  out('> All ratios annualized. Bar: per-trade returns × √252. Daily: period-end returns × √365. Monthly: × √12.');
  out('> Bar Max DD = operational (what a stop-out sees). Daily Max DD = reporting (fund-comparable).');
  out('> Calmar = annualized return / max DD %. Report both granularities; do not call either one "the" risk metric.');
  if ([overallWindow.status, dStatus, moStatus].includes('insufficient')) {
    out('> Annualised ratios are omitted until the backtest covers at least 30 calendar days.');
  } else if ([overallWindow.status, dStatus, moStatus].includes('extrapolated')) {
    out(`> ${ANNUALISATION_FOOTNOTE}`);
  }
}

// ── Monthly equity table from account.snapshot ──────────────────────────────
const byMonth = {};
for (const s of snapshots) {
  const month = new Date(s.time * 1000).toISOString().substring(0, 7);
  if (!byMonth[month]) byMonth[month] = { snaps: [], fills: 0, lots: 0 };
  byMonth[month].snaps.push(s);
}
// Aggregate trade fills by month
for (const f of tradeFills) {
  const month = new Date(f.barTime * 1000).toISOString().substring(0, 7);
  if (!byMonth[month]) byMonth[month] = { snaps: [], fills: 0, lots: 0 };
  byMonth[month].fills++;
  byMonth[month].lots += (f.qty ?? 0);
}

const months = Object.keys(byMonth).sort();
const visibleMonths = months.filter(month => byMonth[month].snaps.length > 0);
if (visibleMonths.length) {
  const showOhlcRegime = visibleMonths.some(month => Boolean(OHLC_REGIME[month]));
  const showLabelerRegime = visibleMonths.some(month => Boolean(LABELER_REGIME[month]));
  const regimeHeaders = [
    ...(showOhlcRegime ? ['OHLC Regime'] : []),
    ...(showLabelerRegime ? ['Labeler'] : []),
  ];
  out('\n═══ MONTHLY SUMMARY TABLE ═══');
  out(`| Month | End Equity | Net P&L | Open P&L | Max DD% | Trades closed | Lots |${regimeHeaders.map(h => ` ${h} |`).join('')}`);
  out(`|-------|-----------|---------|----------|---------|-------|------|${regimeHeaders.map((h) => '-'.repeat(h.length + 2)).join('|')}${regimeHeaders.length ? '|' : ''}`);

  let prevEquity = summary ? summary.initialCapital : 100000;
  for (const month of visibleMonths) {
    const { snaps, fills, lots } = byMonth[month];
    const last = snaps[snaps.length - 1];
    const monthPnl = last.equity - prevEquity;
    // Intra-month max DD: peak-to-trough within this month as % of peak
    let monthPeak = prevEquity;
    let worstIntraMonthDD = 0;
    for (const s of snaps) {
      if (s.equity > monthPeak) monthPeak = s.equity;
      const dd = monthPeak > 0 ? (monthPeak - s.equity) / monthPeak * 100 : 0;
      if (dd > worstIntraMonthDD) worstIntraMonthDD = dd;
    }
    const regimeCells = [
      ...(showOhlcRegime ? [OHLC_REGIME[month] || ''] : []),
      ...(showLabelerRegime ? [LABELER_REGIME[month] || ''] : []),
    ];
    const fmtTrades = tradeColumnsUnavailable ? 'n/a' : String(fills);
    const fmtLots = tradeColumnsUnavailable ? 'n/a' : lots.toFixed(2);
    out(`| ${month} | $${last.equity.toFixed(0)} | $${monthPnl.toFixed(0)} | $${(last.openProfit ?? 0).toFixed(0)} | ${worstIntraMonthDD.toFixed(2)}% | ${fmtTrades} | ${fmtLots} |${regimeCells.map(c => ` ${c} |`).join('')}`);
    prevEquity = last.equity;
  }
  if (tradeColumnsUnavailable) {
    out('');
    out('> Trades closed / Lots are n/a: this journal has no trade events (a CLI summary-only journal).');
    out('> Re-run with --jsonl-trades to populate the monthly trade columns and the Trade Fill Analysis sections.');
  }
}

const rejectedStats = getRejectedStats();
if (rejectedStats.total > 0) {
  out('\n═══ REJECTED ORDERS ═══');
  out(`Total rejected: ${rejectedStats.total}`);
  if (rejectedStats.eventCount > 0) out(`trade.rejected events: ${rejectedStats.eventCount}`);
  out('| Reason | Count |');
  out('|--------|-------|');
  for (const [reason, count] of Object.entries(rejectedStats.reasons).sort((a, b) => b[1] - a[1])) {
    out(`| ${reason} | ${count} |`);
  }
}

// ── Basket close analysis (from strategy console.journal BASKET_CLOSE) ──────
// Basket P&L is computed by the strategy at the chart-bar bid/ask (a single
// snapshot per bar), while the engine fills each position at intrabar sub-bar
// prices.  The P&L columns are therefore approximate — labelled with the
// strategy timeframe so readers know the resolution.
if (basketCloses.length) {
  const bktTf = manifest?.timeframe || 'strategy TF';
  out(`\n═══ BASKET CLOSE ANALYSIS (P&L approximated @ ${bktTf}) ═══`);
  const byReason = {};
  for (const c of basketCloses) {
    const r = c.reason || 'unknown';
    if (!byReason[r]) byReason[r] = [];
    byReason[r].push(c);
  }
  out('| Reason | Count | Sum P&L | Avg P&L | Avg maxK | Avg bars held |');
  out('|--------|-------|---------|---------|----------|---------------|');
  for (const [reason, closes] of Object.entries(byReason).sort()) {
    const sumPnl = closes.reduce((a, c) => a + (c.pnl ?? 0), 0);
    const avgPnl = sumPnl / closes.length;
    const avgK = closes.reduce((a, c) => a + (c.maxK ?? 0), 0) / closes.length;
    const avgBars = closes.reduce((a, c) => a + (c.bars ?? 0), 0) / closes.length;
    out(`| ${reason} | ${closes.length} | $${sumPnl.toFixed(0)} | $${avgPnl.toFixed(0)} | ${avgK.toFixed(1)} | ${avgBars.toFixed(0)} |`);
  }

  // Rung depth (maxK) distribution — split by reason: tp and fold get separate tables
  const byReasonK = {};
  for (const c of basketCloses) {
    const r = c.reason || 'unknown';
    const k = c.maxK ?? -1;
    if (!byReasonK[r]) byReasonK[r] = {};
    if (!byReasonK[r][k]) byReasonK[r][k] = { n: 0, pnl: 0, bars: 0 };
    byReasonK[r][k].n++;
    byReasonK[r][k].pnl += c.pnl ?? 0;
    byReasonK[r][k].bars += c.bars ?? 0;
  }
  const emitRungTable = (label, reason) => {
    const byK = byReasonK[reason];
    if (!byK) return;
    const total = Object.values(byK).reduce((s, v) => s + v.n, 0);
    out(`\n═══ ${label} ═══`);
    out('| maxK | Baskets | % | Sum P&L | Avg P&L | Avg bars |');
    out('|------|---------|---|---------|---------|----------|');
    for (const k of Object.keys(byK).map(Number).sort((a, b) => a - b)) {
      const { n, pnl, bars } = byK[k];
      out(`| ${k} | ${n} | ${(n / total * 100).toFixed(1)}% | $${pnl.toFixed(0)} | $${(pnl / n).toFixed(0)} | ${(bars / n).toFixed(0)} |`);
    }
  };
  emitRungTable(`TP FLATTENS BY RUNG (maxK) — P&L approximated @ ${bktTf}`, 'tp');
  emitRungTable(`FOLD FLATTENS BY RUNG (maxK) — P&L approximated @ ${bktTf}`, 'fold');
  
    // FOLD-3 partial fold breakdown by rung (curK at time of heuristic fold)
    if (fold3Closes.length) {
      const by3K = {};
      for (const c of fold3Closes) {
        const k = c.curK ?? -1;
        if (!by3K[k]) by3K[k] = { n: 0, pnl: 0, score: 0, bars: 0, lots: 0 };
        by3K[k].n++;
        by3K[k].pnl += c.pnl ?? 0;
        by3K[k].score += c.foldScore ?? 0;
        by3K[k].bars += c.bars ?? 0;
        by3K[k].lots += c.closedLots ?? 0;
      }
      const total3 = fold3Closes.length;
      const sumPnl3 = fold3Closes.reduce((s, c) => s + (c.pnl ?? 0), 0);
      out(`\n═══ FOLD-3 PARTIAL FOLDS BY RUNG (curK) — P&L approximated @ ${bktTf} ═══`);
      out(`Total: ${total3} events, sum P&L $${sumPnl3.toFixed(0)}`);
      out('| curK | Count | % | Sum P&L | Avg P&L | Avg foldScore | Avg closed lots | Avg bars |');
      out('|------|-------|---|---------|---------|---------------|-----------------|----------|');
      for (const k of Object.keys(by3K).map(Number).sort((a, b) => a - b)) {
        const { n, pnl, score, bars, lots } = by3K[k];
        out(`| ${k} | ${n} | ${(n / total3 * 100).toFixed(1)}% | $${pnl.toFixed(0)} | $${(pnl / n).toFixed(0)} | ${(score / n).toFixed(2)} | ${(lots / n).toFixed(2)} | ${(bars / n).toFixed(0)} |`);
      }
    }

  // Per-close detail for give-up events (if any)
  const giveups = basketCloses.filter(c => c.reason === 'economic_giveup' || c.reason === 'recovery_giveup');
  if (giveups.length) {
    out('\n═══ GIVE-UP EVENTS ═══');
    out('| Date | Side | maxK | P&L | Bars held | Score | pRec / BE | Exit |');
    out('|------|------|------|-----|-----------|-------|-----------|------|');
    for (const c of giveups) {
      const d = new Date(c.barTime * 1000).toISOString().substring(0, 10);
      const score = c.recoveryScore ?? c.score ?? '';
      const probs = (c.pRec != null && c.breakEvenP != null) ? `${c.pRec} / ${c.breakEvenP}` : '';
      out(`| ${d} | ${c.side ?? ''} | ${c.maxK ?? ''} | $${(c.pnl ?? 0).toFixed(0)} | ${c.bars ?? ''} | ${score} | ${probs} | ${c.exitPrice ?? ''} |`);
    }
  }
}

// ── Trade fill analysis (from trade.filled events) ─────────────────────────
if (tradeFills.length) {
  out('\n═══ TRADE FILL ANALYSIS ═══');

  // Summary by kind
  const byKind = {};
  for (const f of tradeFills) {
    const k = f.kind || 'unknown';
    if (!byKind[k]) byKind[k] = { n: 0, pnl: 0, wins: 0, losses: 0, best: -Infinity, worst: Infinity };
    const g = byKind[k];
    g.n++;
    g.pnl += f.pnl ?? 0;
    if ((f.pnl ?? 0) > 0) g.wins++; else g.losses++;
    if ((f.pnl ?? 0) > g.best) g.best = f.pnl;
    if ((f.pnl ?? 0) < g.worst) g.worst = f.pnl;
  }
  out('| Kind | Count | Sum P&L | Avg P&L | Win% | Best | Worst |');
  out('|------|-------|---------|---------|------|------|-------|');
  for (const [kind, g] of Object.entries(byKind).sort((a, b) => b[1].n - a[1].n)) {
    const avg = g.pnl / g.n;
    const wr = (g.wins / g.n * 100).toFixed(0);
    out(`| ${kind} | ${g.n} | $${g.pnl.toFixed(0)} | $${avg.toFixed(2)} | ${wr}% | $${g.best.toFixed(2)} | $${g.worst.toFixed(2)} |`);
  }

  // Bracket fills by size (separate tables for TP and SL)
  const bracketTpFills = tradeFills.filter(f => f.kind === 'bracket_tp');
  const bracketSlFills = tradeFills.filter(f => f.kind === 'bracket_sl');
  // Round-trip cost for `qty` base units: spread is in price units per unit,
  // per-lot fees are charged on entry and exit against the symbol contract size.
  const brokerConfig = manifest?.broker ?? null;
  const costSymbol = manifest?.symbol ?? summary?.symbol ?? null;
  const hasCostConfig = Boolean(brokerConfig && costSymbol);
  const spread = Number(brokerConfig?.spread ?? 0);
  const perLotFee = Number(brokerConfig?.perLotFee ?? 0);
  const manifestContractSize = Number(manifest?.symbolMechanics?.contractSize);
  const contractSize = Number.isFinite(manifestContractSize) && manifestContractSize > 0
    ? manifestContractSize
    : costSymbol ? (getSymbolDefaults(costSymbol).contractSize || 1) : 1;
  const costForQty = (qty) => spread * qty + 2 * perLotFee * (qty / contractSize);

  const emitBracketTable = (title, fills) => {
    if (!fills.length) return;
    out(`\n═══ ${title} ═══`);
    const byQty = {};
    for (const f of fills) {
      const qty = f.qty ?? 0;
      if (!byQty[qty]) byQty[qty] = { n: 0, pnl: 0 };
      byQty[qty].n++;
      byQty[qty].pnl += f.pnl ?? 0;
    }
    out(hasCostConfig ? '| Units | Count | Sum P&L | Avg P&L | Eff% |' : '| Units | Count | Sum P&L | Avg P&L |');
    out(hasCostConfig ? '|------|-------|---------|---------|------|' : '|------|-------|---------|---------|');
    for (const qty of Object.keys(byQty).map(Number).sort((a, b) => a - b)) {
      const g = byQty[qty];
      const avg = g.pnl / g.n;
      if (!hasCostConfig) {
        out(`| ${qty.toFixed(2)} | ${g.n} | $${g.pnl.toFixed(0)} | $${avg.toFixed(2)} |`);
        continue;
      }
      const cost = costForQty(qty);
      const gross = avg + cost;
      const eff = gross > 0 ? (cost / gross * 100).toFixed(1) : '-';
      out(`| ${qty.toFixed(2)} | ${g.n} | $${g.pnl.toFixed(0)} | $${avg.toFixed(2)} | ${eff} |`);
    }
  };

  emitBracketTable('BRACKET TP FILLS BY SIZE (UNITS)', bracketTpFills);
  emitBracketTable('BRACKET SL FILLS BY SIZE (UNITS)', bracketSlFills);

  // Side breakdown
  const bySide = {};
  for (const f of tradeFills) {
    const s = f.side || 'unknown';
    if (!bySide[s]) bySide[s] = { n: 0, pnl: 0, wins: 0 };
    bySide[s].n++;
    bySide[s].pnl += f.pnl ?? 0;
    if ((f.pnl ?? 0) > 0) bySide[s].wins++;
  }
  out('\n═══ TRADE FILL ANALYSIS BY SIDE ═══');
  out('| Side | Count | Sum P&L | Avg P&L | Win% |');
  out('|------|-------|---------|---------|------|');
  for (const [side, g] of Object.entries(bySide).sort()) {
    const avg = g.pnl / g.n;
    const wr = (g.wins / g.n * 100).toFixed(0);
    out(`| ${side} | ${g.n} | $${g.pnl.toFixed(0)} | $${avg.toFixed(2)} | ${wr}% |`);
  }

  // Reconciliation: sum of fill P&L vs net P&L from equity
  const totalFillPnl = tradeFills.reduce((a, f) => a + (f.pnl ?? 0), 0);
  const finalEquity = snapshots.length ? snapshots[snapshots.length - 1].equity : null;
  const initialCapital = summary ? summary.initialCapital : 100000;
  const netPnlFromEquity = finalEquity != null ? finalEquity - initialCapital : null;
  const gap = netPnlFromEquity != null ? netPnlFromEquity - totalFillPnl : null;

  const expectedOpen = openPnl + openSwap - openCommission;
  const residual = gap != null ? gap - expectedOpen : null;

  out('\n═══ FILL P&L RECONCILIATION ═══');
  out('| Metric | Value |');
  out('|--------|-------|');
  out(`| Sum of trade.filled P&L | $${totalFillPnl.toFixed(2)} |`);
  if (netPnlFromEquity != null) out(`| Net P&L (equity - capital) | $${netPnlFromEquity.toFixed(2)} |`);
  out(`| Open P&L + Open Swap - Open Commission | $${expectedOpen.toFixed(2)} |`);
  if (gap != null) out(`| Gap (fees/swap + open exposure) | $${gap.toFixed(2)} |`);
  if (residual != null) out(`| Residual (should be ~0) | $${residual.toFixed(2)} |`);
  out(`| Total fills | ${tradeFills.length} |`);
}

// ── Open positions at end of data (from run.report.open.positions) ──────────
if (openPositions.length) {
  out('\n═══ OPEN POSITIONS (AT END OF DATA) ═══');
  out('| Ticket | Entry | Side | Qty | Entry Price | Mark Price | Open P&L | Swap | Entry Fee |');
  out('|--------|-------|------|-----|-------------|------------|----------|------|-----------|');
  for (const p of openPositions) {
    out(`| ${p.ticket ?? ''} | ${p.entryId ?? ''} | ${p.direction ?? ''} | ${p.qty ?? ''} | ${p.entryPrice != null ? Number(p.entryPrice).toFixed(2) : ''} | ${p.markPrice != null ? Number(p.markPrice).toFixed(2) : ''} | $${Number(p.openPnl ?? 0).toFixed(2)} | $${Number(p.swap ?? 0).toFixed(2)} | $${Number(p.commission ?? 0).toFixed(2)} |`);
  }
}

// ── Interpretation & Analysis (self-contained, no cross-strategy comparison) ──
function generateInterpretation() {
  // (Regime-based analysis removed by request — reports no longer cross-reference
  // market regime data from OHLC summaries or the regime index.)

  // ── Build interpretation ────────────────────────────────────────────────
  const interp = [];
  const m = summary?.metrics;
  if (!m) return '';

  const netPnl = m.netProfit ?? 0;
  const netPnlPct = m.netProfitPercent ?? 0;
  const maxDd = dailyMaxDD;
  const calmar = m.daily?.calmarRatio ?? m.calmarRatio ?? null;
  const ratioWindow = summaryWindow(summary);
  const pf = m.profitFactor ?? 0;
  const wr = m.winRate ?? 0;
  const totalTr = m.totalTrades ?? 0;
  const pnlPerDD = dailyMaxDD > 0 ? (netPnlPct / dailyMaxDD) : 0;

  // ── Source Strategy (from run.manifest — parser does not extract params) ─
  interp.push('### Source Strategy');
  interp.push('');
  if (manifest?.strategyFile) {
    // Basename only — the manifest records the path as invoked, which on
    // Windows is a full drive path that bloats the report table.
    const baseName = (p) => String(p).split(/[\\/]/).pop();
    interp.push('| Field | Value |');
    interp.push('|-------|-------|');
    interp.push(`| Strategy file | \`${baseName(manifest.strategyFile)}\` |`);
    if (manifest.portFile) interp.push(`| Port (.mjs) | \`${baseName(manifest.portFile)}\` |`);
    if (manifest.scriptName) interp.push(`| Script | ${manifest.scriptName} |`);
    if (manifest.symbol) interp.push(`| Symbol / TF | ${manifest.symbol} ${manifest.timeframe || ''} |`);
    if (manifest.broker) {
      const b = manifest.broker;
      const brokerBits = [];
      if (b.spread != null) brokerBits.push(`spread=${b.spread}`);
      if (b.perLotFee != null) brokerBits.push(`perLotFee=${b.perLotFee}`);
      if (b.capital != null) brokerBits.push(`capital=${b.capital}`);
      if (b.fillTimeframe) brokerBits.push(`fillTf=${b.fillTimeframe}`);
      if (b.candlePrice) brokerBits.push(`candlePrice=${b.candlePrice}`);
      interp.push(`| Broker | ${brokerBits.join(', ')} |`);
    }
    interp.push('');
    interp.push('Read the strategy file above for parameters and logic.');
  } else {
    interp.push('No `run.manifest` event in this journal — source strategy path not recorded.');
    interp.push('');
  }

  // ── Strategy Inputs (from run.manifest.inputs or run.report.inputs) ────
  const reportInputs = manifest?.inputs;
  if (reportInputs && typeof reportInputs === 'object' && Object.keys(reportInputs).length > 0) {
    interp.push('### Strategy Inputs');
    interp.push('');
    interp.push('| Parameter | Value |');
    interp.push('|-----------|-------|');
    for (const [key, val] of Object.entries(reportInputs)) {
      interp.push(`| ${key} | ${val} |`);
    }
    interp.push('');
  }


  // ── Performance Assessment ──────────────────────────────────────────────
  interp.push('### Performance Assessment');
  interp.push('');
  // A zero-trade run has no ratios worth narrating. Printing "unprofitable" off
  // a $0 P&L, or 0.00 for Calmar/PF/DD, reads as a performance verdict when the
  // real cause is structural: the window never got past the strategy's warmup
  // guard. Say that instead, and stop before the ratio sections.
  if (totalTr === 0) {
    const rej = getRejectedStats();
    interp.push('**The strategy placed no trades over this period.** Final capital equals initial capital, so every return and risk ratio is undefined rather than zero.');
    interp.push('');
    if (rej.total > 0) {
      interp.push(`- **${rej.total} order request(s) were rejected**, so no trade could be opened. Most common reason (${rej.topCount}): \`${rej.topReason}\`.`);
      interp.push('- Fix the rejected order parameters named in the reason above, then re-run.');
    } else {
      interp.push('- This is almost always a **window too short to trade in**, not an unprofitable strategy. The warmup guard is keyed to the longest indicator lookback and `return`s early on every bar until it is satisfied (e.g. HTF EMA(600) ⇒ `candleIndex < 1205`). Until the delivered bar count exceeds that, no signal logic runs at all.');
      interp.push('- Diagnostic: a run that is purely starved emits **zero** `console.journal` events — not even seed vetoes. If the journal has veto events but no fills, the guard was cleared and the cause is signal conditions instead.');
      interp.push('- Fix: extend `--from` to include a lead-in of at least the longest lookback in bars, then read only the portion of the run inside the requested window.');
    }
    interp.push('');
    return interp.join('\n');
  }
  const verdict = netPnl > 0 ? 'profitable' : 'unprofitable';
  interp.push(`The strategy is **${verdict}** over the backtest period, generating **$${netPnl.toFixed(0)} (${netPnlPct.toFixed(1)}%)** on $${summary.initialCapital.toFixed(0)} initial capital.`);
  interp.push('');
  if (calmar != null) {
    const calmarDesc = calmar > 1.5 ? 'strong' : calmar > 0.7 ? 'acceptable' : calmar > 0 ? 'poor' : 'negative';
    interp.push(`- **Risk-adjusted return**: Calmar ratio of **${fmtAnnualisedValue(calmar, ratioWindow.status)}** (${calmarDesc}) — annualized return per unit of max drawdown. P&L/MaxDD ratio of **${Math.abs(pnlPerDD).toFixed(2)}** — cumulative P&L per dollar of peak drawdown risk.`);
  } else {
    interp.push(`- **Risk-adjusted return**: Calmar ratio is not shown — annualised ratios need at least 30 calendar days of data and at least one closed trade. P&L/MaxDD ratio of **${Math.abs(pnlPerDD).toFixed(2)}** — cumulative P&L per dollar of peak drawdown risk.`);
  }
  if (ratioWindow.status === 'extrapolated') {
    interp.push(`- ${ANNUALISATION_FOOTNOTE}`);
  }
  interp.push(`- **Consistency**: Profit factor of **${pf.toFixed(2)}** with **${wr.toFixed(1)}%** win rate across ${totalTr} trades.`);
  interp.push(`- **Drawdown severity**: Max Drawdown of **${maxDd.toFixed(1)}%** (daily granularity). ${maxDd > 50 ? 'Severe drawdown — the strategy spends extended periods underwater, increasing margin pressure and stop-out risk.' : maxDd > 30 ? (basketCloses.length ? 'Significant drawdown — realistic for grid/martingale strategies but requires adequate capitalisation.' : 'Significant drawdown — requires adequate capitalisation.') : 'Drawdown is within acceptable bounds for the strategy type.'}`);
  interp.push('');

  // ── Basket Behavior Analysis ────────────────────────────────────────────
  if (basketCloses.length) {
    interp.push('### Basket Behavior Analysis');
    interp.push('');
    const byReason = {};
    for (const c of basketCloses) {
      const r = c.reason || 'unknown';
      if (!byReason[r]) byReason[r] = [];
      byReason[r].push(c);
    }
    const tpCloses = byReason['tp'] || [];
    const foldCloses = byReason['fold'] || [];
    const tpPnl = tpCloses.reduce((a, c) => a + (c.pnl ?? 0), 0);
    const foldPnl = foldCloses.reduce((a, c) => a + (c.pnl ?? 0), 0);

    interp.push(`- **${basketCloses.length}** total baskets: **${tpCloses.length}** TP exits (+$${tpPnl.toFixed(0)}) and **${foldCloses.length}** fold exits (${foldPnl < 0 ? '-' : ''}$${Math.abs(foldPnl).toFixed(0)}).`);
    if (foldCloses.length > 0) {
      const avgFoldLoss = foldPnl / foldCloses.length;
      const avgFoldK = foldCloses.reduce((a, c) => a + (c.maxK ?? 0), 0) / foldCloses.length;
      const avgFoldBars = foldCloses.reduce((a, c) => a + (c.bars ?? 0), 0) / foldCloses.length;
      interp.push(`- Fold baskets average **maxK=${avgFoldK.toFixed(1)}** and **${avgFoldBars.toFixed(0)} bars** held, with avg loss **$${avgFoldLoss.toFixed(0)}**.`);
      const foldDominated = Math.abs(foldPnl) > tpPnl;
      interp.push(foldDominated
        ? `- **Fold losses ($${Math.abs(foldPnl).toFixed(0)}) exceed TP gains ($${tpPnl.toFixed(0)})** — the tail risk events are destroying more value than the frequent small wins generate.`
        : `- TP gains ($${tpPnl.toFixed(0)}) cover fold losses ($${Math.abs(foldPnl).toFixed(0)}) with **$${(tpPnl - Math.abs(foldPnl)).toFixed(0)}** residual.`
      );
    }

    // Rung depth analysis
    const byK = {};
    for (const c of basketCloses) {
      const k = c.maxK ?? -1;
      if (!byK[k]) byK[k] = { n: 0, pnl: 0 };
      byK[k].n++;
      byK[k].pnl += c.pnl ?? 0;
    }
    const maxK = Math.max(...Object.keys(byK).map(Number));
    const topK = byK[maxK];
    if (topK && topK.pnl < 0) {
      const topKPct = (topK.n / basketCloses.length * 100).toFixed(1);
      interp.push(`- **maxK=${maxK} baskets** (${topK.n} baskets, ${topKPct}% of total) account for **$${topK.pnl.toFixed(0)}** in losses — these deep-grid events are the primary source of drawdown.`);
    }
    const lowK = (byK[0]?.n ?? 0) + (byK[1]?.n ?? 0);
    const lowKPct = (lowK / basketCloses.length * 100).toFixed(1);
    interp.push(`- **${lowKPct}%** of baskets close at k0-k1 (shallow grids) — these are the high-frequency small wins that drive the strategy's base return.`);
    interp.push('');
  }

  // ── Trade Analysis (directional balance) ─────────────────────────────────
  if (tradeFills.length) {
    const bySide = {};
    for (const f of tradeFills) {
      const s = f.side || 'unknown';
      if (!bySide[s]) bySide[s] = { n: 0, pnl: 0 };
      bySide[s].n++;
      bySide[s].pnl += f.pnl ?? 0;
    }
    const sides = Object.entries(bySide);
    if (sides.length >= 2) {
      const [s1, s2] = sides;
      interp.push('### Trade Analysis');
      interp.push('');
      interp.push(`- **Directional balance**: ${s1[0]} side: $${s1[1].pnl.toFixed(0)} (${s1[1].n} fills), ${s2[0]} side: $${s2[1].pnl.toFixed(0)} (${s2[1].n} fills). ${Math.sign(s1[1].pnl) !== Math.sign(s2[1].pnl) ? 'There is a clear directional bias — one side is subsidizing the other.' : 'Both sides contribute similarly to overall P&L.'}`);
      interp.push('');
    }
  }

  // ── Ideas to try next ───────────────────────────────────────────────────
  const ideas = [];

  if (basketCloses.length) {
    const byReason2 = {};
    for (const c of basketCloses) {
      const r = c.reason || 'unknown';
      if (!byReason2[r]) byReason2[r] = [];
      byReason2[r].push(c);
    }
    const tp2 = byReason2['tp'] || [];
    const fold2 = byReason2['fold'] || [];
    const tpPnl2 = tp2.reduce((a, c) => a + (c.pnl ?? 0), 0);
    const foldPnl2 = fold2.reduce((a, c) => a + (c.pnl ?? 0), 0);
    if (fold2.length > 0 && Math.abs(foldPnl2) > tpPnl2) {
      const avgFoldBars2 = fold2.reduce((a, c) => a + (c.bars ?? 0), 0) / fold2.length;
      ideas.push(`- **Cut the fold tail**: ${fold2.length} fold exits cost $${Math.abs(foldPnl2).toFixed(0)} vs $${tpPnl2.toFixed(0)} of TP gains. Test a harder maxBasketLoss, a smaller maxBasketLots, or a lower rung cap so the deepest baskets never form.`);
      ideas.push(`- **Shorten maxBasketBars**: folds average ${avgFoldBars2.toFixed(0)} bars held — a tighter time stop (sweep 400/600/800) cuts bleed duration, at the cost of more premature folds on recoverable baskets.`);
    }
    const byK2 = {};
    for (const c of basketCloses) {
      const k = c.maxK ?? -1;
      if (!byK2[k]) byK2[k] = { n: 0, pnl: 0 };
      byK2[k].n++;
      byK2[k].pnl += c.pnl ?? 0;
    }
    const maxK2 = Math.max(...Object.keys(byK2).map(Number));
    const topK2 = byK2[maxK2];
    if (topK2 && topK2.pnl < 0 && topK2.n >= 10) {
      ideas.push(`- **Cap depth before maxK=${maxK2}**: ${topK2.n} baskets reached the deepest rung for $${Math.abs(topK2.pnl).toFixed(0)} in losses. A hard stop at maxK=${maxK2 - 1} (or a size ceiling below the lot cap) converts those into a smaller, earlier cut.`);
    }
  }

  if (tradeFills.length) {
    const wins = tradeFills.filter(f => (f.pnl ?? 0) > 0);
    const losses = tradeFills.filter(f => (f.pnl ?? 0) <= 0);
    if (wins.length && losses.length) {
      const avgWin = wins.reduce((a, f) => a + f.pnl, 0) / wins.length;
      const avgLoss = Math.abs(losses.reduce((a, f) => a + f.pnl, 0) / losses.length);
      if (avgLoss > avgWin && basketCloses.length) {
        ideas.push(`- **Fix the payoff asymmetry**: avg win $${avgWin.toFixed(2)} vs avg loss $${avgLoss.toFixed(2)} — needs higher per-basket TP, smaller rung size, or an earlier fold to flip expectancy.`);
      }
    }
    const bySide3 = {};
    for (const f of tradeFills) {
      const s = f.side || 'unknown';
      if (!bySide3[s]) bySide3[s] = { n: 0, pnl: 0 };
      bySide3[s].n++;
      bySide3[s].pnl += f.pnl ?? 0;
    }
    const sides3 = Object.entries(bySide3);
    if (sides3.length >= 2) {
      const [s1, s2] = sides3;
      if (Math.sign(s1[1].pnl) !== Math.sign(s2[1].pnl)) {
        ideas.push(`- **Investigate the directional bias**: ${s1[0]} side $${s1[1].pnl.toFixed(0)} vs ${s2[0]} side $${s2[1].pnl.toFixed(0)} — try side-specific thresholds or a trend-slope gate (e.g. only buy when the EMA slope is positive).`);
      }
    }
  }

  // Grid-specific suggestions only apply to basket/grid strategies.
  if (basketCloses.length) {
    // Generic parameter sweeps — actual values live in the source file, so the
    // report only suggests WHAT to sweep, not the current numbers.
    ideas.push('- **Sweep the core grid parameters** (gridStep / profitOffset / growthFactor) around their current values in the source file, and compare P&L/MaxDD ratios — not just net P&L.');
    ideas.push('- **Tighten seed quality** (widen the RSI band, require an EMA slope, or add an ADX gate) so the grid opens fewer baskets into fresh adverse moves.');
  }

  if (ideas.length) {
    interp.push('### Ideas to try next');
    interp.push('');
    interp.push(ideas.join('\n'));
    interp.push('');
  }
  return interp.join('\n');
}

// ── Write markdown file alongside the journal ───────────────────────────────
const journalDir = dirname(journalPath);
const journalBase = basename(journalPath, '.jsonl');
const mdPath = join(journalDir, journalBase + '.md');

// Write the collected lines as markdown, with section headers as markdown headings
// Extract strategy name from the journal filename (the text run.report box is no
// longer emitted to the journal — machine metrics live in run.summary).
let strategyName = manifest?.scriptName || journalBase;
let mdOut = `# Strategy: ${strategyName}\n`;
if (periodStr) mdOut += `${periodStr}\n`;
mdOut += '\n';
for (const raw of mdLines) {
  const l = raw.replace(/^\n/, ''); // strip leading newline for matching
  if (l === '═══ SUMMARY ═══') {
    mdOut += '## Summary\n\n';
    continue;
  }
  if (l === '═══ OVERALL METRICS ═══') {
    mdOut += '\n## Overall Metrics\n\n';
    continue;
  }
  if (l === '═══ RISK METRICS BY GRANULARITY ═══') {
    mdOut += '\n## Risk Metrics by Granularity\n\n';
    continue;
  }
  if (l === '═══ MONTHLY SUMMARY TABLE ═══') {
    mdOut += '\n## Monthly Summary Table\n\n';
    continue;
  }
  if (l === '═══ REJECTED ORDERS ═══') {
    mdOut += '\n## Rejected Orders\n\n';
    continue;
  }
  if (l.startsWith('═══ BASKET CLOSE ANALYSIS')) {
    const tag = l.match(/\(P&L approximated @ (.+?)\)/);
    mdOut += `\n## Basket Close Analysis${tag ? ` _(${tag[1]})_` : ''}\n\n`;
    continue;
  }
  if (l.startsWith('═══ TP FLATTENS BY RUNG (maxK)')) {
    const tag = l.match(/approximated @ (.+?)\)/);
    mdOut += `\n## TP Flattens by Rung (maxK)${tag ? ` _(${tag[1]})_` : ''}\n\n`;
    continue;
  }
  if (l.startsWith('═══ FOLD FLATTENS BY RUNG (maxK)')) {
    const tag = l.match(/approximated @ (.+?)\)/);
    mdOut += `\n## Fold Flattens by Rung (maxK)${tag ? ` _(${tag[1]})_` : ''}\n\n`;
    continue;
  }
  if (l.startsWith('═══ FOLD-3 PARTIAL FOLDS BY RUNG (curK)')) {
    const tag = l.match(/approximated @ (.+?)\)/);
    mdOut += `\n## Fold-3 Partial Folds by Rung (curK)${tag ? ` _(${tag[1]})_` : ''}\n\n`;
    continue;
  }
  if (l === '═══ GIVE-UP EVENTS ═══') {
    mdOut += '\n## Give-Up Events\n\n';
    continue;
  }
  if (l === '═══ TRADE FILL ANALYSIS ═══') {
    mdOut += '\n## Trade Fill Analysis\n\n';
    continue;
  }
  if (l === '═══ TRADE FILL ANALYSIS BY SIDE ═══') {
    mdOut += '\n## Trade Fill Analysis by Side\n\n';
    continue;
  }
  if (l === '═══ BRACKET TP FILLS BY SIZE (UNITS) ═══') {
    mdOut += '\n## Bracket TP Fills by Size (Units)\n\n';
    continue;
  }
  if (l === '═══ BRACKET SL FILLS BY SIZE (UNITS) ═══') {
    mdOut += '\n## Bracket SL Fills by Size (Units)\n\n';
    continue;
  }
  if (l === '═══ FILL P&L RECONCILIATION ═══') {
    mdOut += '\n## Fill P&L Reconciliation\n\n';
    continue;
  }
  if (l === '═══ OPEN POSITIONS (AT END OF DATA) ═══') {
    mdOut += '\n## Open Positions (at End of Data)\n\n';
    continue;
  }
  if (l === '═══ INTERPRETATION AND ANALYSIS ═══') {
    mdOut += '\n## Interpretation and Analysis\n\n';
    continue;
  }
  if (l === '') continue; // skip empty lines
  mdOut += sanitizeForMarkdown(l) + '\n';
}

// Append interpretation section (only to markdown, not console)
const interpretationText = generateInterpretation();
if (interpretationText) {
  mdOut += '\n## Interpretation and Analysis\n\n';
  mdOut += interpretationText + '\n';
}

// Append run report as code block (only to markdown)
// Uses engine data exclusively — no fallback computations.
{
  mdOut += '\n## Run Report\n\n```\n';
  if (report?.lines) {
    for (const l of report.lines) mdOut += sanitizeForMarkdown(l) + '\n';
  } else if (summary) {
    // Synthesise from engine's structured run.summary
    const m = summary.metrics;
    const status = summaryWindow(summary).status;
    mdOut += `Script: ${journalBase}\n`;
    mdOut += `Period: ${summary.startTime?.substring(0, 10)} -> ${summary.endTime?.substring(0, 10)}\n`;
    mdOut += `Net Profit: ${m.netProfit.toFixed(2)} (${m.netProfitPercent.toFixed(2)}%)\n`;
    mdOut += `Profit Factor: ${m.profitFactor ? m.profitFactor.toFixed(2) : 'inf'}\n`;
    mdOut += `Total Trades: ${m.totalTrades}\n`;
    mdOut += `Win Rate: ${m.winRate.toFixed(1)}%\n`;
    mdOut += `Max Drawdown (open): ${m.maxDrawdownOpenPercent.toFixed(2)}%\n`;
    mdOut += `Max Drawdown (closed): ${m.maxDrawdownClosedPercent.toFixed(2)}%\n`;
    mdOut += `Sharpe Ratio: ${fmtAnnualisedValue(m.sharpeRatio, status, 2)}\n`;
    mdOut += `Sortino Ratio: ${fmtAnnualisedValue(m.sortinoRatio, status, 2)}\n`;
    mdOut += `Calmar: ${fmtAnnualisedValue(m.calmarRatio, status, 2)}\n`;
    mdOut += `Initial Capital: ${summary.initialCapital.toFixed(2)}\n`;
    mdOut += `Final Equity: ${summary.finalEquity.toFixed(2)}\n`;
    mdOut += `Open P&L: ${openPnl.toFixed(2)} (${openPositionCount} open)\n`;
    mdOut += `Open Swap: ${openSwap.toFixed(2)}\n`;
    mdOut += `Open Commission: ${openCommission.toFixed(2)}\n`;
    if ((m.totalTrades ?? 0) === 0) {
      mdOut += '  Annualised ratios need at least one closed trade.\n';
    } else if (status === 'insufficient') {
      mdOut += '  Annualised ratios are omitted until the backtest covers at least 30 calendar days.\n';
    } else if (status === 'extrapolated') {
      mdOut += `  ${ANNUALISATION_FOOTNOTE}\n`;
    }
  }
  // Append granularity breakdown from engine data (only if report doesn't already include it)
  const m = summary?.metrics;
  const reportHasGranularity = report?.lines?.some(l => l.includes('Risk Metrics by Granularity'));
  if (!reportHasGranularity && (m?.daily || m?.monthly)) {
    const status = summaryWindow(summary).status;
    const dStatus = m.daily?.annualisationStatus ?? status;
    const moStatus = m.monthly?.annualisationStatus ?? status;
    const num = (v, dec = 2) => (v != null && Number.isFinite(v) ? v.toFixed(dec) : '—');
    const ann = (v, st, dec = 2) => fmtAnnualisedValue(v, st, dec);
    mdOut += '\n━━━ Risk Metrics by Granularity ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n';
    mdOut += `Metric                   Bar     Daily   Monthly\n`;
    mdOut += `Max DD (%)     ${num(m.maxDrawdownOpenPercent).padStart(7)}%  ${num(m.daily?.maxDrawdownPercent).padStart(7)}%  ${num(m.monthly?.maxDrawdownPercent).padStart(7)}%\n`;
    mdOut += `Sharpe         ${ann(m.sharpeRatio, status, 2).padStart(7)}    ${ann(m.daily?.sharpeRatio, dStatus, 2).padStart(5)}    ${ann(m.monthly?.sharpeRatio, moStatus, 2).padStart(5)}\n`;
    mdOut += `Sortino        ${ann(m.sortinoRatio, status, 2).padStart(7)}    ${ann(m.daily?.sortinoRatio, dStatus, 2).padStart(5)}    ${ann(m.monthly?.sortinoRatio, moStatus, 2).padStart(5)}\n`;
    mdOut += `Calmar (ann.)  ${ann(m.calmarRatio, status, 2).padStart(7)}    ${ann(m.daily?.calmarRatio, dStatus, 2).padStart(5)}    ${ann(m.monthly?.calmarRatio, moStatus, 2).padStart(5)}\n`;
    const dVol = m.daily?.volatility, mVol = m.monthly?.volatility;
    const dVolText = dVol != null && Number.isFinite(dVol)
      ? formatAnnualised(`${(dVol * 100).toFixed(1)}%`, dStatus)
      : '    —';
    const mVolText = mVol != null && Number.isFinite(mVol)
      ? formatAnnualised(`${(mVol * 100).toFixed(1)}%`, moStatus)
      : '    —';
    mdOut += `Vol (ann.)          —  ${dVolText.padStart(5)}  ${mVolText.padStart(7)}\n`;
    mdOut += `Periods       every bar  ${(m.daily ? m.daily.periodsCount + 'd' : '—').padStart(7)}  ${(m.monthly ? m.monthly.periodsCount + 'm' : '—').padStart(7)}\n`;
    mdOut += '\n  All ratios annualized. Bar: per-trade returns × √252. Daily: period-end returns × √365. Monthly: × √12.\n';
    mdOut += '  Calmar = annualized return / max DD %. Daily values are the authoritative risk metrics.\n';
    if ((m.totalTrades ?? 0) === 0) {
      mdOut += '  Annualised ratios need at least one closed trade.\n';
    } else if ([status, dStatus, moStatus].includes('insufficient')) {
      mdOut += '  Annualised ratios are omitted until the backtest covers at least 30 calendar days.\n';
    } else if ([status, dStatus, moStatus].includes('extrapolated')) {
      mdOut += `  ${ANNUALISATION_FOOTNOTE}\n`;
    }
  }
  mdOut += '```\n';
}

writeFileSync(mdPath, mdOut);
console.log(`\nMarkdown: ${mdPath}`);
