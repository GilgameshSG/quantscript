"use client";

import { useCallback, type RefObject } from 'react';
import { useEditorFile, type CurrentFile } from './use-editor-file';

interface EditorToolbarProps {
  code: string;
  onCodeChange: (code: string) => void;
  onTitleChange?: (title: string) => void;
  initialTitle?: string;
  onSaveToCloud?: (code: string, name: string) => void;
  /** Called when Open File or New File replaces the current script, with the new source. */
  onScriptLoaded?: (code: string) => void;
  onRun: (code: string) => void;
  running?: boolean;
  onCancel?: () => void;
  status: string;
  currentFileRef: React.MutableRefObject<CurrentFile | null>;
  onEditCode: () => void;
  editButtonRef?: RefObject<HTMLButtonElement | null>;
  onConsole?: () => void;
  consoleButtonRef?: RefObject<HTMLButtonElement | null>;
  consoleCounts?: { warn: number; error: number };
}

/** The editor's navigation bar (filename, File menu, Run1, status) rendered on
 *  the main screen above the report. Works off the controlled code prop, so
 *  Open/Save/Run all work without opening the full-screen editor overlay. */
export function EditorToolbar({
  code, onCodeChange, onTitleChange, initialTitle, onSaveToCloud, onScriptLoaded,
  onRun, running, onCancel, status, currentFileRef, onEditCode, editButtonRef,
  onConsole, consoleButtonRef, consoleCounts,
}: EditorToolbarProps) {
  const getCode = useCallback(() => code, [code]);
  const {
    fileMenuOpen, setFileMenuOpen, editorTitle,
    openFile, saveFile, saveAsFile, newFile, saveToCloud,
  } = useEditorFile({ getCode, setCode: onCodeChange, onTitleChange, initialTitle, onSaveToCloud, onScriptLoaded, currentFileRef });

  const handleRun = useCallback(() => {
    if (running) return;
    onRun(code);
  }, [code, onRun, running]);

  return (
    <div className="qs-editor-header qs-editor-toolbar">
      <div className="qs-editor-header-left">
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
        <span className="qs-editor-title">{editorTitle}</span>
      </div>
      <div className="qs-editor-header-actions">
        <button ref={editButtonRef} className="qs-btn-edit-code" onClick={onEditCode} title="Open the full-screen code editor">
          Edit Code
        </button>
        {onConsole && (
          <button ref={consoleButtonRef} className="qs-btn-console" onClick={onConsole} title="Open the full-screen console">
            Console
            {consoleCounts && consoleCounts.error > 0 && (
              <span className="qs-badge qs-badge-error">{consoleCounts.error}</span>
            )}
            {consoleCounts && consoleCounts.warn > 0 && (
              <span className="qs-badge qs-badge-warn">{consoleCounts.warn}</span>
            )}
          </button>
        )}
        {running ? (
          <button className="qs-btn-cancel" onClick={onCancel} title="Cancel the running execution">
            <span className="qs-run-icon">&#9632;</span> Cancel
          </button>
        ) : (
          <button className="qs-btn-run" onClick={handleRun} title="Run once over the loaded history (Ctrl+Enter in the editor)">
            <span className="qs-run-icon">&#9654;</span> Run1
          </button>
        )}
        <span className="qs-status">{status}</span>
      </div>
    </div>
  );
}