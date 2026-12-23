import { describe, it, expect } from 'vitest';
import type { JournalOutput } from '@quantscript/lang';
import { ExecutionWorkerClient } from './worker-client';
import type { LabsWorkerEvent } from './execution-protocol';

/** Minimal stand-in for the browser Worker the client binds to. */
class FakeWorker {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((err: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  postMessage(m: unknown): void { this.posted.push(m); }
  terminate(): void { this.terminated = true; }
  deliver(data: unknown): void { this.onmessage?.({ data } as MessageEvent); }
  fail(message: string): void { this.onerror?.({ message } as ErrorEvent); }
}

function setup() {
  const worker = new FakeWorker();
  const events: LabsWorkerEvent[] = [];
  const errors: string[] = [];
  const client = new ExecutionWorkerClient(worker as unknown as Worker, {
    onEvent: (ev) => events.push(ev),
    onError: (msg) => errors.push(msg),
  });
  return { worker, client, events, errors };
}

const JOURNAL: JournalOutput = { runId: 'r1', filePath: null, lines: ['{}'], eventCount: 1 };

describe('ExecutionWorkerClient', () => {
  it('forwards requests to the worker', () => {
    const { worker, client } = setup();
    client.post({ type: 'run', code: 'x' });
    expect(worker.posted).toEqual([{ type: 'run', code: 'x' }]);
  });

  it('dispatches non-journal events to the handler', () => {
    const { worker, events } = setup();
    worker.deliver({ type: 'execution-start', metadata: null });
    expect(events).toEqual([{ type: 'execution-start', metadata: null }]);
  });

  it('drops stale messages after terminate (identity guard)', () => {
    const { worker, client, events } = setup();
    client.terminate();
    worker.deliver({ type: 'execution-start', metadata: null });
    expect(events).toEqual([]);
    expect(worker.terminated).toBe(true);
  });

  it('ignores posts after terminate', () => {
    const { worker, client } = setup();
    client.terminate();
    client.post({ type: 'run', code: 'x' });
    expect(worker.posted).toEqual([]);
  });

  it('resolves a journal RPC and does not forward it as an event', async () => {
    const { worker, client, events } = setup();
    const pending = client.getJournal();
    const req = worker.posted[0] as { type: string; requestId: number };
    expect(req.type).toBe('getJournal');

    worker.deliver({ type: 'journal', requestId: req.requestId, journal: JOURNAL });
    await expect(pending).resolves.toEqual(JOURNAL);
    expect(events).toEqual([]);
  });

  it('resolves pending journal RPCs with null on terminate', async () => {
    const { client } = setup();
    const pending = client.getJournal();
    client.terminate();
    await expect(pending).resolves.toBeNull();
  });

  it('resolves null for getJournal after terminate', async () => {
    const { client } = setup();
    client.terminate();
    await expect(client.getJournal()).resolves.toBeNull();
  });

  it('surfaces worker errors and deserialization errors', () => {
    const { worker, errors } = setup();
    worker.fail('boom');
    worker.onmessageerror?.();
    expect(errors).toEqual(['boom', 'Worker message deserialization error']);
  });

  it('suppresses error callbacks after terminate', () => {
    const { worker, client, errors } = setup();
    client.terminate();
    worker.fail('boom');
    expect(errors).toEqual([]);
  });
});