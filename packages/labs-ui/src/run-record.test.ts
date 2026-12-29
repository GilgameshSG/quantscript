import { describe, expect, it } from 'vitest';
import type { Candle, CandleSeries } from '@quantscript/lang';
import type { LabsReportModel } from '@quantscript/sim-broker';
import {
  buildConsoleTail,
  buildDataFingerprint,
  buildRunArtifacts,
  buildRunRecord,
  mergeArtifacts,
  parseRunRecord,
  serializeRunRecordForExport,
  serializeRunSummaryCsv,
  stripArtifacts,
  type BuildRunRecordInput,
} from './run-record';

function makeSeries(closes: number[]): CandleSeries {
  const candles: Candle[] = closes.map((close, i) => ({
    time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close, volume: 10,
  }));
  return { instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' }, timeframe: '1h', source: 'test', candles, fetchTime: 1700000000 };
}

function makeReport(overrides: Partial<LabsReportModel> = {}): LabsReportModel {
  return {
    symbol: 'TEST', timeframe: '1h', barCount: 3, executionTimeMs: 5,
    startTime: '2023-11-14T22:13:20.000Z', endTime: '2023-11-15T00:13:20.000Z',
    initialCapital: 100000, finalEquity: 101000, netProfit: 1000, netProfitPercent: 1,
    grossProfit: 5000, grossLoss: -4000, profitFactor: 1.25, totalTrades: 10,
    winningTrades: 6, losingTrades: 4, winRate: 60, avgWin: 100, avgLoss: -50,
    largestWin: 300, largestLoss: -200, maxDrawdownOpen: 500, maxDrawdownOpenPercent: 0.5,
    maxDrawdownClosed: 400, maxDrawdownClosedPercent: 0.4, sharpeRatio: 1.5, sortinoRatio: 2,
    calmarRatio: 3, annualisationStatus: 'full', annualisationDays: 150, expectancy: 100,
    minimumBalance: 99500, totalCommission: 20, totalSwap: -5, inputs: {},
    equityCurve: [{ time: 1700000000, equity: 100000, netProfit: 0 }],
    closedTrades: [],
    ...overrides,
  };
}

function baseInput(overrides: Partial<BuildRunRecordInput> = {}): BuildRunRecordInput {
  return {
    id: 'id-1', scope: 'test', seq: 1, reason: 'run1',
    startedAt: '2026-12-27T10:00:00.000Z', finishedAt: '2026-12-27T10:00:01.000Z',
    code: 'mode({ type: "backtest" })',
    selection: { symbol: 'TEST', timeframe: '1h', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {}, series: makeSeries([1.5, 1.6, 1.7]), report: makeReport(),
    errorCount: 0, executionTimeMs: 5, status: 'ok',
    ...overrides,
  };
}

describe('buildDataFingerprint', () => {
  it('is deterministic for identical candles and changes when a close is revised', () => {
    const a = buildDataFingerprint(makeSeries([1.5, 1.6, 1.7]), 'feed');
    const b = buildDataFingerprint(makeSeries([1.5, 1.6, 1.7]), 'feed');
    const c = buildDataFingerprint(makeSeries([1.5, 1.6, 9.9]), 'feed');
    expect(a.checksum).toBe(b.checksum);
    expect(a.checksum).not.toBe(c.checksum);
    expect(a.barCount).toBe(3);
    expect(a.firstTime).toBe(1700000000);
  });

  it('handles an empty/null series', () => {
    const fp = buildDataFingerprint(null, 'feed');
    expect(fp.barCount).toBe(0);
    expect(fp.firstTime).toBe(0);
    expect(fp.checksum).toBeTruthy();
  });
});

describe('buildRunRecord', () => {
  it('strips artifacts into a metrics-only summary', () => {
    const rec = buildRunRecord(baseInput());
    expect(rec.summary).not.toBeNull();
    expect((rec.summary as LabsReportModel).equityCurve).toBeUndefined();
    expect((rec.summary as LabsReportModel).closedTrades).toBeUndefined();
    expect(rec.summary!.netProfit).toBe(1000);
    expect(rec.hasArtifacts).toBe(false);
    expect(rec.bytes).toBeGreaterThan(0);
  });

  it('produces a stable manifestHash regardless of input key order', () => {
    const a = buildRunRecord(baseInput({ inputs: { fast: 10, slow: 20 } }));
    const b = buildRunRecord(baseInput({ inputs: { slow: 20, fast: 10 } }));
    expect(a.manifest.manifestHash).toBe(b.manifest.manifestHash);
    expect(a.manifest.codeHash).toBe(b.manifest.codeHash);
  });

  it('null summary for a failed run with no report', () => {
    const rec = buildRunRecord(baseInput({ report: null, status: 'failed', failureReason: 'parse error' }));
    expect(rec.summary).toBeNull();
    expect(rec.status).toBe('failed');
    expect(rec.failureReason).toBe('parse error');
  });
});

describe('stripArtifacts', () => {
  it('removes equityCurve and closedTrades only', () => {
    const s = stripArtifacts(makeReport());
    expect(s.equityCurve).toBeUndefined();
    expect(s.closedTrades).toBeUndefined();
    expect(s.symbol).toBe('TEST');
  });
});

describe('parseRunRecord', () => {
  it('round-trips a built record', () => {
    const rec = buildRunRecord(baseInput());
    expect(parseRunRecord(rec)).not.toBeNull();
  });

  it('rejects corrupt, wrong-version and missing-field payloads', () => {
    expect(parseRunRecord(null)).toBeNull();
    expect(parseRunRecord({})).toBeNull();
    expect(parseRunRecord({ ...buildRunRecord(baseInput()), schemaVersion: 2 })).toBeNull();
    expect(parseRunRecord({ ...buildRunRecord(baseInput()), id: '' })).toBeNull();
    const noManifest = { ...buildRunRecord(baseInput()) } as Record<string, unknown>;
    delete noManifest.manifest;
    expect(parseRunRecord(noManifest)).toBeNull();
  });

  it('accepts a non-finite profitFactor (structuredClone preserves Infinity)', () => {
    const rec = buildRunRecord(baseInput({ report: makeReport({ profitFactor: Infinity }) }));
    const parsed = parseRunRecord(rec);
    expect(parsed).not.toBeNull();
    expect(parsed!.summary!.profitFactor).toBe(Infinity);
  });

  it('accepts string name/note and rejects non-string values', () => {
    const rec = buildRunRecord(baseInput());
    expect(parseRunRecord({ ...rec, name: 'Renamed', note: 'note' })).not.toBeNull();
    expect(parseRunRecord({ ...rec, name: 123 })).toBeNull();
    expect(parseRunRecord({ ...rec, note: {} })).toBeNull();
  });
});

describe('buildConsoleTail', () => {
  it('returns every line in order when within the cap', () => {
    const lines = [{ line: 'a', level: 'info' }, { line: 'b', level: 'error' }];
    expect(buildConsoleTail(lines, 10)).toEqual(lines);
  });

  it('prioritizes error and warning lines when over the cap', () => {
    const lines = [
      { line: 'old-error', level: 'error' },
      { line: 'i1', level: 'info' },
      { line: 'i2', level: 'info' },
      { line: 'w', level: 'warn' },
      { line: 'i3', level: 'info' },
    ];
    const tail = buildConsoleTail(lines, 3);
    expect(tail.map(t => t.line)).toEqual(['old-error', 'w', 'i3']);
  });

  it('keeps the most recent errors when errors alone exceed the cap', () => {
    const lines = Array.from({ length: 5 }, (_, i) => ({ line: `e${i}`, level: 'error' }));
    expect(buildConsoleTail(lines, 2).map(t => t.line)).toEqual(['e3', 'e4']);
  });
});

describe('buildRunArtifacts', () => {
  it('returns null when there is no report and no console lines', () => {
    expect(buildRunArtifacts('r1', null, [], 'ok')).toBeNull();
  });

  it('captures equity curve and closed trades from an ok report, without a console tail', () => {
    const report = makeReport({ closedTrades: [] });
    const a = buildRunArtifacts('r1', report, [{ line: 'hi', level: 'info' }], 'ok');
    expect(a).not.toBeNull();
    expect(a!.equityCurve).toEqual(report.equityCurve);
    expect(a!.closedTrades).toEqual([]);
    expect(a!.consoleTail).toBeUndefined();
  });

  it('captures a console tail for failed runs and no curve or trades', () => {
    const a = buildRunArtifacts('r2', null, [{ line: 'boom', level: 'error' }], 'failed');
    expect(a).not.toBeNull();
    expect(a!.equityCurve).toBeUndefined();
    expect(a!.closedTrades).toBeUndefined();
    expect(a!.consoleTail).toEqual([{ line: 'boom', level: 'error' }]);
  });

  it('includes both curve and tail for error runs', () => {
    const report = makeReport();
    const a = buildRunArtifacts('r3', report, [{ line: 'warn', level: 'warn' }], 'error');
    expect(a!.equityCurve).toEqual(report.equityCurve);
    expect(a!.consoleTail).toEqual([{ line: 'warn', level: 'warn' }]);
  });
});

describe('mergeArtifacts', () => {
  it('returns null for a null summary', () => {
    expect(mergeArtifacts(null, null)).toBeNull();
  });

  it('returns the summary alone when artifacts are null', () => {
    const rec = buildRunRecord(baseInput());
    const merged = mergeArtifacts(rec.summary, null)!;
    expect((merged as LabsReportModel).equityCurve).toBeUndefined();
    expect((merged as LabsReportModel).closedTrades).toBeUndefined();
    expect(merged.netProfit).toBe(1000);
  });

  it('reattaches curve and trades from artifacts', () => {
    const rec = buildRunRecord(baseInput());
    const report = makeReport();
    const artifacts = buildRunArtifacts('r1', report)!;
    const merged = mergeArtifacts(rec.summary, artifacts)!;
    expect(merged.equityCurve).toEqual(report.equityCurve);
    expect(merged.closedTrades).toEqual(report.closedTrades);
  });
});

describe('serializeRunRecordForExport', () => {
  it('normalizes non-finite numbers to null', () => {
    const rec = buildRunRecord(baseInput({ report: makeReport({ profitFactor: Infinity }) }));
    const json = serializeRunRecordForExport(rec);
    const parsed = JSON.parse(json);
    expect(parsed.summary.profitFactor).toBeNull();
  });
});

describe('serializeRunSummaryCsv', () => {
  it('writes a field/value summary carrying the coverage warning', () => {
    const rec = buildRunRecord(baseInput());
    rec.rangeWarnings = ['⚠ Window shorter than requested: requested a, loaded b'];
    const csv = serializeRunSummaryCsv(rec);
    expect(csv.split('\r\n')[0]).toBe('"field","value"');
    expect(csv).toContain('"range_warnings","⚠ Window shorter than requested: requested a, loaded b"');
    expect(csv).toContain('"final_equity","101000"');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('neutralises values a spreadsheet would run as a formula', () => {
    const rec = buildRunRecord(baseInput());
    rec.rangeWarnings = ['=1+1'];
    expect(serializeRunSummaryCsv(rec)).toContain('"range_warnings","\'=1+1"');
  });
});