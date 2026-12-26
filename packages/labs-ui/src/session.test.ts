import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadLabsSession, saveLabsSession, clearLabsSession, type LabsSession } from './session';
import { sanitizeBrokerForm } from './broker-config';

function createStorageStub() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

const SESSION: LabsSession = {
  version: 1,
  code: 'mode({ type: "backtest" });',
  title: 'my-script.qs',
  selection: { symbol: 'BTCUSD', timeframe: '1h', datasource: 'demotrader.net' },
  bars: 2500,
  inputs: { 'RSI Length': 21, enabled: true },
};

describe('labs session persistence', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', createStorageStub());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips a session under its namespaced key', () => {
    saveLabsSession('test', SESSION);
    expect(localStorage.getItem('qs-labs-session:test')).not.toBeNull();
    expect(loadLabsSession('test')).toEqual(SESSION);
  });

  it('round-trips broker form and accordion state', () => {
    const session: LabsSession = {
      ...SESSION,
      brokerConfig: {
        initial_capital: 50_000, spread: 0.35, slippage: 0, candle_price: 'bid',
        leverage: 50, fee_model: 'per-lot', per_lot_fee: 7,
      },
      accordion: { parameters: true, simBroker: true, runHistory: false },
    };
    saveLabsSession('test', session);
    expect(loadLabsSession('test')).toEqual(session);
  });

  it('ignores the legacy console accordion key on load', () => {
    localStorage.setItem('qs-labs-session:test', JSON.stringify({
      ...SESSION,
      accordion: { parameters: true, simBroker: false, console: false },
    }));
    const loaded = loadLabsSession('test');
    expect(loaded?.code).toBe(SESSION.code);
    expect(loaded?.accordion?.runHistory).toBeUndefined();
  });

  it('round-trips a custom-range window selection', () => {
    const session: LabsSession = {
      ...SESSION,
      window: { preset: 'custom', from: 1_700_000_000, to: 1_700_086_400 },
    };
    saveLabsSession('test', session);
    expect(loadLabsSession('test')?.window).toEqual({ preset: 'custom', from: 1_700_000_000, to: 1_700_086_400 });
  });

  it('round-trips bar-preset and time-preset windows', () => {
    for (const window of [
      { preset: 'bars:1000', bars: 1000 },
      { preset: 'range:1m', from: 1_700_000_000, to: 1_700_086_400 },
    ]) {
      saveLabsSession('test', { ...SESSION, window });
      expect(loadLabsSession('test')?.window).toEqual(window);
    }
  });

  it('carries a legacy camelCase brokerConfig through load and migrates it', () => {
    localStorage.setItem('qs-labs-session:test', JSON.stringify({
      ...SESSION,
      brokerConfig: { initialCapital: 5000, spread: 0.3, feeModel: 'percent', feeRate: 0.05 },
    }));
    const loaded = loadLabsSession('test');
    expect(loaded?.code).toBe(SESSION.code);
    const form = sanitizeBrokerForm(loaded?.brokerConfig);
    expect(form.initial_capital).toBe(5000);
    expect(form.spread).toBe(0.3);
    expect(form.fee_model).toBe('percent');
    expect(form.fee_percent).toBe(0.05);
  });

  it('loads a legacy session without the new fields', () => {
    localStorage.setItem('qs-labs-session:test', JSON.stringify(SESSION));
    const loaded = loadLabsSession('test');
    expect(loaded).toEqual(SESSION);
    expect(loaded?.brokerConfig).toBeUndefined();
    expect(loaded?.accordion).toBeUndefined();
  });

  it('returns null when no session was saved', () => {
    expect(loadLabsSession('test')).toBeNull();
  });

  it('keeps keys separate per persistKey', () => {
    saveLabsSession('a', SESSION);
    expect(loadLabsSession('b')).toBeNull();
  });

  it('returns null on corrupt JSON', () => {
    localStorage.setItem('qs-labs-session:test', '{not json');
    expect(loadLabsSession('test')).toBeNull();
  });

  it('returns null on a wrong version', () => {
    localStorage.setItem('qs-labs-session:test', JSON.stringify({ ...SESSION, version: 2 }));
    expect(loadLabsSession('test')).toBeNull();
  });

  it('returns null on non-object payloads', () => {
    for (const payload of ['42', '"text"', '[1,2]', 'null', 'true']) {
      localStorage.setItem('qs-labs-session:test', payload);
      expect(loadLabsSession('test')).toBeNull();
    }
  });

  it('survives a quota-throwing setItem', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => { throw new DOMException('quota exceeded', 'QuotaExceededError'); },
      removeItem: () => {},
    });
    expect(() => saveLabsSession('test', SESSION)).not.toThrow();
    expect(loadLabsSession('test')).toBeNull();
  });

  it('survives a throwing getItem', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('storage blocked'); },
      setItem: () => {},
      removeItem: () => {},
    });
    expect(loadLabsSession('test')).toBeNull();
  });

  it('clears a saved session', () => {
    saveLabsSession('test', SESSION);
    clearLabsSession('test');
    expect(loadLabsSession('test')).toBeNull();
  });

  it('is a no-op without a window (SSR)', () => {
    vi.stubGlobal('window', undefined);
    expect(loadLabsSession('test')).toBeNull();
    expect(() => saveLabsSession('test', SESSION)).not.toThrow();
    expect(() => clearLabsSession('test')).not.toThrow();
  });
});