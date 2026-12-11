import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const T0 = 1704067200;

function bar(overrides: Partial<Candle> = {}): Candle {
  const defaults: Candle = { time: T0, open: 3910, high: 3912, low: 3908, close: 3911, volume: null };
  return { ...defaults, ...overrides };
}

function engine(overrides?: Partial<StrategyConfig>): SimEngine {
  const config: Partial<StrategyConfig> = {
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 10000,
    spread: 0,
    slippage: 0,
    leverage: 100,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  };
  const eng = new SimEngine(config);
  eng.setExecutionMode('backtest');
  return eng;
}

// ── Test Suite ───────────────────────────────────────────────────────────────────

describe('SimEngine partial close', () => {

  // ── AC 1: Partial close of a long ─────────────────────────────────────────
  describe('AC 1: Partial close of a long position', () => {
    it('keeps the remainder open with same ticket and reduces bracket exit qty', () => {
      const eng = engine();

      // Bar 0: submit bracket order with SL=3900, TP=3950
      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 4, 'fixed', undefined, undefined, undefined, undefined,
        'test-long', 'XAUUSD', 3900, 3950);

      // Bar 1: entry fills at open=3911
      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);

      const trades = eng.getOpenTrades();
      expect(trades).toHaveLength(1);
      const origTicket = trades[0].ticket;
      const origSeqId = trades[0].seqId;
      expect(trades[0].qty).toBe(4);
      expect(trades[0].direction).toBe('buy');
      expect(trades[0].status).toBe('open');

      // Verify brackets exist
      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));
      expect(sl).toBeDefined();
      expect(tp).toBeDefined();
      expect(sl!.qty).toBe(4);
      expect(tp!.qty).toBe(4);

      // Bar 2: partial close 2 of 4 via closeByTicket
      eng.closeByTicket(trades[0].seqId, 2, 'partial close 2');
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      // One trade still open with reduced qty, same ticket
      const openAfter = eng.getOpenTrades();
      expect(openAfter).toHaveLength(1);
      expect(openAfter[0].ticket).toBe(origTicket);       // same ticket
      expect(openAfter[0].seqId).toBe(origSeqId);         // same seqId
      expect(openAfter[0].qty).toBe(2);                   // reduced qty
      expect(openAfter[0].status).toBe('open');

      // Brackets remain pending with reduced qty
      const exitsAfter = eng.getPendingExits();
      expect(exitsAfter).toHaveLength(2);
      const slAfter = exitsAfter.find(e => e.id.startsWith('bracket-sl:'));
      const tpAfter = exitsAfter.find(e => e.id.startsWith('bracket-tp:'));
      expect(slAfter).toBeDefined();
      expect(tpAfter).toBeDefined();
      expect(slAfter!.qty).toBe(2);  // reduced from 4
      expect(tpAfter!.qty).toBe(2);  // reduced from 4
      expect(slAfter!.status).toBe('pending');
      expect(tpAfter!.status).toBe('pending');

      // Finalize and verify the closed leg exists in results
      const result = eng.finalize();
      const closedTrades = result.closedTrades;
      // We have 1 partial-close leg + 1 end-of-data auto-close for the remainder = 2
      expect(closedTrades).toHaveLength(2);

      const closedLeg = closedTrades.find(t => t.seqId !== origSeqId && t.closeQty === 2);
      expect(closedLeg).toBeDefined();
      expect(closedLeg!.entryId).toBe('long');
      expect(closedLeg!.direction).toBe('buy');
      expect(closedLeg!.qty).toBe(2);
      expect(closedLeg!.closeQty).toBe(2);
      expect(closedLeg!.status).toBe('closed');
      expect(closedLeg!.ticket).not.toBe(origTicket);
      expect(closedLeg!.seqId).not.toBe(origSeqId);

      // No phantom equity
      expect(result.finalEquity).toBeGreaterThan(0);
      expect(result.finalEquity).toBeLessThan(50000);
    });
  });

  // ── AC 2: Partial close of a short ────────────────────────────────────────
  describe('AC 2: Partial close of a short position', () => {
    it('keeps the remainder open and produces no phantom cash', () => {
      const eng = engine();

      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('short', 'sell', 4, 'fixed', undefined, undefined, undefined, undefined,
        'test-short', 'XAUUSD', 3920, 3880);

      // Bar 1: entry fills at open=3911
      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);

      const trades = eng.getOpenTrades();
      expect(trades).toHaveLength(1);
      const origTicket = trades[0].ticket;

      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));
      expect(sl!.qty).toBe(4);
      expect(tp!.qty).toBe(4);

      // Bar 2: partial close 2 of 4
      eng.closeByTicket(trades[0].seqId, 2, 'partial close');
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      const openAfter = eng.getOpenTrades();
      expect(openAfter).toHaveLength(1);
      expect(openAfter[0].ticket).toBe(origTicket);
      expect(openAfter[0].qty).toBe(2);
      expect(openAfter[0].direction).toBe('sell');
      expect(openAfter[0].status).toBe('open');

      // Brackets remain with reduced qty
      const exitsAfter = eng.getPendingExits();
      expect(exitsAfter).toHaveLength(2);
      const slAfter = exitsAfter.find(e => e.id.startsWith('bracket-sl:'));
      const tpAfter = exitsAfter.find(e => e.id.startsWith('bracket-tp:'));
      expect(slAfter!.qty).toBe(2);
      expect(tpAfter!.qty).toBe(2);

      // No phantom cash: equity should be near initial capital
      const result = eng.finalize();
      expect(result.finalEquity).toBeGreaterThan(0);
      expect(result.finalEquity).toBeLessThan(50000); // not phantom-inflated
    });
  });

  // ── AC 3: Successive partial closes ───────────────────────────────────────
  describe('AC 3: Successive partial closes', () => {
    it('ends with zero open trades and separate closed-leg records', () => {
      const eng = engine();

      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('entry', 'buy', 4, 'fixed');

      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);
      const trade = eng.getOpenTrades()[0];

      // Close 2
      eng.closeByTicket(trade.seqId, 2);
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      let open = eng.getOpenTrades();
      expect(open).toHaveLength(1);
      expect(open[0].qty).toBe(2);

      // Close 1
      eng.closeByTicket(open[0].seqId, 1);
      eng.beginBar(bar({ time: T0 + 2700, open: 3913, high: 3915, low: 3911, close: 3914 }), 3);

      open = eng.getOpenTrades();
      expect(open).toHaveLength(1);
      expect(open[0].qty).toBe(1);

      // Close final 1
      eng.closeByTicket(open[0].seqId, 1);
      eng.beginBar(bar({ time: T0 + 3600, open: 3914, high: 3916, low: 3912, close: 3915 }), 4);

      open = eng.getOpenTrades();
      expect(open).toHaveLength(0);

      const result = eng.finalize();
      const closed = result.closedTrades;

      // Three manually closed legs; no residual auto-close (all closed)
      expect(closed).toHaveLength(3);

      // Each closed leg has a unique seqId
      const seqIds = closed.map(t => t.seqId);
      const uniqueSeqIds = new Set(seqIds);
      expect(uniqueSeqIds.size).toBe(3);

      // All have the same entryId
      for (const c of closed) {
        expect(c.entryId).toBe('entry');
        expect(c.direction).toBe('buy');
      }

      // Quantities: 2 + 1 + 1 = 4
      const totalClosedQty = closed.reduce((sum, c) => sum + (c.closeQty ?? c.qty), 0);
      expect(totalClosedQty).toBe(4);

      // Result is sane
      expect(result.finalEquity).toBeGreaterThan(0);
    });
  });

  // ── AC 4: Partial netting close ───────────────────────────────────────────
  describe('AC 4: Partial netting close', () => {
    it('reduces the opposing position instead of deleting it', () => {
      const eng = engine({ executionStrategy: 'bar-match-netting' });

      // Open a buy position
      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 4, 'fixed');

      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(1);

      // Submit a sell order for 2 (smaller than the 4-unit long) — netting closes
      eng.order('sell2', 'sell', 2, 'fixed');
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      const open = eng.getOpenTrades();
      expect(open).toHaveLength(1);           // still one OPEN trade
      expect(open[0].qty).toBe(2);            // reduced from 4 to 2
      expect(open[0].direction).toBe('buy');
      expect(open[0].status).toBe('open');

      const result = eng.finalize();
      const closed = result.closedTrades;
      // 1 netting close leg + 1 end-of-data auto-close = 2
      expect(closed).toHaveLength(2);
      // The netting close leg should have qty 2
      const nettingLeg = closed.find(t => t.entryId === 'long' && t.closeQty === 2);
      expect(nettingLeg).toBeDefined();
      expect(nettingLeg!.direction).toBe('buy'); // closed leg direction is original trade's
    });
  });

  // ── AC 5: Bracket leg triggers on remainder ───────────────────────────────
  describe('AC 5: Bracket leg triggers on remainder after partial close', () => {
    it('fills only the reduced qty when bracket triggers after partial close', () => {
      const eng = engine();

      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 4, 'fixed', undefined, undefined, undefined, undefined,
        'bracket-test', 'XAUUSD', undefined, 3950);

      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);

      const trade = eng.getOpenTrades()[0];
      expect(trade.qty).toBe(4);

      // Verify TP exit exists with qty 4
      const tpBefore = eng.getPendingExits().find(e => e.id.startsWith('bracket-tp:'));
      expect(tpBefore).toBeDefined();
      expect(tpBefore!.qty).toBe(4);

      // Partial close 2 via closeByTicket
      eng.closeByTicket(trade.seqId, 2);
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      const openAfterPartial = eng.getOpenTrades();
      expect(openAfterPartial).toHaveLength(1);
      expect(openAfterPartial[0].qty).toBe(2);

      // TP is still pending with reduced qty
      const tpAfter = eng.getPendingExits().find(e => e.id.startsWith('bracket-tp:'));
      expect(tpAfter).toBeDefined();
      expect(tpAfter!.qty).toBe(2);
      expect(tpAfter!.status).toBe('pending');

      // Trigger TP on the remainder
      eng.beginBar(bar({ time: T0 + 2700, open: 3913, high: 3960, low: 3913, close: 3955 }), 3);

      // Position fully closed by bracket
      expect(eng.getOpenTrades()).toHaveLength(0);

      const result = eng.finalize();
      const closed = result.closedTrades;
      // 2 closed trades: partial close leg + bracket TP leg
      expect(closed).toHaveLength(2);

      // Total closed qty = 4 (2 partial + 2 bracket)
      const totalQty = closed.reduce((s, c) => s + (c.closeQty ?? c.qty), 0);
      expect(totalQty).toBe(4);
    });
  });

  // ── AC 6: Full closes are unchanged ───────────────────────────────────────
  describe('AC 6: Full closes are behaviorally unchanged', () => {
    it('full close via closeByTicket closes the entire position and cancels brackets', () => {
      const eng = engine();

      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 4, 'fixed', undefined, undefined, undefined, undefined,
        'full-close-test', 'XAUUSD', 3900, 3950);

      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);

      const trade = eng.getOpenTrades()[0];
      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);

      // Full close
      eng.closeByTicket(trade.seqId);
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0); // brackets cancelled

      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(1);
      expect(result.closedTrades[0].qty).toBe(4);
    });

    it('full close via bracket also works correctly after the partial-close fix', () => {
      const eng = engine();

      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined,
        'bracket-full', 'XAUUSD', 3890, 3950);

      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(1);

      // Trigger SL
      eng.beginBar(bar({ time: T0 + 1800, open: 3895, high: 3895, low: 3880, close: 3885 }), 2);

      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0); // both cancelled/removed

      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(1);
      expect(result.closedTrades[0].qty).toBe(1);
    });
  });

  // ── AC 7: Equity reconciliation ───────────────────────────────────────────
  describe('AC 7: Equity reconciliation', () => {
    it('equity stays consistent with cash + position value after partial closes', () => {
      const eng = engine();

      // Bar 0: submit entry
      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 4, 'fixed');

      // Bar 1: entry fills at open=3911
      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);

      // After entry: equity = initialCapital + openPnl
      const mark1 = 3912;
      const eq1 = eng.getEquity(bar({ time: T0 + 900, close: mark1 }));
      // openPnl = (3912 - 3911) * 4 = 4, equity = 10000 + 4 = 10004
      expect(eq1).toBe(10004);

      // Bar 2: partial close 2 at open=3912
      eng.closeByTicket(eng.getOpenTrades()[0].seqId, 2);
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      // After partial close: realized PnL on closed 2 = (3912 - 3911) * 2 = +2
      // remaining open qty 2, unrealized = (3913 - 3911) * 2 = +4
      // equity = 10000 + 2 (realized) + 4 (unrealized) = 10006
      const mark2 = 3913;
      const eq2 = eng.getEquity(bar({ time: T0 + 1800, close: mark2 }));
      expect(eq2).toBe(10006);

      // Bar 3: partial close remaining 2 at open=3913
      eng.closeByTicket(eng.getOpenTrades()[0].seqId, 2);
      eng.beginBar(bar({ time: T0 + 2700, open: 3913, high: 3915, low: 3911, close: 3914 }), 3);

      // All closed: realized PnL = (3912-3911)*2 + (3913-3911)*2 = 2 + 4 = 6
      // equity = 10000 + 6 = 10006
      const mark3 = 3914;
      const eq3 = eng.getEquity(bar({ time: T0 + 2700, close: mark3 }));
      expect(eq3).toBe(10006);

      const result = eng.finalize();
      expect(result.finalEquity).toBe(10006);
    });
  });

  // ── Edge cases ────────────────────────────────────────────────────────────
  describe('Edge cases', () => {
    it('closeTrade with qty > trade.qty behaves as full close', () => {
      const eng = engine();

      eng.beginBar(bar({ time: T0, open: 3910, high: 3912, low: 3908, close: 3911 }), 0);
      eng.order('long', 'buy', 1, 'fixed');

      eng.beginBar(bar({ time: T0 + 900, open: 3911, high: 3913, low: 3909, close: 3912 }), 1);

      const trade = eng.getOpenTrades()[0];
      // closeByTicket with oversized qty (clamped internally)
      eng.closeByTicket(trade.seqId, 999);
      eng.beginBar(bar({ time: T0 + 1800, open: 3912, high: 3914, low: 3910, close: 3913 }), 2);

      expect(eng.getOpenTrades()).toHaveLength(0);

      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(1);
      expect(result.closedTrades[0].closeQty).toBe(1);
    });

    it('the reproduction from the issue description now passes', () => {
      const T0_local = 1704067200;
      const barFn = (i: number, o: number, h: number, l: number, c: number): Candle =>
        ({ time: T0_local + i * 900, open: o, high: h, low: l, close: c, volume: null });

      // Buy test
      const engBuy = engine();
      engBuy.beginBar(barFn(0, 3910, 3912, 3908, 3911), 0);
      engBuy.order('e1', 'buy', 4, 'fixed', undefined, undefined, undefined, undefined,
        'repro', 'XAUUSD', undefined, 3950);
      engBuy.beginBar(barFn(1, 3911, 3913, 3909, 3912), 1);

      const tBuy = engBuy.getOpenTrades()[0];
      engBuy.closeByTicket(tBuy.seqId, 2, 'partial close 50%');
      engBuy.beginBar(barFn(2, 3912, 3914, 3910, 3913), 2);

      // Should have 1 open trade (remainder qty 2), not 0
      expect(engBuy.getOpenTrades().length).toBe(1);
      expect(engBuy.getOpenTrades()[0].qty).toBe(2);
      expect(engBuy.getPendingExits().length).toBeGreaterThan(0); // TP still pending

      const resBuy = engBuy.finalize();
      // Should not have phantom negative equity
      expect(resBuy.finalEquity).toBeGreaterThan(5000);

      // Sell test
      const engSell = engine();
      engSell.beginBar(barFn(0, 3910, 3912, 3908, 3911), 0);
      engSell.order('e2', 'sell', 4, 'fixed', undefined, undefined, undefined, undefined,
        'repro-sell', 'XAUUSD', undefined, 3850);
      engSell.beginBar(barFn(1, 3911, 3913, 3909, 3912), 1);

      const tSell = engSell.getOpenTrades()[0];
      engSell.closeByTicket(tSell.seqId, 2, 'partial close 50%');
      engSell.beginBar(barFn(2, 3912, 3914, 3910, 3913), 2);

      expect(engSell.getOpenTrades().length).toBe(1);
      expect(engSell.getOpenTrades()[0].qty).toBe(2);
      expect(engSell.getPendingExits().length).toBeGreaterThan(0);

      const resSell = engSell.finalize();
      expect(resSell.finalEquity).toBeGreaterThan(0);
      expect(resSell.finalEquity).toBeLessThan(50000); // not phantom-inflated
    });
  });
});
