import { describe, it, expect } from 'vitest';
import {
  applyBrokerBinding,
  applyCandlesBinding,
  parseDeploymentBinding,
  type DeploymentBindingV1,
} from '../src/deployment-binding.ts';
import type { BrokerConfigExtract, ScriptDataConfig } from '../src/strategy-config.ts';

const validBinding: DeploymentBindingV1 = {
  version: 1,
  broker: {
    adapter: 'mintcfd.com',
    brokerAccountId: 'ba_1',
    credentialId: 'cred_1',
    login: '50012345',
    accountKind: 'real',
    positionType: 'hedging',
    allocatedCapital: 5000,
  },
  candles: {
    canonicalSymbol: 'XAUUSD',
    feed: 'mintcfd.com',
    timeframe: '15m',
    bars: 5000,
  },
};

describe('parseDeploymentBinding', () => {
  it('accepts a complete v1 binding', () => {
    const result = parseDeploymentBinding(validBinding);
    expect(result).toEqual({ ok: true, binding: validBinding });
  });

  it('accepts a non-LIVE binding with broker: null', () => {
    const result = parseDeploymentBinding({
      version: 1,
      broker: null,
      candles: { canonicalSymbol: 'XAUUSD', feed: 'csv', timeframe: '1h', bars: null },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a missing candles symbol', () => {
    const result = parseDeploymentBinding({
      version: 1,
      broker: null,
      candles: { feed: 'demotrader.net', timeframe: '15m', bars: 100 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('canonicalSymbol');
  });

  it('rejects an unknown version', () => {
    const result = parseDeploymentBinding({ ...validBinding, version: 2 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('version');
  });

  it('rejects unknown and secret-shaped fields', () => {
    const withSecret = {
      ...validBinding,
      broker: { ...validBinding.broker, password: 'hunter2' },
    };
    const result = parseDeploymentBinding(withSecret);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('password');
  });

  it('rejects a missing broker key', () => {
    const { broker: _broker, ...withoutBroker } = validBinding;
    const result = parseDeploymentBinding(withoutBroker);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('broker');
  });

  it('rejects non-positive bars and capital', () => {
    const badBars = parseDeploymentBinding({
      ...validBinding,
      candles: { ...validBinding.candles, bars: 0 },
    });
    expect(badBars.ok).toBe(false);

    const badCapital = parseDeploymentBinding({
      ...validBinding,
      broker: { ...validBinding.broker, allocatedCapital: -1 },
    });
    expect(badCapital.ok).toBe(false);
  });
});

describe('applyCandlesBinding', () => {
  it('overrides symbol, feed, timeframe and bars', () => {
    const base: ScriptDataConfig = {
      symbol: 'XAUUSD',
      timeframe: '5m',
      bars: 100,
      provider: 'demotrader.net',
      symbols: { 'mintcfd.com': 'XAUUSD.c' },
      from: 1,
      to: 2,
    };
    const effective = applyCandlesBinding(base, {
      canonicalSymbol: 'XAUUSD',
      feed: 'mintcfd.com',
      timeframe: '15m',
      bars: 5000,
    });

    expect(effective.symbol).toBe('XAUUSD');
    expect(effective.provider).toBe('mintcfd.com');
    expect(effective.timeframe).toBe('15m');
    expect(effective.bars).toBe(5000);
    expect(effective.from).toBe(1);
    expect(effective.to).toBe(2);
    expect(effective.symbols).toBeUndefined();
  });

  it('keeps the base bars when the binding has none', () => {
    const effective = applyCandlesBinding(
      { symbol: 'XAUUSD', timeframe: '5m', bars: 100 },
      { canonicalSymbol: 'XAUUSD', feed: 'demotrader.net', timeframe: '15m', bars: null },
    );
    expect(effective.bars).toBe(100);
  });

  it('returns the base unchanged with no binding', () => {
    const base: ScriptDataConfig = { symbol: 'XAUUSD', timeframe: '5m' };
    expect(applyCandlesBinding(base, null)).toBe(base);
  });
});

describe('applyBrokerBinding', () => {
  const base: BrokerConfigExtract = {
    saved: 'My Account',
    adapter: 'demotrader.net',
    identifierKind: 'email',
    identifier: 'trader@example.com',
    password: 'secret',
    login: 'old-login',
    positionType: 'any',
    allocatedCapital: 1000,
    hasCredentials: true,
    hasAuthSecret: true,
  };

  it('overrides the non-secret fields and keeps the script secrets', () => {
    const effective = applyBrokerBinding(base, validBinding.broker);

    expect(effective.adapter).toBe('mintcfd.com');
    expect(effective.login).toBe('50012345');
    expect(effective.positionType).toBe('hedging');
    expect(effective.allocatedCapital).toBe(5000);
    expect(effective.saved).toBeUndefined();
    expect(effective.identifier).toBe('trader@example.com');
    expect(effective.password).toBe('secret');
    expect(effective.hasAuthSecret).toBe(true);
  });

  it('clears allocated capital when the binding records none', () => {
    const effective = applyBrokerBinding(base, { ...validBinding.broker!, allocatedCapital: null });
    expect(effective.allocatedCapital).toBeUndefined();
  });

  it('keeps the base login when the binding has none', () => {
    const effective = applyBrokerBinding(base, { ...validBinding.broker!, login: null });
    expect(effective.login).toBe('old-login');
  });

  it('returns the base unchanged with no binding', () => {
    expect(applyBrokerBinding(base, null)).toBe(base);
  });
});
