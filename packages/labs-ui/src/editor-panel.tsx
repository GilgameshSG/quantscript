"use client";

import { useRef, useEffect, useCallback } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { quantScriptExtensions } from './quantscript-highlight';
import { useEditorFile, type CurrentFile } from './use-editor-file';

interface EditorPanelProps {
  code: string;
  onChange: (code: string) => void;
  onRun: (code: string) => void;
  /** When absent (e.g. OSS labs), the Save to Cloud menu item is hidden. */
  onSaveToCloud?: (code: string, name: string) => void;
  /** Called when Open File or New File replaces the current script, with the new source. */
  onScriptLoaded?: (code: string) => void;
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
  /** Shared native file handle (also used by the main-screen toolbar). */
  currentFileRef: React.MutableRefObject<CurrentFile | null>;
}

// ── Editor Panel Component ────────────────────────────────────────────

export function EditorPanel({ code, onChange, onRun, onSaveToCloud, onScriptLoaded, onTitleChange, initialTitle, status, running, onCancel, onClose, visible = true, currentFileRef }: EditorPanelProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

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

  const {
    fileMenuOpen, setFileMenuOpen, editorTitle,
    openFile, saveFile, saveAsFile, newFile, saveToCloud,
  } = useEditorFile({ getCode, setCode, onTitleChange, initialTitle, onSaveToCloud, onScriptLoaded, currentFileRef });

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

  // Handle Run — single execution over the loaded historical window (Run1).
  // Ignored while a run is in flight (the toolbar shows Cancel instead).
  const handleRun = useCallback(() => {
    if (running) return;
    onRun(getCode());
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