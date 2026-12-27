import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { buildRunRecord, type RunRecord } from './run-record';
import {
  createMemoryRunHistoryStore,
  selectEvictions,
  type RunHistoryStore,
} from './run-history-store';
import { createIdbRunHistoryStore } from './run-history-idb';

function makeRec(id: string, seq: number, finishedAt: string, bytes = 100, scope = 's'): RunRecord {
  const rec = buildRunRecord({
    id, scope, seq, reason: 'run1',
    startedAt: finishedAt, finishedAt,
    code: 'x', selection: { symbol: 'T', timeframe: '1h', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {}, series: null, report: null, errorCount: 0, executionTimeMs: 1, status: 'ok',
  });
  rec.bytes = bytes;
  return rec;
}

function contract(name: string, makeStore: (limits?: { maxRecords: number; maxBytes: number }) => RunHistoryStore) {
  describe(`${name} store contract`, () => {
    it('puts, gets and lists newest-first', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      await store.put('s', makeRec('b', 2, '2026-01-02T00:00:00.000Z'));
      const list = await store.list('s');
      expect(list.map(r => r.id)).toEqual(['b', 'a']);
      expect((await store.get('s', 'a'))!.id).toBe('a');
      expect(await store.get('s', 'missing')).toBeNull();
    });

    it('isolates scopes', async () => {
      const store = makeStore();
      await store.put('s1', makeRec('a', 1, '2026-01-01T00:00:00.000Z', 100, 's1'));
      await store.put('s2', makeRec('b', 1, '2026-01-01T00:00:00.000Z', 100, 's2'));
      expect((await store.list('s1')).map(r => r.id)).toEqual(['a']);
      expect((await store.list('s2')).map(r => r.id)).toEqual(['b']);
      expect(await store.get('s1', 'b')).toBeNull();
    });

    it('updates in place keeping id and seq', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      await store.put('s', makeRec('a', 1, '2026-01-03T00:00:00.000Z'));
      const list = await store.list('s');
      expect(list).toHaveLength(1);
      expect(list[0].finishedAt).toBe('2026-01-03T00:00:00.000Z');
    });

    it('allocates seq when zero', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 0, '2026-01-01T00:00:00.000Z'));
      await store.put('s', makeRec('b', 0, '2026-01-02T00:00:00.000Z'));
      const list = await store.list('s');
      expect(list.find(r => r.id === 'b')!.seq).toBe(2);
    });

    it('deletes and clears', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      await store.put('s', makeRec('b', 2, '2026-01-02T00:00:00.000Z'));
      await store.delete('s', 'a');
      expect((await store.list('s')).map(r => r.id)).toEqual(['b']);
      await store.clear('s');
      expect(await store.list('s')).toEqual([]);
    });

    it('evicts oldest beyond the record cap', async () => {
      const store = makeStore({ maxRecords: 3, maxBytes: 1_000_000 });
      for (let i = 1; i <= 5; i++) {
        await store.put('s', makeRec(`r${i}`, i, `2026-01-0${i}T00:00:00.000Z`));
      }
      const list = await store.list('s');
      expect(list.map(r => r.id)).toEqual(['r5', 'r4', 'r3']);
    });

    it('evicts oldest beyond the byte cap', async () => {
      const store = makeStore({ maxRecords: 100, maxBytes: 250 });
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z', 100));
      await store.put('s', makeRec('b', 2, '2026-01-02T00:00:00.000Z', 100));
      const res = await store.put('s', makeRec('c', 3, '2026-01-03T00:00:00.000Z', 100));
      expect(res.evicted).toContain('a');
      expect((await store.list('s')).map(r => r.id)).toEqual(['c', 'b']);
    });

    it('drops corrupt records from list', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      await store.put('s', { id: 'bad', scope: 's', seq: 99, finishedAt: '2026-01-02T00:00:00.000Z', bytes: 10 } as unknown as RunRecord);
      expect((await store.list('s')).map(r => r.id)).toEqual(['a']);
    });

    it('stores and reads artifacts per run and per scope', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      await store.putArtifacts!('s', 'a', {
        schemaVersion: 1, runId: 'a',
        equityCurve: [{ time: 1, equity: 2, netProfit: 0 }],
      });
      const a = await store.getArtifacts!('s', 'a');
      expect(a!.equityCurve).toEqual([{ time: 1, equity: 2, netProfit: 0 }]);
      expect(await store.getArtifacts!('s', 'missing')).toBeNull();
      expect(await store.getArtifacts!('other', 'a')).toBeNull();
    });

    it('clones artifacts on write and read', async () => {
      const store = makeStore();
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      const artifacts = { schemaVersion: 1 as const, runId: 'a', consoleTail: [{ line: 'x', level: 'error' }] };
      await store.putArtifacts!('s', 'a', artifacts);
      artifacts.consoleTail.push({ line: 'mutated', level: 'info' });
      const a = await store.getArtifacts!('s', 'a');
      expect(a!.consoleTail).toEqual([{ line: 'x', level: 'error' }]);
    });

    it('skips putArtifacts when the record does not exist', async () => {
      const store = makeStore();
      await store.putArtifacts!('s', 'ghost', {
        schemaVersion: 1, runId: 'ghost', consoleTail: [{ line: 'x', level: 'error' }],
      });
      expect(await store.getArtifacts!('s', 'ghost')).toBeNull();
    });

    it('cascades delete, clear and retention eviction to artifacts', async () => {
      const store = makeStore({ maxRecords: 2, maxBytes: 1_000_000 });
      const art = (id: string) => ({
        schemaVersion: 1 as const, runId: id, consoleTail: [{ line: id, level: 'error' }],
      });
      await store.put('s', makeRec('a', 1, '2026-01-01T00:00:00.000Z'));
      await store.putArtifacts!('s', 'a', art('a'));
      await store.delete('s', 'a');
      expect(await store.getArtifacts!('s', 'a')).toBeNull();

      await store.put('s', makeRec('b', 2, '2026-01-02T00:00:00.000Z'));
      await store.putArtifacts!('s', 'b', art('b'));
      await store.put('s', makeRec('c', 3, '2026-01-03T00:00:00.000Z'));
      await store.putArtifacts!('s', 'c', art('c'));
      // Adding d evicts b (oldest) — its artifacts must go too.
      await store.put('s', makeRec('d', 4, '2026-01-04T00:00:00.000Z'));
      await store.putArtifacts!('s', 'd', art('d'));
      expect(await store.getArtifacts!('s', 'b')).toBeNull();
      expect(await store.getArtifacts!('s', 'c')).not.toBeNull();
      expect(await store.getArtifacts!('s', 'd')).not.toBeNull();

      await store.clear('s');
      expect(await store.getArtifacts!('s', 'c')).toBeNull();
      expect(await store.getArtifacts!('s', 'd')).toBeNull();
    });
  });
}

contract('memory', (limits) => createMemoryRunHistoryStore(limits));
contract('idb', (limits) => createIdbRunHistoryStore({ factory: new IDBFactory(), limits })!);

describe('selectEvictions', () => {
  const existing = [
    { id: 'a', finishedAt: '2026-01-01T00:00:00.000Z', bytes: 100 },
    { id: 'b', finishedAt: '2026-01-02T00:00:00.000Z', bytes: 100 },
    { id: 'c', finishedAt: '2026-01-03T00:00:00.000Z', bytes: 100 },
  ];

  it('never evicts the incoming id', () => {
    const evicted = selectEvictions(existing, { id: 'a', bytes: 100 }, { maxRecords: 1, maxBytes: 100 });
    expect(evicted).not.toContain('a');
  });

  it('evicts oldest first until under the record cap', () => {
    const evicted = selectEvictions(existing, { id: 'd', bytes: 100 }, { maxRecords: 3, maxBytes: 10000 });
    expect(evicted).toEqual(['a']);
  });

  it('an update replaces its own bytes rather than adding them', () => {
    const evicted = selectEvictions(existing, { id: 'c', bytes: 100 }, { maxRecords: 3, maxBytes: 300 });
    expect(evicted).toEqual([]);
  });

  it('evicts by bytes when over the byte cap', () => {
    const evicted = selectEvictions(existing, { id: 'd', bytes: 100 }, { maxRecords: 100, maxBytes: 300 });
    expect(evicted).toEqual(['a']);
  });
});