import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportPane, type ReportRunState } from './report-pane';
import { EXAMPLE_SCRIPT } from './example-script';
import { buildReportSeries } from './report-charts';
import { selectClosedTrades } from './closed-trades-table';
import { buildRunArtifacts, buildRunRecord, mergeArtifacts, stripArtifacts } from './run-record';
import type { LabsReportModel } from '@quantscript/sim-broker';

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

  it('ships a trading strategy as the example', () => {
    expect(EXAMPLE_SCRIPT).toContain('mode({ mode_type: "backtest", script_name: "Trend Follow" });');
    expect(EXAMPLE_SCRIPT).toContain('trade.buy(');
    expect(EXAMPLE_SCRIPT).toContain('trade.sell(');
    expect(EXAMPLE_SCRIPT).toContain('chart.plot(');
  });

  it('declares the sample instrument on the example so labs loads matching candles', () => {
    expect(EXAMPLE_SCRIPT).toContain('candles({ symbol: "XAUUSD", resolution: "15m"');
  });
});

function makeSummary(broker?: LabsReportModel['broker']): LabsReportModel {
  return {
    symbol: 'XAUUSD', timeframe: '15m', barCount: 100, executionTimeMs: 12,
    startTime: '2025-01-01T00:00:00.000Z', endTime: '2025-06-01T00:00:00.000Z',
    initialCapital: 100000, finalEquity: 101000, netProfit: 1000, netProfitPercent: 1,
    grossProfit: 5000, grossLoss: -4000, profitFactor: 1.25, totalTrades: 10,
    winningTrades: 6, losingTrades: 4, winRate: 60, avgWin: 100, avgLoss: -50,
    largestWin: 300, largestLoss: -200, maxDrawdownOpen: 500, maxDrawdownOpenPercent: 0.5,
    maxDrawdownClosed: 400, maxDrawdownClosedPercent: 0.4, sharpeRatio: 1.5, sortinoRatio: 2,
    calmarRatio: 3, annualisationStatus: 'full', annualisationDays: 150, expectancy: 100,
    minimumBalance: 99500, totalCommission: 20, totalSwap: -5, inputs: {}, broker,
  };
}

function renderSummary(s: LabsReportModel): string {
  return renderToStaticMarkup(<ReportPane summary={s} onEditCode={() => {}} hasCode />);
}

describe('ReportPane broker settings block', () => {
  it.each([0.00005, 0.0001, 0])('shows the full spread value %s', (spread) => {
    const html = renderSummary(makeSummary({
      spread, slippage: 0, candlePrice: 'mid', leverage: 100,
      currency: 'USD', feeModel: 'default', feeRate: null, fillTimeframe: null,
    }));
    expect(html).toMatch(new RegExp(`Spread</span><span class="qs-bs-value">${String(spread).replace('.', '\\.')}</span>`));
  });
  it('surfaces spread, slippage, candle price, leverage and fees in Risk & Capital', () => {
    const html = renderSummary(makeSummary({
      spread: 0.35, slippage: 0.02, candlePrice: 'bid', leverage: 50,
      currency: 'USD', feeModel: 'per-lot', feeRate: 3, fillTimeframe: '1m',
    }));
    expect(html).toContain('Spread');
    expect(html).toContain('0.35');
    expect(html).toContain('Slippage');
    expect(html).toContain('0.02');
    expect(html).toContain('>Bid<');
    expect(html).toContain('1:50');
    expect(html).toContain('3.00 USD/lot');
    expect(html).toContain('1m'); // fill timeframe row
  });

  it('shows mid candle price and preset fee wording for defaults', () => {
    const html = renderSummary(makeSummary({
      spread: 0, slippage: 0, candlePrice: 'mid', leverage: 100,
      currency: 'USD', feeModel: 'default', feeRate: null, fillTimeframe: null,
    }));
    expect(html).toContain('>Mid<');
    expect(html).toContain('Strategy preset');
    expect(html).toContain('1:100');
    expect(html).not.toContain('Fill Timeframe'); // absent when the run used coarse fills
  });

  it('omits the block entirely when no broker snapshot is present', () => {
    const html = renderSummary(makeSummary(undefined));
    expect(html).toContain('Risk &amp; Capital');
    expect(html).not.toContain('Candle Price');
    expect(html).not.toContain('Slippage');
  });

  it('renders effective strategy, position, fill, margin, stop-out, swaps and currency rows', () => {
    const html = renderSummary(makeSummary({
      spread: 0, slippage: 0, candlePrice: 'mid', leverage: 100,
      currency: 'USD', feeModel: 'none', feeRate: null, fillTimeframe: null,
      executionStrategy: 'bar-match-hedging', positionModel: 'netting', fillModel: 'bar-wake',
      marginModel: 'simple', stopOutLevel: 50, swapMode: 'money', swapLong: -30, swapShort: -12,
    }));
    expect(html).toContain('>Strategy<');
    expect(html).toContain('Bar match — hedging');
    expect(html).toContain('>Position<');
    expect(html).toContain('Netting');
    expect(html).toContain('>Fill Model<');
    expect(html).toContain('Bar wake');
    expect(html).toContain('>Margin<');
    expect(html).toContain('Simple');
    expect(html).toContain('>Stop-out<');
    expect(html).toContain('50.0%');
    expect(html).toContain('>Swaps<');
    expect(html).toContain('Money');
    expect(html).toContain('>Currency<');
  });

  it('omits the new axis rows for a legacy broker snapshot', () => {
    const html = renderSummary(makeSummary({
      spread: 0, slippage: 0, candlePrice: 'mid', leverage: 100,
      currency: 'USD', feeModel: 'default', feeRate: null, fillTimeframe: null,
    }));
    expect(html).not.toContain('>Strategy<');
    expect(html).not.toContain('>Position<');
    expect(html).not.toContain('>Fill Model<');
    expect(html).not.toContain('>Margin<');
    expect(html).not.toContain('>Swaps<');
  });
});

describe('ReportPane empty-state copy', () => {
  const renderEmpty = (runState: ReportRunState) =>
    renderToStaticMarkup(<ReportPane summary={null} onEditCode={() => {}} hasCode runState={runState} />);

  it('does not ask for Run1 after a successful indicator run', () => {
    const html = renderEmpty('ok');
    expect(html).toContain('ran as an indicator');
    expect(html).not.toContain('press Run1');
  });

  it('points at the console after a failed run', () => {
    expect(renderEmpty('failed')).toContain('The last run failed');
  });

  it('keeps the original hint before any run', () => {
    expect(renderEmpty('never')).toContain('No backtest report yet');
  });
});

describe('report overview and charts', () => {
  it('filters closed trades and sorts by exit or realized P&L without mutating the report', () => {
    const trades: NonNullable<LabsReportModel['closedTrades']> = [
      { ticket: 1, entryId: 'one', direction: 'buy', entryPrice: 100, exitPrice: 110,
        qty: 2, closeQty: 1, entryBar: 0, exitBar: 4, entryTime: 1700000000, exitTime: 1700000400,
        pnl: 9, grossPnl: 10, commission: 1, status: 'closed', seqId: 1 },
      { ticket: 2, entryId: 'two', direction: 'sell', entryPrice: 100, exitPrice: 105,
        qty: 1, entryBar: 1, exitBar: 8, pnl: -5, grossPnl: -5, commission: 0, status: 'closed', seqId: 2 },
    ];
    expect(selectClosedTrades(trades, 'all', 'latest').map(t => t.ticket)).toEqual([2, 1]);
    expect(selectClosedTrades(trades, 'all', 'earliest').map(t => t.ticket)).toEqual([1, 2]);
    expect(selectClosedTrades(trades, 'all', 'highest-pnl').map(t => t.ticket)).toEqual([1, 2]);
    expect(selectClosedTrades(trades, 'all', 'lowest-pnl').map(t => t.ticket)).toEqual([2, 1]);
    expect(selectClosedTrades(trades, 'buy', 'latest').map(t => t.ticket)).toEqual([1]);
    expect(selectClosedTrades(trades, 'sell', 'latest').map(t => t.ticket)).toEqual([2]);
    expect(trades.map(t => t.ticket)).toEqual([1, 2]);
    const html = renderSummary({ ...makeSummary(), closedTrades: trades });
    expect(html).toContain('2 of 2');
    expect(html).toContain('Closed quantity');
    expect(html).toContain('+9.00');
    expect(html).toContain('-5.00');
    expect(html).toContain('Bar 8');
  });

  it('tracks peak-to-trough drawdown independently for floating and realized equity', () => {
    const curve = [
      { time: 1700000000, equity: 99, netProfit: 0 },
      { time: 1700000100, equity: 110, netProfit: 4 },
      { time: 1700000300, equity: 95, netProfit: 3 },
      { time: 1700000400, equity: 103, netProfit: 3 },
    ];
    const points = buildReportSeries(curve, 100);
    expect(points.map(point => point.floatingDrawdown)).toEqual([-1, 0, -15, -7]);
    expect(points.map(point => point.realizedDrawdown)).toEqual([0, 0, -1, -1]);
    const html = renderSummary({ ...makeSummary(), equityCurve: curve, endOfDataAutoCloseCount: 1 });
    expect(html).toContain('First sample');
    expect(html).toContain('Highest equity');
    expect(html).toContain('Lowest equity');
    expect(html).toContain('Recorded under the old end-of-data policy: the simulator force-closed 1 position');
  });

  it('keeps the equity chart available when no trades close', () => {
    const html = renderSummary({
      ...makeSummary(), totalTrades: 0, closedTrades: [],
      equityCurve: [{ time: 1700000000, equity: 100000, netProfit: 0 }],
    });
    expect(html).toContain('No closed trades.');
    expect(html).toContain('Backtest equity and drawdown');
    expect(html).toContain('Annualised ratios need at least one closed trade.');
  });

  it('makes report section targets focusable for the section links', () => {
    const html = renderSummary(makeSummary());
    expect(html).toContain('aria-label="Report sections"');
    expect(html.match(/<div id="[^"]*-(overview|trades|details)" tabindex="-1"/g)).toHaveLength(3);
  });
});

describe('ReportPane open positions', () => {
  it('renders open positions and floating P&L separately from closed trades', () => {
    const html = renderSummary({
      ...makeSummary(), totalTrades: 0, closedTrades: [],
      openPnl: 12.5, openSwap: -1.25, openCommission: 0.5, openPositionCount: 1,
      openTrades: [{
        ticket: 7, entryId: 'lot-1', direction: 'buy', qty: 2, symbol: 'XAUUSD',
        entryPrice: 100, markPrice: 106.25, openPnl: 12.5, swap: -1.25, commission: 0.5,
        entryTime: 1700000000,
      } as unknown as NonNullable<LabsReportModel['openTrades']>[number]],
    });
    expect(html).toContain('Open positions');
    expect(html).toContain('Mark price');
    expect(html).toContain('+12.50');
    expect(html).toContain('lot-1');
    expect(html).toContain('Long');
    expect(html).not.toContain('Recorded under the old end-of-data policy');
  });
});

function makeManifest() {
  return buildRunRecord({
    id: 'r1', scope: 'test', seq: 1, reason: 'run1',
    startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z',
    code: 'mode({ type: "backtest" })',
    selection: { symbol: 'XAUUSD', timeframe: '15m', datasource: 'feed' },
    requestedWindow: { preset: 'bars:500', selection: { kind: 'bars', bars: 500 } },
    inputs: {}, series: null, report: makeSummary(), errorCount: 0, executionTimeMs: 12, status: 'ok',
  }).manifest;
}

describe('ReportPane historical run', () => {
  it('shows the historical banner, restore action and manifest details for a summary run', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        onRestoreRun={() => {}}
      />,
    );
    expect(html).toContain('Historical run · ok');
    expect(html).toContain('Restore this run');
    expect(html).toContain('qs-run-history-banner');
    expect(html).toContain('Run manifest');
    expect(html).toContain('bars:500');
    expect(html).toContain('Trade details are unavailable for this report.');
    // Metrics-only summary: no stored equity curve, so no chart section.
    expect(html).not.toContain('Backtest equity and drawdown');
  });

  it('shows a historical failed placeholder with the failure reason and restore', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={null}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="failed"
        failureReason="parse error"
        onRestoreRun={() => {}}
      />,
    );
    expect(html).toContain('This run failed: parse error');
    expect(html).toContain('Restore this run');
    expect(html).not.toContain('The last run failed');
  });
});

describe('ReportPane historical artifacts, tail and notes', () => {
  it('says artifacts are loading while the lazy load is in flight', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        artifactsState="loading"
        onRestoreRun={() => {}}
      />,
    );
    expect(html).toContain('loading equity curve and trades');
    expect(html).not.toContain('not stored');
  });

  it('drops the not-stored wording once artifacts are loaded', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        artifactsState="loaded"
        onRestoreRun={() => {}}
      />,
    );
    expect(html).toContain('trade locate is disabled (the chart shows the live window)');
    expect(html).not.toContain('not stored');
  });

  it('renders a merged historical report with charts and trades', () => {
    const report: LabsReportModel = {
      ...makeSummary(), totalTrades: 0,
      equityCurve: [{ time: 1700000000, equity: 100000, netProfit: 0 }],
      closedTrades: [],
    };
    const artifacts = buildRunArtifacts('r1', report, [], 'ok')!;
    const merged = mergeArtifacts(stripArtifacts(report), artifacts)!;
    const html = renderToStaticMarkup(
      <ReportPane
        summary={merged}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        artifactsState="loaded"
      />,
    );
    expect(html).toContain('Backtest equity and drawdown');
    expect(html).toContain('No trades closed in this run.');
  });

  it('renders a console tail for a failed historical run', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={null}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="failed"
        failureReason="parse error"
        onRestoreRun={() => {}}
        consoleTail={[{ line: 'boom', level: 'error' }, { line: 'trace', level: 'info' }]}
      />,
    );
    expect(html).toContain('qs-report-console-tail');
    expect(html).toContain('Console (last 2 lines)');
    expect(html).toContain('boom');
    expect(html).toContain('qs-report-console-tail-error');
  });

  it('shows an editable notes box and falls back to a read-only note', () => {
    const editable = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        note="keep an eye on spread"
        onNoteSave={() => {}}
      />,
    );
    expect(editable).toContain('aria-label="Run note"');
    expect(editable).toContain('Save note');
    expect(editable).toContain('keep an eye on spread');
    const readOnly = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        note="read me"
      />,
    );
    expect(readOnly).toContain('qs-run-note-text');
    expect(readOnly).not.toContain('aria-label="Run note"');
  });
});

describe('ReportPane Save Run', () => {
  it('offers Save Run on a live ok result when ready', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        saveState="ready"
        onSaveRun={() => {}}
      />,
    );
    expect(html).toContain('qs-report-save-row');
    expect(html).toContain('>Save Run<');
    expect(html).not.toContain('disabled=""');
  });

  it('shows Saved and disables the button after saving', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        saveState="saved"
        onSaveRun={() => {}}
      />,
    );
    expect(html).toContain('>Saved<');
    expect(html).not.toContain('>Save Run<');
    expect(html).toContain('disabled=""');
  });

  it('hides Save Run when nothing is savable or no handler is given', () => {
    const none = renderToStaticMarkup(
      <ReportPane summary={makeSummary()} onEditCode={() => {}} hasCode saveState="none" onSaveRun={() => {}} />,
    );
    expect(none).not.toContain('Save Run');
    const noHandler = renderToStaticMarkup(
      <ReportPane summary={makeSummary()} onEditCode={() => {}} hasCode saveState="ready" />,
    );
    expect(noHandler).not.toContain('Save Run');
  });

  it('never shows Save Run on a historical run', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={makeSummary()}
        onEditCode={() => {}}
        hasCode
        manifest={makeManifest()}
        historicalStatus="ok"
        saveState="ready"
        onSaveRun={() => {}}
      />,
    );
    expect(html).not.toContain('Save Run');
  });

  it('offers Save Run on a live failed result', () => {
    const html = renderToStaticMarkup(
      <ReportPane
        summary={null}
        onEditCode={() => {}}
        hasCode
        runState="failed"
        saveState="ready"
        onSaveRun={() => {}}
      />,
    );
    expect(html).toContain('The last run failed');
    expect(html).toContain('Save Run');
  });
});
