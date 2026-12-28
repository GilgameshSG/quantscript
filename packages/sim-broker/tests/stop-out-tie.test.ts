import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';
import type { Candle } from '@quantscript/data';
import type { Trade } from '../src/types.ts';
import { SimpleMargin, RegTMargin, FundingRateMargin } from '../src/strategies/margin-strategies.ts';

const T0 = 1735689600;

const flat = (i: number, p: number): Candle =>
  ({ time: T0 + 3600 * i, open: p, high: p, low: p, close: p, volume: null });

function createEngine(): SimEngine {
  const engine = new SimEngine({
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 230,
    leverage: 2,
    executionStrategy: 'bar-match-hedging',
    executionOverrides: { margin_model: 'simple', fee_model: 'none', fill_model: 'bar-touch' },
  });
  engine.setExecutionMode('backtest');
  return engine;
}

function openPosition(entryPrice: number, qty: number): Trade {
  return {
    ticket: 1,
    entryId: 'long',
    direction: 'buy',
    entryPrice,
    qty,
    entryBar: 0,
    pnl: 0,
    grossPnl: 0,
    commission: 0,
    status: 'open',
    seqId: 1,
  };
}

const barAt = (close: number): Candle =>
  ({ time: T0, open: close, high: close, low: close, close, volume: null });

describe('stop-out at an exact margin tie (issue #101)', () => {
  it('keeps the position open when equity equals the 50% stop-out line', () => {
    const engine = createEngine();
    engine.beginBar(flat(0, 1.1), 0);
    engine.order('long', 'buy', 400, 'fixed');
    engine.beginBar(flat(1, 1.1), 1);
    engine.beginBar(flat(2, 0.7), 2);
    engine.beginBar(flat(3, 1.1), 3);
    const result = engine.finalize();
    expect(result.stopOutCount).toBe(0);
    // Tie keeps the position open; finalize no longer force-closes it.
    expect(result.closedTrades).toHaveLength(0);
    expect(result.openTrades).toHaveLength(1);
    expect(result.finalEquity).toBe(230);
  });

  it('still force-closes when equity is below the stop-out line', () => {
    const engine = createEngine();
    engine.beginBar(flat(0, 1.1), 0);
    engine.order('long', 'buy', 400, 'fixed');
    engine.beginBar(flat(1, 1.1), 1);
    engine.beginBar(flat(2, 0.69), 2);
    const result = engine.finalize();
    expect(result.stopOutCount).toBe(1);
  });

  it('SimpleMargin does not liquidate at equity == stop-out level', () => {
    const positions = [openPosition(100, 2)];
    const margin = new SimpleMargin();
    expect(margin.checkLiquidation(50, positions, barAt(100), 2, 0)).toBeNull();
    expect(margin.checkLiquidation(49.99, positions, barAt(100), 2, 0)).not.toBeNull();
  });

  it('RegTMargin does not liquidate at equity == maintenance requirement', () => {
    const positions = [openPosition(100, 2)];
    const margin = new RegTMargin();
    expect(margin.checkLiquidation(50, positions, barAt(100), 2, 0)).toBeNull();
    expect(margin.checkLiquidation(49.99, positions, barAt(100), 2, 0)).not.toBeNull();
  });

  it('FundingRateMargin does not liquidate at equity == liquidation level', () => {
    const positions = [openPosition(100, 2)];
    const margin = new FundingRateMargin();
    // Isolated: margin 100, uPnL -50 at close 75 → effective equity 50 == 50% line.
    expect(margin.checkLiquidation(1000, positions, barAt(75), 2, 0)).toBeNull();
    // Cross: equity exactly at totalMargin(100) * 0.5 = 50 with a position whose
    // isolated check passes (close 100, entry 100 → effective equity 100 > 50).
    expect(margin.checkLiquidation(50, positions, barAt(100), 2, 0)).toBeNull();
    expect(margin.checkLiquidation(49.99, positions, barAt(100), 2, 0)).not.toBeNull();
  });
});
