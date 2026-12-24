import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { LabsDataSource, LabsWorkbenchProps, LabsWorkbenchHandle } from '@quantscript/labs-ui';
import type { RefObject } from 'react';
import App from '../src/App';

// Run the shell's mount effect explicitly. No chart, browser, worker or network.
const view = vi.hoisted(() => ({
  mount: undefined as unknown as () => () => void,
  source: undefined as unknown as LabsDataSource,
  loadFile: vi.fn(async (_file: File) => {}),
  appendConsole: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useEffect: (effect: typeof view.mount) => { view.mount = effect; },
}));
vi.mock('@quantscript/labs-ui', () => ({
  LabsWorkbench({ ref, dataSources }: LabsWorkbenchProps & { ref: RefObject<LabsWorkbenchHandle> }) {
    view.source = dataSources[0];
    ref.current = {
      async loadFile(file) {
        await view.source.loadFile!(file);
        await view.loadFile(file);
      },
      appendConsole: view.appendConsole,
    };
    return null;
  },
}));

const sample = readFileSync(new URL('../src/assets/XAUUSD_1h_2025-01.parquet', import.meta.url));

function start() {
  let release!: (res: Response) => void;
  vi.stubGlobal('fetch', () => new Promise<Response>(resolve => { release = resolve; }));
  renderToStaticMarkup(<App />);
  const dispose = view.mount();
  return {
    dispose,
    async finish() {
      release(new Response(new Uint8Array(sample)));
      await new Promise<void>(resolve => setImmediate(resolve));
    },
  };
}

function file(month: string, time: number) {
  return new File([`time,open,high,low,close,volume\n${time},1,2,1,2,1\n`], `EURUSD_5m_${month}.csv`);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('still loads the bundled sample when no file was selected', async () => {
  const session = start();
  await session.finish();
  expect(view.loadFile).toHaveBeenCalledTimes(1);
  expect(view.loadFile.mock.calls[0][0].name).toBe('XAUUSD_1h_2025-01.parquet');
});

it.each([1, 2])('keeps a manual selection of %i file(s) when the sample arrives late', async count => {
  const session = start();
  const first = file('2026-10', 1790812800);
  const series = count === 1
    ? await view.source.loadFile!(first)
    : await view.source.loadFiles!([file('2026-11', 1793491200), first]);
  expect(series.instrument.symbol).toBe('EURUSD');
  expect(series.timeframe).toBe('5m');
  expect(series.candles).toHaveLength(count);
  await session.finish();
  expect(view.loadFile).not.toHaveBeenCalled();
});

it('keeps the selection even if the sample is already being decoded', async () => {
  const read = File.prototype.arrayBuffer;
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const decode = vi.spyOn(File.prototype, 'arrayBuffer').mockImplementation(async function (this: File) {
    await pending;
    return read.call(this);
  });
  const session = start();
  await session.finish();
  expect(decode).toHaveBeenCalled();
  await view.source.loadFile!(file('2026-10', 1790812800));
  resume();
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(view.loadFile).not.toHaveBeenCalled();
});

it('does not prime a disposed workbench', async () => {
  const session = start();
  session.dispose();
  await session.finish();
  expect(view.loadFile).not.toHaveBeenCalled();
});
