import { describe, it, expect } from 'vitest';
import { parse, extractSimEngineConfigFromBrokerDecl, registerSymbols } from '@quantscript/lang';
import type { Candle, CandleSeries } from '@quantscript/lang';
import {
  LabsExecutionCore,
  sanitizeAstForLabs,
  resolveLabsMode,
} from './execution-core';
import { overrideToForm, formToOverride } from './broker-config';

// Synthetic fixture symbol the tests trade. Registered in the host layer so it
// survives the per-run resetUserSymbols() that the symbol boundary performs.
registerSymbols({
  TEST: {
    point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
    lotStep: 0.01, minLot: 0.01, maxLot: 100_000,
    currencyBase: 'USD', currencyProfit: 'USD', currencyMargin: 'USD',
    defaultSpread: 10,
  },
});

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume: 1000 + i * 10 });
    price = close;
  }
  return bars;
}

function makeSeries(bars: Candle[]): CandleSeries {
  return {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'equity' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
}

/** Collects the core's console queue so assertions can read emitted lines. */
function makeCore() {
  const lines: { line: string; level: string }[] = [];
  const core = new LabsExecutionCore((line, level) => lines.push({ line, level }));
  return { core, lines };
}

const INDICATOR = `
  let p = input.int(14, "Period", 1, 100);
  console.log("P=" + p);
  event.onCandle((frame) => { chart.plot(frame.close, "Close"); });
`;

const STRATEGY = `
  mode({ mode_type: 'backtest', script_name: 'core-test' });
  candles({ symbol: "TEST", resolution: "1h", bars: 20 });
  event.onCandle((frame) => {
    if (candleIndex == 5) { trade.buy({ symbol: "TEST", qty: 1 }); }
  });
`;

describe('resolveLabsMode', () => {
  it('downgrades forwardtest and live to backtest', () => {
    expect(resolveLabsMode('live')).toBe('backtest');
    expect(resolveLabsMode('forwardtest')).toBe('backtest');
    expect(resolveLabsMode('backtest')).toBe('backtest');
  });
  it('keeps indicator (and no mode) as indicator', () => {
    expect(resolveLabsMode('indicator')).toBe('indicator');
    expect(resolveLabsMode(undefined)).toBe('indicator');
    expect(resolveLabsMode('')).toBe('indicator');
  });
});

describe('sanitizeAstForLabs', () => {
  it('strips broker/data declarations and keeps a candles placeholder', () => {
    const source = `
      mode({ type: "backtest" });
      broker({ config: { allocated_capital: 5000 } });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onCandle((f) => { chart.plot(f.close, "C"); });
    `;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const sanitized = sanitizeAstForLabs(ast!);
    expect(sanitized.brokerDecls).toEqual([]);
    expect(sanitized.dataLoadCalls).toEqual([]);
    expect(sanitized.candlesDecls?.length).toBeGreaterThan(0);
  });

  it('keeps broker() when asked, so settings the form does not cover still apply', () => {
    const { ast } = parse(`
      mode({ type: "backtest" });
      broker({ config: { swap_long: -30 } });
      event.onCandle((f) => { chart.plot(f.close, "C"); });
    `);
    const sanitized = sanitizeAstForLabs(ast!, { keepBrokerDecls: true });
    expect(sanitized.brokerDecls).toHaveLength(1);
  });

  it('injects a placeholder candles declaration when none exists', () => {
    const { ast } = parse(`event.onCandle((f) => { chart.plot(f.close, "C"); });`);
    const sanitized = sanitizeAstForLabs(ast!);
    expect(sanitized.candlesDecls).toEqual([{ type: 'CandlesDeclaration', args: [] }]);
  });
});

describe('LabsExecutionCore.run', () => {
  it('reports a parse error without executing', async () => {
    const { core, lines } = makeCore();
    const result = await core.run('this is not valid quantscript (((');
    expect(result.ok).toBe(false);
    expect(result.status).toBe('parse error');
    expect(lines.some(l => l.level === 'error')).toBe(true);
    expect(core.hasCachedAst()).toBe(false);
  });

  it('downgrades a live mode declaration and notifies the console', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(`
      mode({ type: "live" });
      event.onCandle((f) => { chart.plot(f.close, "C"); });
    `);
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line.includes('overridden by labs — running as backtest'))).toBe(true);
  });

  it('errors loudly when no candles are loaded', async () => {
    const { core, lines } = makeCore();
    const result = await core.run(INDICATOR);
    expect(result.ok).toBe(false);
    expect(result.status).toBe('error');
    expect(lines.some(l => l.line.includes('No candles available'))).toBe(true);
  });

  it('builds a strategy report at execution end', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(STRATEGY);
    expect(result.ok).toBe(true);
    expect(core.hasCachedAst()).toBe(true);

    const payload = core.buildEndPayload('run1');
    expect(payload.reason).toBe('run1');
    expect(payload.metadata?.mode).toBe('strategy');
    expect(payload.report).not.toBeNull();
    expect(payload.report?.executionTimeMs).toBe(payload.executionTimeMs);
    expect(payload.trades.length).toBeGreaterThan(0);
    expect(payload.journalEventCount).toBeGreaterThan(0);
    expect(payload.hasCachedAst).toBe(true);
    expect(payload.errorCount).toBe(0);
    // Snapshots stay in the journal but never echo as console lines.
    expect(lines.every(l => !l.line.startsWith('account.snapshot'))).toBe(true);
  });

  it('produces no report for an indicator run', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    await core.run(INDICATOR);
    const payload = core.buildEndPayload('run1');
    expect(payload.report).toBeNull();
  });

  it('defaults omitted order symbols to the chart symbol', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(`
      mode({ mode_type: 'backtest', script_name: 'core-test' });
      event.onCandle((frame) => {
        if (candleIndex == 5) { trade.buy({ qty: 1, comment: 'no-symbol' }); }
      });
    `);
    expect(result.ok).toBe(true);
    const payload = core.buildEndPayload('run1');
    expect(payload.errorCount).toBe(0);
    expect(payload.trades.length).toBeGreaterThan(0);
    expect(payload.trades[0].tradeId).toBeTruthy();
    expect(lines.some(l => l.line.includes('missing required field'))).toBe(false);
    const report = payload.report!;
    expect(report.equityCurve).toHaveLength(20);
    expect(report.equityCurve?.[0].time).toBe(1700000000);
    expect(report.equityCurve?.at(-1)?.equity).toBe(report.finalEquity);
    expect(report.closedTrades).toHaveLength(report.totalTrades);
    expect(report.closedTrades).toHaveLength(0);
    expect(report.openTrades).toHaveLength(1);
    expect(report.openTrades?.[0]).toMatchObject({
      direction: 'buy', entryTime: 1700000000 + 6 * 3600,
    });
    expect(report.openPositionCount).toBe(1);
    expect(report.endOfDataAutoCloseCount).toBe(0);
  });
});

describe('LabsExecutionCore overrides', () => {
  it('re-executes the cached AST with an applied override', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    await core.run(INDICATOR);
    expect(lines.some(l => l.line === 'P=14')).toBe(true);

    // Overrides are keyed by the registered input id (as the inputs panel does).
    const id = core.buildEndPayload('run1').inputDefinitions[0].id;
    lines.length = 0;
    const result = await core.applyOverrides({ [id]: 42 });
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line === 'P=42')).toBe(true);
  });

  it('primes overrides without executing', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    core.primeOverrides({ input_int_1: 42 });
    expect(lines).toHaveLength(0);
    expect(core.hasCachedAst()).toBe(false);

    // The primed override is honored by the first run.
    await core.run(INDICATOR);
    expect(lines.some(l => l.line === 'P=42')).toBe(true);
  });
});

describe('LabsExecutionCore prepend', () => {
  it('does not auto-execute on prepend (auto-execute is off)', async () => {
    const { core, lines } = makeCore();
    const bars = generateBars(20);
    await core.setCandles(makeSeries(bars));
    await core.run(INDICATOR);
    expect(core.hasCachedAst()).toBe(true);

    lines.length = 0;
    const older: Candle[] = [
      { time: bars[0].time - 3600, open: 99, high: 100, low: 98, close: 99.5, volume: 1 },
    ];
    await core.prependCandles(older);
    // No re-execution: the script's top-level console marker must not reappear.
    expect(lines.some(l => l.line === 'P=14')).toBe(false);
    expect(core.getFrameModel().input.series?.candles.length).toBe(21);

    // Explicit re-execute recomputes over the extended window.
    lines.length = 0;
    const result = await core.reexecute();
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line === 'P=14')).toBe(true);
  });
});

describe('candles() declaration rules', () => {
  it('honors a matching declaration and notes the ignored window', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(STRATEGY); // declares TEST / 1h / bars 20
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line.includes('symbol / timeframe honored'))).toBe(true);
    expect(lines.some(l => l.line.includes('window (bars / from / to) ignored'))).toBe(true);
    expect(lines.some(l => l.line.includes('window control (date range / bar presets)'))).toBe(true);
  });

  it('refuses to run when the loaded symbol mismatches the declaration', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20))); // TEST / 1h
    const result = await core.run(`
      mode({ type: "backtest" });
      candles({ symbol: "OTHER", resolution: "1h" });
      event.onCandle((f) => { chart.plot(f.close, "C"); });
    `);
    expect(result.ok).toBe(false);
    expect(result.status).toBe('error');
    expect(lines.some(l => l.level === 'error' && l.line.includes('candles() declares OTHER (1h)'))).toBe(true);
    expect(core.hasCachedAst()).toBe(false);
  });

  it('refuses to run when the loaded timeframe mismatches the declaration', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20))); // TEST / 1h
    const result = await core.run(`
      candles({ symbol: "TEST", resolution: "5m" });
      event.onCandle((f) => { chart.plot(f.close, "C"); });
    `);
    expect(result.ok).toBe(false);
    expect(lines.some(l => l.level === 'error' && l.line.includes('candles() declares TEST (5m)'))).toBe(true);
  });

  it('notes an ignored adapter and uses the first of multiple declarations', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(`
      candles({ symbol: "TEST", resolution: "1h", adapter: "demotrader.net" });
      candles({ symbol: "OTHER", resolution: "5m" });
      event.onCandle((f) => { chart.plot(f.close, "C"); });
    `);
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line.includes('adapter "demotrader.net" ignored'))).toBe(true);
    expect(lines.some(l => l.line.includes('multiple candles() declarations'))).toBe(true);
  });

  it('leaves the toolbar in charge when no candles() is declared', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(INDICATOR);
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line.includes('candles()'))).toBe(false);
  });
});

describe('Sim Broker config override', () => {
  it('captures effective inputs and simulator settings independently for each run', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    core.setBrokerConfigOverride({ initialCapital: 50_000 });
    await core.run(`${STRATEGY}\nlet size = input.int(2, "Size", 1, 10);`);
    const first = structuredClone(core.buildEndPayload('run1').report!);
    const id = core.buildEndPayload('run1').inputDefinitions[0].id;
    core.setBrokerConfigOverride({ initialCapital: 60_000 });
    await core.applyOverrides({ [id]: 4 });
    const next = core.buildEndPayload('inputs').report!;
    expect(first.runParameters).toMatchObject({ source: 'test', inputs: { Size: 2 }, simulator: { initialCapital: 50_000 } });
    expect(next.runParameters).toMatchObject({ source: 'test', inputs: { Size: 4 }, simulator: { initialCapital: 60_000 } });
    expect(next.startTime).toBe(first.startTime);
    expect(next.endTime).toBe(first.endTime);
  });

  it('applies the override on Run1 and reports the effective capital', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    core.setBrokerConfigOverride({ initialCapital: 50_000 });
    const result = await core.run(STRATEGY);
    expect(result.ok).toBe(true);
    expect(core.buildEndPayload('run1').report?.initialCapital).toBe(50_000);
  });

  it('persists across inputs re-execution and history re-execution', async () => {
    const { core } = makeCore();
    const bars = generateBars(20);
    await core.setCandles(makeSeries(bars));
    core.setBrokerConfigOverride({ initialCapital: 50_000 });
    await core.run(STRATEGY);

    const inputs = await core.applyOverrides({});
    expect(inputs.ok).toBe(true);
    expect(core.buildEndPayload('inputs').report?.initialCapital).toBe(50_000);

    await core.prependCandles([
      { time: bars[0].time - 3600, open: 99, high: 100, low: 98, close: 99.5, volume: 1 },
    ]);
    const history = await core.reexecute();
    expect(history.ok).toBe(true);
    expect(core.buildEndPayload('history').report?.initialCapital).toBe(50_000);
  });

  it('clearing with null restores simulator defaults', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    core.setBrokerConfigOverride({ initialCapital: 50_000 });
    await core.run(STRATEGY);
    core.setBrokerConfigOverride(null);
    await core.run(STRATEGY);
    expect(core.buildEndPayload('run1').report?.initialCapital).toBe(100_000);
  });
});

describe('broker() settings the Sim Broker form does not cover', () => {
  // 72 hourly bars span three day rollovers; the position is held throughout.
  const SWAP_STRATEGY = `
    mode({ mode_type: 'backtest', script_name: 'swap-test' });
    broker({ adapter: 'sim', config: { swap_mode: 'money', swap_long: -30, swap_short: -30 } });
    candles({ symbol: "TEST", resolution: "1h", bars: 72 });
    event.onCandle((frame) => {
      if (candleIndex == 1) { trade.buy({ symbol: "TEST", qty: 1 }); }
    });
  `;

  it('charges swaps declared in broker() — parity with the CLI', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(72)));
    expect((await core.run(SWAP_STRATEGY)).ok).toBe(true);
    expect(core.buildEndPayload('run1').report?.openSwap).toBeLessThan(0);
  });

  it('still lets the form override win for the fields it covers', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(72)));
    core.setBrokerConfigOverride({ initialCapital: 50_000 });
    expect((await core.run(SWAP_STRATEGY)).ok).toBe(true);
    const report = core.buildEndPayload('run1').report;
    expect(report?.initialCapital).toBe(50_000);
    expect(report?.openSwap).toBeLessThan(0); // script swaps survive the override
  });

  it('runs on the form settings when broker() cannot be extracted', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(`
      mode({ mode_type: 'backtest', script_name: 'bad-broker' });
      broker({ adapter: 'sim', config: { commission: 5 } });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onCandle((frame) => { if (candleIndex == 5) { trade.buy({ symbol: "TEST", qty: 1 }); } });
    `);
    expect(result.ok).toBe(true);
    expect(core.buildEndPayload('run1').report).not.toBeNull();
    expect(lines.some(l => l.level === 'error')).toBe(false);
  });
});

describe('pristine broker seed parity (schema-driven form)', () => {
  const MAKER_TAKER = `
    mode({ mode_type: 'backtest', script_name: 'fee-preserve' });
    broker({ adapter: 'sim', config: { fee_model: 'maker-taker', maker_fee: 0.002, taker_fee: 0.004 } });
    candles({ symbol: "TEST", resolution: "1h", bars: 20 });
    event.onCandle((frame) => {
      if (candleIndex == 5) { trade.buy({ symbol: "TEST", qty: 1 }); }
    });
  `;

  it('preserves script maker-taker fees when the form is pristine (no override)', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    expect((await core.run(MAKER_TAKER)).ok).toBe(true);
    const report = core.buildEndPayload('run1').report;
    expect(report?.broker?.feeModel).toBe('maker-taker');
    expect(report?.openCommission).toBeGreaterThan(0);
  });

  it('a seeded form edit keeps maker-taker fees (no lossy round-trip)', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const { ast } = parse(MAKER_TAKER);
    const cfg = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    const form = overrideToForm(cfg);
    expect(form.fee_model).toBe('maker-taker');
    core.setBrokerConfigOverride(formToOverride({ ...form, initial_capital: 50_000 }));
    expect((await core.run(MAKER_TAKER)).ok).toBe(true);
    const report = core.buildEndPayload('run1').report;
    expect(report?.initialCapital).toBe(50_000);
    expect(report?.broker?.feeModel).toBe('maker-taker');
    expect(report?.openCommission).toBeGreaterThan(0);
  });

  it('pristine labs run config matches raw broker() extraction', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const { ast } = parse(MAKER_TAKER);
    const cfg = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect((await core.run(MAKER_TAKER)).ok).toBe(true);
    const report = core.buildEndPayload('run1').report;
    expect(report?.broker?.feeModel).toBe(cfg.executionOverrides?.fee_model);
  });

  it('buildEndPayload carries effective brokerAxes from the engine strategy', async () => {
    const { core } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const source = `broker({ adapter: 'sim', position_mode: 'netting', config: { fill_model: 'bar-wake' } });\n${STRATEGY}`;
    expect((await core.run(source)).ok).toBe(true);
    const payload = core.buildEndPayload('run1');
    expect(payload.brokerAxes).toMatchObject({
      strategyName: 'bar-match-hedging',
      position: 'netting',
      fill: 'bar-wake',
      fee: 'none',
      margin: 'simple',
    });
  });
});
describe('canonical symbol boundary', () => {
  it('exposes candles({ instruments }) definitions on the end payload', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(`
      mode({ mode_type: 'backtest', script_name: 'declared-symbol' });
      candles({
        symbol: "TEST", resolution: "1h", bars: 20,
        instruments: {
          TEST: {
            asset_class: "crypto", is_cfd: true,
            point: 0.01, digits: 2, contract_size: 100, tick_value: 1,
            lot_step: 0.01, min_lot: 0.01, max_lot: 100000,
            currency_profit: "USD",
          },
        },
      });
      event.onCandle((frame) => {
        if (candleIndex == 5) { trade.buy({ symbol: "TEST", qty: 1 }); }
      });
    `);
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line.includes('symbols declared in candles(): TEST'))).toBe(true);
    const payload = core.buildEndPayload('run1');
    expect(payload.declaredSymbols).toEqual([
      {
        symbol: 'TEST', contractSize: 100, point: 0.01, digits: 2,
        lotStep: 0.01, minLot: 0.01, maxLot: 100000, assetClass: 'crypto', isCfd: true,
      },
    ]);
  });

  it('exposes a based_on fork with its inherited mechanics', async () => {
    const { core, lines } = makeCore();
    await core.setCandles(makeSeries(generateBars(20)));
    const result = await core.run(`
      mode({ mode_type: 'backtest', script_name: 'forked-symbol' });
      candles({
        symbol: "TEST", resolution: "1h", bars: 20,
        instruments: { TEST: { based_on: "BTCUSD" } },
      });
      event.onCandle((frame) => {
        if (candleIndex == 5) { trade.buy({ symbol: "TEST", qty: 1 }); }
      });
    `);
    expect(result.ok).toBe(true);
    expect(lines.some(l => l.line.includes('symbols declared in candles(): TEST'))).toBe(true);
    const payload = core.buildEndPayload('run1');
    expect(payload.declaredSymbols).toEqual([
      {
        symbol: 'TEST', contractSize: 1, point: 0.01, digits: 2,
        lotStep: 0.01, minLot: 0.01, maxLot: 10000, assetClass: 'crypto', isCfd: true,
      },
    ]);
  });

  it('refuses an unknown tradable symbol with the catalog error', async () => {
    const { core, lines } = makeCore();
    const series = makeSeries(generateBars(20));
    series.instrument = { ...series.instrument, symbol: 'NOPE' };
    await core.setCandles(series);
    const result = await core.run(`
      mode({ mode_type: 'backtest', script_name: 'unknown-symbol' });
      candles({ symbol: "NOPE", resolution: "1h" });
      event.onCandle((frame) => { chart.plot(frame.close, "C"); });
    `);
    expect(result.ok).toBe(false);
    expect(result.status).toBe('error');
    expect(lines.some(l => l.level === 'error' && l.line.includes('Unknown symbol "NOPE"'))).toBe(true);
    expect(core.hasCachedAst()).toBe(false);
    expect(core.buildEndPayload('run1').declaredSymbols).toEqual([]);
  });
});
