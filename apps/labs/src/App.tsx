import { useMemo, useRef, useState } from 'react';
import {
  EXAMPLE_SCRIPT,
  EXAMPLE_SCRIPT_TITLE,
  LabsWorkbench,
  type LabsDataSource,
  type LabsWorkbenchHandle,
} from '@quantscript/labs-ui';
import { fetchCandlesFromCsv, fetchCandlesFromParquet, type Candle, type CandleSeries } from '@quantscript/data';

async function parseCandleFile(file: File): Promise<CandleSeries> {
  return file.name.toLowerCase().endsWith('.csv')
    ? fetchCandlesFromCsv({ textContent: await file.text(), filename: file.name })
    : fetchCandlesFromParquet({ arrayBuffer: await file.arrayBuffer(), filename: file.name });
}

/** Merge monthly chunks into one series, mirroring the CLI's directory loader:
 *  sort by time, later files win boundary duplicates. All files must describe
 *  the same symbol and timeframe. */
function mergeCandleSeries(seriesList: CandleSeries[]): CandleSeries {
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

/**
 * OSS labs shell: the shared @quantscript/labs-ui workbench with local
 * CSV/parquet files as the only candle source. Broker feeds are private-only
 * and never appear here. Starts empty: no default script and no bundled
 * candles — pick a file with "Load file…" and write your own script.
 */
export default function App() {
  const [code, setCode] = useState('');
  const [title, setTitle] = useState<string | undefined>();
  const workbenchRef = useRef<LabsWorkbenchHandle>(null);

  const handleLoadExample = () => {
    setCode(EXAMPLE_SCRIPT);
    setTitle(EXAMPLE_SCRIPT_TITLE);
    // Loading a script runs it — no "press Run" step.
    void workbenchRef.current?.run(EXAMPLE_SCRIPT);
  };

  const dataSources = useMemo<LabsDataSource[]>(() => [{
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
  }], []);

  return (
    <LabsWorkbench
      ref={workbenchRef}
      dataSources={dataSources}
      code={code}
      onCodeChange={setCode}
      initialTitle={title}
      onTitleChange={setTitle}
      onLoadExample={handleLoadExample}
      persistKey="oss-labs"
    />
  );
}