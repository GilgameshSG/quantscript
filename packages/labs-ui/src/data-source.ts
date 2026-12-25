// ── Labs Data Source seam ──────────────────────────────────────────────────────
// The shared labs-ui never imports a broker adapter. Each host shell injects the
// sources it is allowed to use: the private platform injects broker candle feeds,
// the OSS shell injects local CSV/parquet loaders. Adding a new source kind never
// touches the shared UI.

import type { CandleSeries } from '@quantscript/lang';

/** A candle request driven by the toolbar's symbol / timeframe selectors. */
export interface CandleQuery {
  symbol: string;
  timeframe: string;
  /** Number of bars to load (the chart window). Ignored when `from` is set. */
  bars: number;
  /** End of the window, Unix seconds. */
  to: number;
  /**
   * Window start, Unix seconds (inclusive). When set the window is [from, to]
   * and `bars` is ignored. Absent ⇒ last `bars` bars up to `to`. The shared UI
   * pre-clamps the span (≤ ~20k bars of headroom) before it ever reaches here.
   */
  from?: number;
}

export interface LabsDataSource {
  /** Stable id used as the toolbar Source selector value. */
  id: string;
  /** Human-readable label shown in the Source selector and console. */
  label: string;
  /**
   * How the toolbar collects input for this source.
   *   'query' — symbol/timeframe selectors drive a fetch (broker feeds).
   *   'file'  — the user picks local CSV/parquet; symbol/timeframe come from
   *             the loaded series, and the toolbar shows a file picker.
   */
  kind: 'query' | 'file';
  load(query: CandleQuery): Promise<CandleSeries>;
  /** 'file' sources: the file input's accept attribute (e.g. '.csv,.parquet'). */
  accept?: string;
  /**
   * 'file' sources: parse a user-picked File into a series. Parsing stays in
   * the host shell so the shared UI never imports a data adapter. The engine
   * never calls load() for a 'file' source.
   */
  loadFile?: (file: File) => Promise<CandleSeries>;
  /**
   * 'file' sources: parse several user-picked Files (e.g. monthly chunks of one
   * symbol/timeframe) and merge them into a single chronological series. When
   * present, the toolbar's file picker allows multi-select. Merging — ordering,
   * boundary dedupe, symbol/timeframe agreement — is the host's job.
   */
  loadFiles?: (files: File[]) => Promise<CandleSeries>;
}