import { describe, it, expect } from 'vitest';
import { createFrameModel, frameModelToExecutionResult } from '../src/frame-model.ts';
import type { FrameModel, CandleChangePayload } from '../src/frame-model.ts';
import type { Candle, CandleSeries, Instrument } from '../src/types.ts';

describe('FrameModel', () => {
  describe('createFrameModel', () => {
    it('returns correct defaults', () => {
      const model = createFrameModel();

      expect(model.input.series).toBeNull();
      expect(model.state.executionState).toBe('idle');
      expect(model.state.scriptMetadata).toBeNull();
      expect(model.outputs.trades).toEqual([]);
      expect(model.outputs.trading).toBeNull();
      expect(model.outputs.inputs).toEqual([]);
      expect(model.outputs.console).toEqual({ stdout: [], stderr: [] });
      expect(model.outputs.logs).toEqual([]);
      expect(model.state.errorCount).toBe(0);
      expect(model.state.executionTimeMs).toBe(0);
      expect(model.state.scriptVersion).toBe(0);
      expect(model.state.framesExecuted).toBe(0);
      expect(model.state.totalFrames).toBe(0);
    });

    it('has an empty ChartData with expected fields', () => {
      const model = createFrameModel();

      expect(model.outputs.chart.plots).toEqual([]);
      expect(model.outputs.chart.hlines).toEqual([]);
      expect(model.outputs.chart.shapes).toEqual([]);
      expect(model.outputs.chart.bgcolors).toEqual([]);
      expect(model.outputs.chart.labels).toEqual([]);
      expect(model.outputs.chart.panes).toEqual([]);
      expect(model.outputs.chart.currentPane).toBeUndefined();
    });
  });

  describe('frameModelToExecutionResult', () => {
    it('returns null when metadata is null', () => {
      const model = createFrameModel();
      expect(frameModelToExecutionResult(model)).toBeNull();
    });

    it('returns valid ExecutionResult when metadata is set', () => {
      const model = createFrameModel();
      model.state.scriptMetadata = {
        name: 'Test',
        mode: 'indicator',
        compilerVersion: '1.0.0',
        specVersion: '1.0.0',
      };
      model.state.errorCount = 2;
      model.state.executionTimeMs = 42;

      const result = frameModelToExecutionResult(model);

      expect(result).not.toBeNull();
      expect(result!.metadata.name).toBe('Test');
      expect(result!.candles).toEqual([]);
      expect(result!.chart).toBe(model.outputs.chart);
      expect(result!.errorCount).toBe(2);
      expect(result!.executionTimeMs).toBe(42);
      expect(result!.trading).toBeUndefined();
      expect(result!.inputs).toEqual([]);
    });

    it('maps trading null to undefined for ExecutionResult', () => {
      const model = createFrameModel();
      model.state.scriptMetadata = {
        name: 'Strategy',
        mode: 'strategy',
        compilerVersion: '1.0.0',
        specVersion: '1.0.0',
      };

      const result = frameModelToExecutionResult(model);
      expect(result!.trading).toBeUndefined();
    });
  });

  describe('candle mutation events', () => {
    const mockInstrument: Instrument = {
      symbol: 'EURUSD', displayName: 'EUR/USD', assetClass: 'forex' as any,
    };

    function makeSeries(candles: Candle[]): CandleSeries {
      return { instrument: mockInstrument, timeframe: '1h', source: 'test', candles, fetchTime: 0 };
    }

    it('appendCandles sets isCurrent=true and includes candles in payload', () => {
      const model = createFrameModel();
      model.setCandles(makeSeries([
        { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 },
      ]));

      let capturedPayload: CandleChangePayload | undefined;
      model.subscribe((event, _model, payload) => {
        if (event === 'candles') capturedPayload = payload as CandleChangePayload;
      });

      const newBars: Candle[] = [
        { time: 2000, open: 1.5, high: 2.5, low: 1, close: 2, volume: 200 },
      ];
      model.appendCandles(newBars);

      expect(newBars[0].isCurrent).toBe(true);
      expect(capturedPayload).toBeDefined();
      expect(capturedPayload!.type).toBe('append');
      expect(capturedPayload!.candles).toBe(newBars);
    });

    it('setCandles clears isCurrent and omits candles from payload', () => {
      const model = createFrameModel();

      const bars: Candle[] = [
        { time: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100, isCurrent: true },
      ];

      let capturedPayload: CandleChangePayload | undefined;
      model.subscribe((event, _model, payload) => {
        if (event === 'candles') capturedPayload = payload as CandleChangePayload;
      });

      model.setCandles(makeSeries(bars));

      expect(bars[0].isCurrent).toBe(false);
      expect(capturedPayload).toBeDefined();
      expect(capturedPayload!.type).toBe('set');
      expect(capturedPayload!.candles).toBeUndefined();
    });
  });
});
