// ── IndexedDB run history adapter ──────────────────────────────────────────────
// Single database with a scope index (scope = persistKey). One open/migration
// path, trivial cross-scope quota accounting. Value semantics are structuredClone,
// so Infinity/undefined survive; only JSON export normalizes them.

import { parseRunRecord, type RunArtifacts, type RunRecord } from './run-record';
import {
  DEFAULT_RETENTION,
  RunHistoryQuotaError,
  selectEvictions,
  type PutResult,
  type RetentionLimits,
  type RunHistoryStore,
} from './run-history-store';

const DB_NAME = 'qs-labs-history';
const DB_VERSION = 2;
const STORE = 'runs';
const ARTIFACTS = 'artifacts';

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('transaction error'));
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

function sortNewestFirst(records: RunRecord[]): RunRecord[] {
  return records.sort((a, b) =>
    a.finishedAt < b.finishedAt ? 1 : a.finishedAt > b.finishedAt ? -1 : b.seq - a.seq,
  );
}

export interface IdbStoreOptions {
  factory?: IDBFactory;
  limits?: RetentionLimits;
}

/** Returns null when IndexedDB is unavailable (SSR, privacy mode) so the hook
 *  falls back to the memory adapter. */
export function createIdbRunHistoryStore(opts: IdbStoreOptions = {}): RunHistoryStore | null {
  const factory = opts.factory ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!factory) return null;
  const idbFactory: IDBFactory = factory;
  const limits = opts.limits ?? DEFAULT_RETENTION;

  let dbPromise: Promise<IDBDatabase> | null = null;
  let dead = false;

  function open(): Promise<IDBDatabase> {
    if (dead) return Promise.reject(new Error('run history store closed'));
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = idbFactory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const store = db.createObjectStore(STORE, { keyPath: 'id' });
            store.createIndex('scope', 'scope', { unique: false });
            store.createIndex('scope_finished', ['scope', 'finishedAt'], { unique: false });
            store.createIndex('scope_seq', ['scope', 'seq'], { unique: true });
          }
          if (!db.objectStoreNames.contains(ARTIFACTS)) {
            // Compound key keeps artifacts scoped without a KeyRange/cursor API.
            const artifacts = db.createObjectStore(ARTIFACTS, { keyPath: ['scope', 'runId'] });
            artifacts.createIndex('scope', 'scope', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { db.close(); dead = true; };
          resolve(db);
        };
        req.onerror = () => reject(req.error ?? new Error('failed to open run history database'));
        req.onblocked = () => { dead = true; reject(new Error('run history database blocked')); };
      });
    }
    return dbPromise;
  }

  async function putAttempt(scope: string, record: RunRecord, lim: RetentionLimits): Promise<PutResult> {
    const db = await open();
    const tx = db.transaction([STORE, ARTIFACTS], 'readwrite');
    const store = tx.objectStore(STORE);
    const artifactStore = tx.objectStore(ARTIFACTS);
    let evicted: string[] = [];
    const getAll = store.index('scope').getAll(scope);
    getAll.onsuccess = () => {
      const existingRaw = getAll.result as RunRecord[];
      const stored: RunRecord = { ...record };
      if (stored.seq === 0) {
        let max = 0;
        for (const r of existingRaw) max = Math.max(max, r.seq ?? 0);
        stored.seq = max + 1;
      }
      const existing = existingRaw.map(r => ({ id: r.id, finishedAt: r.finishedAt, bytes: r.bytes ?? 0 }));
      evicted = selectEvictions(existing, { id: stored.id, bytes: stored.bytes }, lim);
      for (const id of evicted) {
        store.delete(id);
        artifactStore.delete([scope, id]);
      }
      store.put(stored);
    };
    await txDone(tx);
    return { evicted };
  }

  async function maxSeq(scope: string): Promise<number> {
    const db = await open();
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).index('scope').getAll(scope);
    const rows = await new Promise<RunRecord[]>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result as RunRecord[]);
      req.onerror = () => reject(req.error);
    });
    await txDone(tx);
    let max = 0;
    for (const r of rows) max = Math.max(max, r.seq ?? 0);
    return max;
  }

  return {
    async list(scope) {
      const db = await open();
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).index('scope').getAll(scope);
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result as unknown[]);
        req.onerror = () => reject(req.error);
      });
      await txDone(tx);
      const out: RunRecord[] = [];
      for (const raw of rows) {
        const parsed = parseRunRecord(raw);
        if (parsed) out.push(parsed);
      }
      return sortNewestFirst(out);
    },

    async get(scope, id) {
      const db = await open();
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(id);
      const raw = await new Promise<unknown>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await txDone(tx);
      if (!raw || (raw as RunRecord).scope !== scope) return null;
      return parseRunRecord(raw);
    },

    async put(scope, record) {
      try {
        return await putAttempt(scope, record, limits);
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === 'QuotaExceededError') {
          try {
            return await putAttempt(scope, record, { ...limits, maxBytes: Math.floor(limits.maxBytes / 2) });
          } catch {
            throw new RunHistoryQuotaError();
          }
        }
        if (name === 'ConstraintError' && record.seq !== 0) {
          // Cross-tab seq collision: re-allocate and retry once.
          const seq = (await maxSeq(scope)) + 1;
          return await putAttempt(scope, { ...record, seq }, limits);
        }
        throw err;
      }
    },

    async delete(scope, id) {
      const db = await open();
      const tx = db.transaction([STORE, ARTIFACTS], 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.objectStore(ARTIFACTS).delete([scope, id]);
      await txDone(tx);
    },

    async clear(scope) {
      const db = await open();
      const tx = db.transaction([STORE, ARTIFACTS], 'readwrite');
      const store = tx.objectStore(STORE);
      const artifactStore = tx.objectStore(ARTIFACTS);
      const getAll = store.index('scope').getAll(scope);
      getAll.onsuccess = () => {
        for (const r of getAll.result as RunRecord[]) store.delete(r.id);
      };
      const getKeys = artifactStore.index('scope').getAllKeys(scope);
      getKeys.onsuccess = () => {
        for (const key of getKeys.result as IDBValidKey[]) artifactStore.delete(key);
      };
      await txDone(tx);
    },

    async getArtifacts(scope, runId) {
      const db = await open();
      const tx = db.transaction(ARTIFACTS, 'readonly');
      const req = tx.objectStore(ARTIFACTS).get([scope, runId]);
      const raw = await new Promise<unknown>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await txDone(tx);
      if (!raw) return null;
      const { scope: _scope, ...rest } = raw as RunArtifacts & { scope: string };
      return rest as RunArtifacts;
    },

    async putArtifacts(scope, runId, artifacts) {
      const db = await open();
      const tx = db.transaction([STORE, ARTIFACTS], 'readwrite');
      const runs = tx.objectStore(STORE);
      const artifactStore = tx.objectStore(ARTIFACTS);
      const req = runs.get(runId);
      req.onsuccess = () => {
        const raw = req.result as RunRecord | undefined;
        if (!raw || raw.scope !== scope) return;
        artifactStore.put({ ...artifacts, scope });
      };
      await txDone(tx);
    },

    close() {
      dead = true;
      void dbPromise?.then(db => db.close()).catch(() => {});
      dbPromise = null;
    },
  };
}