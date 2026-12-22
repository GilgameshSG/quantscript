// ── QuantScript — Canonical Size Resolution ──────────────────────────────────────
// Resolves a QSSizeSpec (units/lots/cash/equity_percent) to a concrete qty in
// base units. This is the SINGLE implementation used by both .qs (interpreter
// binding) and .mjs (direct SimBroker) strategies — identical sizing semantics
// everywhere.

import type { QSOrderRequest } from './canonical-types.ts';

/** Instrument + market context required for size resolution. */
export interface SizeResolutionContext {
  /** Contract size in base units per lot (e.g. 100 for XAUUSD). */
  contractSize: number;
  /** Lot step precision in lot-space (e.g. 0.01). 0 = no rounding. */
  lotStep: number;
  /** Minimum allowed size in lots. */
  minLot: number;
  /** Maximum allowed size in lots. 0 = no maximum. */
  maxLot: number;
  /** Current price (last/ask) for cash / equity_percent resolution. */
  price: number;
  /** Current account equity for equity_percent resolution. */
  equity: number;
}

/** Result of resolving a QSSizeSpec to a concrete qty. */
export interface SizeResolutionResult {
  resolved: boolean;
  error?: string;
  /**
   * Set when the resolved size was below the broker's minLot and was clamped UP
   * to it. Carries the lots the caller intended vs the lots that will trade so
   * the broker can warn instead of silently upscaling the position.
   */
  clampedToMinLot?: { requestedLots: number; appliedLots: number };
}

/**
 * Resolve a QSSizeSpec to a concrete qty (base units) on the request.
 * Called before validation so downstream code always sees req.qty.
 */
export function resolveQSOrderSize(
  req: QSOrderRequest,
  ctx: SizeResolutionContext,
): SizeResolutionResult {
  if (!req.size) return { resolved: true }; // qty already set, nothing to do

  const spec = req.size;
  const provided = (['units', 'lots', 'cash', 'equity_percent'] as const)
    .filter(k => spec[k] != null);
  if (provided.length !== 1) {
    return { resolved: false, error: 'size must have exactly one field: units, lots, cash, or equity_percent' };
  }

  // Lots the caller asked for (before lotStep rounding / minLot clamping), so a
  // sub-minimum request can be reported as an upsize instead of happening silently.
  let requestedLots: number | null = null;
  const lotsOf = (qty: number) => (ctx.contractSize > 0 ? qty / ctx.contractSize : null);

  if (spec.units != null) {
    req.qty = spec.units;
    requestedLots = lotsOf(spec.units);
  } else if (spec.lots != null) {
    const contractSize = ctx.contractSize;
    const lotStep = ctx.lotStep;
    requestedLots = spec.lots;
    // Round down to lotStep precision in LOT-space (lotStep is in lots, e.g. 0.01).
    // The +1e-9 epsilon (in step units) absorbs float noise so values exactly
    // on the grid don't truncate a step low (0.57 / 0.01 === 56.999999999999993).
    let lots = spec.lots;
    if (lotStep > 0) {
      lots = Math.floor(lots / lotStep + 1e-9) * lotStep;
      lots = Math.round(lots * 1e10) / 1e10; // float cleanup
    }
    req.qty = lots * contractSize;
  } else if (spec.cash != null) {
    // cash = desired notional in quote currency. qty (base units) = cash / price.
    if (ctx.price <= 0) return { resolved: false, error: 'cannot resolve cash size — no price available' };
    req.qty = spec.cash / ctx.price;
    requestedLots = lotsOf(req.qty);
  } else if (spec.equity_percent != null) {
    const equity = ctx.equity;
    if (equity <= 0) return { resolved: false, error: 'cannot resolve equity_percent — no account equity available' };
    if (ctx.price <= 0) return { resolved: false, error: 'cannot resolve equity_percent — no price available' };
    req.qty = (spec.equity_percent / 100) * equity / ctx.price;
    requestedLots = lotsOf(req.qty);
  }

  // Round to broker lotStep precision (all sizing paths must produce step-aligned lots).
  // Uses round-to-nearest so small but meaningful sizes don't truncate to zero.
  if (ctx.lotStep > 0 && req.qty != null && ctx.contractSize > 0) {
    let resolvedLots = req.qty / ctx.contractSize;
    resolvedLots = Math.round(resolvedLots / ctx.lotStep) * ctx.lotStep;
    resolvedLots = Math.round(resolvedLots * 1e10) / 1e10; // float cleanup
    req.qty = resolvedLots * ctx.contractSize;
  }

  // Enforce broker min/max lot constraints.
  // Below minLot: clamp UP to minLot (the strategy intended to trade; honour the
  // intent at the smallest valid size rather than silently dropping the order) —
  // but report the upsize so the caller can warn.
  let clampedToMinLot: { requestedLots: number; appliedLots: number } | undefined;
  if (req.qty != null && ctx.contractSize > 0) {
    let resolvedLots = req.qty / ctx.contractSize;
    if (resolvedLots < ctx.minLot) {
      if (requestedLots != null && requestedLots > 0 && requestedLots < ctx.minLot) {
        clampedToMinLot = { requestedLots, appliedLots: ctx.minLot };
      }
      resolvedLots = ctx.minLot;
      req.qty = resolvedLots * ctx.contractSize;
    }
    if (ctx.maxLot > 0 && resolvedLots > ctx.maxLot) {
      return { resolved: false, error: `Resolved size ${resolvedLots} lots exceeds broker maximum ${ctx.maxLot} lots for ${req.symbol}` };
    }
  }

  return clampedToMinLot ? { resolved: true, clampedToMinLot } : { resolved: true };
}
