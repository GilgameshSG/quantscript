import { useMemo, useRef, useState } from 'react';
import {
  DEFAULT_VIEW_BARS,
  EXAMPLE_SCRIPT,
  EXAMPLE_SCRIPT_TITLE,
  LabsWorkbench,
  type LabsDataSource,
  type LabsWorkbenchHandle,
} from '@quantscript/labs-ui';
import { fetchCandlesFromCsv, fetchCandlesFromParquet, type Candle, type CandleSeries } from '@quantscript/data';

/** Every monthly XAUUSD_15m parquet in the repo, resolved by Vite at dev/build
 *  time — no hardcoded file list and no copies under apps/labs. */
const SAMPLE_FILES = import.meta.glob('../../../mybacktests/ohlc/XAUUSD_15m_*.parquet', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const SAMPLE_SYMBOL = 'XAUUSD';
const SAMPLE_TIMEFRAME = '15m';
const SAMPLE_SYMBOLS = [SAMPLE_SYMBOL] as const;
const SAMPLE_TIMEFRAMES = [SAMPLE_TIMEFRAME] as const;

async function parseCandleFile(file: File): Promise<CandleSeries> {
  return file.name.toLowerCase().endsWith('.csv')
    ? fetchCandlesFromCsv({ textContent: await file.text(), filename: file.name })
    : fetchCandlesFromParquet({ arrayBuffer: await file.arrayBuffer(), filename: file.name });
}

/** Merge monthly chunks into one series, mirroring the CLI's directory loader:
 *  sort by time, later files win boundary duplicates. All files must describe
 *  the same symbol and timeframe. */
export function mergeCandleSeries(seriesList: CandleSeries[]): CandleSeries {
  const template = seriesList[0];
  for (const s of seriesList) {
    if (s.instrument.symbol !== template.instrument.symbol || s.timeframe !== template.timeframe) {
      throw new Error(
        `all files must share one symbol and timeframe — found ${s.instrument.symbol} (${s.timeframe}) ` +
        `alongside ${template.instrument.symbol} (${template.timeframe})`,
      );
    }
  }
  const byTime = new Map<number, Candle>();
  for (const s of seriesList) {
    for (const c of s.candles) byTime.set(c.time, c);
  }
  return {
    instrument: template.instrument,
    timeframe: template.timeframe,
    source: template.source,
    candles: [...byTime.values()].sort((a, b) => a.time - b.time),
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

/** The `bars` candles ending at `to` — the chart window, or one pan-left page.
 *  Empty when `to` precedes the data, which is how the chart learns it reached
 *  the start of history. */
export function windowEndingAt(candles: Candle[], bars: number, to: number): Candle[] {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time <= to) lo = mid + 1;
    else hi = mid;
  }
  return candles.slice(Math.max(0, lo - Math.max(0, bars)), lo);
}

let sampleSeries: Promise<CandleSeries> | null = null;

/** Load and merge every bundled sample file once per page session. */
function loadSampleSeries(): Promise<CandleSeries> {
  sampleSeries ??= (async () => {
    const paths = Object.keys(SAMPLE_FILES).sort();
    if (paths.length === 0) {
      throw new Error('No XAUUSD_15m parquet files found under mybacktests/ohlc.');
    }
    const seriesList: CandleSeries[] = [];
    for (const path of paths) {
      const res = await fetch(SAMPLE_FILES[path]);
      if (!res.ok) throw new Error(`Could not load ${path} (HTTP ${res.status}).`);
      const filename = path.split('/').pop() ?? path;
      seriesList.push(await fetchCandlesFromParquet({ arrayBuffer: await res.arrayBuffer(), filename }));
    }
    return mergeCandleSeries(seriesList);
  })();
  return sampleSeries;
}

/** The repo's own XAUUSD 15m history as a query source: the toolbar's Bars
 *  selector and drag-pan pick any period out of it, with no file dialog. */
const sampleSource: LabsDataSource = {
  id: 'repo-xauusd-15m',
  label: 'Repo sample (XAUUSD 15m)',
  kind: 'query',
  load: async ({ symbol, timeframe, bars, to }) => {
    if (symbol !== SAMPLE_SYMBOL || timeframe !== SAMPLE_TIMEFRAME) {
      throw new Error(
        `The bundled sample only has ${SAMPLE_SYMBOL} ${SAMPLE_TIMEFRAME} — ` +
        'switch Source to "Local CSV/Parquet" to use your own data.',
      );
    }
    const all = await loadSampleSeries();
    return { ...all, candles: windowEndingAt(all.candles, bars, to) };
  },
};

const localFileSource: LabsDataSource = {
  id: 'local-file',
  label: 'Local CSV/Parquet',
  kind: 'file',
  accept: '.csv,.parquet',
  load: async () => {
    throw new Error('Use "Load file…" to pick a CSV/parquet file');
  },
  loadFile: parseCandleFile,
  loadFiles: async files => {
    // Filename order = chronological order for monthly chunks, so "later
    // files win" at boundary overlaps is deterministic regardless of pick order.
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
    const seriesList: CandleSeries[] = [];
    for (const file of sorted) seriesList.push(await parseCandleFile(file));
    return mergeCandleSeries(seriesList);
  },
};

/**
 * OSS labs shell: the shared @quantscript/labs-ui workbench. The repo's
 * XAUUSD 15m parquet history is the default candle source and the example
 * script is loaded and run on a first visit, so the workbench opens with a
 * chart and a report instead of an empty pane. Local CSV/parquet files remain
 * available for your own data. Broker feeds are private-only and never appear
 * here.
 */
export default function App() {
  const [code, setCode] = useState('');
  const [title, setTitle] = useState<string | undefined>();
  const workbenchRef = useRef<LabsWorkbenchHandle>(null);

  const handleLoadExample = () => {
    setCode(EXAMPLE_SCRIPT);
    setTitle(EXAMPLE_SCRIPT_TITLE);
    // Loading the example runs it on the bundled sample with the default
    // window, even if a previous script left another source or window on the chart.
    void workbenchRef.current?.run(EXAMPLE_SCRIPT, {
      selection: { datasource: sampleSource.id, symbol: SAMPLE_SYMBOL, timeframe: SAMPLE_TIMEFRAME },
      window: { kind: 'bars', bars: DEFAULT_VIEW_BARS },
    });
  };

  const dataSources = useMemo<LabsDataSource[]>(() => [sampleSource, localFileSource], []);

  return (
    <LabsWorkbench
      ref={workbenchRef}
      dataSources={dataSources}
      symbols={SAMPLE_SYMBOLS}
      timeframes={SAMPLE_TIMEFRAMES}
      defaultSelection={{ datasource: sampleSource.id, symbol: SAMPLE_SYMBOL, timeframe: SAMPLE_TIMEFRAME }}
      defaultCode={EXAMPLE_SCRIPT}
      defaultTitle={EXAMPLE_SCRIPT_TITLE}
      code={code}
      onCodeChange={setCode}
      initialTitle={title}
      onTitleChange={setTitle}
      onLoadExample={handleLoadExample}
      persistKey="oss-labs"
    />
  );
}
