import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LabsWorkbench } from './labs-workbench';
import { AccordionSection } from './accordion-section';
import { SimBrokerPanel } from './sim-broker-panel';
import { DEFAULT_BROKER_FORM } from './broker-config';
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
  it('renders Parameters, Sim Broker and Console in order', () => {
    const html = renderWorkbench();
    // Scope to the accordion: the chart-header tooltip also mentions Sim Broker.
    const accordion = html.slice(html.indexOf('qs-accordion'));
    const params = accordion.indexOf('Parameters');
    const broker = accordion.indexOf('Sim Broker');
    const consoleIdx = accordion.indexOf('Console');
    expect(params).toBeGreaterThan(-1);
    expect(broker).toBeGreaterThan(params);
    expect(consoleIdx).toBeGreaterThan(broker);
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

describe('SimBrokerPanel', () => {
  it('shows the rate field and inline error for an invalid percent rate', () => {
    const html = renderToStaticMarkup(
      <SimBrokerPanel
        form={{ ...DEFAULT_BROKER_FORM, feeModel: 'percent', feeRate: -1 }}
        onChange={() => {}}
        onResetToScript={() => {}}
        canResetToScript
      />
    );
    expect(html).toContain('Fee percent');
    expect(html).toContain('Enter a rate of 0 or more');
    expect(html).not.toContain('disabled');
  });

  it('hides the rate field for preset fees', () => {
    const html = renderToStaticMarkup(
      <SimBrokerPanel
        form={DEFAULT_BROKER_FORM}
        onChange={() => {}}
        onResetToScript={() => {}}
        canResetToScript={false}
      />
    );
    expect(html).not.toContain('Fee percent');
    expect(html).not.toContain('Per-lot fee');
  });
});