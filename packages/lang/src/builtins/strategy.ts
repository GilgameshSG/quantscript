// ── QuantScript — Strategy Namespace ──────────────────────────────────────────
// Per-bar property sync for Pine-compatible account introspection.
// Order submission is handled by trade.* builtins.
// Risk management is handled by risk.* builtins.
// Strategy-scoped introspection (strategy.account/positions/orders/fills) is
// defined at the bottom of this file.

import type { QSValue, QSCallable } from '../environment.ts';
import { qsNumber, qsString, qsNull } from '../environment.ts';
import type { Environment } from '../environment.ts';
import type { IStateQuery } from '../trading/trade-engine.ts';
import type { Candle } from '../types.ts';
import type { CanonicalBroker } from '@quantscript/sim-broker';
import { type BuiltinDef } from './types.ts';
import {
  parseEntityFilter, filterPositions, filterOrders,
  qsPositionToQSValue, qsOrderToQSValue, qsFillToQSValue, qsAccountViewToQSValue,
} from './trade.ts';

// ── Strategy Per-Bar Property Defaults ────────────────────────────────────
// These are overwritten every frame by syncStrategyProperties().
// They exist so that strategy.* properties resolve to sensible defaults
// before the first bar is processed (e.g., in indicator mode).

export function getStrategyConstants(): Array<{ name: string; value: QSValue }> {
  return [
    { name: 'strategy.position_size', value: qsNumber(0) },
    { name: 'strategy.position_avg_price', value: qsNumber(0) },
    { name: 'strategy.position_side', value: qsString('flat') },
    { name: 'strategy.equity', value: qsNumber(100000) },
    { name: 'strategy.cash', value: qsNumber(0) },
    { name: 'strategy.openprofit', value: qsNumber(0) },
    { name: 'strategy.netprofit', value: qsNumber(0) },
    { name: 'strategy.opentrades', value: qsNumber(0) },
    { name: 'strategy.closedtrades', value: qsNumber(0) },
    { name: 'strategy.wintrades', value: qsNumber(0) },
    { name: 'strategy.losstrades', value: qsNumber(0) },
    { name: 'strategy.eventrades', value: qsNumber(0) },
    { name: 'strategy.initial_capital', value: qsNumber(100000) },
  ];
}

/** Constants available in indicator mode (per-bar property defaults). */
export function getIndicatorModeConstants(): Array<{ name: string; value: QSValue }> {
  return getStrategyConstants();
}

// ── Sync Strategy Properties (called every frame) ───────────────────────────

export function syncStrategyProperties(env: Environment, engine: IStateQuery, bar: Candle): void {
  env.define('strategy.position_size', qsNumber(engine.getPositionSize()), 'let');
  env.define('strategy.position_avg_price', qsNumber(engine.getPositionAvgPrice()), 'let');
  env.define('strategy.equity', qsNumber(engine.getEquity(bar)), 'let');
  env.define('strategy.cash', qsNumber(engine.getCash()), 'let');
  env.define('strategy.openprofit', qsNumber(engine.getOpenProfit(bar)), 'let');
  env.define('strategy.netprofit', qsNumber(engine.getNetProfit()), 'let');
  env.define('strategy.opentrades', qsNumber(engine.getOpenTradeCount()), 'let');
  env.define('strategy.closedtrades', qsNumber(engine.getClosedTradeCount()), 'let');
  env.define('strategy.wintrades', qsNumber(engine.getWinTradeCount()), 'let');
  env.define('strategy.losstrades', qsNumber(engine.getLossTradeCount()), 'let');
  env.define('strategy.initial_capital', qsNumber(engine.getInitialCapital()), 'let');
  env.define('strategy.position_side', qsString(engine.getPositionSide()), 'let');
  env.define('strategy.eventrades', qsNumber(engine.getEvenTradeCount()), 'let');
}

// ── Strategy Introspection Builtins (strategy.*) ────────────────────────────
// The strategy's view of its own state — how the strategy sees itself:
// - strategy.account() returns the strategy-scoped account: the virtual
//   account view in live mode (the VA overlay is applied upstream in
//   BrokerStateSync) and the SimBroker account view in backtest/forwardtest.
// - strategy.positions()/orders()/fills() return entities owned by this
//   strategy (ownership filtering happens upstream in BrokerIntrospection in
//   live mode; SimBroker is single-strategy in backtest).
// Handlers share the exact marshalling helpers with the deprecated
// trade.account/positions/orders/fills aliases (single source of truth), so
// both namespaces return byte-identical canonical QS shapes.

export function getStrategyIntrospectionBuiltins(broker: CanonicalBroker): BuiltinDef[] {
  const builtins: BuiltinDef[] = [];

  // strategy.account() → AccountInfo object (virtual-account view in live)
  builtins.push({
    name: 'account', namespace: 'strategy',
    params: [],
    handler: async () => {
      const view = await broker.account();
      return view ? qsAccountViewToQSValue(view) : qsNull();
    },
  });

  // strategy.positions(filter?) → Position[]
  // Optional filter: { tag?, symbol?, side? } — all fields ANDed; `tag` is a
  // comment-prefix match. Zero args returns all owned positions.
  builtins.push({
    name: 'positions', namespace: 'strategy',
    params: ['filter'],
    handler: async (args) => {
      const filter = parseEntityFilter(args[0], 'positions', 'strategy');
      const all = await broker.positions();
      const items = filter ? filterPositions(all, filter) : all;
      return { kind: 'array', values: items.map(qsPositionToQSValue) };
    },
  });

  // strategy.orders(filter?) → Order[]
  // Optional filter: { tag?, symbol?, side?, type?, includeTerminal? }. When a
  // filter is passed, terminal statuses are excluded by default — working
  // orders are the safe default for order-management logic.
  builtins.push({
    name: 'orders', namespace: 'strategy',
    params: ['filter'],
    handler: async (args) => {
      const filter = parseEntityFilter(args[0], 'orders', 'strategy');
      const all = await broker.orders();
      const items = filter ? filterOrders(all, filter) : all;
      return { kind: 'array', values: items.map(qsOrderToQSValue) };
    },
  });

  // strategy.fills() → Fill[]
  builtins.push({
    name: 'fills', namespace: 'strategy',
    params: [],
    handler: async () => {
      return { kind: 'array', values: (await broker.fills()).map(qsFillToQSValue) };
    },
  });

  return builtins;
}

// ── Strategy Introspection Indicator-Mode Stubs ─────────────────────────────
// Warn-and-skip stubs for indicator mode (no broker exists there). The
// per-bar property defaults from getIndicatorModeConstants() stay available.

const STRATEGY_INTROSPECTION_STUB_NAMES = ['account', 'positions', 'orders', 'fills'] as const;

export function getStrategyIntrospectionStubs(logFn: (msg: string) => void): BuiltinDef[] {
  return STRATEGY_INTROSPECTION_STUB_NAMES.map(name => ({
    name,
    namespace: 'strategy',
    params: [] as string[],
    // Warn-and-skip stubs accept anything — they must never throw.
    argStyle: 'mixed' as const,
    handler: ((_args, _ctx) => {
      logFn(`[WARN] strategy.${name}() is not available in indicator mode`);
      return qsNull();
    }) as QSCallable,
  }));
}
