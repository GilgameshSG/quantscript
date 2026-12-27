import { describe, expect, it } from 'vitest';
import type { CandleSeries } from '@quantscript/lang';
import { buildRunRecord, type RunRecord } from './run-record';
import { createDefaultBrokerForm } from './broker-config';
import { planRunRestore, type RestoreHost } from './run-restore';
import type { LabsDataSource } from './data-source';

const NOW = Date.parse('2026-12-27T12:00:00Z') / 1000;

const querySource: LabsDataSource = {
  id: 'feed', label: 'Feed', kind: 'query',
  load: async () => ({ instrument: { symbol: 'T', displayName: 'T', assetClass: 'equity' }, timeframe: '1h', source: 'test', candles: [], fetchTime: NOW }) as CandleSeries,
};
const fileSource: LabsDataSource = { id: 'file', label: 'File', kind: 'file', load: async () => { throw new Error('no'); } };

function makeHost(overrides: Partial<RestoreHost> = {}): RestoreHost {
  return {
    dataSources: [querySource], symbols: ['T'], timeframes: ['1h'],
    barsOptions: [250, 500, 1000], viewBars: 500, nowSec: NOW,
    ...overrides,
  };
}

function makeRecord(): RunRecord {
  const rec = buildRunRecord({
    id: 'r1', scope: 's', seq: 1, reason: 'run1',
    startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z',
    code: 'mode({ type: "backtest" })', title: 'My Strategy',
    selection: { symbol: 'T', timeframe: '1h', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: { fast: 10 }, brokerForm: createDefaultBrokerForm(),
    series: null, report: null, errorCount: 0, executionTimeMs: 1, status: 'ok',
  });
  return rec;
}

describe('planRunRestore', () => {
  it('round-trips code, title, inputs, selection and window for a query source', () => {
    const plan = planRunRestore(makeRecord(), makeHost());
    expect(plan.code).toBe('mode({ type: "backtest" })');
    expect(plan.title).toBe('My Strategy');
    expect(plan.inputs).toEqual({ fast: 10 });
    expect(plan.selection.datasource).toBe('feed');
    expect(plan.selection.symbol).toBe('T');
    expect(plan.window.sel).toEqual({ kind: 'bars', bars: 500 });
    expect(plan.canRun).toBe(true);
    expect(Object.keys(plan.brokerErrors)).toHaveLength(0);
  });

  it('restores a custom range exactly', () => {
    const rec = makeRecord();
    rec.manifest.requestedWindow = { preset: 'custom', selection: { kind: 'range', from: 1700000000, to: 1700086400 } };
    const plan = planRunRestore(rec, makeHost());
    expect(plan.window.sel).toEqual({ kind: 'range', from: 1700000000, to: 1700086400 });
    expect(plan.canRun).toBe(true);
  });

  it('rolls a time preset from nowSec', () => {
    const rec = makeRecord();
    rec.manifest.requestedWindow = { preset: 'range:ytd', selection: { kind: 'range', from: 0, to: 0 } };
    const plan = planRunRestore(rec, makeHost());
    expect(plan.window.preset).toBe('range:ytd');
    expect(plan.window.sel.kind).toBe('range');
  });

  it('cannot auto-run a file source (candles cannot rehydrate)', () => {
    const rec = makeRecord();
    rec.manifest.selection.datasource = 'file';
    const plan = planRunRestore(rec, makeHost({ dataSources: [fileSource] }));
    expect(plan.canRun).toBe(false);
    expect(plan.notes.some(n => n.line.includes('local file'))).toBe(true);
  });

  it('falls back with a note when the datasource is gone', () => {
    const rec = makeRecord();
    rec.manifest.selection.datasource = 'gone';
    const plan = planRunRestore(rec, makeHost());
    expect(plan.canRun).toBe(false);
    expect(plan.selection.datasource).toBe('feed');
    expect(plan.notes.some(n => n.line.includes('no longer available'))).toBe(true);
  });

  it('derives a broker form from the simulator when no form was stored', () => {
    const rec = makeRecord();
    rec.manifest.brokerForm = undefined;
    rec.manifest.simulator = {};
    const plan = planRunRestore(rec, makeHost());
    expect(Object.keys(plan.brokerForm).length).toBeGreaterThan(0);
    expect(Object.keys(plan.brokerErrors)).toHaveLength(0);
    expect(plan.canRun).toBe(true);
  });
});