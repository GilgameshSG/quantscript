// Run-boundary symbol resolution: an unknown tradable symbol stops the run with
// a clear error; a symbol declared in candles({ instruments }) runs with the
// declared contract mechanics.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import { QuantScriptUnknownSymbolError } from '../src/errors.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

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

async function runScript(source: string, symbol: string, lines: string[] = [], bars = generateBars(20)) {
  const interpreter = new QuantScriptInterpreter({
    log: (msg) => lines.push(msg),
    stdout: (msg) => {
      if (msg.startsWith('OBS_')) lines.push(msg);
    },
    journalMode: 'buffer',
  });
  const { ast, errors } = parse(source);
  expect(errors).toEqual([]);
  const series: CandleSeries = {
    instrument: { symbol, displayName: symbol, assetClass: 'unknown' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.setAutoExecute(false);
  interpreter.reset();
  await interpreter.loadCandles(series);
  interpreter.updateCode(source);
  await interpreter.executeWithDataFrame(ast!, new DataFrame(bars), bars, 0);
  return interpreter;
}

function backtestScript(symbol: string): string {
  return `
    mode({ type: 'backtest', script_name: 'unknown-symbol-test' });
    candles({ symbol: '${symbol}', resolution: '1h' });
    event.onCandle((frame) => {
      if (candleIndex == 5) { trade.buy({ symbol: '${symbol}', size: { lots: 1 } }); }
    });
  `;
}

describe('unknown symbol at the run boundary', () => {
  it('refuses a backtest that trades an unknown symbol', async () => {
    const lines: string[] = [];
    const err = await runScript(backtestScript('NOPE'), 'NOPE', lines).catch((e) => e);
    expect(err).toBeInstanceOf(QuantScriptUnknownSymbolError);
    const message = (err as Error).message;
    expect(message).toContain('Unknown symbol "NOPE"');
    expect(message).toContain('Known symbols:');
    expect(message).toContain('XAUUSD');
    expect(message).toContain('instruments: { NOPE: {');
    expect(lines.some((l) => l.includes('Unknown symbol "NOPE"'))).toBe(true);
  });

  it('suggests the closest catalog symbol for a near miss', async () => {
    const err = await runScript(backtestScript('XAUUS'), 'XAUUS').catch((e) => e);
    expect(err).toBeInstanceOf(QuantScriptUnknownSymbolError);
    expect((err as Error).message).toContain('Did you mean "XAUUSD"?');
  });

  it('lets an indicator script on an unknown symbol run (it trades nothing)', async () => {
    const lines: string[] = [];
    const interpreter = await runScript(
      `event.onCandle((frame) => { chart.plot(frame.close, "Close"); });`,
      'NOPE',
      lines,
    );
    expect(lines.some((l) => l.includes('Unknown symbol'))).toBe(false);
    expect(interpreter.getFrameModel().state.framesExecuted).toBeGreaterThan(0);
  });

  it('passes a catalogued symbol without any declaration', async () => {
    const interpreter = await runScript(backtestScript('XAUUSD'), 'XAUUSD');
    const trades = interpreter.getFrameModel().outputs.trades as Array<{ kind: string; qty?: number }>;
    const entry = trades.find((t) => t.kind === 'entry_filled');
    expect(entry?.qty).toBe(100); // catalog XAUUSD contract_size
  });
});

describe('script-declared symbol', () => {
  const XNO_SCRIPT = `
    mode({ type: 'backtest', script_name: 'declared-symbol-test' });
    candles({
      symbol: "XNOUSD", resolution: "1h",
      instruments: {
        XNOUSD: {
          asset_class: "crypto", is_cfd: true,
          point: 0.01, digits: 2, contract_size: 100, tick_value: 1,
          lot_step: 0.01, min_lot: 0.01, max_lot: 50,
          currency_profit: "USD",
        },
      },
    });
    event.onCandle((frame) => {
      if (candleIndex == 5) {
        console.log("OBS_CS " + trade.contractSize("XNOUSD"));
        trade.buy({ symbol: "XNOUSD", size: { lots: 1 } });
      }
    });
  `;

  it('runs with the declared contract mechanics', async () => {
    const lines: string[] = [];
    const interpreter = await runScript(XNO_SCRIPT, 'XNOUSD', lines);
    expect(lines).toContain('OBS_CS 100');
    const trades = interpreter.getFrameModel().outputs.trades as Array<{ kind: string; qty?: number }>;
    const entry = trades.find((t) => t.kind === 'entry_filled');
    expect(entry?.qty).toBe(100); // declared contract_size 100 × 1 lot
  });

  it('a declared symbol does not leak into the next run', async () => {
    await runScript(XNO_SCRIPT, 'XNOUSD');
    const err = await runScript(backtestScript('XNOUSD'), 'XNOUSD').catch((e) => e);
    expect(err).toBeInstanceOf(QuantScriptUnknownSymbolError);
  });

  it('a malformed definition stops the run before the engine is built', async () => {
    const lines: string[] = [];
    const bad = XNO_SCRIPT.replace('contract_size: 100', 'contract_size: -5');
    const err = await runScript(bad, 'XNOUSD', lines).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('Symbol definition "XNOUSD" is invalid');
    expect(lines.some((l) => l.includes('Symbol definition "XNOUSD" is invalid'))).toBe(true);
  });
});

describe('based_on fork', () => {
  const FORK_SCRIPT = `
    mode({ type: 'backtest', script_name: 'fork-symbol-test' });
    candles({
      symbol: "XNOUSD", resolution: "1h",
      instruments: { XNOUSD: { based_on: "BTCUSD" } },
    });
    event.onCandle((frame) => {
      if (candleIndex == 5) {
        console.log("OBS_CS " + trade.contractSize("XNOUSD"));
        trade.buy({ symbol: "XNOUSD", size: { lots: 2 } });
      }
    });
  `;

  it('runs a name-only fork with the parent mechanics', async () => {
    const lines: string[] = [];
    const interpreter = await runScript(FORK_SCRIPT, 'XNOUSD', lines);
    expect(lines).toContain('OBS_CS 1'); // BTCUSD contract_size 1
    const trades = interpreter.getFrameModel().outputs.trades as Array<{ kind: string; qty?: number }>;
    const entry = trades.find((t) => t.kind === 'entry_filled');
    expect(entry?.qty).toBe(2); // inherited contract_size 1 × 2 lots
  });

  it('a fork of an unknown parent stops the run before the engine is built', async () => {
    const lines: string[] = [];
    const bad = FORK_SCRIPT.replace('based_on: "BTCUSD"', 'based_on: "NOPE"');
    const err = await runScript(bad, 'XNOUSD', lines).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('"based_on" references "NOPE", which is not a known symbol');
  });
});
