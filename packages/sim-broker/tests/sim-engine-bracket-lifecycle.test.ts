import { describe, it, expect } from 'vitest';
import { SimEngine } from '../src/sim-engine.ts';
import type { Candle } from '@quantscript/data';
import type { StrategyConfig } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/types.ts';

// ── Helpers ──────────────────────────────────────────────────────────────────────

const T0 = 1_700_000_000;

function bar(overrides: Partial<Candle> = {}): Candle {
  return { time: T0, open: 100, high: 110, low: 90, close: 100, volume: null, ...overrides };
}

function engine(overrides?: Partial<StrategyConfig>): SimEngine {
  const config: Partial<StrategyConfig> = {
    ...DEFAULT_STRATEGY_CONFIG,
    initialCapital: 1_000_000,
    slippage: 0,
    leverage: 100,
    executionStrategy: 'bar-match-hedging',
    ...overrides,
  };
  const eng = new SimEngine(config);
  eng.setExecutionMode('backtest');
  return eng;
}

// order() param order:
// order(id, direction, qty, qtyType, limit, stop, ocaGroup, ocaType, comment, symbol, stopLoss, takeProfit)

// ── Test Suite ───────────────────────────────────────────────────────────────────
//
// Bracket lifecycle contract:
//   - Bracket SL/TP exits are tagged to the parent position's UNIQUE ticket.
//   - OCO: when one leg triggers, the other is cancelled.
//   - When the position is closed by ANY mechanism (bracket, explicit close,
//     netting, liquidation), its attached brackets are cancelled and removed.
//   - SL/TP on pending LIMIT/STOP orders are INACTIVE until the entry fills;
//     they activate together with the new position, and die if the entry is
//     cancelled.
//   - Same-bar SL+TP conflict: deterministic bar-direction heuristic picks the
//     winner and cancels the loser.
// ─────────────────────────────────────────────────────────────────────────────────

describe('SimEngine bracket SL/TP lifecycle', () => {

  // ── 1. Bracket creation and parent tagging ──────────────────────────────────
  describe('1. Bracket creation and tagging', () => {
    it('creates SL+TP exits tagged to the unique position ticket', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('entry', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);

      // Bar 1: market fills at open=100, brackets activate
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      const trades = eng.getOpenTrades();
      expect(trades).toHaveLength(1);
      const ticket = trades[0].ticket;

      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));
      expect(sl).toBeDefined();
      expect(tp).toBeDefined();
      for (const e of [sl!, tp!]) {
        expect(e.fromTicket).toBe(ticket);          // unique parent identity
        expect(e.fromEntryId).toBe('entry');       // logging/compat tag
        expect(e.qty).toBe(1);
      }
      expect(sl!.stopPrice).toBe(90);
      expect(sl!.orderType).toBe('stop');
      expect(tp!.limitPrice).toBe(110);
      expect(tp!.orderType).toBe('limit');
    });
  });

  // ── 2. OCO on trigger ────────────────────────────────────────────────────────
  describe('2. OCO — one leg triggers, the other is cancelled', () => {
    it('TP trigger cancels the SL leg', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('oco-tp', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getPendingExits()).toHaveLength(2);

      // Bar 2: touches TP only
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 112, low: 103, close: 108 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(110);
      expect(eng.getPendingExits()).toHaveLength(0); // SL leg cancelled + removed
    });

    it('SL trigger cancels the TP leg', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('oco-sl', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2: touches SL only
      eng.beginBar(bar({ time: T0 + 1800, open: 97, high: 98, low: 88, close: 92 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(90);
      expect(eng.getPendingExits()).toHaveLength(0); // TP leg cancelled + removed
    });
  });

  // ── 3. Brackets cancelled when the position is closed ───────────────────────
  describe('3. Position close cancels attached brackets (any close path)', () => {
    it('explicit closeByTicket cancels both bracket legs', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('manual', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      const ticket = eng.getOpenTrades()[0].ticket;
      expect(eng.getPendingExits()).toHaveLength(2);

      eng.closeByTicket(ticket);
      // Bar 2: close order fills at open; brackets must be gone
      eng.beginBar(bar({ time: T0 + 1800, open: 100, high: 101, low: 99, close: 100 }), 2);
      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);

      // Bars 3-4: price crosses both bracket levels — nothing may re-trigger
      eng.beginBar(bar({ time: T0 + 2700, open: 100, high: 115, low: 85, close: 100 }), 3);
      eng.beginBar(bar({ time: T0 + 3600, open: 100, high: 115, low: 85, close: 100 }), 4);
      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1); // only the manual close
    });

    it('netting close cancels the brackets of the closed position', () => {
      const eng = engine({ executionStrategy: 'bar-match-netting' });
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('net', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getPendingExits()).toHaveLength(2);

      // Opposing market order nets the position closed
      eng.order('net-close', 'sell', 1, 'fixed');
      eng.beginBar(bar({ time: T0 + 1800, open: 102, high: 103, low: 101, close: 102 }), 2);

      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);

      // Later bars crossing bracket levels must not create phantom closes
      eng.beginBar(bar({ time: T0 + 2700, open: 102, high: 115, low: 85, close: 100 }), 3);
      expect(eng.finalize().closedTrades).toHaveLength(1);
    });

    it('margin liquidation cancels attached brackets', () => {
      // Leverage 2 + small capital so a deep crash stops the position out
      const eng = engine({ initialCapital: 10_000, leverage: 2 });
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      // 150 units @ ~100 → notional 15k, margin 7.5k fits capital 10k at entry;
      // the crash to 30 drives equity negative → stop-out.
      // SL sits below the crash bar's low so the liquidation (not the bracket) closes.
      eng.order('liq', 'buy', 150, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 10, 140);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getPendingExits()).toHaveLength(2);

      // Bar 2: deep crash (SL 60 not touched) → margin liquidation
      eng.beginBar(bar({ time: T0 + 1800, open: 80, high: 82, low: 20, close: 30 }), 2);

      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0); // brackets cancelled by liquidation
      const result = eng.finalize();
      expect(result.closedTrades).toHaveLength(1);
      expect(result.stopOutCount).toBe(1);
    });
  });

  // ── 4. Same-bar SL+TP conflict resolution (deterministic OCO) ───────────────
  describe('4. Same-bar SL+TP conflict — deterministic winner + loser cancelled', () => {
    it('bullish bar: TP wins, SL leg cancelled', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('conflict-bull', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2 spans BOTH levels and closes bullish → TP wins
      eng.beginBar(bar({ time: T0 + 1800, open: 95, high: 115, low: 85, close: 112 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(110); // TP fill at exact level
      expect(eng.getPendingExits()).toHaveLength(0);
    });

    it('bearish bar: SL wins, TP leg cancelled', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('conflict-bear', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2 spans BOTH levels and closes bearish → SL wins
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 115, low: 85, close: 88 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(90); // SL fill at exact level
      expect(eng.getPendingExits()).toHaveLength(0);
    });

    it('doji tie-break: close >= open favors the buy position → TP wins', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('conflict-doji', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar 2 spans both levels, open == close (doji) → deterministic TP for buys
      eng.beginBar(bar({ time: T0 + 1800, open: 100, high: 115, low: 85, close: 100 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(110);
      expect(eng.getPendingExits()).toHaveLength(0);
    });

    it('sell position: bearish bar wins TP, bullish bar wins SL', () => {
      // Bearish bar favors a sell position → TP wins
      const eng1 = engine();
      eng1.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng1.order('sell-conf', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 110, 90);
      eng1.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      eng1.beginBar(bar({ time: T0 + 1800, open: 105, high: 112, low: 85, close: 88 }), 2);
      expect(eng1.finalize().closedTrades[0].exitPrice).toBe(90); // TP

      // Bullish bar opposes a sell position → SL wins
      const eng2 = engine();
      eng2.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng2.order('sell-conf2', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 110, 90);
      eng2.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      eng2.beginBar(bar({ time: T0 + 1800, open: 95, high: 112, low: 88, close: 111 }), 2);
      expect(eng2.finalize().closedTrades[0].exitPrice).toBe(110); // SL
    });
  });

  // ── 5. Shared-entryId isolation ─────────────────────────────────────────────
  describe('5. Positions sharing an entryId are isolated by ticket', () => {
    it('bracket trigger/close/modify of one position never touches the sibling', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      // Two positions, SAME entryId, different brackets
      eng.order('rung', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.order('rung', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 80, 120);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      const trades = eng.getOpenTrades();
      expect(trades).toHaveLength(2);
      const [t1, t2] = trades;
      expect(t1.entryId).toBe('rung');
      expect(t2.entryId).toBe('rung');
      expect(t1.ticket).not.toBe(t2.ticket);
      expect(eng.getPendingExits()).toHaveLength(4);

      // Bar 2: touches ONLY t1's TP (110) — t1 closes, t2's brackets intact
      eng.beginBar(bar({ time: T0 + 1800, open: 105, high: 112, low: 95, close: 108 }), 2);
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].ticket).toBe(t2.ticket);
      const remaining = eng.getPendingExits();
      expect(remaining).toHaveLength(2);
      expect(remaining.every(e => e.fromTicket === t2.ticket)).toBe(true);

      // Bar 3: touches t2's SL (80) — second position closes, all exits gone
      eng.beginBar(bar({ time: T0 + 2700, open: 90, high: 92, low: 79, close: 82 }), 3);
      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);
      expect(eng.finalize().closedTrades).toHaveLength(2);
    });

    it('modifyPosition by ticket only re-brackets the targeted position', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('rung', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.order('rung', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 80, 120);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      const [t1, t2] = eng.getOpenTrades();
      eng.modifyPosition(t1.ticket, { stopLoss: 95, takeProfit: 105 });

      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(4);
      const t1Sl = exits.find(e => e.fromTicket === t1.ticket && e.id.startsWith('bracket-sl:'));
      const t1Tp = exits.find(e => e.fromTicket === t1.ticket && e.id.startsWith('bracket-tp:'));
      expect(t1Sl!.stopPrice).toBe(95);
      expect(t1Tp!.limitPrice).toBe(105);
      // Sibling untouched
      const t2Sl = exits.find(e => e.fromTicket === t2.ticket && e.id.startsWith('bracket-sl:'));
      const t2Tp = exits.find(e => e.fromTicket === t2.ticket && e.id.startsWith('bracket-tp:'));
      expect(t2Sl!.stopPrice).toBe(80);
      expect(t2Tp!.limitPrice).toBe(120);
    });

    it('same-bar SL+TP conflict resolves per position, not per entryId', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('rung', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.order('rung', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 80, 120);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Bar spans t1's bracket pair (90..110) but only t2's SL side stays clear
      // of its TP: bullish close → t1 resolves to TP; t2's SL (80) also touched
      // but its TP (120) not → t2 closes at SL independently.
      eng.beginBar(bar({ time: T0 + 1800, open: 95, high: 112, low: 78, close: 108 }), 2);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(2);
      const prices = closed.map(t => t.exitPrice).sort((a, b) => a - b);
      expect(prices).toEqual([80, 110]); // t2 at SL, t1 at TP — no cross-merging
      expect(eng.getPendingExits()).toHaveLength(0);
    });
  });

  // ── 6. Inactive brackets on pending LIMIT/STOP entries ──────────────────────
  describe('6. Inactive brackets on pending STOP/LIMIT orders', () => {
    it('LIMIT entry: brackets inactive before fill, activate at fill price', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('lim', 'buy', 1, 'fixed', 98, undefined, undefined, undefined, undefined, undefined, 90, 110);

      // Bar 1: limit not touched → still pending, NO exits exist yet
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);

      // Bar 2: low touches 98 → limit fills at 98, brackets activate
      eng.beginBar(bar({ time: T0 + 1800, open: 99, high: 100, low: 97, close: 99 }), 2);
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].entryPrice).toBe(98);
      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));
      expect(sl!.stopPrice).toBe(90);
      expect(sl!.stopLoss).toBe(8);   // 98 - 90, relative to actual fill price
      expect(tp!.limitPrice).toBe(110);
      expect(tp!.profitTarget).toBe(12); // 110 - 98

      // Bar 3: TP triggers → OCO close
      eng.beginBar(bar({ time: T0 + 2700, open: 105, high: 112, low: 103, close: 108 }), 3);
      expect(eng.finalize().closedTrades[0].exitPrice).toBe(110);
      expect(eng.getPendingExits()).toHaveLength(0);
    });

    it('cancelled LIMIT entry: its inactive brackets never activate', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('lim-cancel', 'buy', 1, 'fixed', 98, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      eng.cancel('lim-cancel');

      // Price crosses the limit level and both bracket levels — nothing happens
      eng.beginBar(bar({ time: T0 + 1800, open: 99, high: 115, low: 85, close: 100 }), 2);
      eng.beginBar(bar({ time: T0 + 2700, open: 100, high: 115, low: 85, close: 100 }), 3);
      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);
      expect(eng.finalize().closedTrades).toHaveLength(0);
    });

    it('STOP entry: brackets inactive before fill, activate at fill price', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('stp', 'buy', 1, 'fixed', undefined, 105, undefined, undefined, undefined, undefined, 95, 120);

      // Bar 1: stop not touched → no position, no exits
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 103, low: 99, close: 101 }), 1);
      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);

      // Bar 2: high touches 105 → stop fills at 105, brackets activate
      eng.beginBar(bar({ time: T0 + 1800, open: 103, high: 106, low: 102, close: 104 }), 2);
      expect(eng.getOpenTrades()).toHaveLength(1);
      expect(eng.getOpenTrades()[0].entryPrice).toBe(105);
      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));
      expect(sl!.stopPrice).toBe(95);
      expect(sl!.stopLoss).toBe(10);   // 105 - 95
      expect(tp!.limitPrice).toBe(120);
      expect(tp!.profitTarget).toBe(15); // 120 - 105

      // Bar 3: SL triggers → OCO close
      eng.beginBar(bar({ time: T0 + 2700, open: 100, high: 101, low: 93, close: 96 }), 3);
      expect(eng.finalize().closedTrades[0].exitPrice).toBe(95);
      expect(eng.getPendingExits()).toHaveLength(0);
    });

    it('cancelled STOP entry: its inactive brackets never activate', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('stp-cancel', 'buy', 1, 'fixed', undefined, 105, undefined, undefined, undefined, undefined, 95, 120);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 103, low: 99, close: 101 }), 1);

      eng.cancel('stp-cancel');

      eng.beginBar(bar({ time: T0 + 1800, open: 103, high: 130, low: 90, close: 125 }), 2);
      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);
      expect(eng.finalize().closedTrades).toHaveLength(0);
    });
  });

  // ── 7. Intrabar (sub-bar) bracket handling ──────────────────────────────────
  describe('7. Intrabar sub-bars', () => {
    it('bracket fires on a sub-bar and the sibling leg is cancelled in the same coarse bar', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('intrabar', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);

      // Coarse bar 1 with 1m sub-bars:
      //  sub1 fills the market order at open=100 (brackets activate)
      //  sub2 touches TP 110 → TP fires, SL cancelled within the same bar
      const sub1 = bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 });
      const sub2 = bar({ time: T0 + 960, open: 103, high: 112, low: 102, close: 108 });
      const coarse = bar({ time: T0 + 900, open: 100, high: 112, low: 99, close: 108 });
      eng.beginBar(coarse, 1, [sub1, sub2]);

      expect(eng.getOpenTrades()).toHaveLength(0);
      expect(eng.getPendingExits()).toHaveLength(0);
      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(110);
    });

    it('SL firing on a later sub-bar cannot double-close a position already closed by TP', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('intrabar2', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);

      // sub1 fills entry; sub2 touches TP; sub3 crashes through SL
      const sub1 = bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 });
      const sub2 = bar({ time: T0 + 960, open: 103, high: 112, low: 102, close: 108 });
      const sub3 = bar({ time: T0 + 1020, open: 108, high: 109, low: 85, close: 88 });
      const coarse = bar({ time: T0 + 900, open: 100, high: 112, low: 85, close: 88 });
      eng.beginBar(coarse, 1, [sub1, sub2, sub3]);

      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);          // exactly one close, at TP
      expect(closed[0].exitPrice).toBe(110);
      expect(eng.getPendingExits()).toHaveLength(0);
    });
  });

  // ── 8. modifyPosition replaces bracket levels exactly ───────────────────────
  describe('8. modifyPosition by ticket', () => {
    it('replaces existing bracket levels and re-tags the same ticket', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('mod', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      const ticket = eng.getOpenTrades()[0].ticket;

      eng.modifyPosition(ticket, { stopLoss: 95, takeProfit: 105 });

      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      const sl = exits.find(e => e.id.startsWith('bracket-sl:'));
      const tp = exits.find(e => e.id.startsWith('bracket-tp:'));
      expect(sl!.fromTicket).toBe(ticket);
      expect(tp!.fromTicket).toBe(ticket);
      expect(sl!.stopPrice).toBe(95);
      expect(sl!.stopLoss).toBe(5);
      expect(tp!.limitPrice).toBe(105);
      expect(tp!.profitTarget).toBe(5);

      // New levels actually drive the exit
      eng.beginBar(bar({ time: T0 + 1800, open: 101, high: 106, low: 100, close: 104 }), 2);
      expect(eng.finalize().closedTrades[0].exitPrice).toBe(105);
    });

    it('unknown ticket is a no-op', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      const result = eng.modifyPosition(999999, { stopLoss: 95 });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('NOT_FOUND');
      expect(eng.getPendingExits()).toHaveLength(0);
      expect(eng.getOpenTrades()).toHaveLength(0);
    });
  });

  // ── 9. modifyPosition validation (MT5 parity) ─────────────────────────
  // MT5 rejects directionally-inverted SL/TP with retcode 10016
  // (TRADE_RETCODE_INVALID, "Invalid stops"). The engine must surface the
  // rejection instead of silently dropping the legs and reporting success.
  describe('9. modifyPosition validation', () => {
    it('rejects an inverted TP and leaves existing brackets untouched', () => {
      const eng = engine();
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      eng.setRunLogger({ emit: (type: string, _lvl: string, _src: string, data: Record<string, unknown>) => { events.push({ type, data }); } } as never);

      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('inv', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      const ticket = eng.getOpenTrades()[0].ticket;
      expect(eng.getPendingExits()).toHaveLength(2);

      // TP below the current ask would be immediately marketable — invalid
      const result = eng.modifyPosition(ticket, { takeProfit: 95 });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('INVALID_STOP');

      // The rejection is journaled even if the strategy ignores the result
      const warning = events.find(e => e.type === 'broker.warning');
      expect(warning).toBeDefined();
      expect(warning!.data.code).toBe('INVALID_STOP');
      expect(warning!.data.ticket).toBe(ticket);

      // Rejection is atomic: the original SL/TP remain armed
      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(2);
      expect(exits.find(e => e.id.startsWith('bracket-sl:'))!.stopPrice).toBe(90);
      expect(exits.find(e => e.id.startsWith('bracket-tp:'))!.limitPrice).toBe(110);
    });

    it('rejects an inverted SL symmetrically', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('inv-sl', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      const ticket = eng.getOpenTrades()[0].ticket;

      const result = eng.modifyPosition(ticket, { stopLoss: 105 });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('INVALID_STOP');
      expect(eng.getPendingExits()).toHaveLength(2);
    });

    it('accepts a basket TP that crosses the entry price (sell rebase)', () => {
      // The griddy case: shared basket TP rebased above an old short's entry.
      // Valid live (TP is below the current bid), so the sim must arm it —
      // the leg closes at a per-position loss when the basket TP is hit.
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('seed', 'sell', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 130, 85);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      const ticket = eng.getOpenTrades()[0].ticket;

      // Price moves up to 110 — the basket TP rebases to 105 (above entry 100)
      eng.beginBar(bar({ time: T0 + 1800, open: 101, high: 112, low: 104, close: 110 }), 2);
      const result = eng.modifyPosition(ticket, { stopLoss: 130, takeProfit: 105 });
      expect(result.ok).toBe(true);

      const tp = eng.getPendingExits().find(e => e.id.startsWith('bracket-tp:'));
      expect(tp!.limitPrice).toBe(105);

      // The crossing-entry TP actually closes the position (at a loss)
      eng.beginBar(bar({ time: T0 + 2700, open: 108, high: 109, low: 103, close: 106 }), 3);
      const closed = eng.finalize().closedTrades;
      expect(closed).toHaveLength(1);
      expect(closed[0].exitPrice).toBe(105);
      expect(closed[0].pnl).toBe(-5); // sold 100, bought back 105
    });

    it('rejects a modify with neither SL nor TP instead of disarming', () => {
      const eng = engine();
      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      eng.order('empty', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 110);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);
      const ticket = eng.getOpenTrades()[0].ticket;

      const result = eng.modifyPosition(ticket, {});
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe('INVALID_PARAM');
      // Brackets survive — a garbage/empty modify must not disarm the position
      expect(eng.getPendingExits()).toHaveLength(2);
    });
  });

  // ── 10. Fill-time bracket rejection is loud, never silent ──────────────────
  describe('10. Fill-time inverted bracket', () => {
    it('skips the inverted leg and journals a broker.warning', () => {
      const eng = engine();
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      eng.setRunLogger({ emit: (type: string, _lvl: string, _src: string, data: Record<string, unknown>) => { events.push({ type, data }); } } as never);

      eng.beginBar(bar({ time: T0, open: 100, high: 101, low: 99, close: 100 }), 0);
      // Buy with TP BELOW the fill price — would trigger instantly; MT5
      // refuses to arm it (retcode 10016: Invalid stops)
      eng.order('gap', 'buy', 1, 'fixed', undefined, undefined, undefined, undefined, undefined, undefined, 90, 95);
      eng.beginBar(bar({ time: T0 + 900, open: 100, high: 101, low: 99, close: 100 }), 1);

      // Position opened, SL armed, TP leg rejected
      expect(eng.getOpenTrades()).toHaveLength(1);
      const exits = eng.getPendingExits();
      expect(exits).toHaveLength(1);
      expect(exits[0].id.startsWith('bracket-sl:')).toBe(true);

      const warning = events.find(e => e.type === 'broker.warning');
      expect(warning).toBeDefined();
      expect(warning!.data.leg).toBe('TP');
      expect(warning!.data.level).toBe(95);
    });
  });
});
