// Asset-class vocabulary: canonical lowercase set, legacy uppercase tolerance.

import { describe, expect, it } from 'vitest';
import {
  CANONICAL_ASSET_CLASSES,
  LEGACY_ASSET_CLASS_MAP,
  normalizeAssetClass,
} from '../src/index.ts';

describe('canonical asset class vocabulary', () => {
  it('is the nine lowercase labels including unknown', () => {
    expect([...CANONICAL_ASSET_CLASSES]).toEqual([
      'forex', 'crypto', 'equity', 'futures', 'options', 'commodity', 'index', 'bond', 'unknown',
    ]);
  });

  it('maps every legacy uppercase label onto the canonical set', () => {
    expect(LEGACY_ASSET_CLASS_MAP).toEqual({
      CRYPTO: 'crypto',
      COMMODITIES: 'commodity',
      STOCKS: 'equity',
      INDICES: 'index',
      FOREX: 'forex',
    });
  });

  it('accepts legacy uppercase input', () => {
    expect(normalizeAssetClass('CRYPTO')).toBe('crypto');
    expect(normalizeAssetClass('COMMODITIES')).toBe('commodity');
    expect(normalizeAssetClass('STOCKS')).toBe('equity');
    expect(normalizeAssetClass('INDICES')).toBe('index');
    expect(normalizeAssetClass('FOREX')).toBe('forex');
  });

  it('accepts canonical values in any case and trimmed', () => {
    expect(normalizeAssetClass('crypto')).toBe('crypto');
    expect(normalizeAssetClass('Crypto')).toBe('crypto');
    expect(normalizeAssetClass('  COMMODITY  ')).toBe('commodity');
    expect(normalizeAssetClass('unknown')).toBe('unknown');
    expect(normalizeAssetClass('Futures')).toBe('futures');
    expect(normalizeAssetClass('bond')).toBe('bond');
  });

  it('falls back to unknown for anything unrecognised', () => {
    expect(normalizeAssetClass('FOREX ')).toBe('forex');
    expect(normalizeAssetClass('EQUITY')).toBe('equity');
    expect(normalizeAssetClass('nonsense')).toBe('unknown');
    expect(normalizeAssetClass('')).toBe('unknown');
    expect(normalizeAssetClass('   ')).toBe('unknown');
    expect(normalizeAssetClass(undefined)).toBe('unknown');
    expect(normalizeAssetClass(null)).toBe('unknown');
    expect(normalizeAssetClass(42)).toBe('unknown');
  });
});
