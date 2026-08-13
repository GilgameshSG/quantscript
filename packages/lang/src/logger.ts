// ── QuantScript Logger (re-export from @quantscript/data) ────────────────────
// This file re-exports the logger from the standalone @quantscript/data package
// so that internal lang imports (`from './logger.ts'`) continue to work without
// every file needing to know about the external package.

export {
  LogLevel,
  Logger,
  parseLogLevel,
  logLevelLabel,
  logLevelName,
  createConsoleHandler,
} from '@quantscript/data';
export type { LogLevelName, LogEntry, LogHandler, LogTag } from '@quantscript/data';
