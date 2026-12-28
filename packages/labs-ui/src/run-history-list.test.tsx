import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunHistoryList } from './run-history-list';
import { buildRunRecord, type RunRecord } from './run-record';
import type { LabsReportModel } from '@quantscript/sim-broker';

function makeSummary(overrides: Partial<LabsReportModel> = {}): LabsReportModel {
  return {
    symbol: 'XAUUSD', timeframe: '15m', barCount: 100, executionTimeMs: 12,
    startTime: '2025-01-01T00:00:00.000Z', endTime: '2025-06-01T00:00:00.000Z',
    initialCapital: 100000, finalEquity: 101000, netProfit: 1000, netProfitPercent: 1,
    grossProfit: 5000, grossLoss: -4000, profitFactor: 1.25, totalTrades: 10,
    winningTrades: 6, losingTrades: 4, winRate: 60, avgWin: 100, avgLoss: -50,
    largestWin: 300, largestLoss: -200, maxDrawdownOpen: 500, maxDrawdownOpenPercent: 0.5,
    maxDrawdownClosed: 400, maxDrawdownClosedPercent: 0.4, sharpeRatio: 1.5, sortinoRatio: 2,
    calmarRatio: 3, annualisationStatus: 'full', annualisationDays: 150, expectancy: 100,
    minimumBalance: 99500, totalCommission: 20, totalSwap: -5, inputs: {},
    ...overrides,
  };
}

function makeRecord(seq: number, opts: { report?: LabsReportModel | null; status?: RunRecord['status']; finishedAt?: string; title?: string; failureReason?: string } = {}): RunRecord {
  return buildRunRecord({
    id: `id-${seq}`,
    scope: 'test',
    seq,
    reason: 'run1',
    startedAt: '2026-12-27T10:00:00.000Z',
    finishedAt: opts.finishedAt ?? `2026-12-27T10:0${seq}:00.000Z`,
    code: 'mode({ type: "backtest" })',
    selection: { symbol: 'XAUUSD', timeframe: '15m', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {},
    title: opts.title,
    series: null,
    report: opts.report === undefined ? makeSummary() : opts.report,
    errorCount: 0,
    executionTimeMs: 12,
    status: opts.status ?? 'ok',
    failureReason: opts.failureReason,
  });
}

const noop = () => {};
const baseProps = { onDelete: noop, onRestore: noop, onExport: noop, onRename: noop, onClearAll: noop, cap: 50 };

describe('RunHistoryList', () => {
  it('always shows the Latest result row first, even with no history', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).toContain('Latest result');
    expect(html).toContain('Live report of the last run');
    expect(html).toContain('Completed backtests appear here (last 50).');
    expect(html).toContain('aria-current="true"');
  });

  it('hides the empty hint once runs exist', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[makeRecord(1)]} selectedRunId={null} latestReport={makeSummary()} onSelect={noop} />,
    );
    expect(html).not.toContain('Completed backtests appear here');
  });

  it('renders saved runs with seq, label, date+time, status, P&L and trades', () => {
    const runs = [
      makeRecord(2, { report: makeSummary({ netProfit: 250.5, totalTrades: 7, runParameters: { strategy: 'Trend Follow', source: '', inputs: {}, simulator: {} } }) }),
      makeRecord(1, { report: makeSummary({ netProfit: -125, totalTrades: 3 }) }),
    ];
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={runs} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    const newest = html.indexOf('#2 · Trend Follow');
    const older = html.indexOf('#1 · XAUUSD');
    expect(newest).toBeGreaterThan(-1);
    expect(older).toBeGreaterThan(newest);
    expect(html).toContain('2026-12-27 10:02:00 UTC');
    expect(html).toContain('250.50');
    expect(html).toContain('7 trades');
    expect(html).toContain('-125.00');
    expect(html).toContain('qs-run-history-gain');
    expect(html).toContain('qs-run-history-loss');
    expect(html).toContain('qs-run-history-status-ok');
  });

  it('offers Restore, Export and Delete actions per run plus Clear all', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[makeRecord(1)]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).toContain('aria-label="Restore run 1"');
    expect(html).toContain('aria-label="Export run 1"');
    expect(html).toContain('aria-label="Delete run 1"');
    expect(html).toContain('qs-run-history-action-danger');
    expect(html).toContain('<svg');
    expect(html).toContain('Clear all');
  });

  it('marks the selected saved run and not the Latest row', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[makeRecord(1)]} selectedRunId="id-1" latestReport={makeSummary()} onSelect={noop} />,
    );
    expect(html).toContain('aria-current="true"');
    const latestBtn = html.slice(html.indexOf('Latest result') - 200, html.indexOf('Latest result'));
    expect(latestBtn).not.toContain('aria-current');
    expect(html).toContain('qs-run-history-row-selected');
  });

  it('selects nothing when the selected id is missing from history', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[makeRecord(1)]} selectedRunId="gone" latestReport={makeSummary()} onSelect={noop} />,
    );
    expect(html).not.toContain('aria-current="true"');
  });

  it('shows live stats on the Latest row once a report exists', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[]} selectedRunId={null} latestReport={makeSummary({ netProfit: 42, totalTrades: 4 })} onSelect={noop} />,
    );
    expect(html).toContain('42.00');
    expect(html).toContain('4 trades');
    expect(html).not.toContain('Live report of the last run');
  });

  it('shows a failed run with its failure reason', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[makeRecord(1, { report: null, status: 'failed', failureReason: 'parse error' })]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).toContain('qs-run-history-status-failed');
    expect(html).toContain('failed — parse error');
  });

  it('shows loading and degraded hints', () => {
    const loading = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[]} selectedRunId={null} latestReport={null} onSelect={noop} loading />,
    );
    expect(loading).toContain('Loading run history…');
    const degraded = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[]} selectedRunId={null} latestReport={null} onSelect={noop} degraded />,
    );
    expect(degraded).toContain('Storage unavailable');
  });

  it('offers a Rename action and prefers the user name over the manifest label', () => {
    const rec = makeRecord(1);
    rec.name = 'My renamed run';
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[rec]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).toContain('aria-label="Rename run 1"');
    expect(html).toContain('#1 · My renamed run');
    expect(html).not.toContain('#1 · XAUUSD');
  });

  it('shows a note indicator when a run has a note', () => {
    const rec = makeRecord(1);
    rec.note = 'check spread';
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[rec]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).toContain('qs-run-history-note-indicator');
    expect(html).toContain('check spread');
  });

  it('shows no note indicator without a note', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList {...baseProps} runs={[makeRecord(1)]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).not.toContain('qs-run-history-note-indicator');
  });
});