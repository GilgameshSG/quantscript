// Regression tests for simulated order lifecycle events and state restore
// (#112, #113, #114, #117, #118). Each test mirrors the reporter's exact repro.

import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

const BASE = 1_736_150_400;

function series(candles: Candle[], timeframe = '1m'): CandleSeries {
  return {
    instrument: { symbol: 'XAUUSD', displayName: 'Gold', assetClass: 'COMMODITY' },
    timeframe,
    source: 'test',
    fetchTime: BASE,
    candles,
  } as CandleSeries;
}

function makeInterpreter(
  stdout?: (message: string) => void,
  log?: (message: string) => void,
): QuantScriptInterpreter {
  return new QuantScriptInterpreter({
    log: log ?? (() => {}),
    stdout,
    isAborted: () => false,
  });
}

describe('simulator event dispatcher regressions', () => {
  it('a filled limit order emits onFill and never onCancel (issue #112)', async () => {
    const lines: string[] = [];
    const e = makeInterpreter((s) => {
      if (s.startsWith('OBS_')) lines.push(s);
    });
    e.updateCode(`
mode({type:"forwardtest",script_name:"Limit"});
broker({adapter:"sim",config:{initial_capital:10000,fee_model:"none",fill_model:"bar-touch",spread:0,candle_price:"mid"}});
event.onCandle((c)=>{if(c.close==101)trade.buyLimit({symbol:"XAUUSD",qty:1,price:95});});
event.onCancel((o)=>{console.log("OBS_CANCEL "+o.id);});
event.onFill((f)=>{console.log("OBS_FILL "+f.price);});
`);
    const bars: Candle[] = [100, 101, 100, 100, 100].map((close, i) => ({
      time: BASE + i * 60, open: 100, high: 102, low: i === 3 ? 94 : 99, close, volume: 1,
    }));
    await e.loadCandles(series(bars.slice(0, 1)));
    await e.appendCandles(bars.slice(1));

    expect(lines).toEqual(['OBS_FILL 95']);
    expect((e.getFrameModel().outputs.trades as any[]).map(t => t.kind).join(',')).toBe('order_submitted,entry_filled');
    expect(e.exportState().trading.openTrades.length).toBe(1);
  });

  it('same-candle entry and exit produce distinct fill ids and both onFill calls (issue #113)', async () => {
    const lines: string[] = [];
    const e = makeInterpreter(
      s => lines.push(s),
      s => { if (/^(FILL|LIST) /.test(s)) lines.push(s); },
    );
    e.updateCode(`
mode({type:"backtest",script_name:"Two fills"});
candles({symbol:"XAUUSD",resolution:"5m",bars:3});
broker({adapter:"sim",config:{fill_model:"bar-touch",fill_timeframe:"1m",fee_model:"none",spread:0,candle_price:"mid"}});
event.onCandle((c)=>{
  if(c.time==1736150400) trade.buy({symbol:"XAUUSD",qty:1,takeProfit:105});
  if(c.time==1736151000){
    const a=trade.fills();
    console.log("LIST "+a.length+" "+a[0].id+" "+a[0].price+" "+a[1].id+" "+a[1].price);
  }
});
event.onFill((f)=>{console.log("FILL "+f.id+" "+f.price);});
`);
    const bar = (i: number, high = 100): Candle => ({
      time: BASE + 60 * i, open: 100, high, low: 100, close: 100, volume: 1,
    });
    e.setFillCandles(series(Array.from({ length: 15 }, (_, i) => bar(i, i === 7 ? 106 : 100)), '1m'));
    await e.loadCandles(series([bar(0), bar(5, 106), bar(10)].map(b => ({ ...b, volume: 5 })), '5m'));

    expect(lines).toEqual([
      'FILL trade-1-1 100',
      'FILL trade-1-1-2 105',
      'LIST 2 trade-1-1 100 trade-1-1-2 105',
    ]);
  });

  it('a later-candle exit keeps the plain fill ids (issue #113 control)', async () => {
    const lines: string[] = [];
    const e = makeInterpreter(
      s => lines.push(s),
      s => { if (/^(FILL|LIST) /.test(s)) lines.push(s); },
    );
    e.updateCode(`
mode({type:"backtest",script_name:"Two fills"});
candles({symbol:"XAUUSD",resolution:"5m",bars:3});
broker({adapter:"sim",config:{fill_model:"bar-touch",fill_timeframe:"1m",fee_model:"none",spread:0,candle_price:"mid"}});
event.onCandle((c)=>{
  if(c.time==1736150400) trade.buy({symbol:"XAUUSD",qty:1,takeProfit:105});
  if(c.time==1736151000){
    const a=trade.fills();
    console.log("LIST "+a.length+" "+a[0].id+" "+a[0].price+" "+a[1].id+" "+a[1].price);
  }
});
event.onFill((f)=>{console.log("FILL "+f.id+" "+f.price);});
`);
    const bar = (i: number, high = 100): Candle => ({
      time: BASE + 60 * i, open: 100, high, low: 100, close: 100, volume: 1,
    });
    e.setFillCandles(series(Array.from({ length: 15 }, (_, i) => bar(i, i === 11 ? 106 : 100)), '1m'));
    await e.loadCandles(series([bar(0), bar(5), bar(10, 106)].map(b => ({ ...b, volume: 5 })), '5m'));

    expect(lines.filter(l => l.startsWith('FILL '))).toEqual(['FILL trade-1-1 100', 'FILL trade-2-1 105']);
    expect(lines.find(l => l.startsWith('LIST '))).toBe('LIST 2 trade-1-1 100 trade-2-1 105');
  });

  async function runRejection(touch: number) {
    const lines: string[] = [];
    const e = makeInterpreter(s => lines.push(s));
    e.updateCode(`
    mode({type:"forwardtest",script_name:"Rejection"});
    candles({symbol:"XAUUSD",resolution:"1m",bars:5});
    broker({adapter:"sim",config:{initial_capital:100,leverage:2,margin_model:"simple",
      fee_model:"none",fill_model:"bar-touch",spread:0,candle_price:"mid"}});
    event.onCandle((c)=>{if(c.close==101)trade.buyLimit({symbol:"XAUUSD",qty:4,price:95});});
    event.onReject((o)=>{console.log("REJECT "+o.id);});
    event.onCancel((o)=>{console.log("CANCEL "+o.id);});
    event.onFill((f)=>{console.log("FILL "+f.price);});
  `);
    const bars: Candle[] = [100, 101, 100, 100, 100].map((close, i) => ({
      time: BASE + 60 * i, open: 100, high: 102, low: i === touch ? 94 : 99, close, volume: 1,
    }));
    await e.loadCandles(series(bars.slice(0, 1)));
    await e.appendCandles(bars.slice(1));
    const activity = (e.getTradingEngine() as any).finalize().activity;
    return { lines, activity };
  }

  for (const touch of [2, 3]) {
    it(`an order rejected at fill time emits onReject and no onCancel (issue #114, touch=${touch})`, async () => {
      const { lines, activity } = await runRejection(touch);
      expect(activity.rejected.total).toBe(1);
      expect(activity.rejected.topReason).toBe('insufficient margin');
      expect(lines).toEqual(['REJECT 1']);
    });
  }
});

describe('state restore regressions', () => {
  it('resuming a saved test does not re-announce prior fills or positions (issue #117)', async () => {
    const bars: Candle[] = [100, 101, 100, 100].map((close, i) => ({
      time: BASE + 60 * i, open: 100, high: close, low: 100, close, volume: 1,
    }));
    const history = (n: number): CandleSeries => series(bars.slice(0, n));

    const worker = () => {
      const e = makeInterpreter();
      e.updateCode(`
    mode({type:"forwardtest",script_name:"Count fills"});
    candles({symbol:"XAUUSD",resolution:"1m",bars:4});
    broker({adapter:"sim",config:{initial_capital:10000,spread:0,fee_model:"none",fill_model:"bar-touch"}});
    let sent=false;
    let fills=0;
    let opens=0;
    event.onCandle((c)=>{
      if(c.close==101 && sent==false){trade.buy({symbol:"XAUUSD",qty:1});sent=true;}
    });
    event.onFill((f)=>{fills=fills+1;});
    event.onPositionOpened((p)=>{opens=opens+1;});
  `);
      return e;
    };

    async function run(resume: boolean): Promise<[number, number, number, number]> {
      let e = worker();
      await e.loadCandles(history(1));
      await e.appendCandles(bars.slice(1, 3));
      if (resume) {
        const saved = JSON.parse(JSON.stringify(e.exportState()));
        e = worker();
        e.importState(saved);
        e.getFrameModel().setCandles(history(3));
      }
      await e.appendCandles([bars[3]]);
      const { trading: t, runtime: { globals: g } } = e.exportState() as any;
      return [
        t.tradeEvents.filter((x: any) => x.kind === 'entry_filled').length,
        t.openTrades.length,
        g.fills.value,
        g.opens.value,
      ];
    }

    expect(await run(false)).toEqual([1, 1, 1, 1]);
    expect(await run(true)).toEqual([1, 1, 1, 1]);
  });

  it('a full reset drops globals imported before it (issue #118)', async () => {
    const code = `
  mode({type:"indicator",script_name:"Count"});
  candles({symbol:"XAUUSD",resolution:"1m",bars:1});
  let count=0;
  event.onCandle((c)=>{count=count+1;});
`;
    const worker = () => {
      const e = makeInterpreter();
      e.updateCode(code);
      return e;
    };
    const oneBar = (): CandleSeries => series([{
      time: BASE, open: 100, high: 100, low: 100, close: 100, volume: 1,
    }]);

    const a = worker();
    await a.loadCandles(oneBar());
    const saved = JSON.parse(JSON.stringify(a.exportState()));

    for (const restore of [false, true]) {
      const b = worker();
      if (restore) b.importState(saved);
      b.reset();
      b.updateCode(code);
      await b.loadCandles(oneBar());
      expect((b.exportState() as any).runtime.globals.count.value).toBe(1);
    }
  });
});
