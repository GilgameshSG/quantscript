/**
 * Main-thread worker lifecycle for labs execution.
 *
 * The inline `new Worker(new URL(...))` literal is the cross-bundler pattern —
 * Turbopack (Next 16) and Vite both statically analyze it and bundle the
 * referenced entry. Do NOT rewrite this as a Vite-only `?worker` import (Next
 * cannot parse that) or hoist the URL into a variable (both bundlers need the
 * literal inline).
 */
import type { JournalOutput } from '@quantscript/lang';
import type { LabsWorkerRequest, LabsWorkerEvent } from './execution-protocol';

export function createExecutionWorker(): Worker {
  return new Worker(new URL('./execution.worker.ts', import.meta.url), { type: 'module' });
}

export interface ExecutionWorkerHandlers {
  onEvent: (ev: LabsWorkerEvent) => void;
  onError: (message: string) => void;
}

/**
 * Owns one worker connection. An `active` flag drops messages/error callbacks
 * after terminate so a torn-down client (StrictMode remount, cancel, error) can
 * never touch the live UI; the hook additionally guards on client identity.
 * Journal RPCs are tracked here and resolve null on terminate.
 */
export class ExecutionWorkerClient {
  private readonly worker: Worker;
  private readonly handlers: ExecutionWorkerHandlers;
  private readonly journalRpc = new Map<number, (journal: JournalOutput | null) => void>();
  private active = true;
  private nextRpcId = 1;

  constructor(worker: Worker, handlers: ExecutionWorkerHandlers) {
    this.worker = worker;
    this.handlers = handlers;

    worker.onmessage = (ev: MessageEvent) => {
      if (!this.active) return;
      const msg = ev.data as LabsWorkerEvent;
      if (msg?.type === 'journal') {
        const resolve = this.journalRpc.get(msg.requestId);
        if (resolve) {
          this.journalRpc.delete(msg.requestId);
          resolve(msg.journal);
        }
        return;
      }
      this.handlers.onEvent(msg);
    };
    worker.onerror = (err: ErrorEvent) => {
      if (!this.active) return;
      this.handlers.onError(err.message || 'Worker error');
    };
    worker.onmessageerror = () => {
      if (!this.active) return;
      this.handlers.onError('Worker message deserialization error');
    };
  }

  post(req: LabsWorkerRequest): void {
    if (!this.active) return;
    this.worker.postMessage(req);
  }

  /** Lazy journal RPC. Resolves null if the client is torn down before reply. */
  getJournal(): Promise<JournalOutput | null> {
    if (!this.active) return Promise.resolve(null);
    const requestId = this.nextRpcId++;
    return new Promise<JournalOutput | null>((resolve) => {
      this.journalRpc.set(requestId, resolve);
      this.worker.postMessage({ type: 'getJournal', requestId });
    });
  }

  terminate(): void {
    this.active = false;
    for (const resolve of this.journalRpc.values()) resolve(null);
    this.journalRpc.clear();
    this.worker.terminate();
  }
}