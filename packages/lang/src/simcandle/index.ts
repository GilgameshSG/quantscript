// ── QuantScript — SimCandle Data Adapter (Public API) ───────────────────────

export {
  generateCandles,
  fetchCandles,
  getAvailableIntervals,
  getAvailableSymbols,
  SimCandleError,
  SimCandleAdapter,
  type SimCandleInterval,
  type SimCandleOptions,
  type SimCandleResponse,
} from './adapter.ts';
