import { describe, expect, it } from 'vitest';
import type { ExecutionEndPayload } from './execution-protocol';
import type { LabsReportModel } from '@quantscript/sim-broker';
import { buildRunRecord, type RunRecord } from './run-record';
import {
  applyWrite,
  attachArtifacts,
  decideExecutionWrite,
  decideFailureWrite,
  type RunWriteContext,
} from './run-history-policy';

function makeReport(): LabsReportModel {
  return {
    symbol: 'T', timeframe: '1h', barCount: 3, executionTimeMs: 5,
    startTime: '', endTime: '', initialCapital: 100000, finalEquity: 101000,
    netProfit: 1000, netProfitPercent: 1, grossProfit: 5000, grossLoss: -4000,
    profitFactor: 1.25, totalTrades: 10, winningTrades: 6, losingTrades: 4, winRate: 60,
    avgWin: 100, avgLoss: -50, largestWin: 300, largestLoss: -200, maxDrawdownOpen: 500,
    maxDrawdownOpenPercent: 0.5, maxDrawdownClosed: 400, maxDrawdownClosedPercent: 0.4,
    sharpeRatio: 1.5, sortinoRatio: 2, calmarRatio: 3, annualisationStatus: 'full',
    annualisationDays: 150, expectancy: 100, minimumBalance: 99500, totalCommission: 20,
    totalSwap: -5, inputs: {},
    runParameters: { strategy: 'S', source: '', inputs: {}, simulator: {} },
  };
}

function makeEv(overrides: Partial<ExecutionEndPayload> = {}): ExecutionEndPayload {
  return {
    reason: 'run1', metadata: null, chart: {} as never, trades: [], inputDefinitions: [],
    errorCount: 0, framesExecuted: 3, totalFrames: 3, executionTimeMs: 5,
    report: makeReport(), hasCachedAst: true, journalEventCount: 0,
    ...overrides,
  };
}

function makeActive(code = 'x'): RunRecord {
  return buildRunRecord({
    id: 'active', scope: 's', seq: 1, reason: 'run1',
    startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z',
    code, selection: { symbol: 'T', timeframe: '1h', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {}, series: null, report: makeReport(), errorCount: 0, executionTimeMs: 5, status: 'ok',
  });
}

function makeCtx(overrides: Partial<RunWriteContext> = {}): RunWriteContext {
  return {
    scope: 's',
    posted: { code: 'x', startedAt: '2026-01-01T00:00:00.000Z', generation: 1 },
    code: 'x',
    selection: { symbol: 'T', timeframe: '1h', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {}, series: null, activeRecord: null, nextSeq: 2,
    finishedAt: '2026-01-01T00:00:02.000Z',
    ...overrides,
  };
}

describe('decideExecutionWrite', () => {
  it('skips indicator runs (no report, no errors)', () => {
    expect(decideExecutionWrite(makeEv({ report: null }), makeCtx()).mode).toBe('skip');
  });

  it('appends a new ok record for run1', () => {
    const w = decideExecutionWrite(makeEv({ reason: 'run1' }), makeCtx());
    expect(w.mode).toBe('append');
    if (w.mode === 'append') {
      expect(w.record.status).toBe('ok');
      expect(w.record.reason).toBe('run1');
      expect(w.record.summary).not.toBeNull();
    }
  });

  it('appends an error record when errorCount > 0 but a report exists', () => {
    const w = decideExecutionWrite(makeEv({ errorCount: 2 }), makeCtx());
    expect(w.mode).toBe('append');
    if (w.mode === 'append') expect(w.record.status).toBe('error');
  });

  it('appends for inputs re-execution', () => {
    const w = decideExecutionWrite(makeEv({ reason: 'inputs' }), makeCtx());
    expect(w.mode).toBe('append');
  });

  it('skips run1 when nothing was posted', () => {
    expect(decideExecutionWrite(makeEv(), makeCtx({ posted: null })).mode).toBe('skip');
  });

  it('updates the active run in place for a matching history re-execution', () => {
    const active = makeActive('x');
    const w = decideExecutionWrite(makeEv({ reason: 'history' }), makeCtx({ posted: null, code: 'x', activeRecord: active }));
    expect(w.mode).toBe('update');
    if (w.mode === 'update') expect(w.id).toBe('active');
  });

  it('skips a history completion when a newer run is pending', () => {
    const active = makeActive('x');
    const w = decideExecutionWrite(makeEv({ reason: 'history' }), makeCtx({ posted: { code: 'y', startedAt: '', generation: 2 }, code: 'x', activeRecord: active }));
    expect(w.mode).toBe('skip');
  });

  it('skips a history completion when the code hash differs', () => {
    const active = makeActive('x');
    const w = decideExecutionWrite(makeEv({ reason: 'history' }), makeCtx({ posted: null, code: 'different', activeRecord: active }));
    expect(w.mode).toBe('skip');
  });

  it('skips a history completion with no active record', () => {
    const w = decideExecutionWrite(makeEv({ reason: 'history' }), makeCtx({ posted: null, activeRecord: null }));
    expect(w.mode).toBe('skip');
  });
});

describe('decideFailureWrite', () => {
  it('appends a failed record with null summary for run1', () => {
    const w = decideFailureWrite({ reason: 'run1', status: 'parse error' }, makeCtx());
    expect(w.mode).toBe('append');
    if (w.mode === 'append') {
      expect(w.record.status).toBe('failed');
      expect(w.record.summary).toBeNull();
      expect(w.record.failureReason).toBe('parse error');
    }
  });

  it('updates the active run to failed for a history failure', () => {
    const active = makeActive('x');
    const w = decideFailureWrite({ reason: 'history', status: 'boom' }, makeCtx({ posted: null, code: 'x', activeRecord: active }));
    expect(w.mode).toBe('update');
    if (w.mode === 'update') expect(w.patch.status).toBe('failed');
  });

  it('skips when nothing was posted', () => {
    expect(decideFailureWrite({ reason: 'run1', status: 'x' }, makeCtx({ posted: null })).mode).toBe('skip');
  });
});

describe('applyWrite', () => {
  it('prepends an append and filters evicted ids', () => {
    const a = makeActive('x');
    const rec = { ...a, id: 'new', seq: 2, finishedAt: '2026-01-02T00:00:00.000Z' };
    const next = applyWrite([a], { mode: 'append', record: rec }, ['active']);
    expect(next.map(r => r.id)).toEqual(['new']);
  });

  it('replaces an updated record by id', () => {
    const a = makeActive('x');
    const next = applyWrite([a], { mode: 'update', id: 'active', patch: { status: 'failed' } }, []);
    expect(next[0].status).toBe('failed');
  });
});

describe('attachArtifacts', () => {
  const reportWithArtifacts = (): LabsReportModel => ({
    ...makeReport(),
    equityCurve: [{ time: 1, equity: 100000, netProfit: 0 }],
    closedTrades: [],
  });

  it('flips hasArtifacts, recomputes bytes and returns artifacts for an append', () => {
    const w0 = decideExecutionWrite(makeEv(), makeCtx());
    const { write, artifacts } = attachArtifacts(w0, reportWithArtifacts(), [], 'ok');
    expect(artifacts).not.toBeNull();
    expect(write.mode).toBe('append');
    if (write.mode === 'append') {
      expect(write.record.hasArtifacts).toBe(true);
      expect(write.record.bytes).toBe(JSON.stringify(write.record).length);
    }
  });

  it('patches hasArtifacts for an update', () => {
    const active = makeActive('x');
    const w0 = decideExecutionWrite(makeEv({ reason: 'history' }), makeCtx({ posted: null, code: 'x', activeRecord: active }));
    const { write, artifacts } = attachArtifacts(w0, reportWithArtifacts(), [], 'ok');
    expect(artifacts).not.toBeNull();
    expect(write.mode).toBe('update');
    if (write.mode === 'update') expect(write.patch.hasArtifacts).toBe(true);
  });

  it('leaves the write untouched when there is nothing to store', () => {
    const w0 = decideExecutionWrite(makeEv(), makeCtx());
    const { write, artifacts } = attachArtifacts(w0, makeReport(), [], 'ok');
    expect(artifacts).toBeNull();
    if (write.mode === 'append') expect(write.record.hasArtifacts).toBe(false);
  });

  it('captures a console tail for a failed append', () => {
    const w0 = decideFailureWrite({ reason: 'run1', status: 'parse error' }, makeCtx());
    const { write, artifacts } = attachArtifacts(w0, null, [{ line: 'boom', level: 'error' }], 'failed');
    expect(artifacts!.consoleTail).toEqual([{ line: 'boom', level: 'error' }]);
    if (write.mode === 'append') expect(write.record.hasArtifacts).toBe(true);
  });

  it('returns skip untouched', () => {
    const res = attachArtifacts({ mode: 'skip' }, makeReport(), [], 'ok');
    expect(res.write.mode).toBe('skip');
    expect(res.artifacts).toBeNull();
  });
});