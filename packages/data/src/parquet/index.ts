// ── QuantScript — Parquet Candles Adapter (Public API) ──────────────────────

export {
  fetchCandlesFromParquet,
  streamCandlesFromParquet,
  parseParquetKeyValueMetadata,
  inferMetadataFromParquetFilename,
  resolveParquetMetadata,
  detectColumnsFromSchema,
  ParquetAdapterError,
  ParquetCandlesAdapter,
  type ParquetCandleMetadata,
  type ParquetCandlesFetchOptions,
} from './parquet-adapter.ts';
