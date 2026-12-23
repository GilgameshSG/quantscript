"use client";

import { useRef, useEffect, useCallback } from 'react';

// ── Splitter Types ────────────────────────────────────────────────────

type Axis = 'horizontal' | 'vertical';

interface SplitterConfig {
  axis: Axis;
  storageKey: string;
  paneAKey: string;
  paneBKey: string;
  defaultA: number;
  defaultB: number;
  minSize: number;
  cursor: string;
}

// ── localStorage helpers ──────────────────────────────────────────────

function loadFlexValues(storageKey: string, paneAKey: string, paneBKey: string, defaultA: number, defaultB: number): { a: number; b: number } {
  if (typeof window === 'undefined') return { a: defaultA, b: defaultB };
  const saved = localStorage.getItem(storageKey);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      return { a: parsed[paneAKey] || defaultA, b: parsed[paneBKey] || defaultB };
    } catch { /* ignore */ }
  }
  return { a: defaultA, b: defaultB };
}

function saveFlexValues(storageKey: string, paneAKey: string, paneBKey: string, a: number, b: number): void {
  localStorage.setItem(storageKey, JSON.stringify({ [paneAKey]: a, [paneBKey]: b }));
}

// ── useSplitter Hook ──────────────────────────────────────────────────

export function useSplitter(cfg: SplitterConfig) {
  const splitterRef = useRef<HTMLDivElement>(null);
  const paneARef = useRef<HTMLDivElement>(null);
  const paneBRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const startPosRef = useRef(0);
  const startARef = useRef(0);
  const startBRef = useRef(0);

  // Apply initial flex values on mount
  useEffect(() => {
    const initial = loadFlexValues(cfg.storageKey, cfg.paneAKey, cfg.paneBKey, cfg.defaultA, cfg.defaultB);
    if (paneARef.current) paneARef.current.style.flex = `${initial.a}`;
    if (paneBRef.current) paneBRef.current.style.flex = `${initial.b}`;
  }, [cfg.storageKey, cfg.paneAKey, cfg.paneBKey, cfg.defaultA, cfg.defaultB]);

  // Mouse move handler
  useEffect(() => {
    const isH = cfg.axis === 'horizontal';

    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingRef.current || !paneARef.current || !paneBRef.current) return;

      const totalSize = startARef.current + startBRef.current;
      const delta = (isH ? e.clientY : e.clientX) - startPosRef.current;
      let newA = startARef.current + delta;
      let newB = startBRef.current - delta;

      if (newA < cfg.minSize) { newA = cfg.minSize; newB = totalSize - cfg.minSize; }
      if (newB < cfg.minSize) { newB = cfg.minSize; newA = totalSize - cfg.minSize; }

      const flexA = newA / newB;
      paneARef.current.style.flex = `${flexA}`;
      paneBRef.current.style.flex = `1`;
      saveFlexValues(cfg.storageKey, cfg.paneAKey, cfg.paneBKey, flexA, 1);
    };

    const handleMouseUp = () => {
      if (isDraggingRef.current) {
        isDraggingRef.current = false;
        splitterRef.current?.classList.remove('qs-splitter-active');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [cfg]);

  // Mouse down handler on splitter
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (!paneARef.current || !paneBRef.current) return;

    const isH = cfg.axis === 'horizontal';
    isDraggingRef.current = true;
    startPosRef.current = isH ? e.clientY : e.clientX;
    splitterRef.current?.classList.add('qs-splitter-active');

    const rectA = paneARef.current.getBoundingClientRect();
    const rectB = paneBRef.current.getBoundingClientRect();
    startARef.current = isH ? rectA.height : rectA.width;
    startBRef.current = isH ? rectB.height : rectB.width;

    document.body.style.cursor = cfg.cursor;
    document.body.style.userSelect = 'none';
    e.preventDefault();
  }, [cfg.axis, cfg.cursor]);

  return { splitterRef, paneARef, paneBRef, handleMouseDown };
}

// ── Pre-configured hooks ──────────────────────────────────────────────

export function useHorizontalSplitter() {
  return useSplitter({
    axis: 'horizontal',
    storageKey: 'qs-labs-splitter',
    paneAKey: 'canvas',
    paneBKey: 'bottom',
    defaultA: 3,
    defaultB: 2,
    minSize: 80,
    cursor: 'row-resize',
  });
}

export function useVerticalSplitter() {
  return useSplitter({
    axis: 'vertical',
    storageKey: 'qs-labs-v-splitter-v2',
    paneAKey: 'report',
    paneBKey: 'console',
    defaultA: 3,
    defaultB: 2,
    minSize: 120,
    cursor: 'col-resize',
  });
}
