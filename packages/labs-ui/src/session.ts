// ── Labs session persistence ────────────────────────────────────────────────────
// Opt-in localStorage persistence for the workbench. Hosts pass a persistKey
// (e.g. "platform-labs", "oss-labs") so the two surfaces never share a session.
// All access is guarded: no localStorage (SSR, privacy mode, quota) silently
// disables persistence — the workbench itself keeps working.

import type { ChartSelection, InputOverrides } from './use-playground';
import type { BrokerConfigFormState } from './broker-config';
import type { SessionWindow } from './chart-window';

export interface LabsSession {
  version: 1;
  code?: string;
  title?: string;
  selection?: Partial<ChartSelection>;
  /** Window selection — preset id plus its bounds. `from/to` are authoritative
   *  only for 'custom'; time presets recompute from today on restore. */
  window?: SessionWindow;
  /** Legacy (pre-window-control) bar count. Still written for old readers. */
  bars?: number;
  inputs?: InputOverrides;
  /** Sim Broker form values — saved only once user-owned, so a pristine form
   *  never blocks broker() seeding on the next load. */
  brokerConfig?: BrokerConfigFormState;
  /** Open/closed state of the right-pane accordion sections. */
  accordion?: { parameters?: boolean; simBroker?: boolean; runHistory?: boolean };
}

function sessionKey(persistKey: string): string {
  return `qs-labs-session:${persistKey}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function loadLabsSession(persistKey: string): LabsSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(sessionKey(persistKey));
    if (!saved) return null;
    const parsed: unknown = JSON.parse(saved);
    if (!isPlainObject(parsed) || parsed.version !== 1) return null;
    return parsed as unknown as LabsSession;
  } catch {
    return null;
  }
}

export function saveLabsSession(persistKey: string, session: LabsSession): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(sessionKey(persistKey), JSON.stringify(session));
  } catch { /* quota or unavailable storage — persistence silently off */ }
}

export function clearLabsSession(persistKey: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(sessionKey(persistKey));
  } catch { /* ignore */ }
}