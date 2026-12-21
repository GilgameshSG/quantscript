import { describe, it, expect } from 'vitest';
import { FrameModel } from '../src/frame-model.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

// Issue #75: same-timestamp completion / updateCandles left the dataframe stale.
// Issue #76: forwardtest batch grouping changed fills because every re-execution
// cleared legitimately pending orders/brackets.

const T0 = 1700000000;

function mkBar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 101, low: 99, close: 100, volume: 2, incomplete: true, ...overrides };
}

function mkSeries(candles: Candle[]): CandleSeries {
  return {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    fetchTime: T0,
    candles,
  };
}

describe('FrameModel live-edge dataframe sync (issue #75)', () => {
  it('same-timestamp completion updates the dataframe row in place', () => {
    const m = new FrameModel();
    m.setCandles(mkSeries([mkBar()]));
    m.appendCandles([mkBar({ high: 105, close: 105, volume: 8, incomplete: false })]);

    const df = m.input.dataframe!;
    expect(df.length).toBe(1);
    expect([df.getValue('close', 0), df.getValue('incomplete', 0), df.getValue('volume', 0)])
      .toEqual([105, 0, 8]);
    expect([df.getValue('high', 0), df.getValue('open', 0), df.getValue('low', 0)])
      .toEqual([105, 100, 99]);
  });

  it('same-timestamp completion plus a new bar keeps both rows correct', () => {
    const m = new FrameModel();
    m.setCandles(mkSeries([mkBar()]));
    m.appendCandles([
      mkBar({ close: 105, incomplete: false }),
      mkBar({ time: T0 + 3600, close: 106, incomplete: true }),
    ]);

    const df = m.input.dataframe!;
    expect(df.length).toBe(2);
    expect(df.getValue('close', 0)).toBe(105);
    expect(df.getValue('incomplete', 0)).toBe(0);
    expect(df.getValue('close', 1)).toBe(106);
  });

  it('updateCandles rebuilds dataframe values and row count', () => {
    const m = new FrameModel();
    m.setCandles(mkSeries([mkBar()]));
    m.updateCandles([
      mkBar({ close: 105, volume: 8, incomplete: false }),
      mkBar({ time: T0 + 3600, close: 106 }),
    ]);

    const df = m.input.dataframe!;
    expect(df.length).toBe(2);
    expect([df.getValue('close', 0), df.getValue('incomplete', 0), df.getValue('volume', 0)])
      .toEqual([105, 0, 8]);
    expect(df.getValue('close', 1)).toBe(106);
  });

  it('appending only new bars still extends the dataframe', () => {
    const m = new FrameModel();
    m.setCandles(mkSeries([mkBar({ incomplete: false })]));
    m.appendCandles([mkBar({ time: T0 + 3600, close: 106 })]);

    const df = m.input.dataframe!;
    expect(df.length).toBe(2);
    expect(df.getValue('close', 0)).toBe(100);
    expect(df.getValue('close', 1)).toBe(106);
  });
});

// ── Issue #76: forwardtest incremental appends ─────────────────────────────────

const CODE = 'mode({type:"forwardtest",script_name:"split"});broker({adapter:"sim",config:{initial_capital:10000,fill_model:"bar-touch",fee_model:"none"}});event.onCandle((c)=>{if(c.close==101)trade.buy({symbol:"BTCUSDT",qty:1,stopLoss:98,takeProfit:102});});';

function ftBar(i: number, close = 100): Candle {
  return { time: T0 + 3600 * i, open: 100, high: Math.max(101, close), low: Math.min(99, close), close, volume: 5 };
}

function ftSeries(candles: Candle[]): CandleSeries {
  return {
    instrument: { symbol: 'BTCUSDT', displayName: 'Test', assetClass: 'CRYPTO' },
    timeframe: '1h',
    source: 'test',
    fetchTime: T0,
    candles,
  };
}

async function makeForwardtestInterpreter(): Promise<QuantScriptInterpreter> {
  const e = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
  e.updateCode(CODE);
  await e.loadCandles(ftSeries([ftBar(0), ftBar(1), ftBar(2), ftBar(3)]));
  return e;
}

describe('forwardtest batch grouping (issue #76)', () => {
  for (const groups of [[3], [2, 1], [1, 1, 1]]) {
    it(`candles appended as ${JSON.stringify(groups)} fill the entry and honor the stop`, async () => {
      const e = await makeForwardtestInterpreter();
      const input = [ftBar(4, 101), ftBar(5), ftBar(6, 97)];
      for (const n of groups) {
        await e.appendCandles(input.splice(0, n));
      }
      const s = e.exportState().trading!;
      expect(s.openTrades).toHaveLength(0);
      expect(s.closedTrades).toHaveLength(1);
      expect(s.pendingExits).toHaveLength(0);
      expect(s.cash).toBeCloseTo(9998, 10);

      // #94: replay must not mark earlier candles with the current position.
      expect(s.equityHistory.map(p => p.barIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(s.equityHistory[4]).toMatchObject({ equity: 10000, positionSize: 0 });
      expect(s.equityHistory[5].positionSize).toBe(1);
      expect(s.equityHistory[6].drawdown).toBeCloseTo(2, 10);
    });
  }

  it('bracket exits survive an append that does not trigger them', async () => {
    const e = await makeForwardtestInterpreter();
    await e.appendCandles([ftBar(4, 101), ftBar(5)]); // entry fills @ 100
    let s = e.exportState().trading!;
    expect(s.openTrades).toHaveLength(1);
    expect(s.pendingExits).toHaveLength(2); // SL + TP armed

    await e.appendCandles([ftBar(6, 99)]); // low 99 > SL 98: nothing triggers
    s = e.exportState().trading!;
    expect(s.openTrades).toHaveLength(1);
    expect(s.pendingExits).toHaveLength(2);
  });

  it('full data reload clears pending orders instead of duplicating them', async () => {
    const e = await makeForwardtestInterpreter();
    await e.appendCandles([ftBar(4, 101)]); // buy placed, fills on the next bar
    expect(e.exportState().trading!.pendingOrders).toHaveLength(1);

    await e.loadCandles(ftSeries([ftBar(0), ftBar(1), ftBar(2), ftBar(3), ftBar(4, 101)]));
    expect(e.exportState().trading!.pendingOrders).toHaveLength(1);
  });
});

describe('forwardtest resume (issue #108)', () => {
  it('restored pending exits survive the first setup cycle and close on the stop', async () => {
    const bars = [ftBar(0), ftBar(1, 101), ftBar(2), ftBar(3), ftBar(4, 97)];

    let e = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    e.updateCode(CODE);
    await e.loadCandles(ftSeries([bars[0]]));
    await e.appendCandles([bars[1], bars[2]]); // entry fills on bar 2, SL + TP armed
    expect(e.exportState().trading!.pendingExits).toHaveLength(2);

    const saved = JSON.parse(JSON.stringify(e.exportState()));
    e = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    e.updateCode(CODE);
    e.importState(saved);
    e.getFrameModel().setCandles(ftSeries(bars.slice(0, 3)));
    expect(e.exportState().trading!.pendingExits).toHaveLength(2);

    await e.appendCandles([bars[3]]); // flat candle: brackets must survive setup
    let s = e.exportState().trading!;
    expect(s.pendingExits).toHaveLength(2);
    expect(s.openTrades).toHaveLength(1);

    await e.appendCandles([bars[4]]); // low 97 reaches the stop at 98
    s = e.exportState().trading!;
    expect(s.pendingExits).toHaveLength(0);
    expect(s.openTrades).toHaveLength(0);
    expect(s.closedTrades).toHaveLength(1);
    expect(s.closedTrades[0].exitPrice).toBe(98);
  });
});

describe('backtest re-execution still clears stale pendings', () => {
  it('triggerExecution does not duplicate a pending market order', async () => {
    const e = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
    e.updateCode('candles({symbol:"BTCUSDT",resolution:"1h"});' + CODE.replace('type:"forwardtest"', 'type:"backtest"'));
    await e.loadCandles(ftSeries([ftBar(0), ftBar(1), ftBar(2), ftBar(3), ftBar(4, 101)]));
    expect(e.exportState().trading!.pendingOrders).toHaveLength(1);

    await e.triggerExecution();
    expect(e.exportState().trading!.pendingOrders).toHaveLength(1);
  });
});