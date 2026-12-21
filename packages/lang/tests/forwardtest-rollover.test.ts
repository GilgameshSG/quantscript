import { describe, expect, it } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';

// #93: appending candles replays the prefix for indicator warm-up.
// Only a new midnight should charge or credit an open position.
describe('forwardtest rollover', () => {
  for (const side of ['buy', 'sell']) {
    for (const groups of [[6], [2, 4], [3, 3], [1, 1, 1, 1, 1, 1]]) {
      it(`${side} across one midnight, batches ${groups.join('+')}`, async () => {
        const e = new QuantScriptInterpreter({ log: () => {}, isAborted: () => false });
        e.updateCode(`
          mode({ type: "forwardtest", script_name: "rollover" });
          broker({ adapter: "sim", config: {
            initial_capital: 10000, fee_model: "none", spread: 0, candle_price: "mid",
            swap_long: -30, swap_short: 10
          } });
          event.onCandle((c) => {
            if (c.close == 101) trade.${side}({symbol: "XAUUSD", size: {lots: 0.02}});
          });
        `);
        const start = Date.parse('2025-07-07T18:00:00Z') / 1000;
        const bars = Array.from({ length: 10 }, (_, i) => ({
          time: start + 3600 * i, open: 100, high: 101, low: 99, close: i === 4 ? 101 : 100, volume: 5,
        }));
        await e.loadCandles({
          instrument: { symbol: 'XAUUSD', displayName: 'Gold', assetClass: 'COMMODITY' },
          timeframe: '1h', source: 'test', fetchTime: start, candles: bars.splice(0, 4),
        });
        for (const n of groups) await e.appendCandles(bars.splice(0, n));

        const s = e.exportState().trading!;
        expect(s.openTrades).toHaveLength(1);
        expect(s.openTrades[0].entryBar).toBe(5); // 23:00 UTC
        const swap = side === 'buy' ? -0.60 : 0.20;
        expect(s.totalSwapCharged).toBeCloseTo(swap, 10);
        expect(s.equityHistory.at(-1)!.equity).toBeCloseTo(10000 + swap, 10);
      });
    }
  }
});
