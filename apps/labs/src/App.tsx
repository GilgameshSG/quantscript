import { useEffect, useMemo, useRef, useState } from 'react';
import { LabsWorkbench, type LabsWorkbenchHandle, type LabsDataSource } from '@quantscript/labs-ui';
import { fetchCandlesFromCsv, fetchCandlesFromParquet } from '@quantscript/data';
import sampleUrl from './assets/XAUUSD_1h_2025-01.parquet?url';

const SAMPLE_FILENAME = 'XAUUSD_1h_2025-01.parquet';

const DEFAULT_SCRIPT = `// EMA + RSI — a first indicator to run against the sample candles.
// Load your own CSV/parquet with "Load file…", edit, and press Run1.
mode({ mode_type: "indicator", script_name: "EMA + RSI" });

const fastLen = input.int(20, "Fast EMA", 2, 200);
const slowLen = input.int(50, "Slow EMA", 2, 500);
const rsiLen  = input.int(14, "RSI Length", 2, 100);

event.onCandle((candle) => {
  chart.plot(ta.ema(candle.close, fastLen), "EMA fast", "#2962FF");
  chart.plot(ta.ema(candle.close, slowLen), "EMA slow", "#FF6D00");
  chart.plot(ta.rsi(candle.close, rsiLen), "RSI", "#7E57C2", { pane: "oscillator" });
});
`;

/**
 * OSS labs shell: the shared @quantscript/labs-ui workbench with local
 * CSV/parquet files as the only candle source. Broker feeds are private-only
 * and never appear here. A bundled sample parquet primes the chart on first
 * run so the page is not blank.
 */
export default function App() {
  const workbenchRef = useRef<LabsWorkbenchHandle>(null);
  const [code, setCode] = useState(DEFAULT_SCRIPT);
  const [title, setTitle] = useState<string | undefined>();

  const dataSources = useMemo<LabsDataSource[]>(() => [{
    id: 'local-file',
    label: 'Local CSV/Parquet',
    kind: 'file',
    accept: '.csv,.parquet',
    load: async () => {
      throw new Error('Use "Load file…" to pick a CSV/parquet file');
    },
    loadFile: async file => file.name.toLowerCase().endsWith('.csv')
      ? fetchCandlesFromCsv({ textContent: await file.text(), filename: file.name })
      : fetchCandlesFromParquet({ arrayBuffer: await file.arrayBuffer(), filename: file.name }),
  }], []);

  // Prime the chart with the bundled sample. Strict-safe: the cleanup cancels
  // the first pass and resets the guard so the remounted interpreter is primed.
  const primedRef = useRef(false);
  useEffect(() => {
    if (primedRef.current) return;
    primedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(sampleUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (cancelled) return;
        await workbenchRef.current?.loadFile(new File([blob], SAMPLE_FILENAME));
      } catch (err) {
        workbenchRef.current?.appendConsole(
          `✗ Sample load failed: ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
    })();
    return () => {
      cancelled = true;
      primedRef.current = false;
    };
  }, []);

  return (
    <LabsWorkbench
      ref={workbenchRef}
      dataSources={dataSources}
      code={code}
      onCodeChange={setCode}
      initialTitle={title}
      onTitleChange={setTitle}
    />
  );
}