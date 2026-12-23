import { describe, it, expect } from 'vitest';
import { createChartData } from '@quantscript/lang';
import type {
  Candle,
  CandleSeries,
  ScriptMetadata,
  FrameModelEvent,
  FrameModelEventPayload,
  TradeEvent,
} from '@quantscript/lang';
import { FrameModelMirror } from './frame-model-mirror';
import type { ExecutionEndPayload } from './execution-protocol';

function makeSeries(count: number, baseTime = 1700000000): CandleSeries {
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    candles.push({ time: baseTime + i * 3600, open: 100, high: 101, low: 99, close: 100.5, volume: 1 });
  }
  return {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    candles,
    fetchTime: baseTime,
  };
}

const META: ScriptMetadata = {
  name: 'Mirror Test',
  mode: 'strategy',
  compilerVersion: '0.0.0',
  specVersion: '0.0.0',
};

/** Records every event + payload the way ChartPanel's subscriber sees them. */
function trace(mirror: FrameModelMirror) {
  const events: { event: FrameModelEvent; payload?: FrameModelEventPayload }[] = [];
  mirror.subscribe((event, _m, payload) => events.push({ event, payload }));
  return events;
}

function endPayload(over: Partial<ExecutionEndPayload> = {}): ExecutionEndPayload {
  return {
    reason: 'run1',
    metadata: META,
    chart: createChartData(),
    trades: [],
    inputDefinitions: [],
    errorCount: 0,
    framesExecuted: 10,
    totalFrames: 10,
    executionTimeMs: 5,
    report: null,
    reportLines: [],
    hasCachedAst: true,
    journalEventCount: 0,
    ...over,
  };
}

describe('FrameModelMirror candle operations', () => {
  it('setCandles emits a set payload and exposes the series', () => {
    const mirror = new FrameModelMirror();
    const events = trace(mirror);
    mirror.setCandles(makeSeries(5));
    expect(events).toEqual([{ event: 'candles', payload: { type: 'set' } }]);
    expect(mirror.input.series?.candles.length).toBe(5);
  });

  it('prependCandles emits prepend with newCount and clears computed outputs', () => {
    const mirror = new FrameModelMirror();
    mirror.setCandles(makeSeries(5));
    mirror.applyExecutionStart(META);
    mirror.applyFrameBatch([{ frameIndex: 0, plots: [{ title: 'EMA', value: 1 }] }]);
    expect(mirror.outputs.chart.plots.length).toBe(1);

    const events = trace(mirror);
    const older: Candle[] = [{ time: 1699996400, open: 99, high: 100, low: 98, close: 99.5, volume: 1 }];
    mirror.prependCandles(older);
    expect(events).toEqual([{ event: 'candles', payload: { type: 'prepend', updates: 0, newCount: 1 } }]);
    expect(mirror.input.series?.candles.length).toBe(6);
    // prepend clears computed outputs, exactly like the interpreter's model.
    expect(mirror.outputs.chart.plots).toEqual([]);
  });

  it('clear emits clear and resets series and state', () => {
    const mirror = new FrameModelMirror();
    mirror.setCandles(makeSeries(3));
    const events = trace(mirror);
    mirror.clear();
    expect(events).toEqual([{ event: 'clear', payload: undefined }]);
    expect(mirror.input.series).toBeNull();
    expect(mirror.state.executionState).toBe('idle');
  });
});

describe('FrameModelMirror execution lifecycle', () => {
  it('applyExecutionStart carries metadata as observed (null)', () => {
    const mirror = new FrameModelMirror();
    const events = trace(mirror);
    mirror.applyExecutionStart(null);
    expect(events[0].event).toBe('execution-start');
    expect(mirror.state.scriptMetadata).toBeNull();
    expect(mirror.state.executionState).toBe('running');
  });

  it('applyExecutionStart carries stale metadata and clears prior plots', () => {
    const mirror = new FrameModelMirror();
    mirror.applyExecutionStart(META);
    mirror.applyFrameBatch([{ frameIndex: 0, plots: [{ title: 'EMA', value: 1 }] }]);
    mirror.applyExecutionStart(META);
    expect(mirror.state.scriptMetadata).toEqual(META);
    expect(mirror.outputs.chart.plots).toEqual([]);
  });

  it('applyFrameBatch aligns values by frameIndex and preserves warmup holes', () => {
    const mirror = new FrameModelMirror();
    mirror.applyExecutionStart(META);
    const events = trace(mirror);
    mirror.applyFrameBatch([
      { frameIndex: 2, plots: [{ title: 'EMA', value: 10 }, { title: 'RSI', value: 50 }] },
      { frameIndex: 3, plots: [{ title: 'EMA', value: 11 }] },
    ]);
    // One frame-update per frameIndex, in order.
    expect(events.map(e => e.payload)).toEqual([{ frameIndex: 2 }, { frameIndex: 3 }]);

    const ema = mirror.outputs.chart.plots.find(p => p.title === 'EMA')!;
    expect(ema.values[2]).toBe(10);
    expect(ema.values[3]).toBe(11);
    // Indices 0/1 are warmup holes (undefined), as in the real model.
    expect(ema.values[0]).toBeUndefined();
    expect(ema.values[1]).toBeUndefined();
    const rsi = mirror.outputs.chart.plots.find(p => p.title === 'RSI')!;
    expect(rsi.values[2]).toBe(50);
  });

  it('keeps trades empty during the run until execution-end', () => {
    const mirror = new FrameModelMirror();
    mirror.applyExecutionStart(META);
    mirror.applyFrameBatch([{ frameIndex: 0, plots: [{ title: 'EMA', value: 1 }] }]);
    expect(mirror.outputs.trades).toEqual([]);

    const trade = { kind: 'entry', side: 'buy' } as unknown as TradeEvent;
    mirror.applyExecutionEnd(endPayload({ trades: [trade] }));
    expect(mirror.outputs.trades).toEqual([trade]);
  });

  it('applyExecutionEnd bulk-rebuilds chart and state, then ends done', () => {
    const mirror = new FrameModelMirror();
    mirror.applyExecutionStart(META);
    mirror.applyFrameBatch([{ frameIndex: 0, plots: [{ title: 'EMA', value: 1 }] }]);

    const chart = createChartData();
    chart.plots.push({ id: 'EMA', title: 'EMA', values: [NaN, 2, 3], color: '#f00', pane: 'main' });
    chart.hlines.push({ price: 100, title: 'Level' });
    const events = trace(mirror);
    mirror.applyExecutionEnd(endPayload({
      chart,
      errorCount: 0,
      framesExecuted: 3,
      totalFrames: 3,
      executionTimeMs: 12,
    }));

    expect(events.map(e => e.event)).toEqual(['execution-end']);
    expect(mirror.outputs.chart).toBe(chart);
    expect(mirror.state.scriptMetadata).toEqual(META);
    expect(mirror.state.framesExecuted).toBe(3);
    expect(mirror.state.totalFrames).toBe(3);
    expect(mirror.state.executionTimeMs).toBe(12);
    expect(mirror.state.executionState).toBe('done');
  });

  it('derives the error FSM from errorCount at end', () => {
    const mirror = new FrameModelMirror();
    mirror.applyExecutionStart(META);
    mirror.applyExecutionEnd(endPayload({ errorCount: 2 }));
    expect(mirror.state.executionState).toBe('error');
    expect(mirror.state.errorCount).toBe(2);
  });
});