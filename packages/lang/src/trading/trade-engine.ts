// ── QuantScript — Trade Engine Contract (re-export from @quantscript/sim-broker) ──
// The ITradeEngine composite interface and its segregated parts are defined in
// the canonical simulated broker package. This shim keeps internal lang
// imports (`from './trading/trade-engine.ts'`) working unchanged.

export type {
  ITradeEngine,
  IOrderSubmission,
  IBarProcessing,
  IStateQuery,
  IBrokerStateInjection,
  IRiskManagement,
} from '@quantscript/sim-broker';
