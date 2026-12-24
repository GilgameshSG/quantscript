"use client";

import { useState, useCallback, type MutableRefObject } from 'react';

// ── File System Access API Types ──────────────────────────────────────

export interface FileSystemFileHandle {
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

export interface CurrentFile {
  handle: FileSystemFileHandle | null;
  name: string;
}

export const DEFAULT_EDITOR_TITLE = 'untitled.qs';

interface UseEditorFileArgs {
  /** Read the current source (the overlay reads its CodeMirror view; the
   *  main-screen toolbar reads the controlled code prop). */
  getCode: () => string;
  setCode: (code: string) => void;
  onTitleChange?: (title: string) => void;
  initialTitle?: string;
  onSaveToCloud?: (code: string, name: string) => void;
  /** Called when Open File or New File replaces the current script, with the
   *  new source ('' for New File). */
  onScriptLoaded?: (code: string) => void;
  /** Shared across the main-screen toolbar and the overlay editor so a file
   *  opened in one can be saved (overwrite) from the other. */
  currentFileRef: MutableRefObject<CurrentFile | null>;
}

/** File-menu state and operations (New/Open/Save/Save As/Save to Cloud) shared
 *  by the main-screen editor toolbar and the full-screen overlay editor. */
export function useEditorFile({ getCode, setCode, onTitleChange, initialTitle, onSaveToCloud, onScriptLoaded, currentFileRef }: UseEditorFileArgs) {
  const [fileMenuOpen, setFileMenuOpen] = useState(false);

  // The page owns the title. A rename here goes out through onTitleChange and
  // comes back down as initialTitle, so there is no second copy to keep in sync.
  const editorTitle = initialTitle || DEFAULT_EDITOR_TITLE;

  const updateTitle = useCallback((newTitle: string) => {
    onTitleChange?.(newTitle);
  }, [onTitleChange]);

  const supportsFileSystemAPI = () => {
    return 'showOpenFilePicker' in window && 'showSaveFilePicker' in window;
  };

  const openFile = useCallback(async () => {
    setFileMenuOpen(false);
    let file: File | null = null;
    let handle: FileSystemFileHandle | null = null;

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
    onScriptLoaded?.(fileCode);
  }, [setCode, updateTitle, onScriptLoaded, currentFileRef]);

  const writeToHandle = useCallback(async (handle: FileSystemFileHandle) => {
    const writable = await handle.createWritable();
    await writable.write(getCode());
    await writable.close();
  }, [getCode]);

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

    const blob = new Blob([currentCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentFileRef.current?.name ?? 'script.qs';
    a.click();
    URL.revokeObjectURL(url);
  }, [getCode, updateTitle, writeToHandle, currentFileRef]);

  const saveFile = useCallback(async () => {
    setFileMenuOpen(false);
    const current = currentFileRef.current;
    if (current?.handle) {
      await writeToHandle(current.handle);
      return;
    }
    await saveAsFile();
  }, [saveAsFile, writeToHandle, currentFileRef]);

  const newFile = useCallback(() => {
    setFileMenuOpen(false);
    setCode('');
    currentFileRef.current = null;
    updateTitle(DEFAULT_EDITOR_TITLE);
    onScriptLoaded?.('');
  }, [setCode, updateTitle, onScriptLoaded, currentFileRef]);

  const saveToCloud = useCallback(() => {
    setFileMenuOpen(false);
    onSaveToCloud?.(getCode(), editorTitle);
  }, [getCode, editorTitle, onSaveToCloud]);

  return {
    fileMenuOpen, setFileMenuOpen, editorTitle,
    openFile, saveFile, saveAsFile, newFile, saveToCloud,
  };
}