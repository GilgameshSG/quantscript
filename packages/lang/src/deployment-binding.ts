// ── Deployment Bindings ─────────────────────────────────────────────────────
// A deployment stores the effective broker() and candles() configuration for its
// account while the script source stays canonical. The runtime composes the
// canonical AST with this binding; no source text is rewritten.
//
// The binding deliberately carries no secrets. Password / API key / token /
// email / identifier stay in the credential bag or the script's own broker()
// declaration; applyBrokerBinding merges over the non-secret half only.

import type {
  BrokerConfigExtract,
  PositionType,
  ScriptDataConfig,
} from './strategy-config.ts';

export interface DeploymentBrokerBinding {
  /** Canonical gateway registry key the deployment trades on. */
  adapter: string;
  /** BrokerAccount row this deployment is bound to (null for from-script deploys). */
  brokerAccountId: string | null;
  /** BrokerCredential row used for authentication (null when the script carries it). */
  credentialId: string | null;
  /** Trading account PK / login used to select the account at the gateway. */
  login: string | null;
  /** Account declaration copied from the BrokerAccount row (paper/real/etc.). */
  accountKind: string | null;
  /** Position mode the broker account declares. */
  positionType: PositionType;
  /** Capital allocated to this strategy in the script's broker() declaration. */
  allocatedCapital: number | null;
}

export interface DeploymentCandlesBinding {
  /** The script's canonical symbol; the gateway resolves the account instrument. */
  canonicalSymbol: string;
  /** Candle feed / provider registry key for this deployment. */
  feed: string;
  timeframe: string;
  bars: number | null;
}

export interface DeploymentBindingV1 {
  version: 1;
  /** null for non-LIVE deployments. */
  broker: DeploymentBrokerBinding | null;
  candles: DeploymentCandlesBinding;
}

export type ParseDeploymentBindingResult =
  | { ok: true; binding: DeploymentBindingV1 }
  | { ok: false; error: string };

const POSITION_TYPES: ReadonlySet<string> = new Set(['hedging', 'netting', 'any']);

const TOP_KEYS = new Set(['version', 'broker', 'candles']);
const BROKER_KEYS = new Set([
  'adapter',
  'brokerAccountId',
  'credentialId',
  'login',
  'accountKind',
  'positionType',
  'allocatedCapital',
]);
const CANDLES_KEYS = new Set(['canonicalSymbol', 'feed', 'timeframe', 'bars']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return `${path} has unknown field "${key}"`;
  }
  return null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nullableString(value: unknown, path: string): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (!nonEmptyString(value)) return { ok: false, error: `${path} must be a non-empty string or null` };
  return { ok: true, value };
}

/**
 * Validate a stored deployment binding. Unknown fields are rejected rather than
 * ignored: a version 1 payload can never silently grow a secret-shaped field.
 */
export function parseDeploymentBinding(value: unknown): ParseDeploymentBindingResult {
  if (!isRecord(value)) return { ok: false, error: 'binding must be an object' };

  const topUnknown = unknownKey(value, TOP_KEYS, 'binding');
  if (topUnknown) return { ok: false, error: topUnknown };

  if (value.version !== 1) {
    return { ok: false, error: `binding version must be 1 (got ${String(value.version)})` };
  }

  // ── candles ────────────────────────────────────────────────────────────────
  const rawCandles = value.candles;
  if (!isRecord(rawCandles)) return { ok: false, error: 'binding.candles must be an object' };
  const candlesUnknown = unknownKey(rawCandles, CANDLES_KEYS, 'binding.candles');
  if (candlesUnknown) return { ok: false, error: candlesUnknown };

  if (!nonEmptyString(rawCandles.canonicalSymbol)) {
    return { ok: false, error: 'binding.candles.canonicalSymbol must be a non-empty string' };
  }
  if (!nonEmptyString(rawCandles.feed)) {
    return { ok: false, error: 'binding.candles.feed must be a non-empty string' };
  }
  if (!nonEmptyString(rawCandles.timeframe)) {
    return { ok: false, error: 'binding.candles.timeframe must be a non-empty string' };
  }

  let bars: number | null = null;
  if (rawCandles.bars !== null && rawCandles.bars !== undefined) {
    if (
      typeof rawCandles.bars !== 'number' ||
      !Number.isInteger(rawCandles.bars) ||
      rawCandles.bars <= 0
    ) {
      return { ok: false, error: 'binding.candles.bars must be a positive integer or null' };
    }
    bars = rawCandles.bars;
  }

  // ── broker ─────────────────────────────────────────────────────────────────
  if (!('broker' in value)) return { ok: false, error: 'binding.broker is required (null for non-LIVE)' };

  let broker: DeploymentBrokerBinding | null = null;
  if (value.broker !== null) {
    const rawBroker = value.broker;
    if (!isRecord(rawBroker)) return { ok: false, error: 'binding.broker must be an object or null' };

    const brokerUnknown = unknownKey(rawBroker, BROKER_KEYS, 'binding.broker');
    if (brokerUnknown) return { ok: false, error: brokerUnknown };

    if (!nonEmptyString(rawBroker.adapter)) {
      return { ok: false, error: 'binding.broker.adapter must be a non-empty string' };
    }
    if (typeof rawBroker.positionType !== 'string' || !POSITION_TYPES.has(rawBroker.positionType)) {
      return { ok: false, error: 'binding.broker.positionType must be hedging, netting or any' };
    }

    const brokerAccountId = nullableString(rawBroker.brokerAccountId, 'binding.broker.brokerAccountId');
    if (!brokerAccountId.ok) return { ok: false, error: brokerAccountId.error };
    const credentialId = nullableString(rawBroker.credentialId, 'binding.broker.credentialId');
    if (!credentialId.ok) return { ok: false, error: credentialId.error };
    const login = nullableString(rawBroker.login, 'binding.broker.login');
    if (!login.ok) return { ok: false, error: login.error };
    const accountKind = nullableString(rawBroker.accountKind, 'binding.broker.accountKind');
    if (!accountKind.ok) return { ok: false, error: accountKind.error };

    let allocatedCapital: number | null = null;
    if (rawBroker.allocatedCapital !== null && rawBroker.allocatedCapital !== undefined) {
      if (
        typeof rawBroker.allocatedCapital !== 'number' ||
        !Number.isFinite(rawBroker.allocatedCapital) ||
        rawBroker.allocatedCapital <= 0
      ) {
        return { ok: false, error: 'binding.broker.allocatedCapital must be a positive number or null' };
      }
      allocatedCapital = rawBroker.allocatedCapital;
    }

    broker = {
      adapter: rawBroker.adapter,
      brokerAccountId: brokerAccountId.value,
      credentialId: credentialId.value,
      login: login.value,
      accountKind: accountKind.value,
      positionType: rawBroker.positionType as PositionType,
      allocatedCapital,
    };
  }

  return {
    ok: true,
    binding: {
      version: 1,
      broker,
      candles: {
        canonicalSymbol: rawCandles.canonicalSymbol,
        feed: rawCandles.feed,
        timeframe: rawCandles.timeframe,
        bars,
      },
    },
  };
}

/**
 * Compose the effective candles() config. The canonical symbol replaces the
 * script's symbol; the deployment's feed replaces the declared provider.
 * The legacy per-broker `symbols` map is dropped: translation now belongs to
 * the gateway, and leaving it here would invite a second, stale authority.
 */
export function applyCandlesBinding(
  base: ScriptDataConfig,
  binding: DeploymentCandlesBinding | null | undefined,
): ScriptDataConfig {
  if (!binding) return base;

  const { symbols: _legacySymbols, ...rest } = base;
  return {
    ...rest,
    symbol: binding.canonicalSymbol,
    provider: binding.feed,
    timeframe: binding.timeframe,
    bars: binding.bars ?? base.bars,
  };
}

/**
 * Compose the effective broker() config. Non-secret deployment fields win; the
 * script's credential fields (and the pushed credential bag merged later at the
 * DO) are left intact. A resolved `saved:` reference is cleared because the
 * binding has already resolved it.
 */
export function applyBrokerBinding(
  base: BrokerConfigExtract,
  binding: DeploymentBrokerBinding | null | undefined,
): BrokerConfigExtract {
  if (!binding) return base;

  const { saved: _resolvedSaved, ...rest } = base;
  const merged: BrokerConfigExtract = {
    ...rest,
    adapter: binding.adapter,
    login: binding.login ?? base.login,
    positionType: binding.positionType,
    allocatedCapital: binding.allocatedCapital ?? undefined,
  };

  merged.hasCredentials = !!(
    merged.identifier ||
    merged.email ||
    merged.password ||
    merged.token ||
    merged.apiKey ||
    merged.apiSecret ||
    merged.login
  );
  return merged;
}
