"use client";

// ── Run history hook ───────────────────────────────────────────────────────────
// Thin React shell over the storage seam + pure write policy. Owns hydration,
// the serialized mutation queue, optimistic UI, and graceful degradation to a
// session-only memory store when IndexedDB is unavailable or full.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExecutionEndPayload, RunReason } from './execution-protocol';
import {
  applyWrite,
  attachArtifacts,
  decideExecutionWrite,
  decideFailureWrite,
  type HistoryWrite,
  type RunWriteContext,
} from './run-history-policy';
import type { RunArtifacts, RunRecord, RunRecordStatus } from './run-record';
import { createMemoryRunHistoryStore, RunHistoryQuotaError, type RunHistoryStore } from './run-history-store';
import { createIdbRunHistoryStore } from './run-history-idb';

export type RecordContext = Omit<RunWriteContext, 'scope' | 'nextSeq' | 'finishedAt' | 'activeRecord'>;

export interface UseRunHistoryReturn {
  runs: RunRecord[];
  hydrated: boolean;
  degraded: boolean;
  recordExecution: (ev: ExecutionEndPayload, ctx: RecordContext) => void;
  recordFailure: (ev: { reason: RunReason; status: string }, ctx: RecordContext) => void;
  deleteRun: (id: string) => Promise<void>;
  clearAll: () => Promise<void>;
  /** Lazily read a run's heavy artifacts from the separate artifacts store. */
  loadArtifacts: (runId: string) => Promise<RunArtifacts | null>;
  renameRun: (id: string, name?: string) => void;
  setRunNote: (id: string, note?: string) => void;
}

function sortNewestFirst(records: RunRecord[]): RunRecord[] {
  return records.sort((a, b) =>
    a.finishedAt < b.finishedAt ? 1 : a.finishedAt > b.finishedAt ? -1 : b.seq - a.seq,
  );
}

function withBytes(record: RunRecord): RunRecord {
  const out = { ...record };
  out.bytes = JSON.stringify(out).length;
  return out;
}

export function useRunHistory(opts: { persistKey?: string }): UseRunHistoryReturn {
  const persistKey = opts.persistKey;
  const [runs, setRuns] = useState<RunRecord[]>([]);
  // No persistKey ⇒ session-only memory history is ready immediately (also keeps
  // SSR markup truthful instead of flashing a loading hint).
  const [hydrated, setHydrated] = useState(!persistKey);
  const [degraded, setDegraded] = useState(false);

  const runsRef = useRef<RunRecord[]>([]);
  const storeRef = useRef<RunHistoryStore>(createMemoryRunHistoryStore());
  const scopeRef = useRef<string>(persistKey ?? 'volatile');
  const mountTokenRef = useRef(0);
  const hydratedRef = useRef(!persistKey);
  const degradedRef = useRef(false);
  const pendingRef = useRef<RunRecord[]>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const commit = useCallback((next: RunRecord[]) => {
    runsRef.current = next;
    setRuns(next);
  }, []);

  const degrade = useCallback(() => {
    if (degradedRef.current) return;
    degradedRef.current = true;
    setDegraded(true);
    const mem = createMemoryRunHistoryStore();
    storeRef.current = mem;
    // Artifacts do not survive the swap — keep hasArtifacts truthful.
    const seeded = runsRef.current.map(r => (r.hasArtifacts ? withBytes({ ...r, hasArtifacts: false }) : r));
    commit(seeded);
    for (const r of seeded) void mem.put(scopeRef.current, r).catch(() => {});
  }, [commit]);

  const enqueuePut = useCallback((record: RunRecord) => {
    if (!hydratedRef.current) pendingRef.current.push(record);
    queueRef.current = queueRef.current.then(async () => {
      try {
        const res = await storeRef.current.put(scopeRef.current, record);
        if (res.evicted.length > 0) {
          const evicted = new Set(res.evicted);
          commit(runsRef.current.filter(r => !evicted.has(r.id)));
        }
      } catch {
        degrade();
      }
    });
  }, [commit, degrade]);

  const enqueueArtifacts = useCallback((runId: string, artifacts: RunArtifacts | null) => {
    if (!artifacts) return;
    queueRef.current = queueRef.current.then(async () => {
      try {
        const store = storeRef.current;
        if (!store.putArtifacts) return;
        await store.putArtifacts(scopeRef.current, runId, artifacts);
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === 'QuotaExceededError' || err instanceof RunHistoryQuotaError) {
          // Fail soft: drop the artifacts, keep the manifest record truthful.
          const base = runsRef.current.find(r => r.id === runId);
          if (base && base.hasArtifacts) {
            const patched = withBytes({ ...base, hasArtifacts: false });
            commit(applyWrite(runsRef.current, {
              mode: 'update', id: runId, patch: { hasArtifacts: false, bytes: patched.bytes },
            }, []));
            enqueuePut(patched);
          }
        }
        // Non-quota errors: ignore the artifacts, never degrade the manifest store.
      }
    });
  }, [commit, enqueuePut]);

  const nextSeq = useCallback((): number => {
    let max = 0;
    for (const r of runsRef.current) max = Math.max(max, r.seq);
    return max + 1;
  }, []);

  const buildContext = useCallback((ctx: RecordContext): RunWriteContext => ({
    ...ctx,
    scope: scopeRef.current,
    nextSeq: nextSeq(),
    finishedAt: new Date().toISOString(),
    activeRecord: runsRef.current[0] ?? null,
  }), [nextSeq]);

  const finalizeWrite = useCallback((write: HistoryWrite, artifacts: RunArtifacts | null) => {
    if (write.mode === 'skip') return;
    if (write.mode === 'append') {
      commit(applyWrite(runsRef.current, write, []));
      enqueuePut(write.record);
      enqueueArtifacts(write.record.id, artifacts);
      return;
    }
    const base = runsRef.current.find(r => r.id === write.id);
    if (!base) return;
    const merged = withBytes({ ...base, ...write.patch });
    const finalWrite: HistoryWrite = { mode: 'update', id: write.id, patch: { ...write.patch, bytes: merged.bytes } };
    commit(applyWrite(runsRef.current, finalWrite, []));
    enqueuePut(merged);
    enqueueArtifacts(write.id, artifacts);
  }, [commit, enqueuePut, enqueueArtifacts]);

  const recordExecution = useCallback((ev: ExecutionEndPayload, ctx: RecordContext) => {
    const decided = decideExecutionWrite(ev, buildContext(ctx));
    const status: RunRecordStatus = ev.errorCount > 0 ? 'error' : 'ok';
    const { write, artifacts } = attachArtifacts(decided, ev.report, ctx.consoleLines ?? [], status);
    finalizeWrite(write, artifacts);
  }, [buildContext, finalizeWrite]);

  const recordFailure = useCallback((ev: { reason: RunReason; status: string }, ctx: RecordContext) => {
    const decided = decideFailureWrite(ev, buildContext(ctx));
    const { write, artifacts } = attachArtifacts(decided, null, ctx.consoleLines ?? [], 'failed');
    finalizeWrite(write, artifacts);
  }, [buildContext, finalizeWrite]);

  const deleteRun = useCallback(async (id: string) => {
    commit(runsRef.current.filter(r => r.id !== id));
    queueRef.current = queueRef.current.then(async () => {
      try {
        await storeRef.current.delete(scopeRef.current, id);
      } catch {
        degrade();
      }
    });
  }, [commit, degrade]);

  const clearAll = useCallback(async () => {
    commit([]);
    queueRef.current = queueRef.current.then(async () => {
      try {
        await storeRef.current.clear(scopeRef.current);
      } catch {
        degrade();
      }
    });
  }, [commit, degrade]);

  const loadArtifacts = useCallback(async (runId: string): Promise<RunArtifacts | null> => {
    try {
      const store = storeRef.current;
      if (!store.getArtifacts) return null;
      return await store.getArtifacts(scopeRef.current, runId);
    } catch {
      return null;
    }
  }, []);

  const patchRecord = useCallback((id: string, patch: Pick<Partial<RunRecord>, 'name' | 'note'>) => {
    const base = runsRef.current.find(r => r.id === id);
    if (!base) return;
    const patched = withBytes({ ...base, ...patch });
    commit(applyWrite(runsRef.current, { mode: 'update', id, patch: { ...patch, bytes: patched.bytes } }, []));
    enqueuePut(patched);
  }, [commit, enqueuePut]);

  const renameRun = useCallback((id: string, name?: string) => {
    const trimmed = name?.trim();
    patchRecord(id, { name: trimmed ? trimmed : undefined });
  }, [patchRecord]);

  const setRunNote = useCallback((id: string, note?: string) => {
    const trimmed = note?.trim();
    patchRecord(id, { note: trimmed ? trimmed : undefined });
  }, [patchRecord]);

  useEffect(() => {
    const token = ++mountTokenRef.current;
    const scope = persistKey ?? 'volatile';
    scopeRef.current = scope;
    pendingRef.current = [];
    hydratedRef.current = false;

    const useMemory = () => {
      storeRef.current = createMemoryRunHistoryStore();
      hydratedRef.current = true;
      setHydrated(true);
    };

    if (!persistKey || typeof window === 'undefined') {
      useMemory();
      return;
    }
    const idb = createIdbRunHistoryStore();
    if (!idb) {
      useMemory();
      degradedRef.current = true;
      setDegraded(true);
      return;
    }
    storeRef.current = idb;
    idb.list(scope).then(base => {
      if (mountTokenRef.current !== token) return;
      const byId = new Map(base.map(r => [r.id, r]));
      for (const r of pendingRef.current) byId.set(r.id, r);
      pendingRef.current = [];
      commit(sortNewestFirst([...byId.values()]));
      hydratedRef.current = true;
      setHydrated(true);
    }).catch(() => {
      if (mountTokenRef.current !== token) return;
      degrade();
      hydratedRef.current = true;
      setHydrated(true);
    });

    return () => { mountTokenRef.current++; };
  }, [persistKey, commit, degrade]);

  return {
    runs, hydrated, degraded, recordExecution, recordFailure, deleteRun, clearAll,
    loadArtifacts, renameRun, setRunNote,
  };
}
