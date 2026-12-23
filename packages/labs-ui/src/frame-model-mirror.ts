/**
 * Main-side FrameModel mirror fed by execution-worker messages.
 *
 * Extends the real FrameModel (its `listeners` field is private, so structural
 * typing is impossible) and is driven entirely through public mutators, so
 * ChartPanel — which subscribes to a FrameModel — sees identical events,
 * payloads and FSM transitions whether execution ran here or in the worker.
 *
 * Incremental frame deltas rebuild live plot value arrays during a run; the
 * execution-end payload then bulk-overwrites chart/trades/state to fix warmup
 * holes, per-bar colors and panes. setCandles/prependCandles/clear are inherited
 * unchanged, so candle payloads and output-clearing match the interpreter.
 */
import { FrameModel } from '@quantscript/lang';
import type { ScriptMetadata } from '@quantscript/lang';
import type { ExecutionEndPayload, FrameDelta } from './execution-protocol';

export class FrameModelMirror extends FrameModel {
  /** Worker 'execution-start': metadata as observed (stale/null), then begin. */
  applyExecutionStart(metadata: ScriptMetadata | null): void {
    this.state.scriptMetadata = metadata;
    this.beginExecution();
  }

  /**
   * Worker 'frame-batch': apply each frame's plot deltas to live value arrays,
   * emitting frame-update per frameIndex so the chart copies every index (not
   * just the last). Plots are keyed by title, matching ChartPanel's plotSeries.
   */
  applyFrameBatch(frames: FrameDelta[]): void {
    for (const frame of frames) {
      for (const delta of frame.plots) {
        let plot = this.outputs.chart.plots.find(p => p.title === delta.title);
        if (!plot) {
          plot = { id: delta.title, title: delta.title, values: [] };
          this.outputs.chart.plots.push(plot);
        }
        plot.values[frame.frameIndex] = delta.value;
      }
      this.emitFrameUpdate(frame.frameIndex);
    }
  }

  /** Worker 'execution-end': bulk-apply final outputs/state, then end. */
  applyExecutionEnd(msg: ExecutionEndPayload): void {
    this.outputs.chart = msg.chart;
    this.outputs.trades = msg.trades;
    this.state.scriptMetadata = msg.metadata;
    this.state.errorCount = msg.errorCount;
    this.state.executionTimeMs = msg.executionTimeMs;
    this.state.framesExecuted = msg.framesExecuted;
    this.state.totalFrames = msg.totalFrames;
    this.endExecution();
  }
}