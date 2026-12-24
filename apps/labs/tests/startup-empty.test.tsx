import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { LabsDataSource, LabsWorkbenchProps } from '@quantscript/labs-ui';
import App from '../src/App';

const view = vi.hoisted(() => ({
  source: undefined as unknown as LabsDataSource,
  code: undefined as unknown as string,
  onLoadExample: undefined as unknown as (() => void) | undefined,
}));
vi.mock('@quantscript/labs-ui', () => ({
  EXAMPLE_SCRIPT: '// example',
  EXAMPLE_SCRIPT_TITLE: 'ema-rsi.qs',
  LabsWorkbench(props: LabsWorkbenchProps) {
    view.source = props.dataSources[0];
    view.code = props.code;
    view.onLoadExample = props.onLoadExample;
    return null;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('starts with no script and loads no candles', () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  renderToStaticMarkup(<App />);
  expect(view.code).toBe('');
  expect(view.onLoadExample).toBeTypeOf('function');
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('still loads a picked CSV file', async () => {
  renderToStaticMarkup(<App />);
  const csv = 'time,open,high,low,close,volume\n1790812800,1,2,1,2,1\n';
  const bars = await view.source.loadFile!(new File([csv], 'EURUSD_5m_2026-10.csv'));
  expect([bars.instrument.symbol, bars.timeframe]).toEqual(['EURUSD', '5m']);
});
