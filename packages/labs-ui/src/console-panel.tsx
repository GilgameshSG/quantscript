"use client";

import { useRef, useEffect, useCallback, useState } from 'react';
import type { ConsoleEntry } from './use-playground';
import { LEVEL_RANK } from './use-playground';
import type { JournalOutput } from '@quantscript/lang';

interface ConsolePanelProps {
  linesRef: React.MutableRefObject<ConsoleEntry[]>;
  /** The output element the controls also write to (inline notices, clear). */
  outputRef: React.RefObject<HTMLDivElement | null>;
  /** Minimum level currently selected; newly appended lines honour it. */
  level?: string;
  /** Warn/error tallies updated by the existing polling loop (no extra timers). */
  onCountsChange?: (counts: { warn: number; error: number }) => void;
}

/** What the imperative renderer must do for the current lines array.
 *  A new array identity means the host cleared the console (run start, Clear
 *  button) — comparing lengths misses that whenever the next run refills the
 *  array past the old count before the poll fires. */
export function consoleRenderPlan(
  prev: { lines: ConsoleEntry[] | null; rendered: number },
  next: ConsoleEntry[],
): { reset: boolean; start: number } {
  if (prev.lines !== next || next.length < prev.rendered) return { reset: true, start: 0 };
  return { reset: false, start: prev.rendered };
}

/** True when a line of this rank passes the selected minimum level. */
export function consoleLineVisible(rank: number, level: string): boolean {
  return rank >= (LEVEL_RANK[level] ?? 1);
}

export function ConsolePanel({ linesRef, outputRef, level = 'debug', onCountsChange }: ConsolePanelProps) {
  const lastLinesRef = useRef<ConsoleEntry[] | null>(null);
  const lastRenderedRef = useRef(0);
  const countsRef = useRef({ warn: 0, error: 0 });

  // Imperatively append new lines as they arrive
  const renderNewLines = useCallback(() => {
    const output = outputRef.current;
    if (!output) return;

    const lines = linesRef.current;
    const plan = consoleRenderPlan({ lines: lastLinesRef.current, rendered: lastRenderedRef.current }, lines);
    if (plan.reset) {
      output.innerHTML = '';
      lastRenderedRef.current = 0;
      countsRef.current = { warn: 0, error: 0 };
      onCountsChange?.({ ...countsRef.current });
    }
    lastLinesRef.current = lines;

    let countsChanged = false;

    for (let i = plan.start; i < lines.length; i++) {
      const entry = lines[i];
      const div = document.createElement('div');
      div.className = `qs-log-line qs-log-${entry.level}`;
      div.dataset.rank = String(entry.rank);
      div.dataset.level = entry.level;
      div.textContent = entry.line;
      if (!consoleLineVisible(entry.rank, level)) div.style.display = 'none';
      output.appendChild(div);
      if (entry.level === 'warn') { countsRef.current.warn++; countsChanged = true; }
      if (entry.level === 'error') { countsRef.current.error++; countsChanged = true; }
    }

    lastRenderedRef.current = lines.length;
    if (countsChanged) onCountsChange?.({ ...countsRef.current });

    // Only auto-scroll if user is already near the bottom (within 40px)
    const isNearBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
    if (isNearBottom) {
      output.scrollTop = output.scrollHeight;
    }
  }, [linesRef, outputRef, level, onCountsChange]);

  // Poll for new lines (avoids re-renders per log line)
  useEffect(() => {
    const interval = setInterval(renderNewLines, 100);
    return () => clearInterval(interval);
  }, [renderNewLines]);

  return (
    <div className="qs-console-pane">
      <div ref={outputRef} className="qs-console-output" />
    </div>
  );
}

// ── Controls (rendered in the accordion section header) ────────────────────

interface ConsoleControlsProps {
  level: string;
  onLevelChange: (level: string) => void;
  copied: boolean;
  onCopy: () => void;
  onClear: () => void;
  onJsonl: () => void;
}

export function ConsoleControls({ level, onLevelChange, copied, onCopy, onClear, onJsonl }: ConsoleControlsProps) {
  return (
    <div className="qs-console-controls">
      <select
        className="qs-console-filter"
        value={level}
        onChange={(e) => onLevelChange(e.target.value)}
        title="Minimum log level"
      >
        <option value="debug">DEBUG</option>
        <option value="info">INFO</option>
        <option value="notice">NOTICE</option>
        <option value="warn">WARN</option>
        <option value="error">ERROR</option>
      </select>
      <button className="qs-console-jsonl" onClick={onJsonl} title="View structured run journal">
        JSONL
      </button>
      <button className="qs-console-clear" onClick={onCopy} title="Copy console contents to clipboard">
        {copied ? 'Copied!' : 'Copy'}
      </button>
      <button className="qs-console-clear" onClick={onClear} title="Clear console">
        Clear
      </button>
    </div>
  );
}

interface UseConsoleControlsOptions {
  linesRef: React.MutableRefObject<ConsoleEntry[]>;
  outputRef: React.RefObject<HTMLDivElement | null>;
  onClear: () => void;
  getJournal: () => Promise<JournalOutput | null>;
  /** True when the latest execution produced a journal worth opening. */
  journalReady: boolean;
}

/** Handlers for the console controls. Lives with the workbench so the controls
 *  can render inside the accordion header row (one header row, no second bar). */
export function useConsoleControls({ linesRef, outputRef, onClear, getJournal, journalReady }: UseConsoleControlsOptions) {
  const jsonlPopupRef = useRef<Window | null>(null);
  const [copied, setCopied] = useState(false);

  // Clear console
  const handleClear = useCallback(() => {
    const output = outputRef.current;
    if (output) {
      output.innerHTML = '';
    }
    onClear();
  }, [outputRef, onClear]);

  // Copy console contents to clipboard
  const handleCopy = useCallback(() => {
    const text = linesRef.current.map((e) => e.line).join('\n');
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  }, [linesRef]);

  // Show JSONL journal popup. The journal lives in the worker, so it arrives via
  // an async RPC; the popup must still be opened synchronously in this click
  // handler to stay popup-blocker safe, then filled once the RPC resolves.
  const handleShowJsonl = useCallback(() => {
    if (!journalReady) {
      const output = outputRef.current;
      if (output) {
        const div = document.createElement('div');
        div.className = 'qs-log-line qs-log-warn';
        div.textContent = 'No journal data available. Run the script first.';
        output.appendChild(div);
        output.scrollTop = output.scrollHeight;
      }
      return;
    }

    // If popup already open, focus it and refresh content after the RPC.
    if (jsonlPopupRef.current && !jsonlPopupRef.current.closed) {
      const existing = jsonlPopupRef.current;
      existing.focus();
      void getJournal().then(journal => {
        if (journal && !existing.closed) writeJsonlContent(existing, journal);
      });
      return;
    }

    const popup = window.open('', '_blank', 'width=900,height=700');
    if (!popup) {
      const output = outputRef.current;
      if (output) {
        const div = document.createElement('div');
        div.className = 'qs-log-line qs-log-error';
        div.textContent = 'Popup blocked. Please allow popups for this site.';
        output.appendChild(div);
        output.scrollTop = output.scrollHeight;
      }
      return;
    }
    jsonlPopupRef.current = popup;
    void getJournal().then(journal => {
      if (journal && !popup.closed) writeJsonlContent(popup, journal);
    });
  }, [getJournal, journalReady, outputRef]);

  return { copied, handleClear, handleCopy, handleShowJsonl };
}

// ── Level filter ────────────────────────────────────────────────────────────

/** Hide lines below the selected level. DOM-driven so it needs no re-render. */
export function applyConsoleLevelFilter(output: HTMLDivElement | null, level: string): void {
  if (!output) return;
  const lineEls = output.querySelectorAll<HTMLDivElement>('.qs-log-line');
  for (const el of lineEls) {
    const rank = parseInt(el.dataset.rank ?? '1', 10);
    el.style.display = consoleLineVisible(rank, level) ? '' : 'none';
  }
}

// ── JSONL Popup Content Writer ──────────────────────────────────────────────

function writeJsonlContent(win: Window, journal: JournalOutput): void {
  const doc = win.document;
  doc.open();
  doc.write(`<!DOCTYPE html>
<html><head><title>Run Journal</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #1e1e2e; color: #cdd6f4; font-family: 'Cascadia Code', 'Fira Code', monospace; font-size: 12px; padding: 16px; }
  .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid #45475a; }
  .header h2 { font-size: 14px; color: #89b4fa; font-weight: 600; }
  .meta { font-size: 11px; color: #6c7086; }
  .actions { display: flex; gap: 6px; }
  .actions button { background: #313244; border: 1px solid #45475a; color: #cdd6f4; padding: 4px 10px; border-radius: 4px; cursor: pointer; font-size: 11px; }
  .actions button:hover { background: #45475a; }
  .event { margin-bottom: 4px; padding: 6px 8px; background: #181825; border-left: 3px solid #45475a; }
  .event.INFO { border-left-color: #89b4fa; }
  .event.NOTICE { border-left-color: #a6e3a1; }
  .event.WARN { border-left-color: #f9e2af; }
  .event.ERROR { border-left-color: #f38ba8; }
  .event.DEBUG { border-left-color: #6c7086; }
  .event-head { display: flex; gap: 8px; align-items: center; margin-bottom: 3px; }
  .event-type { color: #cba6f7; font-weight: 600; }
  .event-level { font-size: 10px; padding: 1px 5px; border-radius: 3px; background: #313244; color: #a6adc8; }
  .event-time { color: #585b70; font-size: 10px; margin-left: auto; }
  .event-data { color: #a6adc8; white-space: pre-wrap; word-break: break-all; font-size: 11px; padding-left: 8px; }
  .count { color: #6c7086; font-size: 11px; margin-bottom: 10px; }
</style></head><body>
<div class="header">
  <div><h2>Run Journal</h2><div class="meta" id="runId">loading...</div></div>
  <div class="actions">
    <button onclick="copyAll()">Copy All</button>
    <button onclick="downloadJsonl()">Download .jsonl</button>
  </div>
</div>
<div class="count" id="count">loading...</div>
<div id="events"></div>
<script>
let RAW = '';
let RUN_ID = '';
let EVENT_COUNT = 0;
window.addEventListener('message', function(e) {
  if (e.data && e.data.type === 'journal-data') {
    RAW = e.data.lines;
    RUN_ID = e.data.runId;
    EVENT_COUNT = e.data.eventCount;
    document.getElementById('runId').textContent = RUN_ID;
    document.getElementById('count').textContent = EVENT_COUNT + ' events';
    document.title = 'Run Journal — ' + RUN_ID;
    render();
  }
});
function render() {
  if (!RAW) return;
  const lines = RAW.split('\\n').filter(l => l.trim());
  const el = document.getElementById('events');
  el.innerHTML = lines.map(line => {
    try {
      const e = JSON.parse(line);
      const data = e.data ? JSON.stringify(e.data, null, 2) : '';
      return '<div class="event ' + (e.level||'') + '">' +
        '<div class="event-head">' +
        '<span class="event-type">' + (e.type||'') + '</span>' +
        '<span class="event-level">' + (e.level||'') + '</span>' +
        '<span class="event-time">' + (e.ts ? new Date(e.ts).toISOString() : '') + '</span>' +
        '</div>' +
        (data ? '<div class="event-data">' + escapeHtml(data) + '</div>' : '') +
        '</div>';
    } catch { return '<div class="event"><div class="event-data">' + escapeHtml(line) + '</div></div>'; }
  }).join('');
}
function escapeHtml(s) { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function copyAll() { if (RAW) navigator.clipboard.writeText(RAW).catch(() => {}); }
function downloadJsonl() {
  if (!RAW) return;
  const blob = new Blob([RAW + '\\n'], { type: 'application/x-jsonl' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'journal.jsonl';
  a.click();
  URL.revokeObjectURL(a.href);
}
</script></body></html>`);
  doc.close();

  // Send journal data via postMessage (avoids HTML injection issues).
  // Small delay ensures the popup's script has registered its listener.
  setTimeout(() => {
    win.postMessage({
      type: 'journal-data',
      lines: journal.lines.join('\n'),
      runId: journal.runId,
      eventCount: journal.eventCount,
    }, '*');
  }, 100);
}