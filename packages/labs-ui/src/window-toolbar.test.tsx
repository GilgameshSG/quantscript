import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LabsWorkbench } from './labs-workbench';
import type { LabsDataSource } from './data-source';
import type { CandleSeries } from '@quantscript/lang';

const querySource: LabsDataSource = {
  id: 'stub',
  label: 'Stub feed',
  kind: 'query',
  load: async (): Promise<CandleSeries> => { throw new Error('not used in markup tests'); },
};

const fileSource: LabsDataSource = {
  id: 'files',
  label: 'Local CSV/Parquet',
  kind: 'file',
  load: async (): Promise<CandleSeries> => { throw new Error('not used in markup tests'); },
  loadFile: async (): Promise<CandleSeries> => { throw new Error('not used in markup tests'); },
};

function renderWorkbench(source: LabsDataSource): string {
  return renderToStaticMarkup(
    <LabsWorkbench dataSources={[source]} code="" onCodeChange={() => {}} />
  );
}

describe('chart window control', () => {
  it('replaces the Bars selector with a Window dropdown and one date-range picker', () => {
    const html = renderWorkbench(querySource);
    expect(html).toContain('qs-chart-field-label">Window');
    expect(html).toContain('qs-chart-field-label">Range');
    expect(html).toContain('qs-drp-trigger');
    expect(html).toContain('Select range');
    expect(html).not.toContain('type="date"');
    expect(html).not.toContain('qs-chart-field-label">Bars');
    expect(html).not.toContain('qs-chart-field-label">From');
    expect(html).not.toContain('qs-chart-field-label">To');
    // The calendar popover only exists once opened.
    expect(html).not.toContain('qs-drp-popover');
  });

  it('offers bar presets, calendar periods and Custom range on query sources', () => {
    const html = renderWorkbench(querySource);
    expect(html).toContain('>Last 500 bars<');
    expect(html).toContain('>This month<');
    expect(html).toContain('>Last month<');
    expect(html).toContain('>Last 3 months<');
    expect(html).toContain('>Last 6 months<');
    expect(html).toContain('>This year<');
    expect(html).toContain('>Last year<');
    expect(html).toContain('>Custom range<');
    expect(html).not.toContain('>Entire file<');
  });

  it('offers Entire file and no bar presets on file sources', () => {
    const html = renderWorkbench(fileSource);
    expect(html).toContain('>Entire file<');
    expect(html).toContain('Load file');
    expect(html).not.toContain('>Last 500 bars<');
    expect(html).toContain('>Custom range<');
  });

  it('points the tooltips at the window control', () => {
    const html = renderWorkbench(querySource);
    expect(html).toContain('window control (date range / bar presets) and panning set the window');
    expect(html).toContain('UTC day');
  });
});
