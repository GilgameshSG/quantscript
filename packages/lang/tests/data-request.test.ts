// ── data.request() — parser lift, manager resolution, error posture ──────────
//
// Split to match where the guarantees live. The parser owns "can this be
// pre-fetched at all"; the manager owns "one fetch per cycle and which failure
// deserves a retry"; the interpreter owns binding and the refusal to trade on an
// unresolved gate. The error-taxonomy tests are the important ones: they are what
// keeps a provider outage from becoming a null a strategy then trades against.

import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { DataFrame } from '../src/dataframe.ts';
import { DataRequestManager, MAX_DATA_REQUESTS_PER_CYCLE } from '../src/data-request-manager.ts';
import {
  DataRequestResponseError,
  type DataRequestSample,
  type DataRequestSpec,
  type DataRequestTransport,
} from '../src/data-request.ts';
import {
  QuantScriptFailClosedError,
  QuantScriptRuntimeError,
  QuantScriptTransientError,
} from '../src/errors.ts';
import type { DataRequestCall } from '../src/ast.ts';
import type { QSValue } from '../src/environment.ts';
import { LogLevel } from '../src/logger.ts';

const noopLog = () => { /* test harness */ };

// ── Test doubles ─────────────────────────────────────────────────────────────

interface TransportCall {
  spec: DataRequestSpec;
}

/** What a stub may hand back: a sample, an error to throw, or a promise (for a hung call). */
type StubResponse = DataRequestSample | Error | Promise<DataRequestSample>;

/** Records every spec it is asked for and answers from a single canned sample. */
function stubTransport(
  responder: (spec: DataRequestSpec, index: number) => StubResponse,
): { transport: DataRequestTransport; calls: TransportCall[] } {
  const calls: TransportCall[] = [];
  return {
    calls,
    transport: {
      name: 'test',
      async fetchLatest(spec) {
        calls.push({ spec });
        const out = await responder(spec, calls.length - 1);
        if (out instanceof Error) throw out;
        return out;
      },
    },
  };
}

function sample(over: Partial<DataRequestSample> = {}): DataRequestSample {
  return {
    ts: 1_788_606_000_000,
    fields: { regime: 'quiet', variance_ratio: 1.03, hurst: 0.479 },
    meta: { source: 'live', stale: false, ageSeconds: 0, unavailable: [] },
    ...over,
  };
}

function call(over: Partial<DataRequestCall> & { varName: string }): DataRequestCall {
  return {
    type: 'DataRequestCall',
    dataset: 'signals',
    symbol: 'BTCUSD',
    ...over,
  } as DataRequestCall;
}

// ── QSValue readers ──────────────────────────────────────────────────────────

function asObject(v: QSValue | undefined): Record<string, QSValue> {
  expect(v, 'expected an object QSValue').toBeDefined();
  if (!v || v.kind !== 'object') throw new Error(`not an object: ${v?.kind}`);
  return Object.fromEntries(v.fields);
}

function num(v: QSValue | undefined): number | null {
  if (!v || v.kind === 'null') return null;
  if (v.kind !== 'number') throw new Error(`not a number: ${v.kind}`);
  return v.value;
}

function str(v: QSValue | undefined): string | null {
  if (!v || v.kind === 'null') return null;
  if (v.kind !== 'string') throw new Error(`not a string: ${v.kind}`);
  return v.value;
}

/**
 * Read a chart series by title.
 *
 * chart.plot() stores decoded primitives, not QSValue wrappers, so these are
 * asserted as plain values — which is also what makes them convenient to check
 * bar-by-bar for the "constant across the replay" property.
 */
function plotValues(interpreter: QuantScriptInterpreter, title: string): (number | string | null)[] {
  const plot = interpreter.getChartData().plots.find(p => p.title === title);
  expect(plot, `plot "${title}"`).toBeDefined();
  return plot!.values as unknown as (number | string | null)[];
}

// ══════════════════════════════════════════════════════════════════════════════
// Parser — the lift and the mode gate
// ══════════════════════════════════════════════════════════════════════════════

describe('parser: data.request extraction', () => {
  const LIVE = `mode({ type: "live", script_name: "T" });\ncandles({ symbol: "BTCUSD", resolution: "1h", bars: 50, adapter: "csv" });\n`;

  it('lifts a literal declaration out of the body', () => {
    const { ast, errors } = parse(`${LIVE}var cv = data.request({ dataset: "signals", symbol: "ETHUSD", fields: ["regime", "variance_ratio"] });`);
    expect(errors).toHaveLength(0);
    expect(ast!.dataRequestCalls).toHaveLength(1);
    expect(ast!.dataRequestCalls[0]).toMatchObject({
      varName: 'cv', dataset: 'signals', symbol: 'ETHUSD',
      fields: ['regime', 'variance_ratio'],
    });
    // Lifted, not merely observed — the body must not contain the call, or the
    // bar loop would resolve it per frame.
    expect(JSON.stringify(ast!.body)).not.toContain('data.request');
  });

  it('accepts a comma string for fields and required', () => {
    const { ast, errors } = parse(
      `${LIVE}var cv = data.request({ dataset: "signals", symbol: "BTCUSD", fields: "regime, hurst", required: "hurst" });`,
    );
    expect(errors).toHaveLength(0);
    expect(ast!.dataRequestCalls[0].fields).toEqual(['regime', 'hurst']);
    expect(ast!.dataRequestCalls[0].required).toEqual(['hurst']);
  });

  it('reads interval, allow_stale and max_age', () => {
    const { ast, errors } = parse(
      `${LIVE}var cv = data.request({ dataset: "signals", symbol: "BTCUSD", interval: "5m", allow_stale: 120, max_age: 180 });`,
    );
    expect(errors).toHaveLength(0);
    expect(ast!.dataRequestCalls[0]).toMatchObject({ interval: '5m', allowStale: 120, maxAge: 180 });
  });

  it('refuses a non-literal symbol — it cannot be pre-fetched', () => {
    const { errors } = parse(`${LIVE}var s = "ETHUSD";\nvar cv = data.request({ dataset: "signals", symbol: s });`);
    expect(errors.join('\n')).toMatch(/data\.request.*'symbol' must be a string literal/s);
  });

  it('refuses an unknown dataset and names the supported ones', () => {
    const { errors } = parse(`${LIVE}var cv = data.request({ dataset: "sentiment", symbol: "BTCUSD" });`);
    expect(errors.join('\n')).toMatch(/unknown dataset "sentiment"/);
    expect(errors.join('\n')).toMatch(/signals/);
  });

  it('refuses a missing dataset', () => {
    const { errors } = parse(`${LIVE}var cv = data.request({ symbol: "BTCUSD" });`);
    expect(errors.join('\n')).toMatch(/requires a 'dataset' field/);
  });

  it('refuses an unknown property rather than ignoring it', () => {
    const { errors } = parse(`${LIVE}var cv = data.request({ dataset: "signals", symbol: "BTCUSD", sumbol: "X" });`);
    expect(errors.join('\n')).toMatch(/does not accept 'sumbol'/);
  });

  it('refuses a non-object argument', () => {
    const { errors } = parse(`${LIVE}var cv = data.request("signals");`);
    expect(errors.join('\n')).toMatch(/expects a single object literal argument/);
  });

  it('refuses a negative max_age', () => {
    const { errors } = parse(`${LIVE}var cv = data.request({ dataset: "signals", symbol: "BTCUSD", max_age: -5 });`);
    expect(errors.join('\n')).toMatch(/'max_age' must be a non-negative number/);
  });

  it('leaves data.loadCandles() declarations alone', () => {
    const { ast, errors } = parse(
      `${LIVE}var vix = data.loadCandles({ adapter: "csv", file: "./VIX_1h.csv" });`,
    );
    expect(errors).toHaveLength(0);
    expect(ast!.dataRequestCalls).toHaveLength(0);
    expect(ast!.dataLoadCalls).toHaveLength(1);
  });

  // ── Mode gate ───────────────────────────────────────────────────────────────
  it('refuses backtest mode and points at cv-prefetch', () => {
    const { errors } = parse(
      `mode({ type: "backtest", script_name: "T" });\nvar cv = data.request({ dataset: "signals", symbol: "BTCUSD" });`,
    );
    const text = errors.join('\n');
    expect(text).toMatch(/not supported in backtest mode/);
    expect(text).toMatch(/cv-prefetch\.mjs/);
  });

  it('refuses an indicator script (no mode declaration)', () => {
    const { errors } = parse(`var cv = data.request({ dataset: "signals", symbol: "BTCUSD" });`);
    expect(errors.join('\n')).toMatch(/requires mode\(\{ type: "live" \}\) or mode\(\{ type: "forwardtest" \}\)/);
  });

  it('allows forwardtest', () => {
    const { errors } = parse(
      `mode({ type: "forwardtest", script_name: "T" });\nvar cv = data.request({ dataset: "signals", symbol: "BTCUSD" });`,
    );
    expect(errors).toHaveLength(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Manager — dedup, budget, projection, guards, error mapping
// ══════════════════════════════════════════════════════════════════════════════

describe('DataRequestManager: fetch economics', () => {
  it('collapses identical declarations into one transport call', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const mgr = new DataRequestManager({ log: noopLog, transport });
    const out = await mgr.resolveAll([
      call({ varName: 'a', fields: ['regime', 'hurst'] }),
      call({ varName: 'b', fields: ['regime', 'hurst'] }),
    ]);
    expect(calls).toHaveLength(1);
    expect(out.size).toBe(2);
  });

  it('is insensitive to field order when deduping', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const mgr = new DataRequestManager({ log: noopLog, transport });
    await mgr.resolveAll([
      call({ varName: 'a', fields: ['regime', 'hurst'] }),
      call({ varName: 'b', fields: ['hurst', 'regime'] }),
    ]);
    expect(calls).toHaveLength(1);
  });

  it('keeps requests that differ by symbol or projection separate', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const mgr = new DataRequestManager({ log: noopLog, transport });
    await mgr.resolveAll([
      call({ varName: 'btc', symbol: 'BTCUSD', fields: ['regime'] }),
      call({ varName: 'eth', symbol: 'ETHUSD', fields: ['regime'] }),
      call({ varName: 'btcAll', symbol: 'BTCUSD' }),
    ]);
    expect(calls).toHaveLength(3);
  });

  it('enforces the per-cycle budget', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const mgr = new DataRequestManager({ log: noopLog, transport });
    const many = Array.from({ length: MAX_DATA_REQUESTS_PER_CYCLE + 1 }, (_, i) =>
      call({ varName: `v${i}`, symbol: `SYM${i}` }),
    );
    await expect(mgr.resolveAll(many)).rejects.toThrow(/budget exceeded/);
    // Refused up front — a partial fan-out before discovering the breach is the
    // quota cost this guard exists to prevent.
    expect(calls).toHaveLength(0);
  });

  it('passes the projection and options through to the transport spec', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const mgr = new DataRequestManager({ log: noopLog, transport });
    await mgr.resolveAll([call({ varName: 'cv', symbol: 'ETHUSD', fields: ['regime'], interval: '15m', allowStale: 90 })]);
    expect(calls[0].spec).toEqual({
      dataset: 'signals', symbol: 'ETHUSD', fields: ['regime'], interval: '15m', allowStale: 90,
    });
  });

  it('issues no requests for an empty declaration list', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const mgr = new DataRequestManager({ log: noopLog, transport });
    expect((await mgr.resolveAll([])).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('DataRequestManager: result shape', () => {
  async function one(c: Partial<DataRequestCall> & { varName: string }, s: DataRequestSample) {
    const { transport } = stubTransport(() => s);
    const mgr = new DataRequestManager({ log: noopLog, transport });
    const out = await mgr.resolveAll([call(c)]);
    return asObject(out.get(c.varName));
  }

  it('exposes wire-named fields, ts and a nested meta', async () => {
    const fields = await one({ varName: 'cv', fields: ['regime', 'variance_ratio'] }, sample());
    expect(str(fields.regime)).toBe('quiet');
    expect(num(fields.variance_ratio)).toBeCloseTo(1.03);
    expect(num(fields.ts)).toBe(1_788_606_000_000);
    expect(asObject(fields.meta).source.kind).toBe('string');
    expect(num(asObject(fields.meta).ageSeconds)).toBe(0);
  });

  it('does not camelCase the wire names', async () => {
    // A threshold tuned offline reads `variance_ratio`; renaming it here would
    // break the offline↔live parity the whole field set is chosen for.
    const fields = await one({ varName: 'cv' }, sample());
    expect(fields.variance_ratio).toBeDefined();
    expect(fields.varianceRatio).toBeUndefined();
  });

  it('preserves null as null, never as 0', async () => {
    const fields = await one({ varName: 'cv' }, sample({
      fields: { regime: null, variance_ratio: 0.98 },
      meta: { unavailable: ['regime'] },
    }));
    expect(fields.regime!.kind).toBe('null');
    expect(num(fields.variance_ratio)).toBe(0.98);
  });

  it('binds a requested field the response omitted as null', async () => {
    const fields = await one({ varName: 'cv', fields: ['regime', 'squeeze_score'] }, sample());
    expect(fields.squeeze_score!.kind).toBe('null');
  });

  it('maps a nested payload to a nested object', async () => {
    const fields = await one({ varName: 'cv' }, sample({
      fields: { regime: 'trend', risk_components: { funding: 0.2, oi: 0.8 } },
    }));
    expect(num(asObject(fields.risk_components).oi)).toBe(0.8);
  });
});

describe('DataRequestManager: error posture', () => {
  async function expectRejection(c: Partial<DataRequestCall> & { varName: string }, responder: (spec: DataRequestSpec) => StubResponse) {
    const { transport } = stubTransport(responder);
    const mgr = new DataRequestManager({ log: noopLog, transport });
    return mgr.resolveAll([call(c)]);
  }

  it('400 bad_request is a script fault, not a retry', async () => {
    await expect(
      expectRejection({ varName: 'cv' }, () => new DataRequestResponseError(400, 'bad_request', 'unknown signal field(s): hurst_typo')),
    ).rejects.toBeInstanceOf(QuantScriptRuntimeError);
  });

  it('400 unsupported_symbol is a script fault and names the code', async () => {
    await expect(
      expectRejection({ varName: 'cv', symbol: 'XAUUSD' }, () => new DataRequestResponseError(400, 'unsupported_symbol', 'no provider computes signals for XAU')),
    ).rejects.toThrow(/unsupported_symbol/);
  });

  it('401 unauthorized is a script/config fault', async () => {
    await expect(
      expectRejection({ varName: 'cv' }, () => new DataRequestResponseError(401, 'unauthorized', 'missing or invalid x-worker-secret')),
    ).rejects.toBeInstanceOf(QuantScriptRuntimeError);
  });

  it('404 no_coverage is a script fault and reports the coverage meta', async () => {
    await expect(
      expectRejection({ varName: 'cv' }, () => new DataRequestResponseError(404, 'no_coverage', 'store holds no samples', { coverage: null })),
    ).rejects.toBeInstanceOf(QuantScriptRuntimeError);
  });

  it('502 provider_unavailable is transient — the cycle retries', async () => {
    await expect(
      expectRejection({ varName: 'cv' }, () => new DataRequestResponseError(502, 'provider_unavailable', 'upstream 429')),
    ).rejects.toBeInstanceOf(QuantScriptTransientError);
  });

  it('500 cv_db_unreachable is transient', async () => {
    await expect(
      expectRejection({ varName: 'cv' }, () => new DataRequestResponseError(500, 'cv_db_unreachable', 'CV_DATABASE_URL unreachable')),
    ).rejects.toBeInstanceOf(QuantScriptTransientError);
  });

  it('a bare network failure is transient', async () => {
    await expect(
      expectRejection({ varName: 'cv' }, () => new Error('socket hang up')),
    ).rejects.toBeInstanceOf(QuantScriptTransientError);
  });

  it('a hung transport hits the deadline and is transient', async () => {
    const { transport } = stubTransport(
      () => new Promise<DataRequestSample>(() => { /* never settles */ }),
    );
    const mgr = new DataRequestManager({ log: noopLog, transport, timeoutMs: 40 });
    await expect(mgr.resolveAll([call({ varName: 'cv' })])).rejects.toBeInstanceOf(QuantScriptTransientError);
  });

  it('a required field that came back null halts the run', async () => {
    await expect(
      expectRejection(
        { varName: 'cv', fields: ['regime'], required: ['regime'] },
        () => sample({ fields: { regime: null }, meta: { unavailable: ['regime'] } }),
      ),
    ).rejects.toBeInstanceOf(QuantScriptFailClosedError);
  });

  it('says which required field is missing', () => {
    return expect(
      expectRejection(
        { varName: 'cv', fields: ['variance_ratio'], required: ['variance_ratio'] },
        () => sample({ fields: { variance_ratio: null } }),
      ),
    ).rejects.toThrow(/variance_ratio/);
  });

  it('a required field that arrived is not an error', async () => {
    await expect(
      expectRejection(
        { varName: 'cv', fields: ['variance_ratio'], required: ['variance_ratio'] },
        () => sample({ fields: { variance_ratio: 0.9 } }),
      ),
    ).resolves.toBeInstanceOf(Map);
  });

  it('a sample older than max_age halts the run', async () => {
    await expect(
      expectRejection({ varName: 'cv', maxAge: 60 }, () => sample({ meta: { ageSeconds: 400 } })),
    ).rejects.toBeInstanceOf(QuantScriptFailClosedError);
  });

  it('a fresh-enough sample passes max_age', async () => {
    await expect(
      expectRejection({ varName: 'cv', maxAge: 600 }, () => sample({ meta: { ageSeconds: 400 } })),
    ).resolves.toBeInstanceOf(Map);
  });

  it('refuses outright when the host has no transport', async () => {
    const mgr = new DataRequestManager({ log: noopLog });
    await expect(mgr.resolveAll([call({ varName: 'cv' })])).rejects.toThrow(/no data transport/);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Interpreter — one fetch per cycle, and no run without its gate
// ══════════════════════════════════════════════════════════════════════════════

import type { Candle, CandleSeries } from '../src/types.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    bars.push({
      time: baseTime + i * 3600, open, close,
      high: Math.max(open, close) + 0.3, low: Math.min(open, close) - 0.3,
      volume: 1000 + i * 10,
    });
    price = close;
  }
  return bars;
}

/**
 * Run a script the way a live host would: parse, install a transport, replay.
 * Forwardtest rather than live so no broker connection is required — the fetch
 * semantics under test are identical in both.
 */
async function runCycle(source: string, transport?: DataRequestTransport, barCount = 20) {
  const { ast, errors } = parse(source);
  expect(errors).toHaveLength(0);

  const bars = generateBars(barCount);
  const logs: { message: string; level: LogLevel }[] = [];
  const interpreter = new QuantScriptInterpreter({
    log: (message, level) => logs.push({ message, level: level ?? LogLevel.INFO }),
    isAborted: () => false,
  });
  if (transport) interpreter.setDataRequestTransport(transport);

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'CRYPTO' },
    timeframe: '1h', source: 'test', candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  const result = await interpreter.executeWithDataFrame(ast!, new DataFrame(bars), bars);
  return { result, logs, interpreter };
}

const HEADER = `mode({ type: "forwardtest", script_name: "DR" });\n`;

describe('interpreter: data.request binding', () => {
  it('fetches once for a whole replay and holds the value across bars', async () => {
    const { transport, calls } = stubTransport(() => sample({ fields: { variance_ratio: 0.87 } }));
    const { result, interpreter } = await runCycle(`${HEADER}
      var cv = data.request({ dataset: "signals", symbol: "BTCUSD", fields: ["variance_ratio"] });
      event.onCandle((frame) => {
        chart.plot(cv.variance_ratio, "VR");
      });
    `, transport, 20);

    expect(result.errors).toBe(0);
    // The load-bearing number: one request per decision cycle, never per bar.
    expect(calls).toHaveLength(1);

    const plotted = plotValues(interpreter, 'VR');
    expect(plotted.length).toBe(20);
    for (const v of plotted) expect(v).toBe(0.87);
  });

  it('a host prefetch costs one fetch even though it holds a different AST object', async () => {
    // Regression. The DO parses the script for itself to read declarations, and the
    // interpreter parses the same source again internally for execution — so the two
    // ScriptRoot objects never match. Dedup keyed on AST identity would therefore
    // miss and silently double every request per cycle.
    const source = `${HEADER}
      var cv = data.request({ dataset: "signals", symbol: "BTCUSD", fields: ["variance_ratio"] });
      event.onCandle((frame) => { chart.plot(cv.variance_ratio, "VR"); });
    `;
    const prefetched = parse(source).ast!;
    const executed = parse(source).ast!;
    expect(prefetched).not.toBe(executed);

    const { transport, calls } = stubTransport(() => sample({ fields: { variance_ratio: 0.5 } }));
    const bars = generateBars(8);
    const interpreter = new QuantScriptInterpreter({ log: noopLog, isAborted: () => false });
    interpreter.setDataRequestTransport(transport);
    await interpreter.requestDataRequests(prefetched);
    expect(calls).toHaveLength(1);

    interpreter.getFrameModel().setCandles({
      instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'CRYPTO' },
      timeframe: '1h', source: 'test', candles: bars,
      fetchTime: Math.floor(Date.now() / 1000),
    });
    const result = await interpreter.executeWithDataFrame(executed, new DataFrame(bars), bars);

    expect(result.errors).toBe(0);
    expect(calls).toHaveLength(1);
    expect(plotValues(interpreter, 'VR')[0]).toBe(0.5);
  });

  it('resolves two declarations as two requests and binds both', async () => {
    // Numeric tags: chart.plot() is a numeric series, so a string would arrive as
    // NaN and the assertion would prove nothing.
    const { transport, calls } = stubTransport((spec) =>
      sample({ fields: { tag: spec.symbol === 'BTCUSD' ? 1 : 2 } }),
    );
    const { result, interpreter } = await runCycle(`${HEADER}
      var a = data.request({ dataset: "signals", symbol: "BTCUSD", fields: ["tag"] });
      var b = data.request({ dataset: "signals", symbol: "ETHUSD", fields: ["tag"] });
      event.onCandle((frame) => {
        chart.plot(a.tag, "A");
        chart.plot(b.tag, "B");
      });
    `, transport);

    expect(result.errors).toBe(0);
    expect(calls).toHaveLength(2);
    expect(plotValues(interpreter, 'A')[0]).toBe(1);
    expect(plotValues(interpreter, 'B')[0]).toBe(2);
  });

  it('refuses to run when the host has no transport', async () => {
    await expect(runCycle(`${HEADER}
      var cv = data.request({ dataset: "signals", symbol: "BTCUSD", fields: ["regime"] });
      event.onCandle((frame) => { chart.plot(1, "X"); });
    `)).rejects.toThrow(/no data transport/);
  });

  it('a required signal that came back null stops the cycle', async () => {
    const { transport } = stubTransport(() => sample({ fields: { variance_ratio: null }, meta: { unavailable: ['variance_ratio'] } }));
    await expect(runCycle(`${HEADER}
      var cv = data.request({ dataset: "signals", symbol: "BTCUSD", fields: ["variance_ratio"], required: ["variance_ratio"] });
      event.onCandle((frame) => {
        if (cv.variance_ratio < 1.0) { trade.buy({ symbol: "TEST", qty: 1 }); }
      });
    `, transport)).rejects.toBeInstanceOf(QuantScriptFailClosedError);
  });

  it('a call written where it cannot be hoisted errors instead of returning null', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const { result, logs } = await runCycle(`${HEADER}
      event.onCandle((frame) => {
        var cv = data.request({ dataset: "signals", symbol: "BTCUSD" });
        chart.plot(1, "X");
      });
    `, transport);

    // Loudly wrong, and no silent fetch either.
    expect(result.errors).toBeGreaterThan(0);
    expect(logs.some(l => l.message.includes('must be called at top level'))).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('a script that declares nothing pays no request', async () => {
    const { transport, calls } = stubTransport(() => sample());
    const { result } = await runCycle(`${HEADER}
      event.onCandle((frame) => { chart.plot(frame.close, "C"); });
    `, transport);
    expect(result.errors).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
