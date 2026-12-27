import { describe, expect, it } from 'vitest';
import type { CandleSeries } from '@quantscript/lang';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { applyWrite, buildSavedRun, type RunCapture } from './run-history-policy';

function makeReport(overrides: Partial<LabsReportModel> = {}): LabsReportModel {
  return {
    symbol: 'XAUUSD', timeframe: '15m', barCount: 3, executionTimeMs: 5,
    startTime: '2026-01-01T00:00:00.000Z', endTime: '2026-01-01T00:45:00.000Z',
    initialCapital: 100000, finalEquity: 101000,
    netProfit: 1000, netProfitPercent: 1, grossProfit: 5000, grossLoss: -4000,
    profitFactor: 1.25, totalTrades: 1, winningTrades: 1, losingTrades: 0, winRate: 100,
    avgWin: 1000, avgLoss: 0, largestWin: 1000, largestLoss: 0, maxDrawdownOpen: 500,
    maxDrawdownOpenPercent: 0.5, maxDrawdownClosed: 400, maxDrawdownClosedPercent: 0.4,
    sharpeRatio: 1.5, sortinoRatio: 2, calmarRatio: 3, annualisationStatus: 'full',
    annualisationDays: 150, expectancy: 1000, minimumBalance: 99500, totalCommission: 20,
    totalSwap: -5, inputs: {},
    runParameters: { strategy: 'Trend Follow', source: 'demo', inputs: {}, simulator: {} },
    equityCurve: [{ time: 1700000000, equity: 100000, netProfit: 0 }, { time: 1700000900, equity: 101000, netProfit: 1000 }],
    closedTrades: [{
      ticket: 1, entryId: 'e1', direction: 'buy', entryPrice: 100, exitPrice: 110,
      qty: 1, closeQty: 1, entryBar: 0, exitBar: 1, entryTime: 1700000000, exitTime: 1700000900,
      pnl: 1000, grossPnl: 1000, commission: 0, status: 'closed', seqId: 1,
    }],
    ...overrides,
  };
}

function makeSeries(): CandleSeries {
  return {
    instrument: { symbol: 'XAUUSD', displayName: 'Gold', assetClass: 'metal' },
    timeframe: '15m', source: 'demo', fetchTime: 1700000000,
    candles: [
      { time: 1700000000, open: 100, high: 110, low: 99, close: 105, volume: 1 },
      { time: 1700000900, open: 105, high: 112, low: 104, close: 110, volume: 1 },
    ],
  };
}

function makeCapture(overrides: Partial<RunCapture> = {}): RunCapture {
  return {
    reason: 'run1',
    code: 'mode({ mode_type: "backtest" })',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:05.000Z',
    selection: { symbol: 'XAUUSD', timeframe: '15m', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: { fast: 10 },
    series: makeSeries(),
    meta: undefined,
    report: makeReport(),
    status: 'ok',
    errorCount: 0,
    executionTimeMs: 5,
    failureReason: undefined,
    consoleLines: [],
    ...overrides,
  };
}

describe('buildSavedRun', () => {
  it('builds an ok record with a metrics-only summary and lazy artifacts', () => {
    const { record, artifacts } = buildSavedRun(makeCapture(), { scope: 's', seq: 3 });
    expect(record.seq).toBe(3);
    expect(record.scope).toBe('s');
    expect(record.status).toBe('ok');
    expect(record.reason).toBe('run1');
    expect(record.summary).not.toBeNull();
    expect((record.summary as LabsReportModel).equityCurve).toBeUndefined();
    expect((record.summary as LabsReportModel).closedTrades).toBeUndefined();
    expect(record.hasArtifacts).toBe(true);
    expect(record.bytes).toBe(JSON.stringify(record).length);
    expect(artifacts).not.toBeNull();
    expect(artifacts!.runId).toBe(record.id);
    expect(artifacts!.equityCurve).toHaveLength(2);
    expect(artifacts!.closedTrades).toHaveLength(1);
    expect(artifacts!.consoleTail).toBeUndefined();
  });

  it('carries capture metadata into the manifest', () => {
    const { record } = buildSavedRun(makeCapture({
      meta: { title: 'My Strategy', scriptId: 'sc-1', brokerForm: { spread: '0.5' } as never },
      inputs: { fast: 10, slow: 20 },
      reason: 'inputs',
    }), { scope: 's', seq: 1 });
    expect(record.manifest.title).toBe('My Strategy');
    expect(record.manifest.scriptId).toBe('sc-1');
    expect(record.manifest.brokerForm).toEqual({ spread: '0.5' });
    expect(record.manifest.inputs).toEqual({ fast: 10, slow: 20 });
    expect(record.manifest.selection.symbol).toBe('XAUUSD');
    expect(record.manifest.requestedWindow.preset).toBe('bars:500');
    expect(record.reason).toBe('inputs');
  });

  it('captures a failed run with its console tail and no summary', () => {
    const { record, artifacts } = buildSavedRun(makeCapture({
      status: 'failed', report: null, errorCount: 0, executionTimeMs: 0,
      failureReason: 'parse error',
      consoleLines: [{ line: 'boom', level: 'error' }, { line: 'at line 1', level: 'info' }],
    }), { scope: 's', seq: 4 });
    expect(record.status).toBe('failed');
    expect(record.summary).toBeNull();
    expect(record.failureReason).toBe('parse error');
    expect(record.hasArtifacts).toBe(true);
    expect(artifacts!.consoleTail).toEqual([
      { line: 'boom', level: 'error' },
      { line: 'at line 1', level: 'info' },
    ]);
    expect(artifacts!.equityCurve).toBeUndefined();
  });

  it('includes both the report and console tail for an error run', () => {
    const { record, artifacts } = buildSavedRun(makeCapture({
      status: 'error', errorCount: 2,
      consoleLines: [{ line: 'warn line', level: 'warn' }],
    }), { scope: 's', seq: 5 });
    expect(record.status).toBe('error');
    expect(record.errorCount).toBe(2);
    expect(artifacts!.equityCurve).toHaveLength(2);
    expect(artifacts!.consoleTail).toEqual([{ line: 'warn line', level: 'warn' }]);
  });

  it('leaves hasArtifacts false when there is nothing to store', () => {
    const { record, artifacts } = buildSavedRun(makeCapture({
      status: 'failed', report: null, failureReason: 'boom', consoleLines: [],
    }), { scope: 's', seq: 6 });
    expect(artifacts).toBeNull();
    expect(record.hasArtifacts).toBe(false);
  });
});

describe('applyWrite', () => {
  it('prepends an append and filters evicted ids', () => {
    const first = buildSavedRun(makeCapture(), { scope: 's', seq: 1 }).record;
    const second = buildSavedRun(makeCapture({ finishedAt: '2026-01-02T00:00:00.000Z' }), { scope: 's', seq: 2 }).record;
    const next = applyWrite([first], { mode: 'append', record: second }, [first.id]);
    expect(next.map(r => r.id)).toEqual([second.id]);
  });

  it('replaces an updated record by id', () => {
    const first = buildSavedRun(makeCapture(), { scope: 's', seq: 1 }).record;
    const next = applyWrite([first], { mode: 'update', id: first.id, patch: { status: 'failed' } }, []);
    expect(next[0].status).toBe('failed');
  });
});
