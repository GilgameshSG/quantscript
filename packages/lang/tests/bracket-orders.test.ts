import { describe, it, expect } from 'vitest';
import { SimEngine, SimBroker } from '@quantscript/sim-broker';
import type { Candle } from '../src/types.ts';
import type { StrategyConfig } from '../src/trading/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/trading/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

function makeBar(overrides: Partial<Candle> = {}): Candle {
  return {
    time: 1000000,
    open: 100,
    high: 110,
    low: 90,
    close: 100,
    volume: null,
    ...overrides,
  };
}

function createEngine(strategyName = 'bar-match-hedging', overrides?: Partial<StrategyConfig>): SimEngine {
  const config: Partial<StrategyConfig> = {
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 100_000,
    slippage: 0,
    leverage: 100,
    ...overrides,
    executionStrategy: strategyName as any,
  };
  return new SimEngine(config);
}

// ── Bracket Orders: Market Order ─────────────────────────────────────────────────

describe('Bracket Orders — Market Order', () => {
  it('creates bracket exits when market order with SL/TP fills', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit market order with SL=95, TP=110
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-1', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

    // Order is pending (submitted after beginBar processing)
    expect(engine.getPendingOrders()).toHaveLength(1);
    expect(engine.getOpenTrades()).toHaveLength(0);

    // Bar 1: market order fills at open
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);

    const openTrades = engine.getOpenTrades();
    expect(openTrades).toHaveLength(1);
    expect(openTrades[0].entryPrice).toBe(100);

    // Should have 2 pending exits (SL and TP)
    const pendingExits = engine.getPendingExits();
    expect(pendingExits).toHaveLength(2);

    const slExit = pendingExits.find(e => e.id.startsWith('bracket-sl:'));
    const tpExit = pendingExits.find(e => e.id.startsWith('bracket-tp:'));
    expect(slExit).toBeDefined();
    expect(tpExit).toBeDefined();
    expect(slExit!.stopPrice).toBe(95);
    expect(slExit!.stopLoss).toBe(5); // 100 - 95 = 5 points
    expect(tpExit!.limitPrice).toBe(110);
    expect(tpExit!.profitTarget).toBe(10); // 110 - 100 = 10 points
  });

  it('bracket SL triggers when price drops to stop-loss level', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit market order with SL=95
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-sl', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95);

    // Bar 1: market order fills
    engine.beginBar(makeBar({ open: 100, high: 102, low: 98, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(1);

    // Bar 2: price drops to 94 (below SL=95)
    engine.beginBar(makeBar({ open: 97, high: 98, low: 94, close: 95 }), 2);

    // Trade should be closed by SL
    expect(engine.getOpenTrades()).toHaveLength(0);
    const events = engine.getEvents();
    const exitEvent = events.find(e => e.kind === 'exit_filled');
    expect(exitEvent).toBeDefined();
  });

  it('bracket TP triggers when price rises to take-profit level', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit market order with TP=110
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-tp', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, undefined, 110);

    // Bar 1: market order fills
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(1);

    // Bar 2: price rises to 112 (above TP=110)
    engine.beginBar(makeBar({ open: 105, high: 112, low: 104, close: 110 }), 2);

    // Trade should be closed by TP
    expect(engine.getOpenTrades()).toHaveLength(0);
    const events = engine.getEvents();
    const exitEvent = events.find(e => e.kind === 'exit_filled');
    expect(exitEvent).toBeDefined();
  });
});

// ── Bracket Orders: Limit Order ──────────────────────────────────────────────────

describe('Bracket Orders — Limit Order', () => {
  it('creates bracket exits when limit order fills', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit limit buy at 95 with SL=90, TP=105
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('limit-long', 'buy', 1, 'fixed', 95, undefined, undefined, undefined, undefined, undefined, 90, 105);

    // Bar 1: limit not filled yet (bar low=98 > limit=95)
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);
    expect(engine.getPendingOrders()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(0);

    // Bar 2: price drops to 94 (touches limit=95)
    engine.beginBar(makeBar({ open: 97, high: 98, low: 94, close: 96 }), 2);

    // Limit should fill and bracket exits created
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBe(95);
    expect(engine.getPendingExits()).toHaveLength(2);

    const slExit = engine.getPendingExits().find(e => e.id.startsWith('bracket-sl:'));
    const tpExit = engine.getPendingExits().find(e => e.id.startsWith('bracket-tp:'));
    expect(slExit).toBeDefined();
    expect(slExit!.stopPrice).toBe(90);
    expect(slExit!.stopLoss).toBe(5); // 95 - 90 = 5 points
    expect(tpExit).toBeDefined();
    expect(tpExit!.limitPrice).toBe(105);
    expect(tpExit!.profitTarget).toBe(10); // 105 - 95 = 10 points
  });
});

// ── Bracket Orders: Stop Order ───────────────────────────────────────────────────

describe('Bracket Orders — Stop Order', () => {
  it('creates bracket exits when stop order triggers', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit stop buy at 105 with SL=100, TP=115
    engine.beginBar(makeBar({ open: 100, high: 103, low: 98, close: 100 }), 0);
    engine.order('stop-long', 'buy', 1, 'fixed', undefined, 105, undefined, undefined, undefined, undefined, 100, 115);

    // Bar 1: stop not triggered yet (bar high=103 < stop=105)
    engine.beginBar(makeBar({ open: 100, high: 103, low: 98, close: 100 }), 1);
    expect(engine.getPendingOrders()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(0);

    // Bar 2: price rises to 106 (touches stop=105)
    engine.beginBar(makeBar({ open: 103, high: 106, low: 102, close: 105 }), 2);

    // Stop should trigger and bracket exits created
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].entryPrice).toBe(105);
    expect(engine.getPendingExits()).toHaveLength(2);

    const slExit = engine.getPendingExits().find(e => e.id.startsWith('bracket-sl:'));
    const tpExit = engine.getPendingExits().find(e => e.id.startsWith('bracket-tp:'));
    expect(slExit).toBeDefined();
    expect(slExit!.stopPrice).toBe(100);
    expect(slExit!.stopLoss).toBe(5); // 105 - 100 = 5 points
    expect(tpExit).toBeDefined();
    expect(tpExit!.limitPrice).toBe(115);
    expect(tpExit!.profitTarget).toBe(10); // 115 - 105 = 10 points
  });
});

// ── Bracket Orders: Short Position ───────────────────────────────────────────────

describe('Bracket Orders — Short Position', () => {
  it('creates correct bracket exits for short position', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit short market order with SL=105, TP=90
    engine.beginBar(makeBar({ open: 100, high: 103, low: 98, close: 100 }), 0);
    engine.order('short-1', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 105, 90);

    // Bar 1: market order fills
    engine.beginBar(makeBar({ open: 100, high: 103, low: 98, close: 100 }), 1);

    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getOpenTrades()[0].direction).toBe('sell');

    const pendingExits = engine.getPendingExits();
    expect(pendingExits).toHaveLength(2);

    const slExit = pendingExits.find(e => e.id.startsWith('bracket-sl:'));
    const tpExit = pendingExits.find(e => e.id.startsWith('bracket-tp:'));
    expect(slExit).toBeDefined();
    expect(slExit!.stopPrice).toBe(105);
    expect(slExit!.stopLoss).toBe(5); // 105 - 100 = 5 points (short SL is above entry)
    expect(tpExit).toBeDefined();
    expect(tpExit!.limitPrice).toBe(90);
    expect(tpExit!.profitTarget).toBe(10); // 100 - 90 = 10 points (short TP is below entry)
  });
});

// ── modifyPosition ───────────────────────────────────────────────────────────────

describe('modifyPosition — Update SL/TP on open positions', () => {
  it('updates bracket exits on an open position', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: open position with SL=95, TP=110
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-mod', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

    // Bar 1: fills
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(2);

    // Modify SL/TP (addressed by unique position ticket)
    engine.modifyPosition(engine.getOpenTrades()[0].ticket, { stopLoss: 92, takeProfit: 115 });

    // Should still have 2 exits (old ones removed, new ones created)
    const pendingExits = engine.getPendingExits();
    expect(pendingExits).toHaveLength(2);

    const slExit = pendingExits.find(e => e.id.startsWith('bracket-sl:'));
    const tpExit = pendingExits.find(e => e.id.startsWith('bracket-tp:'));
    expect(slExit).toBeDefined();
    expect(slExit!.stopPrice).toBe(92);
    expect(slExit!.stopLoss).toBe(8); // 100 - 92 = 8 points
    expect(tpExit).toBeDefined();
    expect(tpExit!.limitPrice).toBe(115);
    expect(tpExit!.profitTarget).toBe(15); // 115 - 100 = 15 points
  });

  it('removes old bracket exits and creates new ones', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: open position with SL=95 only
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-rem', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95);

    // Bar 1: fills
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);
    expect(engine.getPendingExits()).toHaveLength(1);
    expect(engine.getPendingExits()[0].id).toContain('bracket-sl');

    // Modify to add TP only (removes old SL)
    engine.modifyPosition(engine.getOpenTrades()[0].ticket, { takeProfit: 110 });

    const pendingExits = engine.getPendingExits();
    expect(pendingExits).toHaveLength(1);
    expect(pendingExits[0].id).toContain('bracket-tp');
    expect(pendingExits[0].limitPrice).toBe(110);
  });

  it('does nothing if position not found', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.modifyPosition(999999, { stopLoss: 95 });

    // Should not throw, just silently do nothing
    expect(engine.getPendingExits()).toHaveLength(0);
  });
});

// ── SimBroker Integration ───────────────────────────────────────────────────

function createBroker(overrides?: Partial<StrategyConfig>): SimBroker {
  const broker = new SimBroker({
    config: {
      ...DEFAULT_STRATEGY_CONFIG,
      initialCapital: 100_000,
      slippage: 0,
      leverage: 100,
      ...overrides,
      executionStrategy: 'bar-match-hedging' as any,
    },
  });
  broker.setExecutionMode('backtest');
  return broker;
}

describe('SimBroker — Bracket Order Integration', () => {
  it('passes SL/TP from createOrder through to the engine', () => {
    const broker = createBroker();
    const engine = broker.engine_;

    // Begin bar 0 and place order
    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    const result = broker.trade.createOrder({
      symbol: 'TEST',
      side: 'buy',
      type: 'market',
      qty: 1,
      stopLoss: 95,
      takeProfit: 110,
    });
    expect(result.success).toBe(true);

    // Order is pending
    expect(engine.getPendingOrders()).toHaveLength(1);

    // Bar 1: order fills
    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);

    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(2);
  });

  it('reports bracket capabilities as true', () => {
    const broker = createBroker();
    const caps = broker.getCapabilities();

    expect(caps.bracketOrders).toBe(true);
    expect(caps.attachedStopLoss).toBe(true);
    expect(caps.attachedTakeProfit).toBe(true);
  });

  it('modifyPosition delegates to engine', () => {
    const broker = createBroker();
    const engine = broker.engine_;

    // Begin bar 0 and open a position
    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-broker', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

    // Bar 1: fills
    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);
    expect(engine.getPendingExits()).toHaveLength(2);

    // Get position and modify it
    const positions = broker.trade.positions();
    expect(positions).toHaveLength(1);

    const modifyResult = broker.trade.modifyPosition({ positionId: positions[0].id, stopLoss: 90, takeProfit: 120 });
    expect(modifyResult.success).toBe(true);

    const pendingExits = engine.getPendingExits();
    expect(pendingExits).toHaveLength(2);
    const slExit = pendingExits.find(e => e.id.startsWith('bracket-sl:'));
    const tpExit = pendingExits.find(e => e.id.startsWith('bracket-tp:'));
    expect(slExit!.stopPrice).toBe(90);
    expect(tpExit!.limitPrice).toBe(120);
  });

  it('rejects directionally-inverted brackets at placement (INVALID_STOP)', () => {
    const broker = createBroker();
    const engine = broker.engine_;

    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    // Buy with TP below the ask — MT5 rejects this (retcode 10016: Invalid stops)
    const result = broker.trade.createOrder({
      symbol: 'TEST',
      side: 'buy',
      type: 'market',
      qty: 1,
      stopLoss: 95,
      takeProfit: 90,
    });
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_STOP');
    expect(engine.getPendingOrders()).toHaveLength(0);
  });

  it('rejects an inverted modifyPosition and leaves brackets untouched', () => {
    const broker = createBroker();
    const engine = broker.engine_;

    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-inv', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);
    broker.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);

    const positions = broker.trade.positions();
    const result = broker.trade.modifyPosition({ positionId: positions[0].id, takeProfit: 95 });
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INVALID_STOP');

    // Original brackets survive the rejected modify
    const exits = engine.getPendingExits();
    expect(exits).toHaveLength(2);
    expect(exits.find(e => e.id.startsWith('bracket-tp:'))!.limitPrice).toBe(110);
  });

  it('accepts a basket TP crossing the position entry (griddy sell rebase)', () => {
    // Shared basket TP rebased above an old short's entry: valid live because
    // it is still below the current bid. The sim must accept it too, so the
    // whole basket — including the seed — closes at the basket TP.
    const broker = createBroker();
    const engine = broker.engine_;

    broker.beginBar(makeBar({ open: 100, high: 101, low: 99, close: 100 }), 0);
    engine.order('seed', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 130, 85);
    broker.beginBar(makeBar({ open: 100, high: 101, low: 99, close: 100 }), 1);

    // Price runs up to 110 — basket TP rebases to 105 (above entry 100)
    broker.beginBar(makeBar({ open: 101, high: 112, low: 104, close: 110 }), 2);
    const positions = broker.trade.positions();
    const result = broker.trade.modifyPosition({ positionId: positions[0].id, takeProfit: 105 });
    expect(result.success).toBe(true);

    expect(broker.trade.positions()[0].takeProfit).toBe(105);
    const tp = engine.getPendingExits().find(e => e.id.startsWith('bracket-tp:'));
    expect(tp!.limitPrice).toBe(105);
  });
});

// ── Bracket Orders: Double-Close Guard ──────────────────────────────────────────────

describe('Bracket Orders — double-close guard (SL and TP in one bar)', () => {
  it('closes the trade exactly once when both bracket legs trigger on the same bar', () => {
    const engine = createEngine();
    engine.setExecutionMode('backtest');

    // Bar 0: submit market order with SL=95 and TP=110
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 0);
    engine.order('long-both', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 95, 110);

    // Bar 1: fills at 100, both bracket exits created
    engine.beginBar(makeBar({ open: 100, high: 105, low: 98, close: 100 }), 1);
    expect(engine.getOpenTrades()).toHaveLength(1);
    expect(engine.getPendingExits()).toHaveLength(2);
    const cashAfterEntry = engine.getCash();

    // Bar 2: range spans BOTH levels (low 94 < SL 95, high 112 > TP 110) —
    // both ExitOrders trigger; the deterministic bar-direction heuristic picks
    // the winner. This bar is a doji (open == close), so close >= open is true
    // and the buy position resolves to TP.
    engine.beginBar(makeBar({ open: 100, high: 112, low: 94, close: 100 }), 2);

    expect(engine.getOpenTrades()).toHaveLength(0);

    // Exactly one exit event and one closed-trade record — no double push
    const exitEvents = engine.getEvents().filter(e => e.kind === 'exit_filled');
    expect(exitEvents).toHaveLength(1);
    expect(exitEvents[0].price).toBe(110); // TP leg wins (doji tie-break favors buy)
    const closed = engine.finalize().closedTrades;
    expect(closed).toHaveLength(1);
    expect(closed[0].exitPrice).toBe(110); // not overwritten by the SL leg
    expect(closed[0].grossPnl).toBe(10);

    // Cash credited once: entry debited 100, exit credited 110 → net +10 from entry cash
    expect(engine.getCash()).toBeCloseTo(cashAfterEntry + 110, 8);

    // The losing leg (SL) is cancelled, not left pending
    expect(engine.getPendingExits()).toHaveLength(0);
  });
});
