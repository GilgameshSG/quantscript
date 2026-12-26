import { describe, it, expect, beforeEach } from 'vitest';
import { getTradeBuiltins, createSelectionState } from '../src/builtins/trade.ts';
import { withArgGuard } from '../src/builtins/types.ts';
import type { CanonicalBroker } from '@quantscript/sim-broker';
import type { QSValue } from '../src/environment.ts';

// ── CanonicalBroker mock ─────────────────────────────────────────────────────────
// The trade.* builtins are mode-agnostic: they parse QSValues, apply host
// concerns (historical-bar guard, journal/audit emission), and dispatch through
// whatever CanonicalBroker they are given. These tests verify the host layer
// against a mock broker; mode-specific behavior (size resolution, risk guards,
// metadata stamping) is covered in live-broker-adapter.test.ts.

describe('Trade Builtins', () => {
  let mockBroker: any; // CanonicalBroker mock — loosely typed so tests can override members

  function makeMockBroker(): CanonicalBroker & Record<string, any> {
    const broker: any = {
      id: 'test',
      // Mutable state tests can seed
      positionsData: [] as any[],
      ordersData: [] as any[],
      quotesMap: new Map<string, { bid: number; ask: number; last: number }>(),

      async createOrder(req: any) {
        return {
          success: true, orderId: 'sim-123', symbol: req.symbol, side: req.side,
          type: req.type, qty: req.qty, status: 'pending',
        };
      },
      async modifyOrder(p: any) {
        return { success: true, orderId: p.orderId, status: 'pending' };
      },
      async cancelOrder(p: any) {
        return { success: true, orderId: p.orderId, status: 'cancelled' };
      },
      // Sim-style close: success with no orderId (no order_placed/probe path)
      async closePosition(_p: any) {
        return { success: true };
      },
      async modifyPosition(_p: any) {
        return { success: true };
      },
      async positions() { return broker.positionsData; },
      async orders() { return broker.ordersData; },
      async fills() { return []; },
      async account() {
        return {
          id: 'test-account', name: 'Test Account', currency: 'USD',
          balance: 10000, equity: 10050, cash: 10000, buyingPower: 9550,
          marginUsed: 500, marginAvailable: 9550, openPnl: 50, closedPnl: 0,
          leverage: 100, positions: 0, marginLevel: 0,
        };
      },
      async symbolInfo(symbol?: string) {
        if (symbol === 'NOPE') return null;
        return {
          symbol: symbol ?? 'EURUSD', description: 'Euro vs US Dollar',
          minTick: 0.00001, lotSize: 100000, minLot: 0.01, maxLot: 100,
          lotStep: 0.01, contractSize: 100000, marginRate: 0.01, currency: 'USD',
          digits: 5, point: 0.00001, spread: 2, bid: 1.1, ask: 1.1002, last: 1.1001,
        };
      },
      async instruments() { return []; },
      async quotes(symbol?: string) {
        return broker.quotesMap.get(symbol ?? '') ?? { bid: 0, ask: 0, last: 0 };
      },
      async formingCandle(_symbol?: string) { return null; },
      capabilities() {
        return { marketOrders: true, limitOrders: true, stopOrders: true };
      },
    };
    return broker;
  }

  function builtins(opts: {
    logFn?: (msg: string) => void;
    tradeContext?: any;
    isHistoricalBarRef?: any;
    auditSinkRef?: any;
  } = {}) {
    return getTradeBuiltins(
      mockBroker,
      undefined,                    // runLoggerRef
      undefined,                    // barHadTradeRef
      opts.logFn as any,            // logFn
      undefined,                    // currentBarRef
      opts.auditSinkRef,            // auditSinkRef
      opts.tradeContext,            // tradeContext
      opts.isHistoricalBarRef,      // isHistoricalBarRef
    );
  }

  beforeEach(() => {
    mockBroker = makeMockBroker();
  });

  it('should return trade builtin definitions with CCXT-style names', () => {
    const defs = builtins();

    expect(defs).toBeDefined();
    expect(Array.isArray(defs)).toBe(true);
    expect(defs.length).toBeGreaterThan(0);

    const names = defs.map(b => b.name);

    // Order placement
    expect(names).toContain('createOrder');
    expect(names).toContain('buy');
    expect(names).toContain('sell');
    expect(names).toContain('buyLimit');
    expect(names).toContain('sellLimit');
    expect(names).toContain('buyStop');
    expect(names).toContain('sellStop');

    // Order management
    expect(names).toContain('modifyOrder');
    expect(names).toContain('cancelOrder');
    expect(names).toContain('closePosition');
    expect(names).toContain('modifyPosition');

    // Introspection
    expect(names).toContain('positions');
    expect(names).toContain('orders');
    expect(names).toContain('fills');

    // Account & symbol info
    expect(names).toContain('account');
    expect(names).toContain('symbolInfo');

    // Capabilities & instruments
    expect(names).toContain('capabilities');
    expect(names).toContain('instruments');
  });

  it('should NOT contain old MQL5-style method names', () => {
    const names = builtins().map(b => b.name);

    // Old MQL5-style names should be gone
    expect(names).not.toContain('Buy');
    expect(names).not.toContain('Sell');
    expect(names).not.toContain('BuyLimit');
    expect(names).not.toContain('SellLimit');
    expect(names).not.toContain('orderSend');
    expect(names).not.toContain('orderModify');
    expect(names).not.toContain('orderDelete');
    expect(names).not.toContain('positionClose');
    expect(names).not.toContain('positionModify');
    expect(names).not.toContain('positionsTotal');
    expect(names).not.toContain('positionGetTicket');
    expect(names).not.toContain('accountInfoDouble');
    expect(names).not.toContain('symbolInfoDouble');
  });

  it('should create selection state with canonical types', () => {
    const selection = createSelectionState();
    expect(selection).toBeDefined();
    expect(selection.orders).toEqual([]);
    expect(selection.fills).toEqual([]);
    expect(selection.positions).toEqual([]);
    expect(selection.accountInfo).toBeNull();
    expect(selection.instrumentCache).toBeDefined();
    expect(selection.latestQuotes).toBeDefined();
  });

  it('cancelOrder rejects a bare string with an error naming { orderId }', () => {
    const cancelOrder = builtins().find(b => b.name === 'cancelOrder')!;
    const guarded = withArgGuard(cancelOrder);
    expect(() => guarded([{ kind: 'string', value: 'ord-1' }], {} as any))
      .toThrow('trade.cancelOrder() expects a single object argument, e.g. trade.cancelOrder({ orderId })');
  });

  describe('reason → order metadata wiring', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const num = (value: number): QSValue => ({ kind: 'number', value });
    const arr = (values: QSValue[]): QSValue => ({ kind: 'array', values } as QSValue);

    it('should merge reason into metadata sent to broker.createOrder', async () => {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-456', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const buy = builtins().find(b => b.name === 'buy')!;

      await buy.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
        ['reason', str('RSI oversold + trend up')],
      ])], {} as any);

      expect(captured).not.toBeNull();
      expect(captured.metadata).toBeDefined();
      expect(captured.metadata.reason).toBe('RSI oversold + trend up');
    });

    it('should let explicit metadata.reason take precedence over top-level reason', async () => {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-789', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const sell = builtins().find(b => b.name === 'sell')!;

      await sell.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
        ['reason', str('top-level reason')],
        ['metadata', obj([['reason', str('explicit metadata reason')]])],
      ])], {} as any);

      expect(captured.metadata.reason).toBe('explicit metadata reason');
    });

    it('should not set metadata when no reason or metadata is provided', async () => {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-000', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const buy = builtins().find(b => b.name === 'buy')!;

      await buy.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
      ])], {} as any);

      expect(captured.metadata).toBeUndefined();
    });

    it('should forward reason and tags as canonical closePosition params', async () => {
      let captured: any = null;
      mockBroker.closePosition = async (p: any) => {
        captured = p;
        return { success: true };
      };
      const closePosition = builtins().find(b => b.name === 'closePosition')!;

      await closePosition.handler([obj([
        ['positionId', str('pos-1')],
        ['qty', num(1000)],
        ['reason', str('take profit hit manually')],
        ['tags', arr([str('exit'), str('take-profit')])],
      ])], {} as any);

      expect(captured).not.toBeNull();
      expect(captured.positionId).toBe('pos-1');
      expect(captured.qty).toBe(1000);
      expect(captured.reason).toBe('take profit hit manually');
      expect(captured.tags).toEqual(['exit', 'take-profit']);
    });

    it('should reject size in closePosition with INVALID_PARAM and never call the broker', async () => {
      let called = false;
      mockBroker.closePosition = async () => {
        called = true;
        return { success: true };
      };
      const closePosition = builtins().find(b => b.name === 'closePosition')!;

      const result = await closePosition.handler([obj([
        ['positionId', str('pos-1')],
        ['size', obj([['lots', num(0.02)]])],
      ])], {} as any);

      expect(called).toBe(false);
      expect(result.kind).toBe('object');
      if (result.kind === 'object') {
        expect(result.fields.get('success')).toEqual({ kind: 'boolean', value: false });
        const error = result.fields.get('error');
        expect(error?.kind).toBe('object');
        if (error?.kind === 'object') {
          expect(error.fields.get('code')).toEqual({ kind: 'string', value: 'INVALID_PARAM' });
        }
      }
    });

    it.each([0, -1])('should reject explicit qty %i in closePosition with INVALID_PARAM and never call the broker', async (qty) => {
      let called = false;
      mockBroker.positionsData = [{ id: 'pos-1', qty: 4, side: 'buy', symbol: 'XAUUSD' }];
      mockBroker.closePosition = async () => {
        called = true;
        return { success: true };
      };
      const closePosition = builtins().find(b => b.name === 'closePosition')!;

      const result = await closePosition.handler([obj([
        ['positionId', str('pos-1')],
        ['qty', num(qty)],
      ])], {} as any);

      expect(called).toBe(false);
      expect(result.kind).toBe('object');
      if (result.kind === 'object') {
        expect(result.fields.get('success')).toEqual({ kind: 'boolean', value: false });
        const error = result.fields.get('error');
        expect(error?.kind).toBe('object');
        if (error?.kind === 'object') {
          expect(error.fields.get('code')).toEqual({ kind: 'string', value: 'INVALID_PARAM' });
        }
      }
    });

    it('should default to the full position qty when qty is omitted', async () => {
      let captured: any = null;
      mockBroker.positionsData = [{ id: 'pos-1', qty: 4, side: 'buy', symbol: 'XAUUSD' }];
      mockBroker.closePosition = async (p: any) => {
        captured = p;
        return { success: true };
      };
      const closePosition = builtins().find(b => b.name === 'closePosition')!;

      await closePosition.handler([obj([
        ['positionId', str('pos-1')],
      ])], {} as any);

      expect(captured).not.toBeNull();
      expect(captured.qty).toBe(4);
    });

    it('should merge array-form tags into metadata sent to broker.createOrder', async () => {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-t1', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const buy = builtins().find(b => b.name === 'buy')!;

      await buy.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
        ['tags', arr([str('momentum'), str('ema-cross')])],
      ])], {} as any);

      expect(captured.metadata).toBeDefined();
      expect(captured.metadata.tags).toEqual(['momentum', 'ema-cross']);
    });

    it('should merge object-form tags into metadata as-is', async () => {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-t2', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const buy = builtins().find(b => b.name === 'buy')!;

      await buy.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
        ['tags', obj([['setup', str('breakout')]])],
      ])], {} as any);

      expect(captured.metadata).toBeDefined();
      // Object form lands in req.tags and wins in metadata — preserves pre-refactor
      // live semantics (journal-only key normalization happens in extractJournalMeta).
      expect(captured.metadata.tags).toEqual({ setup: 'breakout' });
    });

    it('should let explicit metadata.tags take precedence over top-level tags', async () => {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-t3', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const sell = builtins().find(b => b.name === 'sell')!;

      await sell.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
        ['tags', arr([str('top-level')])],
        ['metadata', obj([['tags', arr([str('explicit')])]])],
      ])], {} as any);

      expect(captured.metadata.tags).toEqual(['explicit']);
    });
  });

  describe('default order symbol from tradeContext', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const num = (value: number): QSValue => ({ kind: 'number', value });
    const nul = (): QSValue => ({ kind: 'null' } as QSValue);

    const tradeContext = {
      deploymentId: 'd', strategyId: 's', deployRef: 'r', scriptId: 'sc',
      runId: 'run', symbol: 'GOLD', mode: 'LIVE',
    };

    function captureCreateOrder() {
      let captured: any = null;
      mockBroker.createOrder = async (req: any) => {
        captured = req;
        return { success: true, orderId: 'sim-d1', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      return () => captured;
    }

    function errorCode(result: QSValue): string | undefined {
      if (result.kind !== 'object') return undefined;
      const error = result.fields.get('error');
      if (!error || error.kind !== 'object') return undefined;
      const code = error.fields.get('code');
      return code && code.kind === 'string' ? code.value : undefined;
    }

    it('fills an omitted symbol from the deployment symbol', async () => {
      const captured = captureCreateOrder();
      const buy = builtins({ tradeContext }).find(b => b.name === 'buy')!;
      await buy.handler([obj([['qty', num(0.01)]])], {} as any);
      expect(captured().symbol).toBe('GOLD');
    });

    it('fills a null symbol from the deployment symbol', async () => {
      const captured = captureCreateOrder();
      const sell = builtins({ tradeContext }).find(b => b.name === 'sell')!;
      await sell.handler([obj([['symbol', nul()], ['qty', num(0.01)]])], {} as any);
      expect(captured().symbol).toBe('GOLD');
    });

    it('lets an explicit symbol win over the deployment symbol', async () => {
      const captured = captureCreateOrder();
      const buy = builtins({ tradeContext }).find(b => b.name === 'buy')!;
      await buy.handler([obj([['symbol', str('XAUUSD')], ['qty', num(0.01)]])], {} as any);
      expect(captured().symbol).toBe('XAUUSD');
    });

    it('still fails loudly with no context symbol and no script symbol', async () => {
      const buy = builtins().find(b => b.name === 'buy')!;
      const result = await buy.handler([obj([['qty', num(0.01)]])], {} as any);
      expect(errorCode(result)).toBe('INVALID_PARAM');
    });

    it('applies to createOrder and pending order types too', async () => {
      const captured = captureCreateOrder();
      const defs = builtins({ tradeContext });
      await defs.find(b => b.name === 'createOrder')!.handler(
        [obj([['side', str('buy')], ['qty', num(0.01)]])], {} as any);
      expect(captured().symbol).toBe('GOLD');
      await defs.find(b => b.name === 'buyLimit')!.handler(
        [obj([['qty', num(0.01)], ['price', num(2000)]])], {} as any);
      expect(captured().symbol).toBe('GOLD');
      await defs.find(b => b.name === 'sellStop')!.handler(
        [obj([['qty', num(0.01)], ['stopPrice', num(1900)]])], {} as any);
      expect(captured().symbol).toBe('GOLD');
    });
  });

  describe('historical bar guard', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const num = (value: number): QSValue => ({ kind: 'number', value });

    function getField(result: QSValue, name: string): QSValue | undefined {
      if (typeof result !== 'object' || result.kind !== 'object') return undefined;
      return result.fields.get(name);
    }

    function errorCode(result: QSValue): string | undefined {
      const error = getField(result, 'error');
      if (!error || error.kind !== 'object') return undefined;
      const code = error.fields.get('code');
      return code && code.kind === 'string' ? code.value : undefined;
    }

    function buildBuiltins(isHistoricalBarRef: { current: boolean }) {
      return builtins({ isHistoricalBarRef });
    }

    it('suppresses trade.buy on a historical bar and never calls broker.createOrder', async () => {
      let createOrderCalls = 0;
      mockBroker.createOrder = async () => {
        createOrderCalls++;
        throw new Error('createOrder must not be called on a historical bar');
      };
      const buy = buildBuiltins({ current: true }).find(b => b.name === 'buy')!;

      const result = await buy.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
      ])], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: false });
      expect(errorCode(result)).toBe('HISTORICAL_BAR');
      expect(createOrderCalls).toBe(0);
    });

    it('suppresses closePosition on a historical bar and never calls broker.closePosition', async () => {
      let closeCalls = 0;
      mockBroker.closePosition = async () => {
        closeCalls++;
        throw new Error('closePosition must not be called on a historical bar');
      };
      const closePosition = buildBuiltins({ current: true }).find(b => b.name === 'closePosition')!;

      const result = await closePosition.handler([obj([
        ['positionId', str('pos-1')],
      ])], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: false });
      expect(errorCode(result)).toBe('HISTORICAL_BAR');
      expect(closeCalls).toBe(0);
    });

    it('suppresses cancelOrder on a historical bar and never calls broker.cancelOrder', async () => {
      let cancelCalls = 0;
      mockBroker.cancelOrder = async () => {
        cancelCalls++;
        throw new Error('cancelOrder must not be called on a historical bar');
      };
      const cancelOrder = buildBuiltins({ current: true }).find(b => b.name === 'cancelOrder')!;

      const result = await cancelOrder.handler([obj([
        ['orderId', str('ord-1')],
      ])], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: false });
      expect(errorCode(result)).toBe('HISTORICAL_BAR');
      expect(cancelCalls).toBe(0);
    });

    it('suppresses modifyOrder and modifyPosition on a historical bar', async () => {
      let modifyOrderCalls = 0;
      let modifyPositionCalls = 0;
      mockBroker.modifyOrder = async () => { modifyOrderCalls++; throw new Error('must not be called'); };
      mockBroker.modifyPosition = async () => { modifyPositionCalls++; throw new Error('must not be called'); };
      const defs = buildBuiltins({ current: true });

      const modifyOrder = defs.find(b => b.name === 'modifyOrder')!;
      const orderResult = await modifyOrder.handler([obj([['orderId', str('ord-1')], ['price', num(1.1)]])], {} as any);
      expect(errorCode(orderResult)).toBe('HISTORICAL_BAR');
      expect(modifyOrderCalls).toBe(0);

      const modifyPosition = defs.find(b => b.name === 'modifyPosition')!;
      const posResult = await modifyPosition.handler([obj([['positionId', str('pos-1')], ['stopLoss', num(1.05)]])], {} as any);
      expect(errorCode(posResult)).toBe('HISTORICAL_BAR');
      expect(modifyPositionCalls).toBe(0);
    });

    it('passes orders through when the ref is false (latest bar)', async () => {
      let createOrderCalls = 0;
      mockBroker.createOrder = async (req: any) => {
        createOrderCalls++;
        return { success: true, orderId: 'sim-live', symbol: req.symbol, side: req.side, type: req.type, qty: req.qty, status: 'pending' };
      };
      const buy = buildBuiltins({ current: false }).find(b => b.name === 'buy')!;

      const result = await buy.handler([obj([
        ['symbol', str('EURUSD')],
        ['qty', num(1000)],
      ])], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(createOrderCalls).toBe(1);
    });

    it('logs only one suppression WARN per run even with many suppressed calls', async () => {
      const logs: string[] = [];
      const logFn = (msg: string) => { logs.push(msg); };
      const ref = { current: true, suppressedCount: 0 };
      const buy = builtins({ logFn, isHistoricalBarRef: ref }).find(b => b.name === 'buy')!;

      for (let k = 0; k < 5; k++) {
        const result = await buy.handler([obj([
          ['symbol', str('EURUSD')],
          ['qty', num(1000)],
        ])], {} as any);
        expect(errorCode(result)).toBe('HISTORICAL_BAR');
      }

      expect(ref.suppressedCount).toBe(5);
      expect(logs.filter(m => m.includes('suppressed')).length).toBe(1);
    });

    it('does not gate read-only introspection on a historical bar', async () => {
      const positions = buildBuiltins({ current: true }).find(b => b.name === 'positions')!;

      const result = await positions.handler([], {} as any);
      expect(result.kind).toBe('array');
    });
  });

  describe('filtered introspection (positions/orders filter object)', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const bool = (value: boolean): QSValue => ({ kind: 'boolean', value });

    const mkPos = (id: string, symbol: string, side: 'buy' | 'sell', comment: string | null, qty = 100): any => ({
      id, symbol, side, qty,
      avgEntryPrice: 1.1, markPrice: 1.1, openPnl: 0, closedPnl: 0,
      marginUsed: 0, leverage: null, liquidationPrice: null,
      stopLoss: null, takeProfit: null, deploymentId: null, strategyId: null,
      comment, openedAt: 0, updatedAt: 0, rawBrokerPayload: null,
    });

    const mkOrder = (id: string, symbol: string, side: 'buy' | 'sell', type: string, status: string, comment: string | null): any => ({
      id, clientOrderId: '', brokerOrderId: null, symbol, side,
      type, status, qty: 100, filledQty: 0, remainingQty: 100,
      avgFillPrice: null, price: 1.1, stopPrice: null, timeInForce: 'GTC',
      deploymentId: null, strategyId: null, runId: null, comment,
      tags: {}, createdAt: 0, updatedAt: 0, expiresAt: null,
    });

    function idsOf(result: QSValue): string[] {
      if (result.kind !== 'array') return [];
      return result.values.map(v => {
        if (v.kind !== 'object') return '';
        const id = v.fields.get('id');
        return id && id.kind === 'string' ? id.value : '';
      });
    }

    beforeEach(() => {
      mockBroker.positionsData = [
        mkPos('pos-1', 'EURUSD', 'buy', 'MyStrat|a'),
        mkPos('pos-2', 'EURUSD', 'sell', 'MyStrat|b', 50),
        mkPos('pos-3', 'BTCUSD', 'buy', 'Other|c', 1),
        mkPos('pos-4', 'EURUSD', 'buy', null, 10),
      ];
      mockBroker.ordersData = [
        mkOrder('ord-1', 'EURUSD', 'buy', 'limit', 'open', 'MyStrat|x'),
        mkOrder('ord-2', 'EURUSD', 'sell', 'stop', 'pending', 'MyStrat|y'),
        mkOrder('ord-3', 'BTCUSD', 'buy', 'limit', 'filled', 'Other|z'),
        mkOrder('ord-4', 'EURUSD', 'buy', 'limit', 'cancelled', 'MyStrat|w'),
      ];
    });

    it('zero-arg positions() returns everything (unchanged behavior)', async () => {
      const positions = builtins().find(b => b.name === 'positions')!;
      const result = await positions.handler([], {} as any);
      expect(idsOf(result)).toEqual(['pos-1', 'pos-2', 'pos-3', 'pos-4']);
    });

    it('positions tag filter matches on comment prefix', async () => {
      const positions = builtins().find(b => b.name === 'positions')!;
      const result = await positions.handler([obj([['tag', str('MyStrat|')]])], {} as any);
      expect(idsOf(result)).toEqual(['pos-1', 'pos-2']);
    });

    it('positions symbol + side filters AND together', async () => {
      const positions = builtins().find(b => b.name === 'positions')!;
      const result = await positions.handler([obj([['symbol', str('EURUSD')], ['side', str('buy')]])], {} as any);
      expect(idsOf(result)).toEqual(['pos-1', 'pos-4']);
    });

    it('positions with null comment never matches a tag filter', async () => {
      const positions = builtins().find(b => b.name === 'positions')!;
      const result = await positions.handler([obj([['tag', str('')]])], {} as any);
      // Empty tag matches everything (unset semantics)
      expect(idsOf(result)).toEqual(['pos-1', 'pos-2', 'pos-3', 'pos-4']);
    });

    it('zero-arg orders() returns everything including terminal statuses', async () => {
      const orders = builtins().find(b => b.name === 'orders')!;
      const result = await orders.handler([], {} as any);
      expect(idsOf(result)).toEqual(['ord-1', 'ord-2', 'ord-3', 'ord-4']);
    });

    it('filtered orders exclude terminal statuses by default', async () => {
      const orders = builtins().find(b => b.name === 'orders')!;
      const result = await orders.handler([obj([['tag', str('MyStrat|')]])], {} as any);
      // ord-4 is cancelled — excluded by default when filtering
      expect(idsOf(result)).toEqual(['ord-1', 'ord-2']);
    });

    it('includeTerminal: true restores terminal orders', async () => {
      const orders = builtins().find(b => b.name === 'orders')!;
      const result = await orders.handler([obj([['tag', str('MyStrat|')], ['includeTerminal', bool(true)]])], {} as any);
      expect(idsOf(result)).toEqual(['ord-1', 'ord-2', 'ord-4']);
    });

    it('orders type filter narrows by order type', async () => {
      const orders = builtins().find(b => b.name === 'orders')!;
      const result = await orders.handler([obj([['tag', str('MyStrat|')], ['type', str('limit')]])], {} as any);
      expect(idsOf(result)).toEqual(['ord-1']);
    });

    it('non-object filter throws (fail-loud)', async () => {
      const positions = builtins().find(b => b.name === 'positions')!;
      await expect(positions.handler([str('MyStrat|')], {} as any))
        .rejects.toThrow(/filter must be an object/);
    });
  });

  describe('bulk operations (cancelAll / closeAll)', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const arr = (values: QSValue[]): QSValue => ({ kind: 'array', values } as QSValue);
    const idArr = (...ids: string[]): QSValue => arr(ids.map(id => obj([['id', str(id)]])));

    function getField(result: QSValue, name: string): QSValue | undefined {
      if (typeof result !== 'object' || result.kind !== 'object') return undefined;
      return result.fields.get(name);
    }

    it('cancelAll cancels each order and counts successes', async () => {
      const cancelled: string[] = [];
      mockBroker.cancelOrder = async (p: any) => {
        cancelled.push(p.orderId);
        return { success: true, orderId: p.orderId, status: 'cancelled' };
      };
      const cancelAll = builtins().find(b => b.name === 'cancelAll')!;

      const result = await cancelAll.handler([idArr('ord-1', 'ord-2', 'ord-3')], {} as any);

      expect(cancelled).toEqual(['ord-1', 'ord-2', 'ord-3']);
      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(getField(result, 'cancelled')).toEqual({ kind: 'number', value: 3 });
      expect(getField(result, 'cancelFailed')).toEqual({ kind: 'number', value: 0 });
    });

    it('cancelAll is best-effort: continues after individual failure and counts it', async () => {
      mockBroker.cancelOrder = async (p: any) => {
        if (p.orderId === 'ord-2') throw new Error('order not found');
        return { success: true, orderId: p.orderId, status: 'cancelled' };
      };
      const cancelAll = builtins().find(b => b.name === 'cancelAll')!;

      const result = await cancelAll.handler([idArr('ord-1', 'ord-2', 'ord-3')], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(getField(result, 'cancelled')).toEqual({ kind: 'number', value: 2 });
      expect(getField(result, 'cancelFailed')).toEqual({ kind: 'number', value: 1 });
    });

    it('closeAll closes each position and forwards reason/tags', async () => {
      const closeParams: any[] = [];
      mockBroker.closePosition = async (p: any) => {
        closeParams.push(p);
        return { success: true };
      };
      mockBroker.positionsData = [
        { id: 'pos-1', symbol: 'EURUSD', side: 'buy', qty: 100 } as any,
        { id: 'pos-2', symbol: 'EURUSD', side: 'sell', qty: 50 } as any,
      ];
      const closeAll = builtins().find(b => b.name === 'closeAll')!;

      const result = await closeAll.handler([
        idArr('pos-1', 'pos-2'),
        obj([['reason', str('trend flatten')], ['tags', arr([str('exit')])]]),
      ], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(getField(result, 'closed')).toEqual({ kind: 'number', value: 2 });
      expect(getField(result, 'closeFailed')).toEqual({ kind: 'number', value: 0 });
      expect(closeParams).toHaveLength(2);
      expect(closeParams[0].reason).toBe('trend flatten');
      expect(closeParams[0].tags).toEqual(['exit']);
    });

    it('closeAll counts a broker-refused close as failed even when the status probe fails (#122)', async () => {
      mockBroker.closePosition = async () => ({
        success: true, orderId: 'C', status: 'rejected_by_broker', filledQty: 0,
      });
      mockBroker.getOrderStatus = async () => { throw new Error('404 Not Found'); };
      const closeAll = builtins().find(b => b.name === 'closeAll')!;

      const result = await closeAll.handler([idArr('P')], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(getField(result, 'closed')).toEqual({ kind: 'number', value: 0 });
      expect(getField(result, 'closeFailed')).toEqual({ kind: 'number', value: 1 });
    });

    it('closeAll counts a refused close and a filled close separately (#122)', async () => {
      mockBroker.closePosition = async (p: any) => {
        if (p.positionId === 'P1') {
          return { success: true, orderId: 'C1', status: 'rejected_by_broker', filledQty: 0 };
        }
        return { success: true };
      };
      mockBroker.getOrderStatus = async () => { throw new Error('404 Not Found'); };
      const closeAll = builtins().find(b => b.name === 'closeAll')!;

      const result = await closeAll.handler([idArr('P1', 'P2')], {} as any);

      expect(getField(result, 'closed')).toEqual({ kind: 'number', value: 1 });
      expect(getField(result, 'closeFailed')).toEqual({ kind: 'number', value: 1 });
    });

    it('closePosition returns BROKER_ERROR when the broker call throws (#126)', async () => {
      mockBroker.closePosition = async () => { throw new Error('timeout'); };
      const closePosition = builtins().find(b => b.name === 'closePosition')!;

      const result = await closePosition.handler([obj([['positionId', str('P1')]])], {} as any);

      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: false });
      const error = getField(result, 'error');
      expect(error && error.kind === 'object' && error.fields.get('code')).toEqual({ kind: 'string', value: 'BROKER_ERROR' });
      expect(error && error.kind === 'object' && error.fields.get('message')).toEqual({ kind: 'string', value: 'timeout' });
    });

    it('closeAll continues after one position times out and counts it as failed (#126)', async () => {
      const attempted: string[] = [];
      mockBroker.closePosition = async (p: any) => {
        attempted.push(p.positionId);
        if (p.positionId === 'B') throw new Error('timeout');
        return { success: true };
      };
      const closeAll = builtins().find(b => b.name === 'closeAll')!;

      const result = await closeAll.handler([idArr('A', 'B', 'C')], {} as any);

      expect(attempted).toEqual(['A', 'B', 'C']);
      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(getField(result, 'closed')).toEqual({ kind: 'number', value: 2 });
      expect(getField(result, 'closeFailed')).toEqual({ kind: 'number', value: 1 });
    });

    it('HISTORICAL_BAR rejections are silently skipped, not counted as failures', async () => {
      let cancelCalls = 0;
      mockBroker.cancelOrder = async () => {
        cancelCalls++;
        throw new Error('cancelOrder must not be called on a historical bar');
      };
      const ref = { current: true, suppressedCount: 0 };
      const cancelAll = builtins({ isHistoricalBarRef: ref }).find(b => b.name === 'cancelAll')!;

      const result = await cancelAll.handler([idArr('ord-1', 'ord-2')], {} as any);

      expect(cancelCalls).toBe(0);
      expect(getField(result, 'success')).toEqual({ kind: 'boolean', value: true });
      expect(getField(result, 'cancelled')).toEqual({ kind: 'number', value: 0 });
      expect(getField(result, 'cancelFailed')).toEqual({ kind: 'number', value: 0 });
    });

    it('non-array input throws (fail-loud)', async () => {
      const cancelAll = builtins().find(b => b.name === 'cancelAll')!;
      await expect(cancelAll.handler([str('ord-1')], {} as any))
        .rejects.toThrow(/expects an array/);
    });
  });

  describe('contractSize', () => {
    const str = (value: string): QSValue => ({ kind: 'string', value });

    it('returns the contract size when symbolInfo is available', async () => {
      const contractSize = builtins().find(b => b.name === 'contractSize')!;

      const result = await contractSize.handler([str('EURUSD')], {} as any);
      expect(result).toEqual({ kind: 'number', value: 100000 });
    });

    it('returns null when symbolInfo is unavailable (no silent 1.0 default)', async () => {
      const logs: string[] = [];
      const logFn = (msg: string) => { logs.push(msg); };
      const contractSize = builtins({ logFn }).find(b => b.name === 'contractSize')!;

      const result = await contractSize.handler([str('NOPE')], {} as any);
      expect(result.kind).toBe('null');
      expect(logs.some(m => m.includes('returning null'))).toBe(true);
    });

    it('defaults to the strategy symbol from tradeContext', async () => {
      const tradeContext = {
        deploymentId: 'd', strategyId: 's', deployRef: 'r', scriptId: 'sc',
        runId: 'run', symbol: 'EURUSD', mode: 'LIVE',
      };
      const contractSize = builtins({ tradeContext }).find(b => b.name === 'contractSize')!;

      const result = await contractSize.handler([], {} as any);
      expect(result).toEqual({ kind: 'number', value: 100000 });
    });

    it('falls through to the broker default symbol when no arg and no tradeContext (QS-032)', async () => {
      // Mimic the SimBroker CanonicalBroker contract: symbolInfo('') resolves
      // the broker's default symbol (setDefaultSymbol) — the .mjs parity path.
      mockBroker.symbolInfo = (async (sym?: string) => {
        const resolved = sym || 'XAUUSD';
        return {
          symbol: resolved, description: resolved,
          minTick: 0.01, lotSize: 100, minLot: 0.01, maxLot: 100,
          lotStep: 0.01, contractSize: 100, marginRate: 0.01, currency: 'USD',
          digits: 2, point: 0.01, spread: 3, bid: 2000, ask: 2000.3, last: 2000.1,
        };
      }) as any;
      const contractSize = builtins().find(b => b.name === 'contractSize')!;

      const result = await contractSize.handler([], {} as any);
      expect(result).toEqual({ kind: 'number', value: 100 });
    });

    it('warns and returns null when no symbol context resolves (QS-032)', async () => {
      const logs: string[] = [];
      const logFn = (msg: string) => { logs.push(msg); };
      const contractSize = builtins({ logFn }).find(b => b.name === 'contractSize')!;

      // No arg, no tradeContext, and the broker resolves nothing (empty view
      // symbol) — must be a loud null, never a generic registry default.
      const result = await contractSize.handler([], {} as any);
      expect(result.kind).toBe('null');
      expect(logs.some(m => m.includes('returning null'))).toBe(true);
    });
  });

  describe('symbolInfo', () => {
    const str = (value: string): QSValue => ({ kind: 'string', value });

    it('falls through to the broker default symbol when no arg and no tradeContext (QS-032)', async () => {
      mockBroker.symbolInfo = (async (sym?: string) => {
        const resolved = sym || 'XAUUSD';
        return {
          symbol: resolved, description: resolved,
          minTick: 0.01, lotSize: 100, minLot: 0.01, maxLot: 100,
          lotStep: 0.01, contractSize: 100, marginRate: 0.01, currency: 'USD',
          digits: 2, point: 0.01, spread: 3, bid: 2000, ask: 2000.3, last: 2000.1,
        };
      }) as any;
      const symbolInfo = builtins().find(b => b.name === 'symbolInfo')!;

      const result = await symbolInfo.handler([], {} as any);
      expect(result.kind).toBe('object');
      expect((result as any).fields.get('symbol')).toEqual({ kind: 'string', value: 'XAUUSD' });
    });

    it('warns and returns null when no symbol context resolves (QS-032)', async () => {
      const logs: string[] = [];
      const logFn = (msg: string) => { logs.push(msg); };
      const symbolInfo = builtins({ logFn }).find(b => b.name === 'symbolInfo')!;

      const result = await symbolInfo.handler([], {} as any);
      expect(result.kind).toBe('null');
      expect(logs.some(m => m.includes('returning null'))).toBe(true);
    });

    it('returns the instrument for an explicit symbol', async () => {
      const symbolInfo = builtins().find(b => b.name === 'symbolInfo')!;
      const result = await symbolInfo.handler([str('EURUSD')], {} as any);
      expect(result.kind).toBe('object');
      expect((result as any).fields.get('symbol')).toEqual({ kind: 'string', value: 'EURUSD' });
    });

    it('exposes assetClass, isCfd, sessionStatus and sessions from the view', async () => {
      mockBroker.symbolInfo = (async () => ({
        symbol: 'XAUUSD', description: 'XAUUSD',
        minTick: 0.01, lotSize: 100, minLot: 0.01, maxLot: 100,
        lotStep: 0.01, contractSize: 100, marginRate: 0.01, currency: 'USD',
        digits: 2, point: 0.01, spread: 3, bid: 2000, ask: 2000.3, last: 2000.1,
        assetClass: 'commodity', isCfd: true, sessionStatus: 'closed',
        sessions: {
          quotes: {
            timeZoneOffset: '+03:00', sun: [], mon: [{ start: '01:00', end: '23:59' }],
            tue: [], wed: [], thu: [], fri: [], sat: [],
          },
          tradable: null,
        },
      })) as any;
      const symbolInfo = builtins().find(b => b.name === 'symbolInfo')!;
      const result: any = await symbolInfo.handler([str('XAUUSD')], {} as any);
      expect(result.fields.get('assetClass')).toEqual({ kind: 'string', value: 'commodity' });
      expect(result.fields.get('isCfd')).toEqual({ kind: 'boolean', value: true });
      expect(result.fields.get('sessionStatus')).toEqual({ kind: 'string', value: 'closed' });
      const sessions = result.fields.get('sessions');
      expect(sessions.kind).toBe('object');
      const quotes = sessions.fields.get('quotes');
      expect(quotes.fields.get('timeZoneOffset')).toEqual({ kind: 'string', value: '+03:00' });
      expect(quotes.fields.get('sun')).toEqual({ kind: 'array', values: [] });
      expect(quotes.fields.get('mon').values[0].fields.get('start')).toEqual({ kind: 'string', value: '01:00' });
      expect(sessions.fields.get('tradable')).toEqual({ kind: 'null' });
    });

    it('defaults assetClass and isCfd but omits sessions when the view does not carry them', async () => {
      mockBroker.symbolInfo = (async () => ({
        symbol: 'EURUSD', description: 'EURUSD',
        minTick: 0.00001, lotSize: 100000, minLot: 0.01, maxLot: 100,
        lotStep: 0.01, contractSize: 100000, marginRate: 0.01, currency: 'USD',
        digits: 5, point: 0.00001, spread: 3, bid: 1.08, ask: 1.08003, last: 1.08,
      })) as any;
      const symbolInfo = builtins().find(b => b.name === 'symbolInfo')!;
      const result: any = await symbolInfo.handler([str('EURUSD')], {} as any);
      expect(result.fields.get('assetClass')).toEqual({ kind: 'string', value: 'unknown' });
      expect(result.fields.get('isCfd')).toEqual({ kind: 'boolean', value: false });
      // Sessions are live-only: sim/backtest views omit them, so scripts see no fields.
      expect(result.fields.has('sessionStatus')).toBe(false);
      expect(result.fields.has('sessions')).toBe(false);
    });
  });


  describe('orderStatus', () => {
    const str = (value: string): QSValue => ({ kind: 'string', value });

    function errorCode(result: QSValue): string | undefined {
      if (result.kind !== 'object') return undefined;
      const error = result.fields.get('error');
      if (!error || error.kind !== 'object') return undefined;
      const code = error.fields.get('code');
      return code && code.kind === 'string' ? code.value : undefined;
    }

    it('reports NOT_SUPPORTED when the broker lacks getOrderStatus', async () => {
      const orderStatus = builtins().find(b => b.name === 'orderStatus')!;
      const result = await orderStatus.handler([str('ord-1')], {} as any);
      expect(errorCode(result)).toBe('NOT_SUPPORTED');
    });
  });

  describe('broker rejection surfacing', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const num = (value: number): QSValue => ({ kind: 'number', value });

    function resultError(result: QSValue): { code?: string; message?: string } {
      if (result.kind !== 'object') return {};
      const error = result.fields.get('error');
      if (!error || error.kind !== 'object') return {};
      const code = error.fields.get('code');
      const message = error.fields.get('message');
      return {
        code: code && code.kind === 'string' ? code.value : undefined,
        message: message && message.kind === 'string' ? message.value : undefined,
      };
    }

    // Copied from broker order 2705163: a Bruno boost that ACKed then settled
    // as REJECTED with errorCode -993 / ERROR_REQUEST_PRICE_NOT_AVAILABLE.
    function rejectedOrder(overrides: Record<string, any> = {}) {
      return {
        id: '2705163', clientOrderId: '', brokerOrderId: '2705163',
        symbol: 'XAUUSD', side: 'sell', type: 'market',
        status: 'rejected_by_broker',
        qty: 1, filledQty: 0, remainingQty: 1,
        avgFillPrice: null, price: null, stopPrice: null, timeInForce: 'GTC',
        deploymentId: 'D7A7', strategyId: 'D7A7', runId: null,
        comment: 'AUGR6', tags: {},
        createdAt: 1788209949, updatedAt: 1788209949, expiresAt: null,
        rawBrokerPayload: {
          orderId: '2705163', orderStatus: 'REJECTED',
          errorCode: -993, errorDescription: 'ERROR_REQUEST_PRICE_NOT_AVAILABLE',
        },
        brokerErrors: [{
          code: 'REJECTED_BY_BROKER',
          message: '-993 ERROR_REQUEST_PRICE_NOT_AVAILABLE',
          brokerCode: '-993',
          brokerMessage: 'ERROR_REQUEST_PRICE_NOT_AVAILABLE',
          orderId: '2705163', recoverable: false, timestamp: 1788209949,
        }],
        ...overrides,
      };
    }

    async function placeSell() {
      const events: any[] = [];
      const sell = builtins({ auditSinkRef: { current: (e: any) => events.push(e) } })
        .find(b => b.name === 'sell')!;
      const result = await sell.handler([obj([
        ['symbol', str('XAUUSD')],
        ['qty', num(1)],
      ])], {} as any);
      return { events, result };
    }

    beforeEach(() => {
      // The gateway ACKs, then its own status poll sees the dealer rejection and
      // reports it on the placement result.
      mockBroker.createOrder = async (req: any) => ({
        success: true, orderId: '2705163', symbol: req.symbol, side: req.side,
        type: req.type, qty: req.qty, filledQty: 0, status: 'rejected_by_broker',
      });
    });

    it('emits trade.rejected with the broker error detail and fails the order', async () => {
      mockBroker.getOrderStatus = async () => ({ order: rejectedOrder() });

      const { events, result } = await placeSell();

      const rejected = events.find(e => e.kind === 'trade.rejected');
      expect(rejected).toBeDefined();
      expect(rejected.orderId).toBe('2705163');
      expect(rejected.errorCode).toBe(-993);
      expect(rejected.errorDescription).toBe('ERROR_REQUEST_PRICE_NOT_AVAILABLE');
      expect(rejected.reason).toBe('-993 ERROR_REQUEST_PRICE_NOT_AVAILABLE');
      expect(resultError(result)).toEqual({
        code: 'REJECTED', message: '-993 ERROR_REQUEST_PRICE_NOT_AVAILABLE',
      });
    });

    it('still reports the rejection when the status read fails transiently', async () => {
      // Bruno's first status read can 404/500 even for a settled order.
      mockBroker.getOrderStatus = async () => { throw new Error('404 Not Found'); };

      const { events, result } = await placeSell();

      const rejected = events.find(e => e.kind === 'trade.rejected');
      expect(rejected).toBeDefined();
      expect(rejected.reason).toBe('Broker reported rejected_by_broker');
      expect(resultError(result).code).toBe('REJECTED');
    });

    it('keeps a filled order on the success path', async () => {
      mockBroker.createOrder = async (req: any) => ({
        success: true, orderId: '2705200', symbol: req.symbol, side: req.side,
        type: req.type, qty: req.qty, filledQty: req.qty, avgFillPrice: 4449.08,
        status: 'filled', positionId: '2705201',
      });
      mockBroker.getOrderStatus = async () => ({
        order: rejectedOrder({
          id: '2705200', brokerOrderId: '2705200', status: 'filled',
          filledQty: 1, avgFillPrice: 4449.08,
          rawBrokerPayload: { orderId: '2705200', orderStatus: 'FILLED' },
          brokerErrors: [],
        }),
      });

      const { events, result } = await placeSell();

      expect(events.some(e => e.kind === 'trade.rejected')).toBe(false);
      expect(events.some(e => e.kind === 'trade.order_placed')).toBe(true);
      expect(resultError(result)).toEqual({});
    });
  });

  describe('order-status enrichment survives a null deal payload (#147)', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const num = (value: number): QSValue => ({ kind: 'number', value });

    for (const side of ['buy', 'sell'] as const) {
      for (const raw of [null, { positionId: 'P' }]) {
        it(`${side} emits one trade.order_status at 101.25 / position P (deal payload ${raw ? 'populated' : 'null'})`, async () => {
          const filledOrder = {
            id: 'A', symbol: 'XAUUSD', side, type: 'market', status: 'filled',
            qty: 2, filledQty: 2, avgFillPrice: 101.25,
          };
          mockBroker.createOrder = async (req: any) => ({
            success: true, orderId: 'A', symbol: req.symbol, side: req.side,
            type: req.type, qty: req.qty, status: 'acknowledged',
          });
          mockBroker.getOrderStatus = async () => ({
            order: { ...filledOrder, rawBrokerPayload: { ...filledOrder } },
            deals: [{ positionId: 'P', rawBrokerPayload: raw }],
          });

          const events: any[] = [];
          const warnings: string[] = [];
          const builtin = builtins({
            auditSinkRef: { current: (e: any) => events.push(e) },
            logFn: (m: string) => { if (m.includes('status check failed')) warnings.push(m); },
          }).find(b => b.name === side)!;
          await builtin.handler([obj([['symbol', str('XAUUSD')], ['qty', num(2)]])], {} as any);

          const updates = events.filter(e => e.kind === 'trade.order_status');
          expect(updates.length).toBe(1);
          expect(updates[0].avgFillPrice).toBe(101.25);
          expect(updates[0].positionId).toBe('P');
          expect(warnings).toEqual([]);
        });
      }
    }
  });

  describe('order-status enrichment survives a null order payload (#167)', () => {
    const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
    const str = (value: string): QSValue => ({ kind: 'string', value });
    const num = (value: number): QSValue => ({ kind: 'number', value });

    const cases = [
      { label: 'buy full fill, order payload null', side: 'buy' as const, rawOrder: 'null' as const, rawDeal: { positionId: 'P' } as any, status: 'filled', filledQty: 2, remainingQty: 0 },
      { label: 'sell full fill, order payload null', side: 'sell' as const, rawOrder: 'null' as const, rawDeal: { positionId: 'P' } as any, status: 'filled', filledQty: 2, remainingQty: 0 },
      { label: 'buy partial fill, order payload null', side: 'buy' as const, rawOrder: 'null' as const, rawDeal: { positionId: 'P' } as any, status: 'partially_filled', filledQty: 1, remainingQty: 1 },
      { label: 'buy full fill, order payload absent, deal payload null', side: 'buy' as const, rawOrder: 'absent' as const, rawDeal: null as any, status: 'filled', filledQty: 2, remainingQty: 0 },
    ];

    for (const c of cases) {
      it(`${c.label} still emits one trade.order_status at 101.25 / position P`, async () => {
        const filledOrder: any = {
          id: 'A', brokerOrderId: 'A', symbol: 'XAUUSD', side: c.side, type: 'market', status: c.status,
          qty: 2, filledQty: c.filledQty, remainingQty: c.remainingQty, avgFillPrice: 101.25,
        };
        if (c.rawOrder === 'null') filledOrder.rawBrokerPayload = null;
        mockBroker.createOrder = async (req: any) => ({
          success: true, orderId: 'A', symbol: req.symbol, side: req.side,
          type: req.type, qty: req.qty, status: 'acknowledged',
        });
        mockBroker.getOrderStatus = async () => ({
          order: filledOrder,
          deals: [{ positionId: 'P', rawBrokerPayload: c.rawDeal }],
        });

        const events: any[] = [];
        const warnings: string[] = [];
        const builtin = builtins({
          auditSinkRef: { current: (e: any) => events.push(e) },
          logFn: (m: string) => { if (m.includes('status check failed')) warnings.push(m); },
        }).find(b => b.name === c.side)!;
        await builtin.handler([obj([['symbol', str('XAUUSD')], ['qty', num(2)]])], {} as any);

        const updates = events.filter(e => e.kind === 'trade.order_status');
        expect(updates.length).toBe(1);
        expect(updates[0].brokerOrderId).toBe('A');
        expect(updates[0].status).toBe(c.status);
        expect(updates[0].filledQty).toBe(c.filledQty);
        expect(updates[0].avgFillPrice).toBe(101.25);
        expect(updates[0].positionId).toBe('P');
        expect(warnings).toEqual([]);
      });
    }
  });

  describe('indicator-mode stubs', () => {
    it('includes the new builtins so indicator mode never throws on them', async () => {
      const { getTradeIndicatorStubs } = await import('../src/builtins/trade.ts');
      const names = getTradeIndicatorStubs(() => {}).map((b: any) => b.name);
      expect(names).toContain('cancelAll');
      expect(names).toContain('closeAll');
      expect(names).toContain('contractSize');
    });
  });
});
