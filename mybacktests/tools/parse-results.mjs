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

console.log('Journal:', basename(journalPath));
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
  else if (o.type === 'trade.filled') {
    tradeFills.push({ barTime: o.bar_time, ...o.data });
  }
  else if (o.type === 'trade.rejected') {
    tradeRejections.push({ barTime: o.bar_time, ...o.data });
  }
}

// ── Regime context (constant maps — BTCUSD 5m, 2020-05 to 2026-07) ─────────
// OHLC monthly regime from price structure (source: BTCUSD_ohlc_summary.md)
const OHLC_REGIME = {
  '2020-05':'STRONG_UP','2020-06':'DRIFT_DN','2020-07':'STRONG_UP','2020-08':'DRIFT_UP','2020-09':'TREND_DN',
  '2020-10':'STRONG_UP','2020-11':'STRONG_UP','2020-12':'STRONG_UP',
  '2021-01':'STRONG_UP','2021-02':'STRONG_UP','2021-03':'STRONG_UP','2021-04':'DRIFT_DN','2021-05':'STRONG_DN',
  '2021-06':'TREND_DN','2021-07':'STRONG_UP','2021-08':'STRONG_UP','2021-09':'TREND_DN','2021-10':'STRONG_UP',
  '2021-11':'TREND_DN','2021-12':'STRONG_DN',
  '2022-01':'STRONG_DN','2022-02':'STRONG_UP','2022-03':'TREND_UP','2022-04':'STRONG_DN','2022-05':'STRONG_DN',
  '2022-06':'STRONG_DN','2022-07':'STRONG_UP','2022-08':'STRONG_DN','2022-09':'DRIFT_DN','2022-10':'TREND_UP',
  '2022-11':'STRONG_DN','2022-12':'DRIFT_DN',
  '2023-01':'STRONG_UP','2023-02':'WIDE_CHOP','2023-03':'STRONG_UP','2023-04':'DRIFT_UP','2023-05':'TREND_DN',
  '2023-06':'STRONG_UP','2023-07':'DRIFT_DN','2023-08':'STRONG_DN','2023-09':'DRIFT_UP','2023-10':'STRONG_UP',
  '2023-11':'STRONG_UP','2023-12':'STRONG_UP',
  '2024-01':'WIDE_CHOP','2024-02':'STRONG_UP','2024-03':'STRONG_UP','2024-04':'STRONG_DN','2024-05':'STRONG_UP',
  '2024-06':'TREND_DN','2024-07':'DRIFT_UP','2024-08':'STRONG_DN','2024-09':'TREND_UP','2024-10':'STRONG_UP',
  '2024-11':'STRONG_UP','2024-12':'DRIFT_DN',
  '2025-01':'STRONG_UP','2025-02':'STRONG_DN','2025-03':'DRIFT_DN','2025-04':'STRONG_UP','2025-05':'STRONG_UP',
  '2025-06':'DRIFT_UP','2025-07':'TREND_UP','2025-08':'TREND_DN','2025-09':'TREND_UP','2025-10':'DRIFT_DN',
  '2025-11':'STRONG_DN','2025-12':'WIDE_CHOP',
  '2026-01':'STRONG_DN','2026-02':'STRONG_DN','2026-03':'DRIFT_UP','2026-04':'STRONG_UP','2026-05':'DRIFT_DN',
  '2026-06':'STRONG_DN','2026-07':'TREND_UP',
};
// Labeler dominant per-month regime (source: regime-index-btcusd-5m.json)
const LABELER_REGIME = {
  '2020-05':'','2020-06':'OSCI','2020-07':'OSCI','2020-08':'OSCI','2020-09':'OSCI',
  '2020-10':'OSCI','2020-11':'OSCI','2020-12':'OSCI',
  '2021-01':'OSCI','2021-02':'OSCI','2021-03':'OSCI','2021-04':'OSCI','2021-05':'OSCI',
  '2021-06':'OSCI','2021-07':'OSCI','2021-08':'OSCI','2021-09':'OSCI','2021-10':'GRIN',
  '2021-11':'OSCI','2021-12':'OSCI',
  '2022-01':'OSCI','2022-02':'OSCI','2022-03':'OSCI','2022-04':'OSCI','2022-05':'OSCI',
  '2022-06':'OSCI','2022-07':'OSCI','2022-08':'OSCI','2022-09':'OSCI','2022-10':'OSCI',
  '2022-11':'SPIK','2022-12':'SPIK',
  '2023-01':'SPIK','2023-02':'OSCI','2023-03':'GRIN','2023-04':'SPIK','2023-05':'SPIK',
  '2023-06':'SPIK','2023-07':'SPIK','2023-08':'SPIK','2023-09':'SPIK','2023-10':'SPIK',
  '2023-11':'OSCI','2023-12':'OSCI',
  '2024-01':'OSCI','2024-02':'OSCI','2024-03':'OSCI','2024-04':'SPIK','2024-05':'SPIK',
  '2024-06':'SPIK','2024-07':'OSCI','2024-08':'OSCI','2024-09':'OSCI','2024-10':'OSCI',
  '2024-11':'SPIK','2024-12':'SPIK',
  '2025-01':'SPIK','2025-02':'SPIK','2025-03':'SPIK','2025-04':'SPIK','2025-05':'GRIN',
  '2025-06':'OSCI','2025-07':'OSCI','2025-08':'SPIK','2025-09':'SPIK','2025-10':'SPIK',
  '2025-11':'OSCI','2025-12':'SPIK',
  '2026-01':'SPIK','2026-02':'SPIK','2026-03':'SPIK','2026-04':'SPIK','2026-05':'SPIK',
  '2026-06':'SPIK','2026-07':'SPIK',
};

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
      sharpeRatio: getNum('Sharpe Ratio'),
      sortinoRatio: getNum('Sortino Ratio'),
      calmarRatio: getNum('Calmar (ann.)'),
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
  if (gIdx >= 0) {
    const rows = report.lines.slice(gIdx, gIdx + 12);
    const cell = (label) => {
      const line = rows.find(l => l.trim().startsWith(label));
      if (!line) return null;
      const parts = line.split(/\s{2,}/).map(s => s.trim());
      const toNum = (v) => {
        if (!v || v === '--' || v === '—' || v === '-') return null;
        const n = parseFloat(String(v).replace(/[%,dm]/g, ''));
        return isNaN(n) ? null : n;
      };
      return { bar: toNum(parts[1]), daily: toNum(parts[2]), monthly: toNum(parts[3]) };
    };
    const dd = cell('Max DD');
    const sharpe = cell('Sharpe');
    const sortino = cell('Sortino');
    const calmar = cell('Calmar');
    const vol = cell('Volatility');
    const periods = cell('Periods');
    // The report prints volatility as a percentage (e.g. "14.2%"); the journal
    // stores it as a fraction (0.142), which the renderers scale by 100.
    const volDaily = vol?.daily != null ? vol.daily / 100 : 0;
    const volMonthly = vol?.monthly != null ? vol.monthly / 100 : 0;
    if (dd) {
      summary.metrics.daily = {
        maxDrawdown: dd.daily, maxDrawdownPercent: dd.daily,
        sharpeRatio: sharpe?.daily ?? 0, sortinoRatio: sortino?.daily ?? 0,
        calmarRatio: calmar?.daily ?? 0, volatility: volDaily,
        periodsCount: periods?.daily ?? 0,
      };
      summary.metrics.monthly = {
        maxDrawdown: dd.monthly, maxDrawdownPercent: dd.monthly,
        sharpeRatio: sharpe?.monthly ?? 0, sortinoRatio: sortino?.monthly ?? 0,
        calmarRatio: calmar?.monthly ?? 0, volatility: volMonthly,
        periodsCount: periods?.monthly ?? 0,
      };
    }
  }
  // end_of_data fills are positions auto-closed at data end
  summary.endOfDataAutoCloseCount = tradeFills.filter(f => f.kind === 'end_of_data').length;
}

// ── Format date as "1st Jan 2021" ───────────────────────────────────────────
function formatDate(isoStr) {
  const d = new Date(isoStr);
  const day = d.getUTCDate();
  // 11th/12th/13th, not 11st/12nd/13rd
  const suffix = (day >= 11 && day <= 13) ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] || 'th');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${day}${suffix} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

let periodStr = '';
if (summary) {
  periodStr = `Period: ${formatDate(summary.startTime)} - ${formatDate(summary.endTime)}`;
}

// ── Resolve the definitive daily Max DD (open) from engine ──────────────────
// All risk ratios (Calmar, P&L per unit DD) use the engine's daily-granularity value.
const dailyMaxDD = summary?.metrics?.daily?.maxDrawdownPercent ?? summary?.metrics?.maxDrawdownOpenPercent ?? 0;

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
  const sharpe = m.daily?.sharpeRatio ?? m.sharpeRatio;
  const calmar = dailyMaxDD > 0 ? (netPnlPct / dailyMaxDD) : 0;
  const pnlPerDD = dailyMaxDD > 0 ? (netPnlPct / dailyMaxDD) : 0;

  out('\n═══ SUMMARY ═══');
  out('| Metric | Value | Metric | Value |');
  out('|--------|-------|--------|-------|');
  out(`| Initial Capital | $${summary.initialCapital.toFixed(0)} | Final Equity | $${finalEq.toFixed(0)} |`);
  out(`| Net P&L | $${netPnl.toFixed(0)} (${netPnlPct.toFixed(2)}%) | Profit Factor | ${pf == null ? 'inf' : pf.toFixed(2)} |`);
  out(`| Win Rate | ${wr.toFixed(1)}% | Total Trades | ${totalTr} |`);
}

// ── Overall metrics from run.summary (4-column layout) ──────────────────────
if (summary) {
  const m = summary.metrics;
  const calmarDaily = dailyMaxDD > 0 ? (m.netProfitPercent / dailyMaxDD) : 0;
  const sharpeDaily = m.daily?.sharpeRatio ?? m.sharpeRatio;
  const sortinoDaily = m.daily?.sortinoRatio ?? m.sortinoRatio;
  out('\n═══ OVERALL METRICS ═══');
  out('| Metric | Value | Metric | Value |');
  out('|--------|-------|--------|-------|');
  out(`| Net P&L | $${m.netProfit.toFixed(0)} (${m.netProfitPercent.toFixed(2)}%) | Max DD (closed) | ${m.maxDrawdownClosedPercent.toFixed(2)}% |`);
  out(`| Max Drawdown | ${dailyMaxDD.toFixed(2)}% | Win Rate | ${m.winRate.toFixed(1)}% (${m.winningTrades}W / ${m.losingTrades}L) |`);
  out(`| Profit Factor | ${m.profitFactor == null ? 'inf' : m.profitFactor.toFixed(2)} | Avg Win / Avg Loss | $${m.avgWin.toFixed(0)} / $${m.avgLoss.toFixed(0)} |`);
  out(`| Largest Win / Loss | $${m.largestWin.toFixed(0)} / $${m.largestLoss.toFixed(0)} | Sharpe / Sortino (daily) | ${sharpeDaily.toFixed(2)} / ${sortinoDaily.toFixed(2)} |`);
  out(`| Calmar | ${calmarDaily.toFixed(2)} | Total Trades | ${m.totalTrades} |`);
  out(`| Auto-close / Stop-outs | ${summary.endOfDataAutoCloseCount} / ${summary.stopOutCount} | Initial Capital | $${summary.initialCapital.toFixed(0)} |`);
  out(`| Final Equity | $${summary.finalEquity.toFixed(0)} | Minimum Balance | $${(m.minimumBalance ?? summary.initialCapital).toFixed(0)} |`);
}

// ── Multi-granularity risk metrics comparison ───────────────────────────────
if (summary && (summary.metrics.daily || summary.metrics.monthly)) {
  const m = summary.metrics;
  const d = m.daily;
  const mo = m.monthly;
  out('\n═══ RISK METRICS BY GRANULARITY ═══');
  out('| Metric | Bar | Daily | Monthly |');
  out('|--------|-----|-------|---------|');
  const fmt = (v, dec = 2) => v != null ? v.toFixed(dec) : '—';
  const fmtPct = (v, dec = 2) => v != null ? v.toFixed(dec) + '%' : '—';
  out(`| Max DD (%) | ${m.maxDrawdownOpenPercent.toFixed(2)}% | ${fmtPct(d?.maxDrawdownPercent)} | ${fmtPct(mo?.maxDrawdownPercent)} |`);
  out(`| Sharpe | ${m.sharpeRatio.toFixed(2)} | ${fmt(d?.sharpeRatio)} | ${fmt(mo?.sharpeRatio)} |`);
  out(`| Sortino | ${m.sortinoRatio.toFixed(2)} | ${fmt(d?.sortinoRatio)} | ${fmt(mo?.sortinoRatio)} |`);
  out(`| Calmar | ${m.calmarRatio.toFixed(2)} | ${fmt(d?.calmarRatio)} | ${fmt(mo?.calmarRatio)} |`);
  out(`| Volatility (ann.) | — | ${d ? (d.volatility * 100).toFixed(1) + '%' : '—'} | ${mo ? (mo.volatility * 100).toFixed(1) + '%' : '—'} |`);
  out(`| Periods | every bar | ${d ? d.periodsCount + 'd' : '—'} | ${mo ? mo.periodsCount + 'm' : '—'} |`);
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
if (months.length) {
  // Regime maps are BTCUSD-specific — never apply them to other symbols.
  const showRegime = (manifest?.symbol || '').toUpperCase().startsWith('BTC');
  // Summary-level journals carry no trade events; report "—", not "0".
  const hasFills = tradeFills.length > 0;
  const hasRejected = tradeRejections.length > 0 || (summary?.activity?.rejected?.total ?? 0) > 0;
  const hasTradeEvents = hasFills || hasRejected;
  out('\n═══ MONTHLY SUMMARY TABLE ═══');
  const head = '| Month | End Equity | Net P&L | Max DD% | Trades closed | Units |';
  const sep = '|-------|-----------|---------|---------|-------|-------|';
  out(showRegime ? head + ' OHLC Regime | Labeler |' : head);
  out(showRegime ? sep + '-------------|---------|' : sep);

  let prevEquity = summary ? summary.initialCapital : 100000;
  for (const month of months) {
    const { snaps, fills, lots } = byMonth[month];
    if (snaps.length === 0) continue;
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
    const fillCell = hasTradeEvents ? String(fills) : '—';
    const unitsCell = hasTradeEvents ? lots.toFixed(2) : '—';
    const regimeCells = showRegime ? ` ${OHLC_REGIME[month] || ''} | ${LABELER_REGIME[month] || ''} |` : '';
    out(`| ${month} | $${last.equity.toFixed(0)} | $${monthPnl.toFixed(0)} | ${worstIntraMonthDD.toFixed(2)}% | ${fillCell} | ${unitsCell} |${regimeCells}`);
    prevEquity = last.equity;
  }
  if (!hasTradeEvents) {
    out('Note: no trade.filled events in this journal (summary-level) — per-month trade counts unavailable. Rerun with --jsonl-trades.');
  } else if (!hasFills && hasRejected) {
    out(`Note: 0 trade.filled events and ${getRejectedStats().total} rejected order(s) — every order request was rejected.`);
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

  // Bracket fills by lot size (separate tables for TP and SL)
  const bracketTpFills = tradeFills.filter(f => f.kind === 'bracket_tp');
  const bracketSlFills = tradeFills.filter(f => f.kind === 'bracket_sl');
  const costPerLot = 27; // spread ($25) + 2 × fee ($1) — must match strategy config

  if (bracketTpFills.length) {
    out('\n═══ BRACKET TP FILLS BY SIZE (UNITS) ═══');
    const byLot = {};
    for (const f of bracketTpFills) {
      const lot = f.qty ?? 0;
      if (!byLot[lot]) byLot[lot] = { n: 0, pnl: 0 };
      byLot[lot].n++;
      byLot[lot].pnl += f.pnl ?? 0;
    }
    out('| Units | Count | Sum P&L | Avg P&L | Eff% |');
    out('|------|-------|---------|---------|------|');
    for (const lot of Object.keys(byLot).map(Number).sort((a, b) => a - b)) {
      const g = byLot[lot];
      const avg = g.pnl / g.n;
      const cost = costPerLot * lot;
      const gross = avg + cost;
      const eff = gross > 0 ? (cost / gross * 100).toFixed(1) : '-';
      out(`| ${lot.toFixed(2)} | ${g.n} | $${g.pnl.toFixed(0)} | $${avg.toFixed(2)} | ${eff} |`);
    }
  }

  if (bracketSlFills.length) {
    out('\n═══ BRACKET SL FILLS BY SIZE (UNITS) ═══');
    const byLot = {};
    for (const f of bracketSlFills) {
      const lot = f.qty ?? 0;
      if (!byLot[lot]) byLot[lot] = { n: 0, pnl: 0 };
      byLot[lot].n++;
      byLot[lot].pnl += f.pnl ?? 0;
    }
    out('| Units | Count | Sum P&L | Avg P&L | Eff% |');
    out('|------|-------|---------|---------|------|');
    for (const lot of Object.keys(byLot).map(Number).sort((a, b) => a - b)) {
      const g = byLot[lot];
      const avg = g.pnl / g.n;
      const cost = costPerLot * lot;
      const gross = avg + cost;
      const eff = gross > 0 ? (cost / gross * 100).toFixed(1) : '-';
      out(`| ${lot.toFixed(2)} | ${g.n} | $${g.pnl.toFixed(0)} | $${avg.toFixed(2)} | ${eff} |`);
    }
  }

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

  out('\n═══ FILL P&L RECONCILIATION ═══');
  out('| Metric | Value |');
  out('|--------|-------|');
  out(`| Sum of trade.filled P&L | $${totalFillPnl.toFixed(2)} |`);
  if (netPnlFromEquity != null) out(`| Net P&L (equity - capital) | $${netPnlFromEquity.toFixed(2)} |`);
  if (gap != null) out(`| Gap (fees/swap) | $${gap.toFixed(2)} |`);
  out(`| Total fills | ${tradeFills.length} |`);
}

// ── Interpretation & Analysis (self-contained, no cross-strategy comparison) ──
function generateInterpretation() {
  // (Regime-based analysis removed by request — reports no longer cross-reference
  // market regime data from OHLC summaries or the regime index.)

  // ── Build interpretation ────────────────────────────────────────────────
  const interp = [];
  const m = summary?.metrics;
  if (!m) return '';

  const netPnl = m.netProfit;
  const netPnlPct = m.netProfitPercent;
  const maxDd = dailyMaxDD;
  const calmar = dailyMaxDD > 0 ? (netPnlPct / dailyMaxDD) : 0;
  const pf = m.profitFactor;
  const wr = m.winRate;
  const totalTr = m.totalTrades;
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
  const verdict = netPnl > 0 ? 'profitable' : 'unprofitable';
  const calmarDesc = calmar > 1.5 ? 'strong' : calmar > 0.7 ? 'acceptable' : calmar > 0 ? 'poor' : 'negative';
  interp.push(`The strategy is **${verdict}** over the backtest period, generating **$${netPnl.toFixed(0)} (${netPnlPct.toFixed(1)}%)** on $${summary.initialCapital.toFixed(0)} initial capital.`);
  interp.push('');
  interp.push(`- **Risk-adjusted return**: Calmar ratio of **${calmar.toFixed(2)}** (${calmarDesc}), P&L/MaxDD ratio of **${Math.abs(pnlPerDD).toFixed(2)}** — the strategy ${netPnl >= 0 ? 'earns' : 'loses'} $${Math.abs(pnlPerDD).toFixed(2)} of cumulative P&L per dollar of peak drawdown risk.`);
  interp.push(`- **Consistency**: Profit factor of **${pf == null ? 'inf' : pf.toFixed(2)}** with **${wr.toFixed(1)}%** win rate across ${totalTr} trades.`);
  interp.push(`- **Drawdown severity**: Max Drawdown of **${maxDd.toFixed(1)}%** (daily granularity). ${maxDd > 50 ? 'Severe drawdown — the strategy spends extended periods underwater, increasing margin pressure and stop-out risk.' : maxDd > 30 ? 'Significant drawdown — realistic for grid/martingale strategies but requires adequate capitalisation.' : 'Drawdown is within acceptable bounds for the strategy type.'}`);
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
  interp.push('### Ideas to try next');
  interp.push('');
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
      if (avgLoss > avgWin) {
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

  // Generic parameter sweeps — actual values live in the source file, so the
  // report only suggests WHAT to sweep, not the current numbers.
  ideas.push('- **Sweep the core grid parameters** (gridStep / profitOffset / growthFactor) around their current values in the source file, and compare P&L/MaxDD ratios — not just net P&L.');
  ideas.push('- **Tighten seed quality** (widen the RSI band, require an EMA slope, or add an ADX gate) so the grid opens fewer baskets into fresh adverse moves.');

  interp.push(ideas.join('\n'));
  interp.push('');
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
    mdOut += `Script: ${journalBase}\n`;
    mdOut += `Period: ${summary.startTime?.substring(0, 10)} -> ${summary.endTime?.substring(0, 10)}\n`;
    mdOut += `Net Profit: ${m.netProfit.toFixed(2)} (${m.netProfitPercent.toFixed(2)}%)\n`;
    mdOut += `Profit Factor: ${m.profitFactor ? m.profitFactor.toFixed(2) : 'inf'}\n`;
    mdOut += `Total Trades: ${m.totalTrades}\n`;
    mdOut += `Win Rate: ${m.winRate.toFixed(1)}%\n`;
    mdOut += `Max Drawdown (open): ${m.maxDrawdownOpenPercent.toFixed(2)}%\n`;
    mdOut += `Max Drawdown (closed): ${m.maxDrawdownClosedPercent.toFixed(2)}%\n`;
    mdOut += `Sharpe Ratio: ${m.sharpeRatio.toFixed(2)}\n`;
    mdOut += `Sortino Ratio: ${m.sortinoRatio.toFixed(2)}\n`;
    mdOut += `Calmar: ${m.calmarRatio.toFixed(2)}\n`;
    mdOut += `Initial Capital: ${summary.initialCapital.toFixed(2)}\n`;
    mdOut += `Final Equity: ${summary.finalEquity.toFixed(2)}\n`;
  }
  // Append granularity breakdown from engine data (only if report doesn't already include it)
  const m = summary?.metrics;
  const reportHasGranularity = report?.lines?.some(l => l.includes('Risk Metrics by Granularity'));
  if (!reportHasGranularity && (m?.daily || m?.monthly)) {
    mdOut += '\n━━━ Risk Metrics by Granularity ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n';
    mdOut += `Metric                   Bar     Daily   Monthly\n`;
    mdOut += `Max DD (%)     ${(m.maxDrawdownOpenPercent ?? 0).toFixed(2).padStart(7)}%  ${(m.daily?.maxDrawdownPercent ?? 0).toFixed(2).padStart(7)}%  ${(m.monthly?.maxDrawdownPercent ?? 0).toFixed(2).padStart(7)}%\n`;
    mdOut += `Sharpe         ${(m.sharpeRatio ?? 0).toFixed(2).padStart(7)}    ${(m.daily?.sharpeRatio ?? 0).toFixed(2).padStart(5)}    ${(m.monthly?.sharpeRatio ?? 0).toFixed(2).padStart(5)}\n`;
    mdOut += `Sortino        ${(m.sortinoRatio ?? 0).toFixed(2).padStart(7)}    ${(m.daily?.sortinoRatio ?? 0).toFixed(2).padStart(5)}    ${(m.monthly?.sortinoRatio ?? 0).toFixed(2).padStart(5)}\n`;
    mdOut += `Calmar         ${(m.calmarRatio ?? 0).toFixed(2).padStart(7)}    ${(m.daily?.calmarRatio ?? 0).toFixed(2).padStart(5)}    ${(m.monthly?.calmarRatio ?? 0).toFixed(2).padStart(5)}\n`;
    const dVol = m.daily?.volatility, mVol = m.monthly?.volatility;
    mdOut += `Vol (ann.)          —  ${dVol ? (dVol * 100).toFixed(1).padStart(4) + '%' : '    —'}  ${mVol ? (mVol * 100).toFixed(1).padStart(4) + '%' : '    —'}\n`;
    mdOut += `Periods       every bar  ${(m.daily ? m.daily.periodsCount + 'd' : '—').padStart(7)}  ${(m.monthly ? m.monthly.periodsCount + 'm' : '—').padStart(7)}\n`;
  }
  mdOut += '```\n';
}

writeFileSync(mdPath, mdOut);
console.log(`\nMarkdown: ${mdPath}`);
