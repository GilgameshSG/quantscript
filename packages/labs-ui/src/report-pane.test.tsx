import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportPane } from './report-pane';
import { EXAMPLE_SCRIPT } from './example-script';

describe('ReportPane empty state', () => {
  it('asks for a strategy or an example script when no code is loaded', () => {
    const html = renderToStaticMarkup(
      <ReportPane summary={null} onEditCode={() => {}} onLoadExample={() => {}} />,
    );
    expect(html).toContain('No strategy loaded yet. Load a strategy, or click below to load an example script.');
    expect(html).toContain('Load Example Script');
    expect(html).not.toContain('No backtest report yet');
  });

  it('omits the example button when the host cannot load one', () => {
    const html = renderToStaticMarkup(
      <ReportPane summary={null} onEditCode={() => {}} />,
    );
    expect(html).toContain('No strategy loaded yet');
    expect(html).not.toContain('Load Example Script');
  });

  it('keeps the run hint once a strategy is loaded', () => {
    const html = renderToStaticMarkup(
      <ReportPane summary={null} onEditCode={() => {}} hasCode onLoadExample={() => {}} />,
    );
    expect(html).toContain('No backtest report yet');
    expect(html).toContain('Edit Code');
    expect(html).not.toContain('Load Example Script');
  });

  it('renders the example as a normal link when a URL is provided', () => {
    const html = renderToStaticMarkup(
      <ReportPane summary={null} onEditCode={() => {}} exampleHref="/labs?scriptId=example" />,
    );
    expect(html).toContain('href="/labs?scriptId=example"');
    expect(html).toContain('Load Example Script');
    expect(html).not.toContain('<button');
  });

  it('ships the old autoloaded EMA + RSI indicator as the example', () => {
    expect(EXAMPLE_SCRIPT).toContain('mode({ mode_type: "indicator", script_name: "EMA + RSI" });');
    expect(EXAMPLE_SCRIPT).toContain('chart.plot(ta.rsi(candle.close, rsiLen), "RSI"');
  });
});
