// ── QuantScript — Trading Types (re-export from @quantscript/sim-broker) ────
// This file re-exports trading types from the canonical simulated broker
// package so that internal lang imports (`from './trading/types.ts'`) continue
// to work without every file needing to know about the external package.

export type {
  Direction,
  OrderType,
  OrderStatus,
  QtyType,
  RiskValueType,
  Order,
  ExitOrder,
  Trade,
  StrategyConfig,
  EquitySnapshot,
  PerformanceMetrics,
  TradingResult,
  ActivityStats,
  TradeEventKind,
  TradeEvent,
} from '@quantscript/sim-broker';
export { DEFAULT_STRATEGY_CONFIG } from '@quantscript/sim-broker';
