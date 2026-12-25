// ── Asset Class Vocabulary ────────────────────────────────────────────────────
// One vocabulary everywhere: the lowercase set used by the canonical trading
// model (QSSymbolInfo) and the symbol catalog. The five uppercase values the
// data package shipped before are accepted on input and normalised by
// normalizeAssetClass(); nothing branches on the value — it is descriptive.

export const CANONICAL_ASSET_CLASSES = [
  'forex',
  'crypto',
  'equity',
  'futures',
  'options',
  'commodity',
  'index',
  'bond',
  'unknown',
] as const;

export type CanonicalAssetClass = (typeof CANONICAL_ASSET_CLASSES)[number];

/** @deprecated The pre-unification data-package vocabulary. Normalise with `normalizeAssetClass()`. */
export type LegacyAssetClass = 'CRYPTO' | 'COMMODITIES' | 'STOCKS' | 'INDICES' | 'FOREX';

/** How each legacy uppercase label maps onto the canonical lowercase set. */
export const LEGACY_ASSET_CLASS_MAP: Record<LegacyAssetClass, CanonicalAssetClass> = {
  CRYPTO: 'crypto',
  COMMODITIES: 'commodity',
  STOCKS: 'equity',
  INDICES: 'index',
  FOREX: 'forex',
};

const CANONICAL_SET: ReadonlySet<string> = new Set(CANONICAL_ASSET_CLASSES);

/**
 * Normalise any asset-class label to the canonical lowercase vocabulary.
 * Accepts the canonical values in any case and the five legacy uppercase
 * values; anything unrecognised (including non-strings) becomes 'unknown'.
 */
export function normalizeAssetClass(value: unknown): CanonicalAssetClass {
  if (typeof value !== 'string') return 'unknown';
  const trimmed = value.trim();
  if (!trimmed) return 'unknown';
  const lower = trimmed.toLowerCase();
  if (CANONICAL_SET.has(lower)) return lower as CanonicalAssetClass;
  return LEGACY_ASSET_CLASS_MAP[trimmed.toUpperCase() as LegacyAssetClass] ?? 'unknown';
}
