// ── QuantScript — CSV Candles Adapter (Public API) ──────────────────────────

export {
  fetchCandlesFromCsv,
  streamCandlesFromCsv,
  parseCsvText,
  parseCommentMetadata,
  inferMetadataFromFilename,
  resolveMetadata,
  detectColumns,
  splitCsvRow,
  parseTimestamp,
  CsvAdapterError,
  CsvCandlesAdapter,
  type CsvCandleMetadata,
  type CsvCandlesFetchOptions,
} from './csv-adapter.ts';
