import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import type { Candle } from '@quantscript/data';

const T0 = 1704067200; // 2024-01-01T00:00:00Z

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 100, low: 100, close: 100, volume: null, ...overrides };
}

function makeBroker(feeOverrides?: Record<string, unknown>): SimBroker {
  const broker = new SimBroker({
    symbol: 'XAUUSD',
    config: {
      initialCapital: 100_000,
      executionStrategy: 'bar-match-hedging',
      spread: 0,
      ...(feeOverrides ? { executionOverrides: feeOverrides } : {}),
    },
  });
  broker.setExecutionMode('backtest');
  return broker;
}

// Drive a 1-lot (100 base units) round turn closed by a bracket TP at 110.
function roundTurn(broker: SimBroker): void {
  broker.beginBar(makeBar(), 0);
  broker.trade.buy({ symbol: 'XAUUSD', qty: 100, takeProfit: 110 });
  broker.beginBar(makeBar(), 1); // market entry fills @ 100
  broker.beginBar(makeBar({ open: 110, high: 112, close: 111 }), 2); // TP fires
}

describe('SimBroker fills fee fidelity', () => {
  it('reports the per-fill commission on both sides and reconciles to trade commission', () => {
    const broker = makeBroker({ fee_model: 'per-lot', per_lot_fee: 10 });
    roundTurn(broker);

    const fills = broker.trade.fills();
    expect(fills).toHaveLength(2);

    const [entry, exit] = fills;
    // XAUUSD contractSize 100 → 100 units = 1 lot → $10 per side.
    expect(entry.entryType).toBe('IN');
    expect(entry.fee).toBeCloseTo(10, 10);
    expect(entry.feeCurrency).toBe('USD');
    expect(entry.pnl).toBeUndefined();

    expect(exit.entryType).toBe('OUT');
    expect(exit.fee).toBeCloseTo(10, 10);
    expect(exit.feeCurrency).toBe('USD');

    const closed = broker.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    // Round-turn commission = entry + exit = $20.
    expect(closed[0].commission).toBeCloseTo(20, 10);

    // The sum of per-fill fees must equal the commission the engine actually booked.
    const feeSum = fills.reduce((s, f) => s + f.fee, 0);
    expect(feeSum).toBeCloseTo(closed[0].commission, 10);
    // The closing fill carries the realized net P&L of the closed leg.
    expect(exit.pnl).toBeCloseTo(closed[0].pnl, 10);
  });

  it('reports zero fee and null feeCurrency when no fee model is declared', () => {
    const broker = makeBroker();
    roundTurn(broker);

    const fills = broker.trade.fills();
    expect(fills).toHaveLength(2);
    for (const f of fills) {
      expect(f.fee).toBe(0);
      expect(f.feeCurrency).toBeNull();
    }
    expect(fills[0].entryType).toBe('IN');
    expect(fills[1].entryType).toBe('OUT');

    const closed = broker.finalize().closedTrades;
    expect(closed[0].commission).toBe(0);
    expect(fills.reduce((s, f) => s + f.fee, 0)).toBe(0);
  });
});

describe('SimBroker auto-close and liquidation fills', () => {
  it('end-of-data auto-close appears in fills() with its exit fee and reconciles', () => {
    const broker = makeBroker({ fee_model: 'per-lot', per_lot_fee: 10 });
    broker.beginBar(makeBar(), 0);
    broker.trade.buy({ symbol: 'XAUUSD', qty: 100 }); // no bracket → still open at end
    broker.beginBar(makeBar(), 1); // entry fills @ 100 → $10 entry fee

    // Before finalize the close has not happened: only the entry fill exists.
    expect(broker.trade.fills()).toHaveLength(1);

    const result = broker.finalize(); // auto-close @ 100 → $10 exit fee
    expect(result.endOfDataAutoCloseCount).toBe(1);

    const fills = broker.trade.fills();
    expect(fills).toHaveLength(2);
    const [entry, exit] = fills;
    expect(entry.entryType).toBe('IN');
    expect(entry.fee).toBeCloseTo(10, 10);
    expect(exit.entryType).toBe('OUT');
    expect(exit.fee).toBeCloseTo(10, 10);

    const closed = result.closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].commission).toBeCloseTo(20, 10);
    expect(fills.reduce((s, f) => s + f.fee, 0)).toBeCloseTo(closed[0].commission, 10);
    expect(exit.pnl).toBeCloseTo(closed[0].pnl, 10);
  });

  it('margin liquidation appears in fills() with its exit fee and reconciles', () => {
    const broker = new SimBroker({
      symbol: 'XAUUSD',
      config: {
        initialCapital: 10_000,
        leverage: 2,
        executionStrategy: 'bar-match-hedging',
        spread: 0,
        executionOverrides: { fee_model: 'per-lot', per_lot_fee: 0.01 },
      },
    });
    broker.setExecutionMode('backtest');
    broker.beginBar(makeBar(), 0);
    // 150 units @ 100 → notional 15k, margin 7.5k fits 10k capital at entry.
    // SL 10 sits below the crash bar's low (20) so liquidation, not the bracket, closes.
    broker.trade.buy({ symbol: 'XAUUSD', qty: 150, stopLoss: 10, takeProfit: 140 });
    broker.beginBar(makeBar(), 1); // entry @ 100 → 1.5 lots × $0.01 = $0.015
    broker.beginBar(makeBar({ open: 80, high: 82, low: 20, close: 30 }), 2); // crash → liquidation

    const result = broker.finalize();
    expect(result.stopOutCount).toBe(1);

    const fills = broker.trade.fills();
    expect(fills).toHaveLength(2);
    const [entry, exit] = fills;
    expect(entry.entryType).toBe('IN');
    expect(entry.fee).toBeCloseTo(0.015, 10);
    expect(exit.entryType).toBe('OUT');
    expect(exit.fee).toBeCloseTo(0.015, 10);

    const closed = result.closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].commission).toBeCloseTo(0.03, 10);
    expect(fills.reduce((s, f) => s + f.fee, 0)).toBeCloseTo(closed[0].commission, 10);
    expect(exit.pnl).toBeCloseTo(closed[0].pnl, 10);
  });
});