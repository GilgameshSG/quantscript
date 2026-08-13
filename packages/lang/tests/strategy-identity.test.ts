// ── Strategy identity — canonical ownership key derivation ──────────────────────
// Playground/CLI stamp the plain sanitized name into metadata.deploymentId;
// CF-DO stamps a per-deployment key (name + dep-id suffix). Exact string
// equality is what both broker-side ?deploymentId= filtering and client-side
// ownership matching rely on, so both mappings must be stable and shared.

import { describe, it, expect } from 'vitest';
import { sanitizeStrategyId, deriveDeploymentOwnershipKey } from '../src/trading/strategy-identity.ts';

describe('sanitizeStrategyId', () => {
  it('lowercases and hyphenates spaces', () => {
    expect(sanitizeStrategyId('Buy Grid BTCUSD')).toBe('buy-grid-btcusd');
  });

  it('collapses runs of punctuation/whitespace into a single hyphen', () => {
    expect(sanitizeStrategyId('SMA / RSI -- ETHUSD  v2')).toBe('sma-rsi-ethusd-v2');
  });

  it('trims leading and trailing separators', () => {
    expect(sanitizeStrategyId('  [My Strategy!]  ')).toBe('my-strategy');
  });

  it('keeps digits', () => {
    expect(sanitizeStrategyId('Strategy 2.0 v3')).toBe('strategy-2-0-v3');
  });

  it('replaces non-ASCII characters (unicode is not preserved)', () => {
    expect(sanitizeStrategyId('Grüße 中文 strat')).toBe('gr-e-strat');
  });

  it('returns empty string when nothing alphanumeric remains — caller must fallback', () => {
    expect(sanitizeStrategyId('!!! ---')).toBe('');
    expect(sanitizeStrategyId('')).toBe('');
  });

  it('is idempotent on already-sanitized keys', () => {
    expect(sanitizeStrategyId('buy-grid-btcusd')).toBe('buy-grid-btcusd');
  });
});

describe('deriveDeploymentOwnershipKey', () => {
  it('composes sanitized name with the last 8 alphanumeric chars of the instance id', () => {
    expect(deriveDeploymentOwnershipKey('Buy Grid BTCUSD', 'dep_9f8e7d6c5b4a3f2e'))
      .toBe('buy-grid-btcusd-5b4a3f2e');
  });

  it('sanitizes the raw name like sanitizeStrategyId', () => {
    expect(deriveDeploymentOwnershipKey('SMA / RSI -- ETHUSD  v2', 'dep_0123456789abcdef'))
      .toBe('sma-rsi-ethusd-v2-89abcdef');
  });

  it('falls back to unnamed-<suffix> when the name has no alphanumeric content', () => {
    expect(deriveDeploymentOwnershipKey('!!! ---', 'dep_0123456789abcdef'))
      .toBe('unnamed-89abcdef');
    expect(deriveDeploymentOwnershipKey('', 'dep_0123456789abcdef'))
      .toBe('unnamed-89abcdef');
  });

  it('lowercases and strips non-alphanumerics from the instance id before slicing', () => {
    expect(deriveDeploymentOwnershipKey('strat', 'DEP_ABC-DEF_1234'))
      .toBe('strat-cdef1234');
  });

  it('uses the whole id when it has fewer than 8 alphanumeric chars', () => {
    expect(deriveDeploymentOwnershipKey('strat', 'dep_42')).toBe('strat-dep42');
  });

  it('omits the suffix entirely when the instance id is empty', () => {
    expect(deriveDeploymentOwnershipKey('strat', '')).toBe('strat');
  });

  it('is deterministic', () => {
    const a = deriveDeploymentOwnershipKey('Buy Grid BTCUSD', 'dep_9f8e7d6c5b4a3f2e');
    const b = deriveDeploymentOwnershipKey('Buy Grid BTCUSD', 'dep_9f8e7d6c5b4a3f2e');
    expect(a).toBe(b);
  });

  it('mints a different key for each deployment instance of the same script', () => {
    const first = deriveDeploymentOwnershipKey('Buy Grid BTCUSD', 'dep_9f8e7d6c5b4a3f2e');
    const second = deriveDeploymentOwnershipKey('Buy Grid BTCUSD', 'dep_1a2b3c4d5e6f7a8b');
    expect(first).not.toBe(second);
  });

  it('never equals the plain playground/CLI key (taint-proofing invariant)', () => {
    const name = 'Buy Grid BTCUSD';
    const doKey = deriveDeploymentOwnershipKey(name, 'dep_9f8e7d6c5b4a3f2e');
    expect(doKey).not.toBe(sanitizeStrategyId(name));
  });
});
