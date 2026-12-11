// ── QuantScript — JsonlSink ──────────────────────────────────────────────────
// Writes RunEvents as JSON Lines (one JSON object per line).
//
// Two modes:
//   - 'file'   (CLI/Node): appends to a .jsonl file on disk via fs
//   - 'buffer' (Browser/Playground): accumulates lines in memory
//
// In both modes, getLines() returns the accumulated lines (useful for testing
// and for the playground's "Download Journal" / "Copy JSONL" features).

import type { RunEvent, RunSink } from './types.ts';

// ── Options ──────────────────────────────────────────────────────────────────

export interface JsonlSinkOptions {
  /** Output mode: 'file' writes to disk (Node only), 'buffer' keeps in memory. */
  mode: 'file' | 'buffer';
  /** Directory for JSONL files (file mode only). Default: ".qs/runs". */
  runDir?: string;
  /** Run identifier, used in the filename. */
  runId?: string;
  /** Instrument symbol, used in the filename. */
  symbol?: string | null;
  /** Timeframe, used in the filename. */
  timeframe?: string | null;
  /** Run start time, used in the filename. Default: now. */
  startTime?: Date;
  /**
   * Override the auto-generated filename (file mode only).
   * When provided, the timestamp/symbol/timeframe pattern is skipped and this
   * exact name is used (under `runDir`). Must include the `.jsonl` extension.
   */
  filename?: string;
  /** Optional callback for non-fatal sink warnings (setup/write failures). */
  warnFn?: (msg: string) => void;
}

// ── Node fs Resolution ───────────────────────────────────────────────────────

/**
 * The parts of Node's `process` this sink touches, reached through `globalThis`.
 *
 * A bundler targeting the Edge Runtime flags every direct `process.<api>` read,
 * and this module ships inside the playground's browser bundle (the interpreter
 * constructs a sink for every run, in buffer mode there). Reaching the same
 * values through one indirect reference keeps the module loadable everywhere
 * while the actual file access stays behind an explicit Node check.
 */
type NodeProcess = {
  versions?: { node?: string };
  getBuiltinModule?: (id: string) => unknown;
};

function nodeProcess(): NodeProcess | undefined {
  return (globalThis as { process?: NodeProcess }).process;
}

/** True only under Node — a browser and an edge isolate have no `process.versions.node`. */
function isNodeRuntime(): boolean {
  return nodeProcess()?.versions?.node != null;
}

/**
 * Resolve the Node `fs` module using `process.getBuiltinModule` (Node ≥ 22.3).
 * Returns null outside Node (browser/playground).
 */
function resolveNodeFs(): typeof import('fs') | null {
  if (!isNodeRuntime()) return null;

  try {
    const proc = nodeProcess();
    const getBuiltin = proc?.getBuiltinModule;
    if (typeof getBuiltin === 'function') {
      const fs = getBuiltin.call(proc, 'node:fs');
      if (fs) return fs as typeof import('fs');
    }
  } catch {
    // fall through
  }

  return null;
}

// ── Filename Generation ──────────────────────────────────────────────────────

/**
 * Make a value safe as a single filename segment. Symbols such as "XAU/USD"
 * would otherwise inject a path separator and send the write into a
 * non-existent subdirectory.
 */
function sanitizeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
}

function buildFilename(opts: JsonlSinkOptions): string {
  const d = opts.startTime ?? new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timeStr = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const symbol = sanitizeSegment(opts.symbol ?? 'unknown');
  const timeframe = sanitizeSegment(opts.timeframe ?? 'na');
  // Extract mode from runId if possible, otherwise default to 'run'
  const mode = opts.runId?.includes('_live') ? 'live'
    : opts.runId?.includes('_paper') ? 'paper'
    : 'backtest';
  return `${dateStr}_${timeStr}_${symbol}_${timeframe}_${mode}.jsonl`;
}

// ── JsonlSink ────────────────────────────────────────────────────────────────

export class JsonlSink implements RunSink {
  /** Accumulated JSONL lines (always available in both modes). */
  private buffer: string[] = [];

  /** File path (file mode only). */
  private filePath: string | null = null;

  /** Whether we're in file mode. */
  private fileMode: boolean;

  /** fs module reference (file mode only, lazily loaded). */
  private fs: typeof import('fs') | null = null;

  /** Warning callback for non-fatal sink failures. */
  private warnFn?: (msg: string) => void;

  /** Whether a write failure warning has already been emitted (warn once). */
  private writeFailed = false;

  constructor(options: JsonlSinkOptions) {
    this.fileMode = options.mode === 'file';
    this.warnFn = options.warnFn;

    if (this.fileMode) {
      // Build file path
      const dir = options.runDir ?? '.qs/runs';
      const filename = options.filename ?? buildFilename(options);
      this.filePath = `${dir}/${filename}`;

      const isNode = isNodeRuntime();
      this.fs = resolveNodeFs();

      if (this.fs) {
        try {
          this.fs.mkdirSync(dir, { recursive: true });
          // One JsonlSink = one run: start with a fresh file. The .mjs backtests
          // use a fixed `filename` and rerun against the same path, so appending
          // would mix stale events from earlier runs into the new journal.
          this.fs.writeFileSync(this.filePath, '', 'utf-8');
        } catch (e) {
          // In Node but cannot create the run dir — fail loud, fall back to buffer.
          this.warnFn?.(`[journal] Cannot create run dir "${dir}": ${e instanceof Error ? e.message : e} — JSONL kept in memory only`);
          this.fileMode = false;
          this.filePath = null;
          this.fs = null;
        }
      } else {
        // Not in Node (browser) — silent buffer fallback is expected.
        // In Node with no fs, something is wrong — warn.
        if (isNode) {
          this.warnFn?.('[journal] Node fs module unavailable — JSONL kept in memory only');
        }
        this.fileMode = false;
        this.filePath = null;
      }
    }
  }

  // ── RunSink Interface ──────────────────────────────────────────────────

  write(event: RunEvent): void {
    const line = JSON.stringify(event, (_key, value) => {
      if (typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)) {
        // 8 dp: cleans float noise while preserving 5-digit FX prices and
        // sub-0.0001 quantities (4 dp truncated pipettes and broke fill audits).
        return Math.round(value * 1e8) / 1e8;
      }
      return value;
    });
    this.buffer.push(line);

    // Write to file if in file mode
    if (this.fileMode && this.fs && this.filePath) {
      try {
        this.fs.appendFileSync(this.filePath, line + '\n', 'utf-8');
      } catch (e) {
        // Warn once, then stop attempting per-line writes — the in-memory
        // buffer still retains all events for post-run access.
        if (!this.writeFailed) {
          this.writeFailed = true;
          this.warnFn?.(`[journal] JSONL write failed for "${this.filePath}": ${e instanceof Error ? e.message : e} — further file writes disabled`);
        }
        this.fileMode = false;
      }
    }
  }

  flush(): void {
    // In file mode, appendFileSync is already synchronous, so nothing to flush.
    // In buffer mode, nothing to flush.
  }

  close(): void {
    // Buffer is intentionally retained so consumers (e.g. playground JSONL viewer)
    // can still read lines after the run ends. The buffer is replaced when a new
    // JsonlSink is created for the next run.
  }

  // ── Accessors ──────────────────────────────────────────────────────────

  /** Get all accumulated JSONL lines (always available). */
  getLines(): string[] {
    return this.buffer;
  }

  /** Get the file path (file mode only, null in buffer mode). */
  getFilePath(): string | null {
    return this.filePath;
  }

  /** Get the journal content as a Blob (browser convenience for download). */
  getBlob(): Blob {
    const content = this.buffer.join('\n') + '\n';
    return new Blob([content], { type: 'application/x-jsonl' });
  }

  /** Get the number of lines written. */
  getLineCount(): number {
    return this.buffer.length;
  }
}
