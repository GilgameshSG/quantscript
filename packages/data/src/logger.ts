// ── QuantScript Logger — Central logging module ───────────────────────────────
// Severity-based logging with optional tags. Works like console.log/console.error.
// Consumers register handlers; the Logger is decoupled from rendering.

export enum LogLevel {
  DEBUG  = 0,
  INFO   = 1,
  NOTICE = 2,
  WARN   = 3,
  ERROR  = 4,
}

export type LogLevelName = 'debug' | 'info' | 'notice' | 'warn' | 'error';
export type LogTag = 'trade' | 'plot' | 'status' | 'alert' | 'signal';

export interface LogEntry {
  message: string;
  level: LogLevel;
  tag?: LogTag;
  timestamp: number;
}

export type LogHandler = (entry: LogEntry) => void;

// ── Logger Class ────────────────────────────────────────────────────────────

export class Logger {
  private handlers: LogHandler[] = [];
  private minLevel: LogLevel = LogLevel.DEBUG;

  debug(msg: string, tag?: LogTag): void  { this.emit(msg, LogLevel.DEBUG, tag); }
  info(msg: string, tag?: LogTag): void   { this.emit(msg, LogLevel.INFO, tag); }
  notice(msg: string, tag?: LogTag): void { this.emit(msg, LogLevel.NOTICE, tag); }
  warn(msg: string): void                 { this.emit(msg, LogLevel.WARN); }
  error(msg: string): void                { this.emit(msg, LogLevel.ERROR); }

  addHandler(h: LogHandler): void {
    this.handlers.push(h);
  }

  setMinLevel(level: LogLevel): void {
    this.minLevel = level;
  }

  getMinLevel(): LogLevel {
    return this.minLevel;
  }

  private emit(message: string, level: LogLevel, tag?: LogTag): void {
    if (level < this.minLevel) return;
    const entry: LogEntry = { message, level, tag, timestamp: Date.now() };
    for (const h of this.handlers) h(entry);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const LEVEL_NAMES: Record<LogLevelName, LogLevel> = {
  debug:  LogLevel.DEBUG,
  info:   LogLevel.INFO,
  notice: LogLevel.NOTICE,
  warn:   LogLevel.WARN,
  error:  LogLevel.ERROR,
};

const LEVEL_LABELS: Record<LogLevel, string> = {
  [LogLevel.DEBUG]:  'DEBUG',
  [LogLevel.INFO]:   'INFO',
  [LogLevel.NOTICE]: 'NOTICE',
  [LogLevel.WARN]:   'WARN',
  [LogLevel.ERROR]:  'ERROR',
};

/** Map a string name to a LogLevel enum value. Defaults to INFO if unrecognised. */
export function parseLogLevel(name: string): LogLevel {
  return LEVEL_NAMES[name.toLowerCase() as LogLevelName] ?? LogLevel.INFO;
}

/** Get the human-readable label for a LogLevel (e.g. "DEBUG", "INFO"). */
export function logLevelLabel(level: LogLevel): string {
  return LEVEL_LABELS[level] ?? 'UNKNOWN';
}

/** Get the CSS-safe name for a LogLevel (lowercase: "debug", "info", etc.). */
export function logLevelName(level: LogLevel): LogLevelName {
  switch (level) {
    case LogLevel.DEBUG:  return 'debug';
    case LogLevel.INFO:   return 'info';
    case LogLevel.NOTICE: return 'notice';
    case LogLevel.WARN:   return 'warn';
    case LogLevel.ERROR:  return 'error';
    default:              return 'info';
  }
}

/**
 * Create a console-based log handler that writes to stdout/stderr.
 * Works similarly to JavaScript's console.log & console.error.
 */
export function createConsoleHandler(): LogHandler {
  return (entry: LogEntry) => {
    const label = logLevelLabel(entry.level);
    const tag = entry.tag ? `[${entry.tag}]` : '';
    const msg = `[${label}]${tag} ${entry.message}`;
    if (entry.level >= LogLevel.ERROR) {
      console.error(msg);
    } else if (entry.level >= LogLevel.WARN) {
      console.warn(msg);
    } else {
      console.log(msg);
    }
  };
}
