import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LabsWorkbench } from './labs-workbench';
import { AccordionSection } from './accordion-section';
import type { LabsDataSource } from './data-source';
import type { CandleSeries } from '@quantscript/lang';

const stubSource: LabsDataSource = {
  id: 'stub',
  label: 'Stub feed',
  kind: 'query',
  load: async (): Promise<CandleSeries> => { throw new Error('not used in markup tests'); },
};

function renderWorkbench(code = ''): string {
  return renderToStaticMarkup(
    <LabsWorkbench dataSources={[stubSource]} code={code} onCodeChange={() => {}} />
  );
}

describe('workbench right-pane accordion', () => {
  it('renders Parameters, Sim Broker and Run History in order', () => {
    const html = renderWorkbench();
    // Scope to the accordion: the chart-header tooltip also mentions Sim Broker.
    const accordion = html.slice(html.indexOf('qs-accordion'), html.indexOf('qs-console-overlay'));
    const params = accordion.indexOf('Strategy Parameters');
    const broker = accordion.indexOf('Sim Broker');
    const historyIdx = accordion.indexOf('qs-accordion-run-history-section');
    expect(params).toBeGreaterThan(-1);
    expect(broker).toBeGreaterThan(params);
    expect(historyIdx).toBeGreaterThan(broker);
  });

  it('replaced the Console accordion section with Run History', () => {
    const html = renderWorkbench();
    expect(html).not.toContain('qs-accordion-console-section');
    expect(html).not.toContain('qs-accordion-console-body');
    expect(html).toContain('qs-accordion-run-history-section');
    expect(html).toContain('Run History');
    expect(html).toContain('Latest result');
    expect(html).toContain('Completed backtests appear here (last 10).');
  });

  it('moved the run results selector out of the report pane', () => {
    expect(renderWorkbench()).not.toContain('qs-report-run-select');
  });

  it('renders a Console button next to Edit Code in the toolbar', () => {
    const html = renderWorkbench();
    const actions = html.slice(html.indexOf('qs-editor-header-actions'));
    const edit = actions.indexOf('qs-btn-edit-code');
    const consoleBtn = actions.indexOf('qs-btn-console');
    expect(edit).toBeGreaterThan(-1);
    expect(consoleBtn).toBeGreaterThan(edit);
    expect(actions).toContain('Console');
    // Zero counts: no error/warn badges anywhere.
    expect(html).not.toContain('qs-badge-error');
    expect(html).not.toContain('qs-badge-warn');
  });

  it('keeps the console popup mounted (hidden) with its filters and actions', () => {
    const html = renderWorkbench();
    const overlayStart = html.indexOf('qs-console-overlay');
    expect(overlayStart).toBeGreaterThan(-1);
    expect(html).not.toContain('qs-console-overlay-open');
    const overlay = html.slice(overlayStart);
    expect(overlay).toContain('role="dialog"');
    expect(overlay).toContain('aria-label="Console"');
    expect(overlay).toContain('qs-console-filter');
    for (const level of ['debug', 'info', 'notice', 'warn', 'error']) {
      expect(overlay).toContain(`value="${level}"`);
    }
    expect(overlay).toContain('qs-console-jsonl');
    expect(overlay).toContain('Copy');
    expect(overlay).toContain('Clear');
    expect(overlay).toContain('qs-console-output');
  });

  it('renders the console overlay before the editor overlay so the editor stays on top', () => {
    const html = renderWorkbench();
    expect(html.indexOf('qs-console-overlay')).toBeLessThan(html.indexOf('qs-editor-overlay'));
  });

  it('shows the parameters hint before any run', () => {
    expect(renderWorkbench()).toContain('Run a script to see its input parameters.');
  });

  it('renders the Strategy Parameters header with an Edit Code action', () => {
    const html = renderWorkbench();
    const accordion = html.slice(html.indexOf('qs-accordion'));
    expect(accordion).toContain('Strategy Parameters');
    expect(accordion).toContain('Edit Code');
    expect(accordion).toContain('qs-accordion-action');
  });

  it('retired the floating inputs popup and toggle button', () => {
    const html = renderWorkbench();
    expect(html).not.toContain('qs-input-panel-popup');
    expect(html).not.toContain('qs-input-toggle-btn');
  });

  it('renders the Sim Broker form with fee choices and a disabled reset without broker()', () => {
    const html = renderWorkbench();
    expect(html).toContain('Initial capital');
    expect(html).toContain('Preset');
    expect(html).toContain('Reset to script');
    expect(html).toContain('disabled');
  });

  it('explains the boundary between script inputs and broker settings', () => {
    const html = renderWorkbench();
    expect(html).toContain('Script inputs (input.*)');
    expect(html).toContain('Broker &amp; execution settings');
  });
});

describe('AccordionSection', () => {
  it('keeps collapsed content mounted (CSS-hidden)', () => {
    const html = renderToStaticMarkup(
      <AccordionSection title="Console" open={false} onToggle={() => {}}>
        <div id="console-marker">lines</div>
      </AccordionSection>
    );
    expect(html).toContain('console-marker');
    expect(html).toContain('qs-accordion-hidden');
    expect(html).toContain('aria-expanded="false"');
  });

  it('renders header extras beside the toggle', () => {
    const html = renderToStaticMarkup(
      <AccordionSection title="Console" open onToggle={() => {}} headerExtra={<span className="qs-badge qs-badge-error">2 errors</span>}>
        <div />
      </AccordionSection>
    );
    expect(html).toContain('2 errors');
    expect(html).toContain('aria-expanded="true"');
  });
});
