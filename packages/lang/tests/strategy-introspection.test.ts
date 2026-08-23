import { describe, it, expect, beforeEach } from 'vitest';
import { getTradeBuiltins } from '../src/builtins/trade.ts';
import { getStrategyIntrospectionBuiltins, getStrategyIntrospectionStubs } from '../src/builtins/strategy.ts';
import { withDeprecationWarning } from '../src/builtins/types.ts';
import type { CanonicalBroker } from '@quantscript/sim-broker';
import type { QSValue } from '../src/environment.ts';

// ── Strategy Introspection Builtins ──────────────────────────────────────────────
// strategy.account/positions/orders/fills are the strategy-scoped view of the
// strategy's own state (virtual account + owned entities). They share the
// exact marshalling helpers with the deprecated trade.* equivalents, so both
// namespaces must return identical canonical QS shapes.

describe('Strategy Introspection Builtins', () => {
  let mockBroker: any; // CanonicalBroker mock — loosely typed so tests can override members

  const makePosition = (id: string, comment: string, side = 'buy') => ({
    id, symbol: 'EURUSD', side, qty: 0.1, avgEntryPrice: 1.1, markPrice: 1.101,
    openPnl: 10, closedPnl: 0, marginUsed: 100, leverage: 100,
    liquidationPrice: null, stopLoss: null, takeProfit: null,
    strategyId: 'strat-1', comment, openedAt: 1000, updatedAt: 2000,
  });

  const makeOrder = (id: string, comment: string, status = 'open') => ({
    id, clientOrderId: `${id}-client`, brokerOrderId: null, symbol: 'EURUSD',
    side: 'buy', type: 'limit', status, qty: 0.1, filledQty: 0, remainingQty: 0.1,
    avgFillPrice: null, price: 1.09, stopPrice: null, timeInForce: 'gtc',
    strategyId: 'strat-1', runId: null, comment, createdAt: 1000, updatedAt: 1000,
  });

  function makeMockBroker(): CanonicalBroker & Record<string, any> {
    const broker: any = {
      id: 'test',
      positionsData: [] as any[],
      ordersData: [] as any[],
      fillsData: [] as any[],
      accountView: {
        id: 'test-account', name: 'Test Account', currency: 'USD',
        balance: 10000, equity: 10050, cash: 10000, buyingPower: 9550,
        marginUsed: 500, marginAvailable: 9550, openPnl: 50, closedPnl: 0,
        leverage: 100, positions: 0, marginLevel: 0,
      } as any,

      async createOrder() { return { success: true }; },
      async modifyOrder() { return { success: true }; },
      async cancelOrder() { return { success: true }; },
      async closePosition() { return { success: true }; },
      async modifyPosition() { return { success: true }; },
      async positions() { return broker.positionsData; },
      async orders() { return broker.ordersData; },
      async fills() { return broker.fillsData; },
      async account() { return broker.accountView; },
      async symbolInfo() { return null; },
      async instruments() { return []; },
      async quotes() { return { bid: 0, ask: 0, last: 0 }; },
      async formingCandle() { return null; },
      capabilities() { return { marketOrders: true }; },
    };
    return broker;
  }

  function tradeBuiltins() {
    return getTradeBuiltins(
      mockBroker,
      undefined, undefined, undefined as any, undefined, undefined, undefined, undefined,
    );
  }

  const obj = (entries: [string, QSValue][]): QSValue => ({ kind: 'object', fields: new Map(entries) });
  const str = (value: string): QSValue => ({ kind: 'string', value });

  beforeEach(() => {
    mockBroker = makeMockBroker();
  });

  it('should expose account/positions/orders/fills under the strategy namespace', () => {
    const defs = getStrategyIntrospectionBuiltins(mockBroker);
    expect(defs.map(b => `${b.namespace}.${b.name}`).sort()).toEqual([
      'strategy.account',
      'strategy.fills',
      'strategy.orders',
      'strategy.positions',
    ]);
  });

  it('strategy.positions() returns identical values to trade.positions()', async () => {
    mockBroker.positionsData = [makePosition('pos-1', 'MyStrat|seed'), makePosition('pos-2', 'MyStrat|rung-1', 'sell')];

    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'positions')!;
    const tradeDef = tradeBuiltins().find(b => b.name === 'positions')!;

    const strategyResult = await strategyDef.handler([], {} as any);
    const tradeResult = await tradeDef.handler([], {} as any);
    expect(strategyResult).toEqual(tradeResult);
    expect(strategyResult.kind).toBe('array');
    expect((strategyResult as any).values).toHaveLength(2);
  });

  it('strategy.orders() returns identical values to trade.orders()', async () => {
    mockBroker.ordersData = [makeOrder('ord-1', 'MyStrat|seed'), makeOrder('ord-2', 'MyStrat|tp', 'filled')];

    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'orders')!;
    const tradeDef = tradeBuiltins().find(b => b.name === 'orders')!;

    const strategyResult = await strategyDef.handler([], {} as any);
    const tradeResult = await tradeDef.handler([], {} as any);
    expect(strategyResult).toEqual(tradeResult);
  });

  it('strategy.fills() returns identical values to trade.fills()', async () => {
    mockBroker.fillsData = [{
      id: 'fill-1', brokerFillId: null, orderId: 'ord-1', brokerOrderId: null,
      positionId: 'pos-1', symbol: 'EURUSD', side: 'buy', qty: 0.1, price: 1.1,
      fee: 0, feeCurrency: null, liquidityRole: 'taker', timestamp: 1000,
      strategyId: 'strat-1', comment: 'MyStrat|seed',
    }];

    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'fills')!;
    const tradeDef = tradeBuiltins().find(b => b.name === 'fills')!;

    const strategyResult = await strategyDef.handler([], {} as any);
    const tradeResult = await tradeDef.handler([], {} as any);
    expect(strategyResult).toEqual(tradeResult);
  });

  it('strategy.account() returns identical values to trade.account()', async () => {
    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'account')!;
    const tradeDef = tradeBuiltins().find(b => b.name === 'account')!;

    const strategyResult = await strategyDef.handler([], {} as any);
    const tradeResult = await tradeDef.handler([], {} as any);
    expect(strategyResult).toEqual(tradeResult);
    expect(strategyResult.kind).toBe('object');
    expect((strategyResult as any).fields.get('equity')).toEqual({ kind: 'number', value: 10050 });
  });

  it('strategy.account() returns null when the broker has no account data yet', async () => {
    mockBroker.accountView = null;
    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'account')!;
    expect(await strategyDef.handler([], {} as any)).toEqual({ kind: 'null' });
  });

  it('filter pass-through parity: strategy.positions({ tag }) matches trade.positions({ tag })', async () => {
    mockBroker.positionsData = [makePosition('pos-1', 'MyStrat|seed'), makePosition('pos-2', 'Other|seed')];
    const filterArg = [obj([['tag', str('MyStrat|')]])];

    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'positions')!;
    const tradeDef = tradeBuiltins().find(b => b.name === 'positions')!;

    const strategyResult = await strategyDef.handler(filterArg, {} as any);
    const tradeResult = await tradeDef.handler(filterArg, {} as any);
    expect(strategyResult).toEqual(tradeResult);
    expect((strategyResult as any).values).toHaveLength(1);
  });

  it('filter errors reference the strategy.* namespace (fail-loud)', async () => {
    const strategyDef = getStrategyIntrospectionBuiltins(mockBroker).find(b => b.name === 'positions')!;
    await expect(strategyDef.handler([str('not-an-object')] as any, {} as any))
      .rejects.toThrow('strategy.positions() filter must be an object');
  });

  // ── Deprecation of the trade.* equivalents ─────────────────────────────────────

  it('trade.account/positions/orders/fills are marked deprecated', () => {
    const defs = tradeBuiltins();
    for (const name of ['account', 'positions', 'orders', 'fills']) {
      const def = defs.find(b => b.name === name)!;
      expect(def.deprecated, `trade.${name} should be deprecated`).toBeTruthy();
      expect(def.deprecated).toContain(`strategy.${name}()`);
    }
  });

  it('non-introspection trade.* builtins are NOT deprecated', () => {
    const defs = tradeBuiltins();
    for (const name of ['buy', 'sell', 'closePosition', 'bid', 'ask', 'symbolInfo', 'capabilities']) {
      const def = defs.find(b => b.name === name)!;
      expect(def.deprecated, `trade.${name} should not be deprecated`).toBeUndefined();
    }
  });

  it('withDeprecationWarning warns once per run and still executes the handler', async () => {
    const logs: string[] = [];
    const warned = new Set<string>();
    const def = tradeBuiltins().find(b => b.name === 'account')!;
    const fn = withDeprecationWarning(def, warned);
    const ctx = { log: (msg: string) => logs.push(msg) } as any;

    mockBroker.accountView = { ...(mockBroker as any).accountView };
    const first = await fn([], ctx);
    const second = await fn([], ctx);

    expect(first.kind).toBe('object');
    expect(second).toEqual(first);
    expect(logs.filter(l => l.includes('[DEPRECATION] trade.account()'))).toHaveLength(1);
  });

  // ── Indicator-mode stubs ───────────────────────────────────────────────────────

  it('indicator-mode stubs warn and return null', () => {
    const logs: string[] = [];
    const stubs = getStrategyIntrospectionStubs((msg) => logs.push(msg));
    expect(stubs.map(b => `${b.namespace}.${b.name}`).sort()).toEqual([
      'strategy.account',
      'strategy.fills',
      'strategy.orders',
      'strategy.positions',
    ]);

    for (const stub of stubs) {
      const result = stub.handler([], {} as any);
      expect(result).toEqual({ kind: 'null' });
    }
    expect(logs).toHaveLength(4);
    expect(logs[0]).toContain('not available in indicator mode');
  });
});
