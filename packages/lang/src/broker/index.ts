// ── QuantScript — Broker Module Barrel Export ───────────────────────────────────

// Types
export type {
  BrokerStatus,
  BrokerCredentials,
  BrokerConnectionInfo,
  BrokerAccountInfo,
  BrokerInstrumentInfo,
  TradingHours,
  BrokerOrderSide,
  BrokerOrderType,
  BrokerOrderStatus,
  BrokerTimeInForce,
  BrokerOrderRequest,
  BrokerModifyRequest,
  BrokerOrder,
  BrokerPosition,
  BrokerPositionSide,
  BrokerTrade,
  BrokerQuote,
  BrokerOrderStatusResult,
} from './types.ts';

// Interface
export type { BrokerAPI } from './broker-api.ts';

// Canonical Trading Model types
export type {
  QSOrderStatus,
  QSOrderRequest,
  QSOrderRequestValidation,
  QSOrder,
  QSFill,
  QSPosition,
  QSAccount,
  QSSymbolInfo,
  QSTradingHours,
  BrokerCapabilities,
  QSBrokerError,
} from '../trading/canonical-types.ts';
export { validateQSOrderRequest } from '../trading/canonical-types.ts';

// Canonical type mappers
export {
  qsOrderRequestToBrokerRequest,
  brokerOrderToQSOrder,
  brokerTradeToQSFill,
  brokerPositionToQSPosition,
  brokerAccountToQSAccount,
  brokerInstrumentToQSSymbolInfo,
  brokerInstrumentToQSSymbolInfoView,
  qsSymbolInfoViewToBrokerInstrument,
  qsSymbolInfoViewToQSSymbolInfo,
  qsSymbolInfoToQSSymbolInfoView,
} from '../trading/canonical-mappers.ts';

// Live wire abstraction (transport between LiveBrokerAdapter and the broker)
export type { LiveWire, LiveWireDispatchResult, LiveWireAccountReadOptions, LiveWireStateSnapshotParams } from './live-wire.ts';

// Types
export type { BrokerFactoryOptions } from './factory.ts';
