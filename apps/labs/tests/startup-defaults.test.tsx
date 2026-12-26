import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Candle } from '@quantscript/data';
import type { LabsWorkbenchProps } from '@quantscript/labs-ui';
import App, { windowEndingAt } from '../src/App';

const view = vi.hoisted(() => ({
  props: undefined as unknown as LabsWorkbenchProps,
}));
vi.mock('@quantscript/labs-ui', () => ({
  EXAMPLE_SCRIPT: '// example',
  EXAMPLE_SCRIPT_TITLE: 'trend-follow.qs',
  LabsWorkbench(props: LabsWorkbenchProps) {
    view.props = props;
    return null;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('opens with the example script and the repo sample source selected', () => {
  renderToStaticMarkup(<App />);
  expect(view.props.defaultCode).toBe('// example');
  expect(view.props.defaultTitle).toBe('trend-follow.qs');
  expect(view.props.defaultSelection).toEqual({
    datasource: 'repo-xauusd-15m',
    symbol: 'XAUUSD',
    timeframe: '15m',
  });
  expect(view.props.symbols).toEqual(['XAUUSD']);
  expect(view.props.timeframes).toEqual(['15m']);
  const [sample, file] = view.props.dataSources;
  expect(sample.kind).toBe('query');
  expect(file.kind).toBe('file');
  expect(view.props.onLoadExample).toBeTypeOf('function');
});

it('still loads a picked CSV file', async () => {
  renderToStaticMarkup(<App />);
  const csv = 'time,open,high,low,close,volume\n1790812800,1,2,1,2,1\n';
  const bars = await view.props.dataSources[1].loadFile!(new File([csv], 'EURUSD_5m_2026-10.csv'));
  expect([bars.instrument.symbol, bars.timeframe]).toEqual(['EURUSD', '5m']);
});

it('windows the sample series by bar count ending at a timestamp', () => {
  const candles = Array.from({ length: 10 }, (_, i) => ({
    time: 1000 + i * 60, open: 1, high: 1, low: 1, close: 1, volume: null,
  })) as Candle[];
  expect(windowEndingAt(candles, 3, 1_000_000).map(c => c.time)).toEqual([1420, 1480, 1540]);
  expect(windowEndingAt(candles, 3, 1370).map(c => c.time)).toEqual([1240, 1300, 1360]);
  expect(windowEndingAt(candles, 100, 1_000_000)).toHaveLength(10);
  expect(windowEndingAt(candles, 3, 500)).toEqual([]); // before the data: start of history
});
