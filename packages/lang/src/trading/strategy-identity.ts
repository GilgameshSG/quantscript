// ── Strategy Identity ────────────────────────────────────────────────────────
// Canonical ownership key derivation, shared by every harness (playground,
// CLI, CF-DO).
//
// The ownership key is now a random 4-char hex string (e.g. "A3F7") generated
// at deploy time and persisted in Deployment.ownership_key. Both Bruno and MT5
// filter on this same value — Bruno stores it raw in JSONB metadata.deploymentId,
// MT5 wraps it as "~A3F7~" in the Comment field (6-char tag).
//
// sanitizeStrategyId() is still used for script name normalization (display,
// provenance). deriveDeploymentOwnershipKey() is deprecated — retained only
// for backward compatibility with existing deployed DOs that haven't been
// redeployed with the new ownership_key column.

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
 * @deprecated Ownership keys are now random 4-char hex values generated at
 * deploy time and persisted in Deployment.ownership_key. This function is
 * retained only for backward compatibility with existing deployed DOs that
 * haven't been redeployed yet. New code should NOT derive ownership keys
 * from script names.
 *
 * Derive the per-deployment ownership key for a CF-DO deployment instance:
 * `<sanitized-name>-<suffix>`, where the suffix is the last 8 alphanumeric
 * characters of the deployment instance id (dep_...), lowercased.
 */
export function deriveDeploymentOwnershipKey(rawName: string, instanceId: string): string {
  const base = sanitizeStrategyId(rawName) || 'unnamed';
  const alnum = instanceId.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const suffix = alnum.slice(-8);
  return suffix ? `${base}-${suffix}` : base;
}
