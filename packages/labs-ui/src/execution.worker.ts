/**
 * Labs execution worker entry.
 *
 * Runs the interpreter + sim-broker off the main thread. Subscribes to the real
 * FrameModel and streams console lines, per-frame plot deltas and the flat
 * execution-end payload out through the port. Data loading stays host-side; only
 * resolved candle series/bars cross in. Imports only lang/sim-broker/data/
 * analytics (via execution-core) — never a broker adapter.
 *
 * The bar loop never yields to the macrotask queue, so frame batching is
 * time-checked inside the frame subscriber (performance.now()), never setTimeout.
 * Cancel is a hard terminate from the main thread; this entry needs no abort path.
 */
import { LabsExecutionCore } from './execution-core';
import type {
  LabsWorkerRequest,
  LabsWorkerEvent,
  ConsoleLine,
  FrameDelta,
  RunReason,
} from './execution-protocol';

interface LabsWorkerScope {
  postMessage(message: LabsWorkerEvent): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<LabsWorkerRequest>) => void): void;
}
const scope = self as unknown as LabsWorkerScope;

const consoleQueue: ConsoleLine[] = [];
const frameBuffer: FrameDelta[] = [];
let lastFlush = 0;
let currentReason: RunReason = 'run1';

const core = new LabsExecutionCore((line, level) => {
  consoleQueue.push({ line, level });
});

function flushConsole(): void {
  if (consoleQueue.length === 0) return;
  scope.postMessage({ type: 'console', lines: consoleQueue.splice(0) });
}

function flushFrames(): void {
  if (frameBuffer.length === 0) return;
  scope.postMessage({ type: 'frame-batch', frames: frameBuffer.splice(0) });
  lastFlush = performance.now();
}

core.getFrameModel().subscribe((event, model, payload) => {
  if (event === 'execution-start') {
    flushConsole();
    scope.postMessage({ type: 'execution-start', metadata: model.state.scriptMetadata });
    return;
  }
  if (event === 'frame-update') {
    const frameIndex = (payload as { frameIndex?: number } | undefined)?.frameIndex;
    if (frameIndex === undefined) return;
    const plots: FrameDelta['plots'] = [];
    for (const plot of model.outputs.chart.plots) {
      if (frameIndex < plot.values.length) {
        plots.push({ title: plot.title, value: plot.values[frameIndex] });
      }
    }
    frameBuffer.push({ frameIndex, plots });
    const now = performance.now();
    if (frameBuffer.length >= 1000 || now - lastFlush >= 50) {
      flushConsole();
      flushFrames();
    }
    return;
  }
  if (event === 'execution-end') {
    flushConsole();
    flushFrames();
    scope.postMessage({ type: 'execution-end', ...core.buildEndPayload(currentReason) });
  }
});

async function handle(req: LabsWorkerRequest): Promise<void> {
  switch (req.type) {
    case 'init':
      if (req.series) await core.setCandles(req.series);
      core.primeOverrides(req.overrides);
      core.setBrokerConfigOverride(req.brokerConfig ?? null);
      break;
    case 'setCandles':
      await core.setCandles(req.series);
      break;
    case 'prependCandles':
      await core.prependCandles(req.bars);
      // auto-execute is off in labs; re-execute the cached AST explicitly so
      // indicators/trades recompute over the extended window (no report spam).
      if (core.hasCachedAst()) {
        currentReason = 'history';
        const result = await core.reexecute();
        if (!result.ok) {
          scope.postMessage({ type: 'run-failed', reason: currentReason, status: result.status ?? 'error', hasCachedAst: core.hasCachedAst() });
        }
      }
      break;
    case 'run':
      currentReason = 'run1';
      {
        const result = await core.run(req.code);
        if (!result.ok) {
          scope.postMessage({ type: 'run-failed', reason: currentReason, status: result.status ?? 'error', hasCachedAst: core.hasCachedAst() });
        }
      }
      break;
    case 'applyOverrides':
      currentReason = 'inputs';
      {
        const result = await core.applyOverrides(req.overrides);
        if (!result.ok) {
          scope.postMessage({ type: 'run-failed', reason: currentReason, status: result.status ?? 'error', hasCachedAst: core.hasCachedAst() });
        }
      }
      break;
    case 'primeOverrides':
      core.primeOverrides(req.overrides);
      break;
    case 'setBrokerConfig':
      core.setBrokerConfigOverride(req.config);
      break;
    case 'getJournal':
      scope.postMessage({ type: 'journal', requestId: req.requestId, journal: core.getJournal() });
      break;
  }
}

// Messages are handled strictly in post order: a run must never interleave
// with the setCandles it was posted after, or it would execute over a stale
// series while the chart already shows the newer one.
let chain: Promise<void> = Promise.resolve();

scope.addEventListener('message', (ev) => {
  const req = ev.data;
  chain = chain
    .then(() => handle(req))
    .catch((err: unknown) => {
      // Never silent: surface the failure and let the host show a loud error.
      consoleQueue.push({ line: `✗ Worker execution failed: ${err instanceof Error ? err.message : String(err)}`, level: 'error' });
      flushConsole();
      flushFrames();
      scope.postMessage({ type: 'run-failed', reason: currentReason, status: 'error', hasCachedAst: core.hasCachedAst() });
    })
    .finally(() => {
      flushConsole();
      flushFrames();
    });
});