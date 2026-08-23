// ── QuantScript — State Snapshot Types & Serialization ────────────────────────
// Defines the JSON-serializable snapshot format for interpreter state export/import.
// Enables deployed live/forwardtest strategies to be paused between bar-close executions
// and resumed later by a stateless worker (e.g., Cloudflare Worker, serverless function).
//
// The snapshot captures:
// - var keyword persistence (RuntimeContext var storage + initialized vars)
// - Explicit user state (state.* object for cross-worker persistence)
// - Trading engine state (open/closed trades, pending orders, cash, risk state)
// - FrameModel execution state (lifecycle, metadata, version)
// - Interpreter-level state (mode, script name)
// - Compatibility metadata (script hash, config hash, platform version)
//
// Design constraints:
// - Must be JSON.stringify-safe (no functions, Maps, Sets, or class instances)
// - Safe to store in Postgres/MySQL as `state_json`
// - Does NOT include: AST, candle data, broker connections, event handlers,
//   tick engines, derived series, chart outputs, logs, or rendered plot data
//   (these are rebuilt on import or re-fetched from external sources)
//
// Versioning policy:
// - CURRENT_SNAPSHOT_VERSION is incremented on breaking snapshot format changes
// - migrateStateSnapshot() handles forward migration from older versions
// - Newer versions are rejected with a clear error (no backward migration)

import type { QSValue } from './environment.ts';
import type { Candle } from './types.ts';
import type {
  Order, ExitOrder, Trade, StrategyConfig,
  EquitySnapshot, TradeEvent, RiskValueType,
} from './trading/types.ts';
// Engine snapshot shapes are owned by the canonical simulated broker package.
import type { TradingEngineSnapshot, RiskStateSnapshot } from '@quantscript/sim-broker';
export type { TradingEngineSnapshot, RiskStateSnapshot };
import { COMPILER_VERSION } from './version.ts';

// ── Snapshot Version ──────────────────────────────────────────────────────────

/** Current snapshot format version. Increment on breaking changes. */
export const CURRENT_SNAPSHOT_VERSION = 1;

// ── Snapshot Types ────────────────────────────────────────────────────────────

/**
 * Complete serializable snapshot of interpreter execution state.
 * Produced by `interpreter.exportState()`, consumed by `interpreter.importState()`.
 *
 * Suitable for:
 * - JSON.stringify() → Postgres/MySQL `state_json` column
 * - Cloudflare Worker state persistence between invocations
 * - Any stateless execution environment
 *
 * Intentionally excludes:
 * - Candle data (reloaded from DB/API on resume)
 * - AST / source code (managed by host environment)
 * - Broker connections (reconnected by host)
 * - Event handlers (re-registered on next execution)
 * - Chart outputs, logs, trade events (output-only, not needed for execution)
 * - Derived series cache (rebuilt during execution)
 *
 * Versioning policy:
 * - `version` is incremented on breaking snapshot format changes
 * - `migrateStateSnapshot()` handles forward migration from older versions
 * - Snapshots from newer versions are rejected with a clear error
 * - The current version is `CURRENT_SNAPSHOT_VERSION`
 */
export interface StateSnapshot {
  /** Snapshot format version. Used for migration compatibility. */
  version: number;

  /** Runtime metadata and persistent state. */
  runtime: RuntimeSnapshot;

  /** Interpreter-level state (mode, script identity). */
  interpreter: InterpreterSnapshot;

  /** Trading engine state (trades, orders, cash, risk). Null if no engine. */
  trading: TradingEngineSnapshot | null;

  /** FrameModel execution state (lifecycle, metadata). */
  frameModel: FrameModelSnapshot;

  /** Warnings generated during export or import (e.g., partial restore notices). */
  warnings: string[];
}

export interface InterpreterSnapshot {
  /** Execution mode at time of export. */
  mode: 'indicator' | 'backtest' | 'forwardtest' | 'live';
  /** Script name from mode() declaration. */
  scriptName: string;
}

/**
 * Runtime persistent state snapshot.
 * Contains var persistence, user state, compatibility hashes, and metadata.
 */
export interface RuntimeSnapshot {
  /** Hash of the source code at export time. Used for compatibility checks. */
  scriptHash: string | null;
  /** Hash of resolved input values at export time. */
  configHash: string | null;
  /** Platform/compiler version at export time. */
  platformVersion: string;
  /** Unix timestamp (ms) when the snapshot was exported. */
  exportedAt: number;
  /** Last processed frame index, or null if no frames were processed. */
  lastFrameIndex: number | null;
  /** Timestamp of the last processed bar, or null. */
  lastBarTime: number | null;

  /**
   * Serialized var storage.
   * Keys are variable names, values are JSON-safe QSValue representations.
   * Only includes variables declared with the `var` keyword.
   */
  vars: Record<string, SerializableQSValue>;
  /** List of initialized var names (for tracking which vars have been set). */
  initializedVars: string[];

  /**
   * Explicit user state (state.* object).
   * Persisted across deployed live/forwardtest runs. Strategies should prefer
   * state.* over var for cross-worker persistence.
   */
  userState: Record<string, SerializableQSValue>;

  /**
   * Top-level `let` globals captured from the script's global scope.
   * Restored after top-level code re-executes on a cold start, so plain
   * script variables transparently survive worker restarts (parity with
   * long-running playground/CLI interpreters). Only losslessly serializable
   * values are captured (series/functions are skipped).
   */
  globals?: Record<string, SerializableQSValue>;

  /** Resolved input values at export time (informational, not auto-applied on import). */
  inputValues: Record<string, unknown>;
}

export interface FrameModelSnapshot {
  /** Execution lifecycle state. */
  executionState: 'idle' | 'running' | 'done' | 'error';
  /** Script metadata (name, mode, versions). */
  scriptMetadata: Record<string, unknown> | null;
  /** Monotonically increasing version counter. */
  scriptVersion: number;
}

// ── Serializable QSValue ──────────────────────────────────────────────────────
// JSON-safe representation of QSValue. Excludes series and function kinds
// which are runtime-only constructs rebuilt on import.

/**
 * JSON-safe subset of QSValue.
 * - 'number' → { kind: 'number', value: number }
 * - 'boolean' → { kind: 'boolean', value: boolean }
 * - 'string' → { kind: 'string', value: string }
 * - 'null' → { kind: 'null' }
 * - 'array' → { kind: 'array', values: SerializableQSValue[] }
 * - 'object' → { kind: 'object', fields: Record<string, SerializableQSValue> }
 *
 * 'series' and 'function' kinds are NOT serializable and are converted to 'null'.
 */
export type SerializableQSValue =
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'string'; value: string }
  | { kind: 'null' }
  | { kind: 'array'; values: SerializableQSValue[] }
  | { kind: 'object'; fields: Record<string, SerializableQSValue> };

// ── QSValue Serialization ─────────────────────────────────────────────────────

/**
 * Convert a runtime QSValue to a JSON-serializable representation.
 * Series and function kinds are downgraded to null (they are runtime-only).
 */
export function serializeQSValue(v: QSValue): SerializableQSValue {
  switch (v.kind) {
    case 'number':
      return { kind: 'number', value: v.value };
    case 'boolean':
      return { kind: 'boolean', value: v.value };
    case 'string':
      return { kind: 'string', value: v.value };
    case 'null':
      return { kind: 'null' };
    case 'array':
      return { kind: 'array', values: v.values.map(serializeQSValue) };
    case 'object': {
      const fields: Record<string, SerializableQSValue> = {};
      for (const [key, val] of v.fields) {
        fields[key] = serializeQSValue(val);
      }
      return { kind: 'object', fields };
    }
    // series and function are not serializable — downgrade to null
    case 'series':
    case 'function':
      return { kind: 'null' };
  }
}

/**
 * Reconstruct a runtime QSValue from its serialized representation.
 * Does not restore series references (those are rebuilt by the interpreter).
 */
export function deserializeQSValue(v: SerializableQSValue): QSValue {
  switch (v.kind) {
    case 'number':
      return { kind: 'number', value: v.value };
    case 'boolean':
      return { kind: 'boolean', value: v.value };
    case 'string':
      return { kind: 'string', value: v.value };
    case 'null':
      return { kind: 'null' };
    case 'array':
      return { kind: 'array', values: v.values.map(deserializeQSValue) };
    case 'object': {
      const fields = new Map<string, QSValue>();
      for (const [key, val] of Object.entries(v.fields)) {
        fields.set(key, deserializeQSValue(val));
      }
      return { kind: 'object', fields };
    }
  }
}

/**
 * Check whether a QSValue can be serialized without information loss.
 * Series and function kinds are not serializable; dataframe/feed-accessor
 * objects and anything nesting series/functions are rejected too — callers
 * skip such values outright instead of downgrading them to null (which would
 * corrupt rebuilt runtime constructs). Scalar number/boolean values ARE
 * captured even when they carry a .series backref (column-derived values
 * like candle.time) — the backref is stripped by serializeQSValue() and
 * rebuilt bindings (processCallbackLoads, per-frame advancement) re-run
 * after the restore, so a plain scalar is always safe.
 */
export function isLosslesslySerializable(v: QSValue): boolean {
  switch (v.kind) {
    case 'number':
    case 'boolean':
      return true;
    case 'string':
    case 'null':
      return true;
    case 'array':
      return v.values.every(isLosslesslySerializable);
    case 'object': {
      if (v._dataframe || v._feedAccessor) return false;
      for (const val of v.fields.values()) {
        if (!isLosslesslySerializable(val)) return false;
      }
      return true;
    }
    case 'series':
    case 'function':
      return false;
  }
}

// ── General JSON-Safe Serialization ───────────────────────────────────────────
// A robust deep-serialization utility for arbitrary values.
// Handles Maps, Sets, functions, circular references, undefined, and class instances.

/**
 * Deep-serialize any value to a JSON-safe representation.
 *
 * Conversion rules:
 * - null, number, string, boolean → pass through
 * - undefined → omitted from objects, converted to null in arrays
 * - Map → plain object (keys stringified)
 * - Set → array
 * - Array → recursive map (undefined → null)
 * - Function → omitted (not JSON-safe)
 * - Plain objects and class instances → recursive copy of enumerable own properties
 * - Circular references → replaced with "[Circular]" sentinel
 *
 * @param value The value to serialize
 * @param warnings Optional array to collect warnings about skipped values
 * @returns A JSON-safe deep copy
 */
export function jsonSafeSerialize(value: unknown, warnings?: string[]): unknown {
  const seen = new WeakSet();

  function serialize(val: unknown, path: string): unknown {
    // Primitives
    if (val === null) return null;
    if (val === undefined) return undefined; // caller decides omit vs null
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (typeof val === 'string') return val;
    if (typeof val === 'boolean') return val;

    // Functions — not serializable
    if (typeof val === 'function') {
      warnings?.push(`Skipped function at ${path}`);
      return undefined;
    }

    // Symbols, bigints — not JSON-safe
    if (typeof val === 'symbol' || typeof val === 'bigint') {
      warnings?.push(`Skipped ${typeof val} at ${path}`);
      return undefined;
    }

    // Circular reference detection
    if (typeof val === 'object' && val !== null) {
      if (seen.has(val as object)) {
        warnings?.push(`Circular reference at ${path}`);
        return '[Circular]';
      }
      seen.add(val as object);
    }

    // Map → plain object
    if (val instanceof Map) {
      const obj: Record<string, unknown> = {};
      for (const [k, v] of val) {
        const key = String(k);
        const serialized = serialize(v, `${path}.${key}`);
        if (serialized !== undefined) {
          obj[key] = serialized;
        }
      }
      return obj;
    }

    // Set → array
    if (val instanceof Set) {
      const arr: unknown[] = [];
      let i = 0;
      for (const v of val) {
        const serialized = serialize(v, `${path}[${i}]`);
        arr.push(serialized ?? null); // undefined → null in arrays
        i++;
      }
      return arr;
    }

    // Array
    if (Array.isArray(val)) {
      return val.map((v, i) => {
        const serialized = serialize(v, `${path}[${i}]`);
        return serialized ?? null; // undefined → null in arrays
      });
    }

    // Plain objects and class instances
    if (typeof val === 'object' && val !== null) {
      const obj: Record<string, unknown> = {};
      const source = val as Record<string, unknown>;
      for (const key of Object.keys(source)) {
        const serialized = serialize(source[key], `${path}.${key}`);
        if (serialized !== undefined) {
          obj[key] = serialized;
        }
      }
      return obj;
    }

    return undefined;
  }

  return serialize(value, '$');
}

// ── Hash Utilities ────────────────────────────────────────────────────────────
// Fast non-cryptographic hash for detecting code/config changes.
// Uses FNV-1a which is simple, fast, and has good distribution.

/**
 * Compute a fast non-cryptographic hash of a string.
 * Uses FNV-1a algorithm — suitable for detecting changes, not for security.
 * Returns a hex string.
 */
export function computeHash(input: string): string {
  let hash = 0x811c9dc5; // FNV offset basis (32-bit)
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    // FNV prime (32-bit): multiply by 16777619
    hash = Math.imul(hash, 0x01000193);
  }
  // Convert to unsigned 32-bit hex
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compute a hash from a JSON-serializable object.
 * Serializes to a deterministic JSON string, then hashes.
 */
export function computeObjectHash(obj: unknown): string {
  // Use sorted-key JSON serialization for determinism
  const json = deterministicJson(obj);
  return computeHash(json);
}

/** JSON.stringify with sorted keys for deterministic output. */
function deterministicJson(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return '[' + val.map(v => deterministicJson(v)).join(',') + ']';
  }
  const keys = Object.keys(val as Record<string, unknown>).sort();
  const parts = keys.map(k => {
    const v = (val as Record<string, unknown>)[k];
    // Skip undefined values
    if (v === undefined) return null;
    return JSON.stringify(k) + ':' + deterministicJson(v);
  }).filter(Boolean);
  return '{' + parts.join(',') + '}';
}

// ── Migration ─────────────────────────────────────────────────────────────────

/**
 * Validate and migrate a state snapshot to the current version.
 *
 * - If snapshot version matches CURRENT_SNAPSHOT_VERSION: validate shape and return.
 * - If snapshot version is older: apply sequential migrations (currently no-op for v1).
 * - If snapshot version is newer: throw a clear error.
 *
 * @param snap Raw parsed snapshot (may be any shape from JSON.parse)
 * @returns A validated StateSnapshot at the current version
 * @throws If the snapshot is malformed or from a newer version
 */
export function migrateStateSnapshot(snap: unknown): StateSnapshot {
  if (!snap || typeof snap !== 'object') {
    throw new Error('Invalid state snapshot: expected an object');
  }

  const raw = snap as Record<string, unknown>;
  const version = typeof raw.version === 'number' ? raw.version : -1;

  if (version > CURRENT_SNAPSHOT_VERSION) {
    throw new Error(
      `State snapshot version ${version} is newer than supported version ` +
      `${CURRENT_SNAPSHOT_VERSION}. Upgrade the QuantScript runtime to import this snapshot.`,
    );
  }

  if (version < 1) {
    throw new Error(
      `State snapshot version ${version} is not supported. ` +
      `Minimum supported version is 1.`,
    );
  }

  // Version 1 — validate required fields exist
  // (Full shape validation is left to importState() which has context)
  if (!raw.runtime || typeof raw.runtime !== 'object') {
    throw new Error('Invalid state snapshot: missing runtime section');
  }
  if (!raw.interpreter || typeof raw.interpreter !== 'object') {
    throw new Error('Invalid state snapshot: missing interpreter section');
  }
  if (!raw.frameModel || typeof raw.frameModel !== 'object') {
    throw new Error('Invalid state snapshot: missing frameModel section');
  }

  // Normalize: ensure all expected fields exist with defaults
  const runtime = raw.runtime as Record<string, unknown>;
  return {
    version: CURRENT_SNAPSHOT_VERSION,
    runtime: {
      scriptHash: (runtime.scriptHash as string) ?? null,
      configHash: (runtime.configHash as string) ?? null,
      platformVersion: (runtime.platformVersion as string) ?? 'unknown',
      exportedAt: (runtime.exportedAt as number) ?? 0,
      lastFrameIndex: (runtime.lastFrameIndex as number) ?? null,
      lastBarTime: (runtime.lastBarTime as number) ?? null,
      vars: (runtime.vars as Record<string, SerializableQSValue>) ?? {},
      initializedVars: (runtime.initializedVars as string[]) ?? [],
      userState: (runtime.userState as Record<string, SerializableQSValue>) ?? {},
      globals: (runtime.globals as Record<string, SerializableQSValue>) ?? {},
      inputValues: (runtime.inputValues as Record<string, unknown>) ?? {},
    },
    interpreter: raw.interpreter as InterpreterSnapshot,
    trading: (raw.trading as TradingEngineSnapshot) ?? null,
    frameModel: raw.frameModel as FrameModelSnapshot,
    warnings: Array.isArray(raw.warnings) ? raw.warnings as string[] : [],
  };
}
