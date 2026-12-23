"use client";

import { useRef, useEffect, useState, useCallback } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { quantScriptExtensions } from './quantscript-highlight';

interface EditorPanelProps {
  code: string;
  onChange: (code: string) => void;
  onRun: (code: string) => void;
  /** When absent (e.g. OSS labs), the Save to Cloud menu item is hidden. */
  onSaveToCloud?: (code: string, name: string) => void;
  onTitleChange?: (title: string) => void;
  initialTitle?: string;
  status: string;
  /** True while a worker execution is in flight; Run1 is replaced by Cancel. */
  running?: boolean;
  /** Hard-cancel the running execution. */
  onCancel?: () => void;
  /** When given, a close (×) button is shown — used by the full-screen editor overlay. */
  onClose?: () => void;
  /** Overlay visibility. On a false→true transition the editor re-measures and takes focus. */
  visible?: boolean;
}

// ── File System Access API Types ──────────────────────────────────────

interface FileSystemFileHandle {
  getFile(): Promise<File>;
  createWritable(): Promise<FileSystemWritableFileStream>;
  name: string;
}

interface FileSystemWritableFileStream extends WritableStream {
  write(data: string | Blob | ArrayBuffer): Promise<void>;
  close(): Promise<void>;
}

declare global {
  interface Window {
    showOpenFilePicker(options?: {
      types?: Array<{ description: string; accept: Record<string, string[]> }>;
      multiple?: boolean;
    }): Promise<FileSystemFileHandle[]>;
    showSaveFilePicker(options?: {
      suggestedName?: string;
      types?: Array<{ description: string; accept: Record<string, string[]> }>;
    }): Promise<FileSystemFileHandle>;
  }
}

interface CurrentFile {
  handle: FileSystemFileHandle | null;
  name: string;
}

const DEFAULT_EDITOR_TITLE = 'untitled.qs';

// ── Editor Panel Component ────────────────────────────────────────────

export function EditorPanel({ code, onChange, onRun, onSaveToCloud, onTitleChange, initialTitle, status, running, onCancel, onClose, visible = true }: EditorPanelProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const currentFileRef = useRef<CurrentFile | null>(null);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);

  // The page owns the title. A rename here goes out through onTitleChange and
  // comes back down as initialTitle, so there is no second copy to keep in sync
  // (and no effect that has to mirror one into the other).
  const editorTitle = initialTitle || DEFAULT_EDITOR_TITLE;

  const updateTitle = useCallback((newTitle: string) => {
    onTitleChange?.(newTitle);
  }, [onTitleChange]);

  // Create CodeMirror editor on mount
  useEffect(() => {
    if (!editorRef.current) return;

    const view = new EditorView({
      state: EditorState.create({
        doc: code,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          history(),
          bracketMatching(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          ...quantScriptExtensions,
          // Update parent on content change
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChange(update.state.doc.toString());
            }
          }),
        ],
      }),
      parent: editorRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync external code prop changes into the CodeMirror editor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentCode = view.state.doc.toString();
    if (currentCode !== code) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: code },
      });
    }
  }, [code]);

  // The overlay keeps this panel mounted but hidden; CodeMirror measures lazily,
  // so re-measure and focus when it becomes visible again (not on first mount).
  const prevVisibleRef = useRef(visible);
  useEffect(() => {
    const becameVisible = visible && !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (becameVisible) {
      viewRef.current?.requestMeasure();
      viewRef.current?.focus();
    }
  }, [visible]);

  // Get current code from editor
  const getCode = useCallback(() => {
    return viewRef.current?.state.doc.toString() ?? '';
  }, []);

  // Set editor content
  const setCode = useCallback((newCode: string) => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: newCode },
    });
  }, []);

  // Check if File System Access API is available
  const supportsFileSystemAPI = () => {
    return 'showOpenFilePicker' in window && 'showSaveFilePicker' in window;
  };

  // Open file
  const openFile = useCallback(async () => {
    setFileMenuOpen(false);
    let file: File | null = null;
    let handle: FileSystemFileHandle | null = null;

    // Try native File System Access API first
    if (supportsFileSystemAPI()) {
      try {
        const [fh] = await window.showOpenFilePicker({
          types: [{ description: 'QuantScript File', accept: { 'text/plain': ['.qs'] } }],
          multiple: false,
        });
        handle = fh;
        file = await fh.getFile();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }

    // Legacy fallback: hidden file input element
    if (!file) {
      file = await new Promise<File | null>((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.qs';
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
        input.click();
      });
    }

    if (!file) return;

    const fileCode = await file.text();
    setCode(fileCode);
    currentFileRef.current = { handle, name: file.name };
    updateTitle(file.name);
  }, [setCode, updateTitle]);

  // Write to native file system handle
  const writeToHandle = useCallback(async (handle: FileSystemFileHandle) => {
    const writable = await handle.createWritable();
    const currentCode = getCode();
    await writable.write(currentCode);
    await writable.close();
  }, [getCode]);

  // Save As
  const saveAsFile = useCallback(async () => {
    setFileMenuOpen(false);
    const currentCode = getCode();
    let handle: FileSystemFileHandle | null = null;

    if (supportsFileSystemAPI()) {
      try {
        const fh = await window.showSaveFilePicker({
          suggestedName: currentFileRef.current?.name ?? 'script.qs',
          types: [{ description: 'QuantScript File', accept: { 'text/plain': ['.qs'] } }],
        });
        await writeToHandle(fh);
        handle = fh;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }

    if (handle) {
      currentFileRef.current = { handle, name: handle.name };
      updateTitle(handle.name);
      return;
    }

    // Legacy fallback: download via anchor click
    const blob = new Blob([currentCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentFileRef.current?.name ?? 'script.qs';
    a.click();
    URL.revokeObjectURL(url);
  }, [getCode, updateTitle, writeToHandle]);

  // Save
  const saveFile = useCallback(async () => {
    setFileMenuOpen(false);
    const current = currentFileRef.current;

    if (current?.handle) {
      await writeToHandle(current.handle);
      return;
    }

    await saveAsFile();
  }, [saveAsFile, writeToHandle]);

  // New File
  const newFile = useCallback(() => {
    setFileMenuOpen(false);
    const view = viewRef.current;
    if (view) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: '' },
      });
    }
    currentFileRef.current = null;
    updateTitle(DEFAULT_EDITOR_TITLE);
  }, [updateTitle]);

  // Save to Cloud
  const saveToCloud = useCallback(() => {
    setFileMenuOpen(false);
    onSaveToCloud?.(getCode(), editorTitle);
  }, [getCode, editorTitle, onSaveToCloud]);

  // Handle Run — single execution over the loaded historical window (Run1).
  // Ignored while a run is in flight (the toolbar shows Cancel instead).
  const handleRun = useCallback(() => {
    if (running) return;
    const currentCode = getCode();
    onRun(currentCode);
  }, [getCode, onRun, running]);

  // Keyboard shortcuts
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+Enter = Run1 (single execution over the loaded history)
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleRun();
      }
      // Ctrl+S = Save
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        saveFile();
      }
      // Ctrl+N = New File
      if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        newFile();
      }
    };

    view.dom.addEventListener('keydown', handleKeyDown);
    return () => view.dom.removeEventListener('keydown', handleKeyDown);
  }, [handleRun, saveFile, newFile]);

  return (
    <div className="qs-editor-pane">
      <div className="qs-editor-header">
        <div className="qs-editor-header-left">
          <span className="qs-editor-title">{editorTitle}</span>
          <div className="qs-file-menu-wrap">
            <button
              className="qs-file-menu-btn"
              onClick={() => setFileMenuOpen(!fileMenuOpen)}
              aria-expanded={fileMenuOpen}
            >
              File
            </button>
            {fileMenuOpen && (
              <div className="qs-file-menu">
                <button className="qs-file-menu-item" onClick={newFile}>
                  New File <span className="qs-kbd">Ctrl+N</span>
                </button>
                <button className="qs-file-menu-item" onClick={openFile}>
                  Open File...
                </button>
                <button className="qs-file-menu-item" onClick={saveFile}>
                  Save <span className="qs-kbd">Ctrl+S</span>
                </button>
                <button className="qs-file-menu-item" onClick={saveAsFile}>
                  Save As...
                </button>
                {onSaveToCloud && (
                  <button className="qs-file-menu-item" onClick={saveToCloud}>
                    Save to Cloud
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="qs-editor-header-actions">
          {running ? (
            <button className="qs-btn-cancel" onClick={onCancel} title="Cancel the running execution">
              <span className="qs-run-icon">&#9632;</span> Cancel
            </button>
          ) : (
            <button className="qs-btn-run" onClick={handleRun} title="Run once over the loaded history (Ctrl+Enter)">
              <span className="qs-run-icon">&#9654;</span> Run1
            </button>
          )}
          <span className="qs-status">{status}</span>
          {onClose && (
            <button className="qs-editor-close" onClick={onClose} title="Close editor (Esc)" aria-label="Close editor">
              &times;
            </button>
          )}
        </div>
      </div>
      <div ref={editorRef} className="qs-editor" />
    </div>
  );
}
