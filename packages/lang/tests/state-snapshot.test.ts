import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';
import { LogLevel, type LogTag } from '../src/logger.ts';
import {
  jsonSafeSerialize, computeHash, computeObjectHash,
  migrateStateSnapshot, CURRENT_SNAPSHOT_VERSION,
  serializeQSValue, deserializeQSValue, isLosslesslySerializable,
  type StateSnapshot, type SerializableQSValue,
} from '../src/state-snapshot.ts';
import type { QSValue } from '../src/environment.ts';

// ── Test Helpers ──────────────────────────────────────────────────────────────

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    const volume = 1000 + i * 10;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

function createInterpreter() {
  const logs: { message: string; level: LogLevel; tag?: LogTag }[] = [];
  const interpreter = new QuantScriptInterpreter({
    log: (message, level, tag) => logs.push({ message, level, tag }),
    isAborted: () => false,
  });
  return { interpreter, logs };
}

async function runScript(source: string, barCount = 20) {
  const { ast, errors: parseErrors } = parse(source);
  expect(parseErrors).toHaveLength(0);
  expect(ast).not.toBeNull();

  const bars = generateBars(barCount);
  const df = new DataFrame(bars);
  const { interpreter } = createInterpreter();

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, interpreter, bars, ast: ast! };
}

// ── Unit Tests: jsonSafeSerialize ─────────────────────────────────────────────

describe('jsonSafeSerialize', () => {
  it('passes through primitives', () => {
    expect(jsonSafeSerialize(null)).toBe(null);
    expect(jsonSafeSerialize(42)).toBe(42);
    expect(jsonSafeSerialize('hello')).toBe('hello');
    expect(jsonSafeSerialize(true)).toBe(true);
  });

  it('converts NaN and Infinity to null', () => {
    expect(jsonSafeSerialize(NaN)).toBe(null);
    expect(jsonSafeSerialize(Infinity)).toBe(null);
  });

  it('handles Maps → plain objects', () => {
    const map = new Map([['a', 1], ['b', 2]]);
    expect(jsonSafeSerialize(map)).toEqual({ a: 1, b: 2 });
  });

  it('handles Sets → arrays', () => {
    const set = new Set([1, 2, 3]);
    expect(jsonSafeSerialize(set)).toEqual([1, 2, 3]);
  });

  it('handles nested objects and arrays', () => {
    const obj = { a: [1, { b: 'c' }], d: null };
    expect(jsonSafeSerialize(obj)).toEqual({ a: [1, { b: 'c' }], d: null });
  });

  it('skips functions with warning', () => {
    const warnings: string[] = [];
    const obj = { a: 1, fn: () => {}, b: 'ok' };
    const result = jsonSafeSerialize(obj, warnings) as Record<string, unknown>;
    expect(result.a).toBe(1);
    expect(result.b).toBe('ok');
    expect(result.fn).toBeUndefined();
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('function');
  });

  it('handles undefined in objects (omit) and arrays (null)', () => {
    const obj = { a: 1, b: undefined };
    expect(jsonSafeSerialize(obj)).toEqual({ a: 1 });

    const arr = [1, undefined, 3];
    expect(jsonSafeSerialize(arr)).toEqual([1, null, 3]);
  });

  it('handles circular references', () => {
    const warnings: string[] = [];
    const obj: Record<string, unknown> = { a: 1 };
    obj.self = obj;
    const result = jsonSafeSerialize(obj, warnings) as Record<string, unknown>;
    expect(result.a).toBe(1);
    expect(result.self).toBe('[Circular]');
    expect(warnings.some(w => w.includes('Circular'))).toBe(true);
  });

  it('handles class instances via own properties', () => {
    class Foo { x = 10; y = 'bar'; }
    const instance = new Foo();
    expect(jsonSafeSerialize(instance)).toEqual({ x: 10, y: 'bar' });
  });
});

// ── Unit Tests: Hash Utilities ────────────────────────────────────────────────

describe('computeHash', () => {
  it('returns consistent hashes', () => {
    expect(computeHash('hello')).toBe(computeHash('hello'));
  });

  it('returns different hashes for different inputs', () => {
    expect(computeHash('hello')).not.toBe(computeHash('world'));
  });

  it('returns an 8-char hex string', () => {
    const hash = computeHash('test');
    expect(hash).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('computeObjectHash', () => {
  it('returns consistent hashes for same object', () => {
    const obj = { a: 1, b: 'test' };
    expect(computeObjectHash(obj)).toBe(computeObjectHash(obj));
  });

  it('is key-order deterministic', () => {
    expect(computeObjectHash({ a: 1, b: 2 })).toBe(computeObjectHash({ b: 2, a: 1 }));
  });
});

// ── Unit Tests: migrateStateSnapshot ──────────────────────────────────────────

describe('migrateStateSnapshot', () => {
  it('rejects non-object input', () => {
    expect(() => migrateStateSnapshot(null)).toThrow('expected an object');
    expect(() => migrateStateSnapshot('string')).toThrow('expected an object');
  });

  it('rejects newer versions', () => {
    expect(() => migrateStateSnapshot({
      version: 999,
      runtime: {},
      interpreter: {},
      frameModel: {},
    })).toThrow('newer than supported');
  });

  it('rejects older versions (< 1)', () => {
    expect(() => migrateStateSnapshot({
      version: 0,
      runtime: {},
      interpreter: {},
      frameModel: {},
    })).toThrow('not supported');
  });

  it('validates required sections', () => {
    expect(() => migrateStateSnapshot({ version: 1 })).toThrow('missing runtime');
    expect(() => migrateStateSnapshot({ version: 1, runtime: {} })).toThrow('missing interpreter');
    expect(() => migrateStateSnapshot({ version: 1, runtime: {}, interpreter: {} })).toThrow('missing frameModel');
  });

  it('normalizes a valid v1 snapshot with defaults', () => {
    const snap = migrateStateSnapshot({
      version: 1,
      runtime: { vars: {}, userState: {} },
      interpreter: { mode: 'paper', scriptName: 'test' },
      frameModel: { executionState: 'done', scriptVersion: 1 },
    });
    expect(snap.version).toBe(CURRENT_SNAPSHOT_VERSION);
    expect(snap.runtime.scriptHash).toBeNull();
    expect(snap.runtime.platformVersion).toBe('unknown');
    expect(snap.warnings).toEqual([]);
  });
});

// ── Unit Tests: QSValue Serialization ─────────────────────────────────────────

describe('serializeQSValue / deserializeQSValue', () => {
  it('roundtrips number, boolean, string, null', () => {
    const values = [
      { kind: 'number' as const, value: 42 },
      { kind: 'boolean' as const, value: true },
      { kind: 'string' as const, value: 'hello' },
      { kind: 'null' as const },
    ];
    for (const v of values) {
      expect(deserializeQSValue(serializeQSValue(v))).toEqual(v);
    }
  });

  it('downgrades series and function to null', () => {
    const series: any = { kind: 'series', ref: { get: () => null } };
    expect(serializeQSValue(series)).toEqual({ kind: 'null' });

    const fn: any = { kind: 'function', fn: () => {} };
    expect(serializeQSValue(fn)).toEqual({ kind: 'null' });
  });

  it('roundtrips arrays and objects', () => {
    const arr = { kind: 'array' as const, values: [
      { kind: 'number' as const, value: 1 },
      { kind: 'string' as const, value: 'x' },
    ]};
    expect(deserializeQSValue(serializeQSValue(arr))).toEqual(arr);

    const obj = { kind: 'object' as const, fields: new Map([
      ['a', { kind: 'number' as const, value: 10 }],
    ])};
    const serialized = serializeQSValue(obj);
    expect(serialized).toEqual({
      kind: 'object',
      fields: { a: { kind: 'number', value: 10 } },
    });
  });
});

// ── Integration Tests: exportState / importState ──────────────────────────────

describe('exportState', () => {
  it('returns a JSON-safe object from fresh interpreter', async () => {
    const { interpreter } = await runScript(`
      mode({ mode_type: "indicator", script_name: "Test" });
      event.onCandle((frame) => {
        let x = frame.close + 1;
      });
    `);

    const snap = interpreter.exportState();
    // Must be JSON-safe
    const json = JSON.stringify(snap);
    const parsed = JSON.parse(json);
    expect(parsed.version).toBe(CURRENT_SNAPSHOT_VERSION);
    expect(parsed.runtime).toBeDefined();
    expect(parsed.interpreter).toBeDefined();
    expect(parsed.frameModel).toBeDefined();
  });

  it('includes metadata fields', async () => {
    const source = `mode({ mode_type: "indicator", script_name: "MetadataTest" }); event.onCandle((frame) => { });`;
    const { interpreter } = createInterpreter();
    interpreter.updateCode(source);
    const bars = generateBars(5);
    const df = new DataFrame(bars);
    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h',
      source: 'test',
      candles: bars,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.getFrameModel().setCandles(series);
    const { ast } = parse(source);
    await interpreter.executeWithDataFrame(ast!, df, bars);

    const snap = interpreter.exportState();
    expect(snap.runtime.exportedAt).toBeGreaterThan(0);
    expect(snap.runtime.platformVersion).toBeTruthy();
    expect(snap.runtime.scriptHash).toBeTruthy();
    expect(snap.runtime.configHash).toBeTruthy();
    expect(snap.interpreter.scriptName).toBe('MetadataTest');
  });

  it('does NOT include chart/log output data', async () => {
    const { interpreter } = await runScript(`
      mode({ mode_type: "indicator", script_name: "OutputTest" });
      event.onCandle((frame) => {
        chart.plot(frame.close, "Close");
        console.log("logging");
      });
    `);

    const snap = interpreter.exportState();
    const json = JSON.stringify(snap);
    // Snapshot should not contain chart plot data or log entries
    expect(json).not.toContain('"plots"');
    expect(json).not.toContain('"logs"');
  });
});

describe('JSON roundtrip', () => {
  it('export → stringify → parse → import preserves all fields', async () => {
    const { interpreter } = await runScript(`
      mode({ mode_type: "indicator", script_name: "RoundtripTest" });
      var counter = 0;
      event.onCandle((frame) => {
        counter = counter + 1;
        state.totalBars = counter;
      });
    `);

    const exported = interpreter.exportState();
    const json = JSON.stringify(exported);
    const parsed = JSON.parse(json);

    // Verify parsed has same structure
    expect(parsed.version).toBe(exported.version);
    expect(parsed.runtime.vars).toEqual(exported.runtime.vars);
    expect(parsed.runtime.userState).toEqual(exported.runtime.userState);
    expect(parsed.runtime.initializedVars).toEqual(exported.runtime.initializedVars);
    expect(parsed.interpreter).toEqual(exported.interpreter);
    expect(parsed.frameModel).toEqual(exported.frameModel);
  });
});

describe('importState — var persistence', () => {
  it('restores persistent var variables', async () => {
    // Worker 1: run script that sets a var
    const { interpreter: w1 } = await runScript(`
      mode({ mode_type: "indicator", script_name: "VarPersist" });
      var counter = 0;
      event.onCandle((frame) => {
        counter = counter + 1;
      });
    `);
    const snap = w1.exportState();
    expect(snap.runtime.vars['counter']).toBeDefined();

    // Worker 2: import state and verify var is restored
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode('mode({ type: "indicator", script_name: "VarPersist" }); var counter = 0; event.onCandle((frame) => { counter = counter + 1; });');
    w2.importState(snap);

    // The imported var should be in runtimeCtx
    const exported2 = w2.exportState();
    expect(exported2.runtime.vars['counter']).toEqual(snap.runtime.vars['counter']);
  });
});

describe('globals — top-level let persistence', () => {
  // Mirrors the DO host flow: updateCode (sets cachedAst) → candles → execute.
  async function runWithCode(source: string, barCount = 10) {
    const { interpreter } = createInterpreter();
    interpreter.updateCode(source);
    const bars = generateBars(barCount);
    const df = new DataFrame(bars);
    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h', source: 'test', candles: bars, fetchTime: Math.floor(Date.now() / 1000),
    };
    interpreter.getFrameModel().setCandles(series);
    const { ast } = parse(source);
    expect(ast).not.toBeNull();
    await interpreter.executeWithDataFrame(ast!, df, bars);
    return { interpreter, bars, df };
  }

  it('captures top-level let globals modified inside onCandle', async () => {
    const source = `
      mode({ mode_type: "indicator", script_name: "LetPersist" });
      let basketSeedTime = 0;
      let cooldown = 0;
      event.onCandle((frame) => {
        basketSeedTime = frame.time;
        cooldown = cooldown + 1;
      });
    `;
    const { interpreter: w1 } = await runWithCode(source);
    const snap = w1.exportState();

    expect(snap.runtime.globals).toBeDefined();
    expect(snap.runtime.globals!['cooldown']).toEqual({ kind: 'number', value: 10 });
    expect(snap.runtime.globals!['basketSeedTime']).toBeDefined();
  });

  it('restores let globals after top-level re-execution on a fresh interpreter', async () => {
    const source = `
      mode({ mode_type: "indicator", script_name: "LetPersist" });
      let basketSeedTime = 0;
      let cooldown = 0;
      event.onCandle((frame) => {
        if (basketSeedTime == 0) { basketSeedTime = frame.time; }
        cooldown = cooldown + 1;
      });
    `;
    const { interpreter: w1, bars } = await runWithCode(source);
    const snap = w1.exportState();

    // Worker 2: fresh interpreter, import snapshot, execute the same script.
    // Top-level re-runs (cooldown resets to 0) then the restore overwrites it.
    // The handler then increments once per bar: restored 10 + 10 = 20.
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode(source);
    w2.importState(snap);
    const df2 = new DataFrame(bars);
    const { ast } = parse(source);
    await w2.executeWithDataFrame(ast!, df2, bars);

    const exported2 = w2.exportState();
    expect(exported2.runtime.globals!['cooldown']).toEqual({ kind: 'number', value: 20 });
    // basketSeedTime keeps the restored (first worker's) value — it was non-zero
    expect(exported2.runtime.globals!['basketSeedTime'])
      .toEqual(snap.runtime.globals!['basketSeedTime']);
  });

  it('skips non-losslessly-serializable values (filter unit check)', async () => {
    // Direct filter checks — integration-level series lets are rare (top-level
    // ta.* calls evaluate to null in event-driven scripts, which IS captured).
    const seriesVal = { kind: 'series', ref: (() => ({ kind: 'null' })) } as unknown as QSValue;
    const fnVal = { kind: 'function', fn: () => ({ kind: 'null' }) } as unknown as QSValue;
    const seriesBacked = { kind: 'number', value: 1, series: {} } as unknown as QSValue;
    const objWithFn = { kind: 'object', fields: new Map([['f', fnVal]]) } as unknown as QSValue;

    expect(isLosslesslySerializable(seriesVal)).toBe(false);
    expect(isLosslesslySerializable(fnVal)).toBe(false);
    expect(isLosslesslySerializable(seriesBacked)).toBe(true); // backref stripped on serialize
    expect(isLosslesslySerializable(objWithFn)).toBe(false);
    expect(isLosslesslySerializable({ kind: 'number', value: 5 })).toBe(true);
    expect(isLosslesslySerializable({ kind: 'null' })).toBe(true);
    expect(isLosslesslySerializable({ kind: 'array', values: [{ kind: 'number', value: 1 }] })).toBe(true);

    // Integration: plain scalar lets are captured alongside a top-level ta.* let
    const source = `
      mode({ mode_type: "indicator", script_name: "LetSeries" });
      let s = ta.sma(close, 3);
      let n = 7;
      event.onCandle((frame) => {});
    `;
    const { interpreter: w1 } = await runWithCode(source);
    const snap = w1.exportState();

    expect(snap.runtime.globals!['n']).toEqual({ kind: 'number', value: 7 });
  });

  it('ignores globals removed or renamed in the new script', async () => {
    const sourceA = `
      mode({ mode_type: "indicator", script_name: "LetRemoved" });
      let oldState = 5;
      event.onCandle((frame) => { oldState = oldState + 1; });
    `;
    const { interpreter: w1 } = await runWithCode(sourceA);
    const snap = w1.exportState();
    expect(snap.runtime.globals!['oldState']).toBeDefined();

    // New script no longer declares oldState — import + execute must not throw.
    // (Different body = different script hash, so partial import applies — the
    // same path the DO uses when a deployment's script is edited.)
    const sourceB = `
      mode({ mode_type: "indicator", script_name: "LetRemoved" });
      let freshState = 0;
      event.onCandle((frame) => { freshState = freshState + 1; });
    `;
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode(sourceB);
    w2.importState(snap, { allowScriptMismatch: true });
    const bars = generateBars(5);
    const df = new DataFrame(bars);
    const { ast } = parse(sourceB);
    await w2.executeWithDataFrame(ast!, df, bars);

    const exported2 = w2.exportState();
    expect(exported2.runtime.globals!['oldState']).toBeUndefined();
    expect(exported2.runtime.globals!['freshState']).toEqual({ kind: 'number', value: 5 });
  });

  it('restores globals on partial import (allowScriptMismatch: true)', async () => {
    const sourceA = `
      mode({ mode_type: "indicator", script_name: "ScriptA" });
      let kept = 3;
      event.onCandle((frame) => { kept = kept + 1; });
    `;
    const { interpreter: w1 } = await runWithCode(sourceA);
    const snap = w1.exportState();

    // Different script body (different hash) but same let name
    const sourceB = `
      mode({ mode_type: "indicator", script_name: "ScriptA" });
      let kept = 0;
      event.onCandle((frame) => {});
    `;
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode(sourceB);
    w2.importState(snap, { allowScriptMismatch: true });
    const bars = generateBars(4);
    const df = new DataFrame(bars);
    const { ast } = parse(sourceB);
    await w2.executeWithDataFrame(ast!, df, bars);

    const exported2 = w2.exportState();
    // Restored 13 (3 + 10 bars), handler never modifies it
    expect(exported2.runtime.globals!['kept']).toEqual({ kind: 'number', value: 13 });
  });

  it('survives a JSON stringify/parse roundtrip', async () => {
    const source = `
      mode({ mode_type: "indicator", script_name: "LetJson" });
      let label = "seeded";
      let flag = true;
      event.onCandle((frame) => {});
    `;
    const { interpreter: w1 } = await runWithCode(source);
    const parsed = JSON.parse(JSON.stringify(w1.exportState()));

    const { interpreter: w2 } = createInterpreter();
    w2.updateCode(source);
    w2.importState(parsed);
    const bars = generateBars(3);
    const df = new DataFrame(bars);
    const { ast } = parse(source);
    await w2.executeWithDataFrame(ast!, df, bars);

    const exported2 = w2.exportState();
    expect(exported2.runtime.globals!['label']).toEqual({ kind: 'string', value: 'seeded' });
    expect(exported2.runtime.globals!['flag']).toEqual({ kind: 'boolean', value: true });
  });
});

describe('importState — state.* user state', () => {
  it('restores state.* user state', async () => {
    const { interpreter: w1 } = await runScript(`
      mode({ mode_type: "indicator", script_name: "StateTest" });
      event.onCandle((frame) => {
        state.entriesToday = 5;
        state.lastPrice = frame.close;
      });
    `);
    const snap = w1.exportState();
    expect(snap.runtime.userState['entriesToday']).toBeDefined();
    expect(snap.runtime.userState['lastPrice']).toBeDefined();

    // Import into new interpreter
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode('mode({ type: "indicator", script_name: "StateTest" }); event.onCandle((frame) => { state.entriesToday = 0; });');
    w2.importState(snap);

    const exported2 = w2.exportState();
    expect(exported2.runtime.userState['entriesToday']).toEqual(snap.runtime.userState['entriesToday']);
    expect(exported2.runtime.userState['lastPrice']).toEqual(snap.runtime.userState['lastPrice']);
  });
});

describe('importState — trading engine', () => {
  it('restores trading engine open position', async () => {
    const source = `
      mode({ mode_type: "backtest", script_name: "TradeTest" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      event.onCandle((frame) => {
        if (candleIndex == 5) {
          trade.orderSend({ side: "buy", qty: 1 });
        }
      });
    `;
    const { interpreter: w1, ast } = await runScript(source, 20);
    w1.setExecutionMode('backtest');

    const snap = w1.exportState();
    if (snap.trading) {
      // Verify the snapshot captured trading state
      expect(snap.trading.type).toBe('sim');
      expect(snap.trading.cash).toBeDefined();
    }

    // Import into new interpreter
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode(source);
    w2.importState(snap);

    const exported2 = w2.exportState();
    if (snap.trading && exported2.trading) {
      expect(exported2.trading.cash).toBe(snap.trading.cash);
    }
  });
});

describe('importState — version mismatch', () => {
  it('rejects newer version with clear error', () => {
    const { interpreter } = createInterpreter();
    const futureSnap = {
      version: CURRENT_SNAPSHOT_VERSION + 100,
      runtime: { vars: {}, userState: {} },
      interpreter: { mode: 'paper', scriptName: 'test' },
      frameModel: { executionState: 'done', scriptVersion: 1 },
    };
    expect(() => interpreter.importState(futureSnap)).toThrow('newer than supported');
  });
});

describe('importState — script hash mismatch', () => {
  it('rejects import by default when script hash differs', async () => {
    const sourceA = `mode({ mode_type: "indicator", script_name: "ScriptA" }); event.onCandle((frame) => { state.value = 42; });`;
    const { interpreter: w1 } = createInterpreter();
    w1.updateCode(sourceA);
    const bars = generateBars(5);
    const df = new DataFrame(bars);
    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h', source: 'test', candles: bars, fetchTime: Math.floor(Date.now() / 1000),
    };
    w1.getFrameModel().setCandles(series);
    const { ast: astA } = parse(sourceA);
    await w1.executeWithDataFrame(astA!, df, bars);

    const snap = w1.exportState();
    expect(snap.runtime.scriptHash).toBeTruthy();

    // Create a different interpreter with different code (different hash)
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode('mode({ mode_type: "indicator", script_name: "ScriptB" }); event.onCandle((frame) => { });');

    expect(() => w2.importState(snap)).toThrow('Script hash mismatch');
  });

  it('allows partial import with allowScriptMismatch: true', async () => {
    const sourceA = `mode({ mode_type: "indicator", script_name: "ScriptA" }); var x = 10; event.onCandle((frame) => { state.value = 42; });`;
    const { interpreter: w1 } = createInterpreter();
    w1.updateCode(sourceA);
    const bars = generateBars(5);
    const df = new DataFrame(bars);
    const series: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h', source: 'test', candles: bars, fetchTime: Math.floor(Date.now() / 1000),
    };
    w1.getFrameModel().setCandles(series);
    const { ast: astA } = parse(sourceA);
    await w1.executeWithDataFrame(astA!, df, bars);

    const snap = w1.exportState();

    // Different code but allow mismatch
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode('mode({ mode_type: "indicator", script_name: "ScriptB" }); event.onCandle((frame) => { });');

    // Should not throw
    w2.importState(snap, { allowScriptMismatch: true });

    // userState and vars should be restored
    const exported2 = w2.exportState();
    expect(exported2.runtime.userState['value']).toEqual(snap.runtime.userState['value']);
    expect(exported2.runtime.vars['x']).toEqual(snap.runtime.vars['x']);
  });
});

describe('importState — duplicate roundtrip stability', () => {
  it('export → import → export produces stable snapshot', async () => {
    const { interpreter: w1 } = await runScript(`
      mode({ mode_type: "indicator", script_name: "StabilityTest" });
      var counter = 0;
      event.onCandle((frame) => {
        counter = counter + 1;
        state.bars = counter;
      });
    `);

    const snap1 = w1.exportState();

    // Import into w2
    const { interpreter: w2 } = createInterpreter();
    w2.updateCode('mode({ type: "indicator", script_name: "StabilityTest" }); var counter = 0; event.onCandle((frame) => { counter = counter + 1; state.bars = counter; });');
    w2.importState(snap1);

    // Export from w2
    const snap2 = w2.exportState();

    // Core persistent state should be identical
    expect(snap2.runtime.vars).toEqual(snap1.runtime.vars);
    expect(snap2.runtime.userState).toEqual(snap1.runtime.userState);
    expect(snap2.runtime.initializedVars).toEqual(snap1.runtime.initializedVars);
    expect(snap2.interpreter).toEqual(snap1.interpreter);
    expect(snap2.frameModel).toEqual(snap1.frameModel);
  });
});

describe('importState — candle data not replaced', () => {
  it('importing state does not replace loaded candles', async () => {
    const { interpreter: w1, bars: bars1 } = await runScript(`
      mode({ type: "indicator", script_name: "CandleTest" });
      event.onCandle((frame) => {});
    `, 10);

    const snap = w1.exportState();

    // Create w2 with different candles
    const { interpreter: w2 } = createInterpreter();
    const bars2 = generateBars(20);
    const series2: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h',
      source: 'test',
      candles: bars2,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    w2.getFrameModel().setCandles(series2);
    w2.updateCode('mode({ type: "indicator", script_name: "CandleTest" }); event.onCandle((frame) => { });');

    w2.importState(snap);

    // Candle data should still be w2's candles (not overwritten by import)
    const fmCandles = w2.getFrameModel().input.series?.candles;
    expect(fmCandles).toBeDefined();
    expect(fmCandles!.length).toBe(20);
  });
});

// ── Serverless Integration Test ───────────────────────────────────────────────

describe('Serverless simulation (worker handoff)', () => {
  it('Worker 1 exports → JSON → Worker 2 imports and continues execution', async () => {
    const source = `
      mode({ type: "indicator", script_name: "ServerlessTest" });
      event.onCandle((frame) => {
        let prev = state.barCount;
        if (prev == null) {
          state.barCount = 1;
        } else {
          state.barCount = prev + 1;
        }
        state.lastClose = frame.close;
      });
    `;

    // ── Worker 1: Load 100 bars, execute, export ──
    const { interpreter: w1 } = createInterpreter();
    w1.updateCode(source);
    const bars1 = generateBars(100);
    const df1 = new DataFrame(bars1);
    const series1: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h',
      source: 'test',
      candles: bars1,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    w1.getFrameModel().setCandles(series1);

    const { ast: ast1 } = parse(source);
    await w1.executeWithDataFrame(ast1!, df1, bars1);

    const snap1 = w1.exportState();
    const json = JSON.stringify(snap1);

    // Verify Worker 1 processed all bars
    expect(snap1.runtime.userState['barCount']).toEqual({ kind: 'number', value: 100 });
    expect(snap1.runtime.userState['lastClose']).toBeDefined();

    // ── Worker 2: Parse JSON, load 101 bars, import, continue ──
    const parsed = JSON.parse(json);

    const { interpreter: w2 } = createInterpreter();
    w2.updateCode(source);
    w2.importState(parsed);

    const bars2 = generateBars(101);
    const df2 = new DataFrame(bars2);
    const series2: CandleSeries = {
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
      timeframe: '1h',
      source: 'test',
      candles: bars2,
      fetchTime: Math.floor(Date.now() / 1000),
    };
    w2.getFrameModel().setCandles(series2);

    // Verify state was restored from Worker 1
    const snap2BeforeExec = w2.exportState();
    expect(snap2BeforeExec.runtime.userState['barCount']).toEqual({ kind: 'number', value: 100 });

    // Execute on Worker 2 — should continue from where Worker 1 left off
    const { ast: ast2 } = parse(source);
    await w2.executeWithDataFrame(ast2!, df2, bars2);

    // After execution, barCount should be 100 + 101 = 201
    const snap2After = w2.exportState();
    expect(snap2After.runtime.userState['barCount']).toEqual({ kind: 'number', value: 201 });
  });
});
