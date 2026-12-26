import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunHistoryList, type RunHistoryEntry } from './run-history-list';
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

function makeRun(id: number, report: LabsReportModel, finishedAt = `2026-12-27T10:0${id}:00.000Z`): RunHistoryEntry {
  return { id, finishedAt, report };
}

const noop = () => {};

describe('RunHistoryList', () => {
  it('always shows the Latest result row first, even with no history', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList runs={[]} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    expect(html).toContain('Latest result');
    expect(html).toContain('Live report of the last run');
    expect(html).toContain('Completed backtests appear here (last 10).');
    expect(html).toContain('aria-current="true"');
  });

  it('hides the empty hint once runs exist', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList runs={[makeRun(1, makeSummary())]} selectedRunId={null} latestReport={makeSummary()} onSelect={noop} />,
    );
    expect(html).not.toContain('Completed backtests appear here');
  });

  it('renders saved runs newest-first with strategy, time, P&L and trades', () => {
    const runs = [
      makeRun(2, makeSummary({ netProfit: 250.5, totalTrades: 7, runParameters: { strategy: 'Trend Follow', source: '', inputs: {}, simulator: {} } })),
      makeRun(1, makeSummary({ netProfit: -125, totalTrades: 3 })),
    ];
    const html = renderToStaticMarkup(
      <RunHistoryList runs={runs} selectedRunId={null} latestReport={null} onSelect={noop} />,
    );
    const newest = html.indexOf('#2 · Trend Follow');
    const older = html.indexOf('#1 · XAUUSD');
    expect(newest).toBeGreaterThan(-1);
    expect(older).toBeGreaterThan(newest);
    expect(html).toContain('10:02:00 UTC');
    expect(html).toContain('250.50');
    expect(html).toContain('7 trades');
    expect(html).toContain('-125.00');
    expect(html).toContain('qs-run-history-gain');
    expect(html).toContain('qs-run-history-loss');
  });

  it('marks the selected saved run and not the Latest row', () => {
    const runs = [makeRun(1, makeSummary())];
    const html = renderToStaticMarkup(
      <RunHistoryList runs={runs} selectedRunId={1} latestReport={makeSummary()} onSelect={noop} />,
    );
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).not.toContain('aria-current');
    expect(buttons[1]).toContain('aria-current="true"');
    expect(buttons[1]).toContain('qs-run-history-row-selected');
    expect(buttons[1]).toContain('type="button"');
  });

  it('treats a selection missing from history as Latest', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList runs={[makeRun(1, makeSummary())]} selectedRunId={99} latestReport={makeSummary()} onSelect={noop} />,
    );
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons[0]).toContain('aria-current="true"');
    expect(buttons[1]).not.toContain('aria-current');
  });

  it('shows live stats on the Latest row once a report exists', () => {
    const html = renderToStaticMarkup(
      <RunHistoryList runs={[]} selectedRunId={null} latestReport={makeSummary({ netProfit: 42, totalTrades: 4 })} onSelect={noop} />,
    );
    expect(html).toContain('42.00');
    expect(html).toContain('4 trades');
    expect(html).not.toContain('Live report of the last run');
  });
});
