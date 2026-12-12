// ── QuantScript — Canonical Trading Model Types (re-export shim) ─────────────────
// The QS canonical types, validation, and size resolution now live in
// @quantscript/sim-broker (packages/sim-broker/src/canonical/) so the simulated
// broker and the language interpreter share ONE canonical definition.
// This shim keeps all existing lang imports (`from './canonical-types.ts'`
// and `from '../trading/canonical-types.ts'`) working unchanged.

export {
  validateQSOrderRequest,
} from '@quantscript/sim-broker';
export type {
  QSOrderStatus,
  QSSizeSpec,
  QSOrderRequest,
  QSOrderParams,
  QSOrderRequestValidation,
  QSOrder,
  QSFill,
  QSPosition,
  QSAccount,
  QSAccountView,
  QSTradingHours,
  QSSymbolInfo,
  QSSymbolInfoView,
  QSTradeResult,
  BrokerCapabilities,
  QSBrokerError,
  QSQuoteEntry,
  QSStateSnapshot,
  QSDealsHead,
} from '@quantscript/sim-broker';
