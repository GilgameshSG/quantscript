// ── Strategy Identity ────────────────────────────────────────────────────────
// Canonical ownership key derivation, shared by every harness (playground,
// CLI, CF-DO). The ownership key is stamped into metadata.scriptId — the
// one field the Bruno broker indexes for server-side ?scriptId= filtering
// (positions-v2, pending-orders, deals-v2).
//
// Two key shapes exist, in disjoint key spaces:
// - Playground/CLI: the plain sanitized script name (sanitizeStrategyId).
//   Reruns of the same script reuse the same key and adopt their own
//   broker-side entities.
// - CF-DO: a per-deployment key (deriveDeploymentOwnershipKey) — sanitized
//   name plus a suffix from the server-generated dep_... id. Every redeploy
//   starts with fresh accounting; local runs can never collide with it.
// The raw dep_... / local:<key> instance ref is carried separately as
// provenance-only metadata.deploymentId and is never used for ownership.

/**
 * Sanitize a raw script/strategy name into the canonical ownership key.
 * Lowercases, collapses non-alphanumeric runs to single hyphens, and trims
 * leading/trailing hyphens. E.g. "Buy Grid BTCUSD" → "buy-grid-btcusd".
 *
 * Every harness MUST derive strategy identity through this function so the
 * same script yields the same key everywhere (system integrity rule: exact
 * string equality is what both broker-side filtering and client-side
 * ownership matching rely on).
 *
 * Returns '' for names with no alphanumeric content — callers must supply
 * their own fallback (e.g. content hash) rather than stamping an empty key.
 */
export function sanitizeStrategyId(rawName: string): string {
  return rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Derive the per-deployment ownership key for a CF-DO deployment instance:
 * `<sanitized-name>-<suffix>`, where the suffix is the last 8 alphanumeric
 * characters of the deployment instance id (dep_...), lowercased.
 * E.g. ("Buy Grid BTCUSD", "dep_9f8e7d6c5b4a3f2e") → "buy-grid-btcusd-5b4a3f2e".
 *
 * Deterministic from persisted deployment state, so it is stable across
 * pause/resume and DO cold starts, while every fresh deployment (new dep_...
 * id) gets a brand-new key: redeploys start with fresh broker-side accounting
 * and never adopt a predecessor's fills, positions, or pending orders.
 *
 * Because the suffix comes from a server-generated random id, this key can
 * never equal the plain sanitizeStrategyId() key stamped by playground/CLI
 * runs — local live runs are structurally unable to taint a CF-DO
 * deployment's community-visible stats.
 */
export function deriveDeploymentOwnershipKey(rawName: string, instanceId: string): string {
  const base = sanitizeStrategyId(rawName) || 'unnamed';
  const alnum = instanceId.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const suffix = alnum.slice(-8);
  return suffix ? `${base}-${suffix}` : base;
}
