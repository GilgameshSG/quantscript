// ── QuantScript — Strategy Namespace ──────────────────────────────────────────
// Per-bar property sync for Pine-compatible account introspection.
// Order submission is handled by trade.* builtins.
// Risk management is handled by risk.* builtins.

import type { QSValue } from '../environment.ts';
import { qsNumber, qsString } from '../environment.ts';
import type { Environment } from '../environment.ts';
import type { IStateQuery } from '../trading/trade-engine.ts';
import type { Candle } from '../types.ts';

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
