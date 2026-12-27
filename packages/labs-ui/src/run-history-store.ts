// ── Run history storage seam ───────────────────────────────────────────────────
// Async store interface so a future remote/server store can swap in without UI
// changes. Memory adapter (SSR/tests/no-persistKey/degradation) lives here; the
// IndexedDB adapter lives in run-history-idb.ts. Retention planning is a pure
// function shared by both adapters.

import { parseRunRecord, type RunRecord, type RunArtifacts } from './run-record';

export interface PutResult {
  /** Ids removed by retention during this put. */
  evicted: string[];
}

export interface RunHistoryStore {
  /** Newest-first by finishedAt; corrupt records silently dropped. */
  list(scope: string): Promise<RunRecord[]>;
  get(scope: string, id: string): Promise<RunRecord | null>;
  /** Insert or update-in-place (same id = same logical run). Applies retention. */
  put(scope: string, record: RunRecord): Promise<PutResult>;
  delete(scope: string, id: string): Promise<void>;
  clear(scope: string): Promise<void>;
  /** Phase 2 — optional so Phase 1 adapters and future remote stores can omit. */
  getArtifacts?(scope: string, runId: string): Promise<RunArtifacts | null>;
  putArtifacts?(scope: string, runId: string, artifacts: RunArtifacts): Promise<void>;
  close?(): void;
}

export interface RetentionLimits {
  maxRecords: number;
  maxBytes: number;
}

export const DEFAULT_RETENTION: RetentionLimits = { maxRecords: 50, maxBytes: 5_000_000 };

export class RunHistoryQuotaError extends Error {
  constructor(message = 'Run history storage quota exceeded') {
    super(message);
    this.name = 'RunHistoryQuotaError';
  }
}

interface EvictionCandidate {
  id: string;
  finishedAt: string;
  bytes: number;
}

/** Pure LRU-by-finishedAt eviction planner. Never evicts the incoming id; an
 *  update-in-place replaces its own bytes rather than adding them. */
export function selectEvictions(
  existing: EvictionCandidate[],
  incoming: { id: string; bytes: number },
  limits: RetentionLimits,
): string[] {
  const byId = new Map(existing.map(e => [e.id, e]));
  const prior = byId.get(incoming.id);
  const isUpdate = prior !== undefined;

  let count = existing.length + (isUpdate ? 0 : 1);
  let bytes = existing.reduce((sum, e) => sum + e.bytes, 0) - (prior?.bytes ?? 0) + incoming.bytes;

  const candidates = existing
    .filter(e => e.id !== incoming.id)
    .sort((a, b) => (a.finishedAt < b.finishedAt ? -1 : a.finishedAt > b.finishedAt ? 1 : 0));

  const evicted: string[] = [];
  for (const c of candidates) {
    if (count <= limits.maxRecords && bytes <= limits.maxBytes) break;
    evicted.push(c.id);
    count -= 1;
    bytes -= c.bytes;
  }
  return evicted;
}

function sortNewestFirst(records: RunRecord[]): RunRecord[] {
  return records.sort((a, b) =>
    a.finishedAt < b.finishedAt ? 1 : a.finishedAt > b.finishedAt ? -1 : b.seq - a.seq,
  );
}

/** In-memory adapter. structuredClone mirrors IndexedDB value semantics
 *  (preserves Infinity/undefined). SSR-safe — touches no globals. */
export function createMemoryRunHistoryStore(limits: RetentionLimits = DEFAULT_RETENTION): RunHistoryStore {
  const scopes = new Map<string, Map<string, RunRecord>>();
  const artifactsByScope = new Map<string, Map<string, RunArtifacts>>();

  const scopeMap = (scope: string): Map<string, RunRecord> => {
    let m = scopes.get(scope);
    if (!m) {
      m = new Map();
      scopes.set(scope, m);
    }
    return m;
  };

  const artifactMap = (scope: string): Map<string, RunArtifacts> => {
    let m = artifactsByScope.get(scope);
    if (!m) {
      m = new Map();
      artifactsByScope.set(scope, m);
    }
    return m;
  };

  return {
    async list(scope) {
      const out: RunRecord[] = [];
      for (const rec of scopeMap(scope).values()) {
        const parsed = parseRunRecord(rec);
        if (parsed) out.push(structuredClone(parsed));
      }
      return sortNewestFirst(out);
    },
    async get(scope, id) {
      const rec = scopeMap(scope).get(id);
      if (!rec) return null;
      const parsed = parseRunRecord(rec);
      return parsed ? structuredClone(parsed) : null;
    },
    async put(scope, record) {
      const m = scopeMap(scope);
      const stored = structuredClone(record);
      if (stored.seq === 0) {
        let max = 0;
        for (const r of m.values()) max = Math.max(max, r.seq);
        stored.seq = max + 1;
      }
      const existing: EvictionCandidate[] = [...m.values()].map(r => ({
        id: r.id, finishedAt: r.finishedAt, bytes: r.bytes,
      }));
      const evicted = selectEvictions(existing, { id: stored.id, bytes: stored.bytes }, limits);
      for (const id of evicted) {
        m.delete(id);
        artifactsByScope.get(scope)?.delete(id);
      }
      m.set(stored.id, stored);
      return { evicted };
    },
    async delete(scope, id) {
      scopeMap(scope).delete(id);
      artifactsByScope.get(scope)?.delete(id);
    },
    async clear(scope) {
      scopeMap(scope).clear();
      artifactsByScope.get(scope)?.clear();
    },
    async getArtifacts(scope, runId) {
      const a = artifactsByScope.get(scope)?.get(runId);
      return a ? structuredClone(a) : null;
    },
    async putArtifacts(scope, runId, artifacts) {
      if (!scopes.get(scope)?.has(runId)) return;
      artifactMap(scope).set(runId, structuredClone(artifacts));
    },
  };
}