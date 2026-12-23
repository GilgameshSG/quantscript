import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { RunLogger, StdoutSink, JsonlSink } from '@quantscript/journal';
import { LogLevel } from '@quantscript/data';
import type { RunEvent, RunSink } from '@quantscript/journal';
import { DEFAULT_JOURNAL_CONFIG, RUN_EVENT_LEVEL_RANK } from '@quantscript/journal';

// ── RunLogger ──────────────────────────────────────────────────────────────────

describe('RunLogger', () => {
  it('generates a unique runId with expected format', () => {
    const logger = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    expect(logger.runId).toMatch(/^run_\d{14}_\w{6}$/);
  });

  it('generates different runIds for different instances', () => {
    const a = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    const b = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    expect(a.runId).not.toBe(b.runId);
  });

  it('applies default config when none provided', () => {
    const logger = new RunLogger(undefined, 'backtest', null, null);
    expect(logger.config.level).toBe('INFO');
    expect(logger.config.stdout).toBe(true);
    expect(logger.config.jsonl).toBe(true);
    expect(logger.config.runDir).toBe('.qs/runs');
    expect(logger.config.includeConfig).toBe(true);
    expect(logger.config.includeTradeContext).toBe(true);
    expect(logger.config.includeBrokerRaw).toBe(false);
    expect(logger.config.barLogging).toBe('on_trade');
    expect(logger.config.indicatorLogging).toBe('manual');
  });

  it('merges partial config with defaults', () => {
    const logger = new RunLogger({ level: 'DEBUG', jsonl: false }, 'live', 'ETHUSD', '5m');
    expect(logger.config.level).toBe('DEBUG');
    expect(logger.config.jsonl).toBe(false);
    expect(logger.config.stdout).toBe(true); // default preserved
    expect(logger.mode).toBe('live');
    expect(logger.symbol).toBe('ETHUSD');
    expect(logger.timeframe).toBe('5m');
  });

  it('normalizes invalid mode to backtest', () => {
    const logger = new RunLogger(undefined, 'bogus' as any, null, null);
    expect(logger.mode).toBe('backtest');
  });

  it('emits events with correct seq, ts, run_id, bar_time', () => {
    const logger = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    const events: RunEvent[] = [];
    const sink: RunSink = { write: (e) => events.push(e) };
    logger.addSink(sink);

    logger.setBarTime(1704067200);
    logger.emit('run.started', 'INFO', 'engine', { test: true });
    logger.emit('trade.requested', 'NOTICE', 'strategy', { side: 'BUY' });

    expect(events).toHaveLength(2);
    expect(events[0].seq).toBe(1);
    expect(events[1].seq).toBe(2);
    expect(events[0].run_id).toBe(logger.runId);
    expect(events[0].bar_time).toBe(1704067200);
    expect(events[0].ts).toBeGreaterThan(0);
    expect(events[0].mode).toBe('backtest');
    expect(events[0].type).toBe('run.started');
    expect(events[0].source).toBe('engine');
    expect(events[0].symbol).toBe('BTCUSD');
    expect(events[0].timeframe).toBe('1m');
    expect(events[0].data).toEqual({ test: true });
  });

  it('filters events below the configured level', () => {
    const logger = new RunLogger({ level: 'WARN' }, 'backtest', null, null);
    const events: RunEvent[] = [];
    logger.addSink({ write: (e) => events.push(e) });

    logger.emit('run.started', 'INFO', 'engine', {});    // below WARN → filtered
    logger.emit('console.journal', 'DEBUG', 'strategy', {}); // below WARN → filtered
    logger.emit('error', 'ERROR', 'system', {});           // above WARN → passes
    logger.emit('broker.warning', 'WARN', 'broker', {});   // at WARN → passes

    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('error');
    expect(events[1].type).toBe('broker.warning');
  });

  it('dispatches to multiple sinks', () => {
    const logger = new RunLogger(undefined, 'backtest', null, null);
    const a: RunEvent[] = [];
    const b: RunEvent[] = [];
    logger.addSink({ write: (e) => a.push(e) });
    logger.addSink({ write: (e) => b.push(e) });

    logger.emit('run.started', 'INFO', 'engine', {});
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
  });

  it('getEventCount returns the total number of emitted events', () => {
    const logger = new RunLogger(undefined, 'backtest', null, null);
    logger.addSink({ write: () => {} });
    expect(logger.getEventCount()).toBe(0);

    logger.emit('run.started', 'INFO', 'engine', {});
    logger.emit('run.ended', 'INFO', 'engine', {});
    expect(logger.getEventCount()).toBe(2);
  });

  it('getRunManifest returns run identity and config', () => {
    const logger = new RunLogger({ level: 'DEBUG' }, 'live', 'BTCUSD', '1m');
    const manifest = logger.getRunManifest();
    expect(manifest.run_id).toBe(logger.runId);
    expect(manifest.mode).toBe('live');
    expect(manifest.symbol).toBe('BTCUSD');
    expect(manifest.timeframe).toBe('1m');
    expect((manifest.config as any).level).toBe('DEBUG');
  });

  it('close flushes and closes all sinks', () => {
    const flushFn = vi.fn();
    const closeFn = vi.fn();
    const logger = new RunLogger(undefined, 'backtest', null, null);
    logger.addSink({ write: () => {}, flush: flushFn, close: closeFn });

    logger.close();
    expect(flushFn).toHaveBeenCalledTimes(1);
    expect(closeFn).toHaveBeenCalledTimes(1);
  });

  it('allows symbol override per-event', () => {
    const logger = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    const events: RunEvent[] = [];
    logger.addSink({ write: (e) => events.push(e) });

    logger.emit('trade.requested', 'NOTICE', 'strategy', {}, 'ETHUSD');
    expect(events[0].symbol).toBe('ETHUSD');

    logger.emit('trade.requested', 'NOTICE', 'strategy', {});
    expect(events[1].symbol).toBe('BTCUSD'); // back to default
  });
});

// ── StdoutSink ─────────────────────────────────────────────────────────────────

describe('StdoutSink', () => {
  it('formats run.started event and delegates to logFn', () => {
    const logFn = vi.fn();
    const sink = new StdoutSink(logFn);

    const event: RunEvent = {
      seq: 1, ts: 1704067200000, bar_time: null,
      run_id: 'run_test', mode: 'live', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: 'BTCUSD', timeframe: '1m',
      data: { symbol: 'BTCUSD', timeframe: '1m' },
    };

    sink.write(event);
    expect(logFn).toHaveBeenCalledTimes(1);
    const line = logFn.mock.calls[0][0] as string;
    expect(line).toContain('run.started');
    expect(line).toContain('BTCUSD');
    expect(line).toContain('1m');
    expect(line).toContain('live');
  });

  it('formats trade.requested with reason', () => {
    const logFn = vi.fn();
    const sink = new StdoutSink(logFn);

    const event: RunEvent = {
      seq: 2, ts: 1704067200000, bar_time: null,
      run_id: 'run_test', mode: 'backtest', level: 'NOTICE', type: 'trade.requested',
      source: 'strategy', symbol: 'BTCUSD', timeframe: '1m',
      data: { side: 'BUY', qty: 0.1, symbol: 'BTCUSD', reason: 'EMA crossover' },
    };

    sink.write(event);
    const line = logFn.mock.calls[0][0] as string;
    expect(line).toContain('trade.requested');
    expect(line).toContain('BUY');
    expect(line).toContain('0.1');
    expect(line).toContain('EMA crossover');
  });

  it('routes ERROR level to stderrFn when provided', () => {
    const logFn = vi.fn();
    const stderrFn = vi.fn();
    const sink = new StdoutSink(logFn, stderrFn);

    const event: RunEvent = {
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'ERROR', type: 'error',
      source: 'system', symbol: null, timeframe: null,
      data: { message: 'Something broke' },
    };

    sink.write(event);
    expect(stderrFn).toHaveBeenCalledTimes(1);
    expect(logFn).not.toHaveBeenCalled();
  });

  it('maps RunEventLevel to LogLevel correctly', () => {
    const logFn = vi.fn();
    const sink = new StdoutSink(logFn);

    const event: RunEvent = {
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'NOTICE', type: 'trade.filled',
      source: 'engine', symbol: null, timeframe: null,
      data: { message: 'test' },
    };

    sink.write(event);
    expect(logFn.mock.calls[0][1]).toBe(LogLevel.NOTICE);
  });

  it('demotes high-volume machine events (trade.requested / console.journal) to DEBUG on the console', () => {
    const logFn = vi.fn();
    const sink = new StdoutSink(logFn);

    for (const type of ['trade.requested', 'console.journal'] as const) {
      sink.write({
        seq: 1, ts: 0, bar_time: null,
        run_id: '', mode: 'backtest', level: 'NOTICE', type,
        source: 'strategy', symbol: null, timeframe: null,
        data: { message: 'test' },
      });
    }

    expect(logFn.mock.calls[0][1]).toBe(LogLevel.DEBUG);
    expect(logFn.mock.calls[1][1]).toBe(LogLevel.DEBUG);
  });

  it('suppresses account.snapshot console echo', () => {
    const logFn = vi.fn();
    const stderrFn = vi.fn();
    const sink = new StdoutSink(logFn, stderrFn);

    sink.write({
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'INFO', type: 'account.snapshot',
      source: 'engine', symbol: 'XAUUSD', timeframe: '1h',
      data: { equity: 100500, drawdown: 0 },
    });

    expect(logFn).not.toHaveBeenCalled();
    expect(stderrFn).not.toHaveBeenCalled();
  });

  // ── Standardized payload fields (qty / price / pnl) ──────────────────────

  function lineFor(type: RunEvent['type'], data: Record<string, unknown>): string {
    const logFn = vi.fn();
    new StdoutSink(logFn).write({
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'NOTICE', type,
      source: 'engine', symbol: 'XAUUSD', timeframe: '1m', data,
    });
    return logFn.mock.calls[0][0] as string;
  }

  it('formats trade.filled from standardized qty/price/pnl fields', () => {
    const line = lineFor('trade.filled', {
      ticket: 42, side: 'buy', qty: 0.5, price: 2400.25, pnl: -12.5,
    });
    expect(line).toContain('FILLED');
    expect(line).toContain('buy');
    expect(line).toContain('0.5');
    expect(line).toContain('2400.25');
    expect(line).toContain('pnl=-12.5');
    expect(line).toContain('ticket: 42');
  });

  it('still formats trade.filled from legacy broker fields', () => {
    const line = lineFor('trade.filled', {
      side: 'sell', fillQty: 1, avgFillPrice: 2401, brokerOrderId: 'B1', dealId: 'D1',
    });
    expect(line).toContain('sell');
    expect(line).toContain('2401');
    expect(line).toContain('order: B1');
  });

  it('formats order.cancelled', () => {
    const cancelled = lineFor('order.cancelled', { orderId: 'e1', cancelledCount: 3 });
    expect(cancelled).toContain('order.cancelled');
    expect(cancelled).toContain('e1');
    expect(cancelled).toContain('3 cancelled');
  });

  it('formats position.closed with pnl and reason', () => {
    const line = lineFor('position.closed', {
      ticket: 9, side: 'buy', qty: 1, price: 2399, pnl: 20, reason: 'end_of_data_auto_close',
    });
    expect(line).toContain('@ 2399');
    expect(line).toContain('pnl=20');
    expect(line).toContain('(end_of_data_auto_close)');
  });

  it('formats run.summary with headline metrics', () => {
    const line = lineFor('run.summary', {
      metrics: { totalTrades: 12, netProfit: 345.6 }, finalEquity: 10345.6,
    });
    expect(line).toContain('run.summary');
    expect(line).toContain('12 trades');
    expect(line).toContain('netProfit=345.6');
    expect(line).toContain('finalEquity=10345.6');
  });

  it('strips IEEE-754 noise from run.summary netProfit/finalEquity', () => {
    const line = lineFor('run.summary', {
      metrics: { totalTrades: 8, netProfit: 543.6499999999978 },
      finalEquity: 10543.649999999994,
    });
    expect(line).toContain('netProfit=543.65');
    expect(line).toContain('finalEquity=10543.65');
  });
});

// ── JsonlSink ──────────────────────────────────────────────────────────────────

describe('JsonlSink', () => {
  it('buffer mode accumulates valid JSONL lines', () => {
    const sink = new JsonlSink({ mode: 'buffer' });

    const event: RunEvent = {
      seq: 1, ts: 1704067200000, bar_time: null,
      run_id: 'run_test', mode: 'backtest', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: 'BTCUSD', timeframe: '1m',
      data: { test: true },
    };

    sink.write(event);
    expect(sink.getLineCount()).toBe(1);
    expect(sink.getFilePath()).toBeNull();

    const lines = sink.getLines();
    const parsed = JSON.parse(lines[0]);
    expect(parsed.seq).toBe(1);
    expect(parsed.type).toBe('run.started');
    expect(parsed.run_id).toBe('run_test');
  });

  it('accumulates multiple events in order', () => {
    const sink = new JsonlSink({ mode: 'buffer' });

    for (let i = 0; i < 5; i++) {
      sink.write({
        seq: i + 1, ts: 0, bar_time: null,
        run_id: 'run_test', mode: 'backtest', level: 'INFO', type: 'bar.closed',
        source: 'engine', symbol: null, timeframe: null,
        data: { bar: i },
      });
    }

    expect(sink.getLineCount()).toBe(5);
    const lines = sink.getLines();
    expect(JSON.parse(lines[0]).seq).toBe(1);
    expect(JSON.parse(lines[4]).seq).toBe(5);
  });

  it('getBlob returns a Blob with correct content type', () => {
    const sink = new JsonlSink({ mode: 'buffer' });
    sink.write({
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: null, timeframe: null, data: {},
    });

    const blob = sink.getBlob();
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('application/x-jsonl');
  });

  it('file mode writes a JSONL file on disk under ESM', () => {
    // Regression: the sink used to load fs via indirect-eval require, which
    // throws in ESM — the file was never written and the failure was silent.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-journal-'));
    const warnings: string[] = [];
    const sink = new JsonlSink({
      mode: 'file',
      runDir: dir,
      symbol: 'BTCUSD',
      timeframe: '1m',
      warnFn: (m) => warnings.push(m),
    });

    const filePath = sink.getFilePath();
    expect(filePath).not.toBeNull();
    expect(warnings).toHaveLength(0);

    sink.write({
      seq: 1, ts: 0, bar_time: null,
      run_id: 'run_test', mode: 'backtest', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: 'BTCUSD', timeframe: '1m', data: { a: 1 },
    });
    sink.write({
      seq: 2, ts: 0, bar_time: null,
      run_id: 'run_test', mode: 'backtest', level: 'NOTICE', type: 'trade.filled',
      source: 'engine', symbol: 'BTCUSD', timeframe: '1m', data: { qty: 2, price: 100, pnl: 5 },
    });
    sink.close();

    const written = fs.readFileSync(filePath!, 'utf-8').trim().split('\n');
    expect(written).toHaveLength(2);
    expect(JSON.parse(written[0]).type).toBe('run.started');
    expect(JSON.parse(written[1]).data.pnl).toBe(5);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sanitizes symbols containing path separators into one filename segment', () => {
    // Regression: symbol "XAU/USD" produced ".qs/runs/<date>_XAU/USD_15min_...",
    // so every append failed with ENOENT.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-journal-'));
    const warnings: string[] = [];
    const sink = new JsonlSink({
      mode: 'file',
      runDir: dir,
      symbol: 'XAU/USD',
      timeframe: '15min',
      warnFn: (m) => warnings.push(m),
    });

    const filePath = sink.getFilePath()!;
    expect(path.basename(filePath)).toContain('XAU-USD');
    expect(filePath.slice(dir.length + 1)).not.toMatch(/[\\/]/);

    sink.write({
      seq: 1, ts: 0, bar_time: null,
      run_id: 'run_test', mode: 'backtest', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: 'XAU/USD', timeframe: '15min', data: {},
    });

    expect(warnings).toHaveLength(0);
    expect(fs.existsSync(filePath)).toBe(true);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('warns once and keeps buffering when the run dir cannot be created', () => {
    const warnings: string[] = [];
    // A path under an existing *file* cannot be created as a directory
    const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qs-journal-')), 'blocker');
    fs.writeFileSync(tmpFile, 'x');
    const sink = new JsonlSink({ mode: 'file', runDir: path.join(tmpFile, 'sub'), warnFn: (m) => warnings.push(m) });

    sink.write({
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: null, timeframe: null, data: {},
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('[journal]');
    expect(sink.getFilePath()).toBeNull();
    // Events are still retained in memory
    expect(sink.getLineCount()).toBe(1);

    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  });

  it('close retains buffer for post-run access', () => {
    const sink = new JsonlSink({ mode: 'buffer' });
    sink.write({
      seq: 1, ts: 0, bar_time: null,
      run_id: '', mode: 'backtest', level: 'INFO', type: 'run.started',
      source: 'engine', symbol: null, timeframe: null, data: {},
    });
    expect(sink.getLineCount()).toBe(1);

    sink.close();
    // Buffer is retained so consumers can still read after close
    expect(sink.getLineCount()).toBe(1);
  });
});

// ── DEFAULT_JOURNAL_CONFIG ─────────────────────────────────────────────────────

describe('DEFAULT_JOURNAL_CONFIG', () => {
  it('has expected default values', () => {
    // INFO by default: the journal captures notices/fills but not per-bar DEBUG noise
    expect(DEFAULT_JOURNAL_CONFIG.level).toBe('INFO');
    expect(DEFAULT_JOURNAL_CONFIG.stdout).toBe(true);
    expect(DEFAULT_JOURNAL_CONFIG.jsonl).toBe(true);
    expect(DEFAULT_JOURNAL_CONFIG.runDir).toBe('.qs/runs');
    expect(DEFAULT_JOURNAL_CONFIG.includeConfig).toBe(true);
    expect(DEFAULT_JOURNAL_CONFIG.includeTradeContext).toBe(true);
    expect(DEFAULT_JOURNAL_CONFIG.includeBrokerRaw).toBe(false);
    expect(DEFAULT_JOURNAL_CONFIG.barLogging).toBe('on_trade');
    expect(DEFAULT_JOURNAL_CONFIG.indicatorLogging).toBe('manual');
  });
});

// ── RUN_EVENT_LEVEL_RANK ───────────────────────────────────────────────────────

describe('RUN_EVENT_LEVEL_RANK', () => {
  it('has correct ordering', () => {
    expect(RUN_EVENT_LEVEL_RANK.DEBUG).toBeLessThan(RUN_EVENT_LEVEL_RANK.INFO);
    expect(RUN_EVENT_LEVEL_RANK.INFO).toBeLessThan(RUN_EVENT_LEVEL_RANK.NOTICE);
    expect(RUN_EVENT_LEVEL_RANK.NOTICE).toBeLessThan(RUN_EVENT_LEVEL_RANK.WARN);
    expect(RUN_EVENT_LEVEL_RANK.WARN).toBeLessThan(RUN_EVENT_LEVEL_RANK.ERROR);
  });
});

// ── Integration: RunLogger + Sinks ─────────────────────────────────────────────

describe('RunLogger integration', () => {
  it('run.started includes manifest data', () => {
    const logger = new RunLogger({ level: 'INFO' }, 'live', 'BTCUSD', '1m');
    const events: RunEvent[] = [];
    logger.addSink({ write: (e) => events.push(e) });

    logger.emit('run.started', 'INFO', 'engine', {
      ...logger.getRunManifest(),
      scriptName: 'MyStrategy',
    });

    const e = events[0];
    expect(e.type).toBe('run.started');
    expect(e.data.run_id).toBe(logger.runId);
    expect(e.data.mode).toBe('live');
    expect(e.data.symbol).toBe('BTCUSD');
    expect(e.data.scriptName).toBe('MyStrategy');
  });

  it('run.ended includes summary stats', () => {
    const logger = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    const events: RunEvent[] = [];
    logger.addSink({ write: (e) => events.push(e) });

    // Emit some events
    logger.emit('run.started', 'INFO', 'engine', {});
    logger.emit('trade.requested', 'NOTICE', 'strategy', { side: 'BUY' });
    logger.emit('trade.requested', 'NOTICE', 'strategy', { side: 'SELL' });

    logger.emit('run.ended', 'INFO', 'engine', {
      eventCount: logger.getEventCount(), // count before run.ended itself is emitted
      errorCount: 0,
      tradeCount: 2,
    });

    const ended = events[events.length - 1];
    expect(ended.type).toBe('run.ended');
    expect(ended.data.eventCount).toBe(3); // started + 2 trades (run.ended not yet counted)
    expect(ended.data.tradeCount).toBe(2);
    expect(ended.data.errorCount).toBe(0);
    // After run.ended, total event count is 4
    expect(logger.getEventCount()).toBe(4);
  });

  it('StdoutSink + JsonlSink receive the same events', () => {
    const logger = new RunLogger(undefined, 'backtest', 'BTCUSD', '1m');
    const logFn = vi.fn();
    const stdoutSink = new StdoutSink(logFn);
    const jsonlSink = new JsonlSink({ mode: 'buffer' });

    logger.addSink(stdoutSink);
    logger.addSink(jsonlSink);

    logger.emit('run.started', 'INFO', 'engine', { symbol: 'BTCUSD' });
    logger.emit('trade.requested', 'NOTICE', 'strategy', {
      side: 'BUY', qty: 0.1, symbol: 'BTCUSD', reason: 'EMA crossover',
    });

    // Both sinks should have received 2 events
    expect(logFn).toHaveBeenCalledTimes(2);
    expect(jsonlSink.getLineCount()).toBe(2);

    // JSONL lines should be valid JSON with matching data
    const jsonlEvent = JSON.parse(jsonlSink.getLines()[1]);
    expect(jsonlEvent.type).toBe('trade.requested');
    expect(jsonlEvent.data.reason).toBe('EMA crossover');
  });
});
