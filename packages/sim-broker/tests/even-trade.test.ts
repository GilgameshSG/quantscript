import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1735689600;

const flat = (i: number, p: number): Candle =>
  ({ time: T0 + 3600 * i, open: p, high: p, low: p, close: p, volume: null });

function createEngine(): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 10000,
    leverage: 1,
    executionStrategy: 'bar-match-hedging',
    executionOverrides: { fee_model: 'per-lot', per_lot_fee: 10, margin_model: 'none', fill_model: 'bar-touch' },
  });
  engine.setExecutionMode('backtest');
  return engine;
}

describe('exact break-even trade classification (issue #103)', () => {
  it('counts a $20 gross / $20 fee trade as even with zero P&L', () => {
    const engine = createEngine();
    engine.beginBar(flat(0, 1.1), 0);
    engine.order('long', 'buy', 100, 'fixed', undefined, undefined, undefined, undefined, undefined, 'XAUUSD');
    engine.beginBar(flat(1, 1.1), 1);
    const open = (engine as any).openTrades[0];
    engine.closeByTicket(open.seqId);
    engine.beginBar(flat(2, 1.3), 2);
    const result = engine.finalize();
    expect(result.closedTrades[0].pnl).toBe(0);
    expect(engine.getWinTradeCount()).toBe(0);
    expect(engine.getLossTradeCount()).toBe(1);
    expect(engine.getEvenTradeCount()).toBe(1);
  });

  it('still classifies a genuinely losing trade as loss, not even', () => {
    const engine = createEngine();
    engine.beginBar(flat(0, 1.1), 0);
    engine.order('long', 'buy', 100, 'fixed', undefined, undefined, undefined, undefined, undefined, 'XAUUSD');
    engine.beginBar(flat(1, 1.1), 1);
    const open = (engine as any).openTrades[0];
    engine.closeByTicket(open.seqId);
    engine.beginBar(flat(2, 1.29), 2);
    const result = engine.finalize();
    expect(result.closedTrades[0].pnl).toBeLessThan(0);
    expect(engine.getWinTradeCount()).toBe(0);
    expect(engine.getLossTradeCount()).toBe(1);
    expect(engine.getEvenTradeCount()).toBe(0);
  });
});
