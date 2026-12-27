import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createIdbRunHistoryStore } from './run-history-idb';
import { buildRunRecord, type RunRecord } from './run-record';

function makeRec(id: string, seq: number, scope: string): RunRecord {
  return buildRunRecord({
    id, scope, seq, reason: 'run1',
    startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z',
    code: 'x', selection: { symbol: 'T', timeframe: '1h', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {}, series: null, report: null, errorCount: 0, executionTimeMs: 1, status: 'ok',
  });
}

describe('createIdbRunHistoryStore', () => {
  it('returns null when IndexedDB is unavailable (SSR / privacy mode)', () => {
    const saved = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    try {
      expect(createIdbRunHistoryStore()).toBeNull();
    } finally {
      if (saved) (globalThis as { indexedDB?: IDBFactory }).indexedDB = saved;
    }
  });

  it('persists and isolates scopes through an injected factory', async () => {
    const store = createIdbRunHistoryStore({ factory: new IDBFactory() })!;
    await store.put('a', makeRec('r1', 1, 'a'));
    await store.put('b', makeRec('r2', 1, 'b'));
    expect((await store.list('a')).map(r => r.id)).toEqual(['r1']);
    expect((await store.list('b')).map(r => r.id)).toEqual(['r2']);
    await store.clear('a');
    expect(await store.list('a')).toEqual([]);
    expect((await store.list('b')).map(r => r.id)).toEqual(['r2']);
    store.close?.();
  });

  it('allocates increasing seq within a scope when seq is zero', async () => {
    const store = createIdbRunHistoryStore({ factory: new IDBFactory() })!;
    await store.put('s', makeRec('r1', 0, 's'));
    await store.put('s', makeRec('r2', 0, 's'));
    const list = await store.list('s');
    expect(list.find(r => r.id === 'r2')!.seq).toBe(2);
    store.close?.();
  });

  it('migrates an existing v1 database without losing records', async () => {
    const factory = new IDBFactory();
    // Build a v1 database by hand: runs store + indexes, seeded with one record.
    await new Promise<void>((resolve, reject) => {
      const req = factory.open('qs-labs-history', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        const store = db.createObjectStore('runs', { keyPath: 'id' });
        store.createIndex('scope', 'scope', { unique: false });
        store.createIndex('scope_finished', ['scope', 'finishedAt'], { unique: false });
        store.createIndex('scope_seq', ['scope', 'seq'], { unique: true });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('runs', 'readwrite');
        tx.objectStore('runs').put(makeRec('r1', 1, 's'));
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const store = createIdbRunHistoryStore({ factory })!;
    expect((await store.list('s')).map(r => r.id)).toEqual(['r1']);
    await store.putArtifacts!('s', 'r1', {
      schemaVersion: 1, runId: 'r1', consoleTail: [{ line: 'x', level: 'error' }],
    });
    const a = await store.getArtifacts!('s', 'r1');
    expect(a!.consoleTail).toEqual([{ line: 'x', level: 'error' }]);
    store.close?.();
  });
});