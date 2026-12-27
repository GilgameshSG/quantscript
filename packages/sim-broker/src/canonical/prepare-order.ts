// ── QuantScript — Canonical Order Preparation ────────────────────────────────────
// The mode-agnostic pre-dispatch sequence shared by SimBroker and
// LiveBrokerAdapter: raw-validate → resolve size → re-validate. Pure and
// synchronous; adapters supply their own size-resolution context and keep their
// mode-specific guards (single-symbol, bracket direction, RiskGuard, metadata)
// around it.
//
// Raw validation runs BEFORE size resolution because resolution mutates the
// request (writes req.qty and clears req.size), so validating only the resolved
// request would let non-positive sizes and qty+size together slip through.

import type { QSOrderRequest } from './canonical-types.ts';
import { validateQSOrderRequest } from './canonical-types.ts';
import { resolveQSOrderSize, type SizeResolutionContext } from './resolve-size.ts';

/** Canonical failure shape returned by the preparation steps (QSTradeResult.error). */
export interface OrderPrepError {
  code: string;
  message: string;
}

/**
 * Raw request validation, run before any mode-specific step (size resolution,
 * symbol guards, async instrument warm). Returns the canonical error or null.
 */
export function validateCanonicalOrder(req: QSOrderRequest): OrderPrepError | null {
  const validation = validateQSOrderRequest(req);
  if (!validation.valid) {
    return { code: 'VALIDATION_ERROR', message: `Canonical validation failed: ${validation.errors.join('; ')}` };
  }
  return null;
}

/**
 * Resolve `req.size` to a concrete `qty` (mutating req and clearing req.size) and
 * re-validate the resolved request.
 *
 * `sizeContext` is required when `req.size` is set. Pass `{ error }` to report a
 * context-gathering failure (e.g. missing symbolInfo for lots). Returns the
 * canonical error or null when the request is ready to dispatch.
 */
export function finalizeCanonicalOrderPrep(
  req: QSOrderRequest,
  sizeContext?: SizeResolutionContext | { error: string },
): OrderPrepError | null {
  if (req.size) {
    if (!sizeContext) {
      return { code: 'VALIDATION_ERROR', message: 'size resolution context missing' };
    }
    if ('error' in sizeContext) {
      return { code: 'VALIDATION_ERROR', message: sizeContext.error };
    }
    const resolution = resolveQSOrderSize(req, sizeContext);
    if (!resolution.resolved) {
      return { code: 'VALIDATION_ERROR', message: resolution.error ?? 'size resolution failed' };
    }
    req.size = undefined;
  }

  const validation = validateQSOrderRequest(req);
  if (!validation.valid) {
    return { code: 'VALIDATION_ERROR', message: `Canonical validation failed: ${validation.errors.join('; ')}` };
  }
  return null;
}
