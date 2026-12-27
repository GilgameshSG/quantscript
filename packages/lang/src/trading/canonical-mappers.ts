// ── QuantScript — Canonical Type Mappers ─────────────────────────────────────────
// Conversion functions between QS canonical types and existing broker types.
// These mappers bridge the canonical trading model (QS*) with the legacy
// broker types (Broker*) for backward compatibility.

import type {
  BrokerOrderRequest,
  BrokerOrder,
  BrokerOrderStatus,
  BrokerTimeInForce,
  BrokerTrade,
  BrokerPosition,
  BrokerAccountInfo,
  BrokerInstrumentInfo,
} from '../broker/types.ts';
import { resolveSymbol, type VenueSymbolRecord } from '@quantscript/data';

import type {
  QSOrderRequest,
  QSOrder,
  QSOrderStatus,
  QSFill,
  QSPosition,
  QSAccount,
  QSAccountView,
  QSSymbolInfo,
  QSSymbolInfoView,
  QSTradingHours,
} from './canonical-types.ts';

// ── Order Request: QS → Broker ──────────────────────────────────────────────────

/**
 * Translate a canonical QSOrderRequest to the existing BrokerOrderRequest.
 * Fields not supported by BrokerOrderRequest (size, reduceOnly, postOnly,
 * leverage, marginMode, tags, broker) are dropped — the caller
 * should check BrokerCapabilities before relying on them.
 * Note: `size` should be resolved to `qty` before calling this mapper.
 * `metadata` IS forwarded so adapters that persist it (e.g. Bruno JSONB)
 * can attach it to the broker order.
 *
 * stopLoss and takeProfit ARE forwarded because BrokerOrderRequest supports
 * them and broker adapters (e.g. Bruno OMS) send them as bracket order
 * attachments (stop_loss / take_profit) on the POST /orders call.
 */
export function qsOrderRequestToBrokerRequest(req: QSOrderRequest): BrokerOrderRequest {
  const result: BrokerOrderRequest = {
    symbol: req.symbol,
    side: req.side,
    type: req.type,
    qty: req.qty ?? 0, // BrokerOrderRequest requires qty; validation should catch missing qty before this
    limitPrice: req.price,
    stopPrice: req.stopPrice,
    timeInForce: req.timeInForce ?? 'GTC',
    comment: req.comment,
  };

  // Forward SL/TP so broker adapters can attach them as bracket orders
  if (req.stopLoss != null) result.stopLoss = req.stopLoss;
  if (req.takeProfit != null) result.takeProfit = req.takeProfit;

  // Forward metadata so broker adapters can store it as JSONB
  if (req.metadata) result.metadata = req.metadata;

  return result;
}

// ── Order Status: Broker → QS ───────────────────────────────────────────────────

/** Statuses already in canonical QS vocabulary — re-mapping them must be a no-op. */
const CANONICAL_QS_STATUSES: readonly QSOrderStatus[] = [
  'created', 'validated', 'rejected_by_risk', 'submitted', 'acknowledged',
  'partially_filled', 'filled', 'cancel_requested', 'cancelled', 'expired',
  'rejected_by_broker', 'failed_unknown', 'desynced',
];

/**
 * Map a BrokerOrderStatus to the canonical QSOrderStatus.
 *
 * Idempotent by necessity: a canonical gateway emits QSOrderStatus values
 * directly, and the live adapter re-normalizes whatever its wire returns. Without
 * the pass-through a re-mapped 'rejected_by_broker' falls into the default branch
 * and becomes 'failed_unknown' — the rejection detail disappears at the boundary.
 */
export function mapBrokerStatusToQS(status: string): QSOrderStatus {
  if ((CANONICAL_QS_STATUSES as readonly string[]).includes(status)) return status as QSOrderStatus;
  switch (status) {
    case 'pending':         return 'acknowledged';
    case 'working':         return 'acknowledged';
    case 'filled':          return 'filled';
    case 'partially_filled': return 'partially_filled';
    case 'cancelled':       return 'cancelled';
    case 'rejected':        return 'rejected_by_broker';
    default:                return 'failed_unknown';
  }
}

// ── Order: Broker → QS ──────────────────────────────────────────────────────────

/**
 * Translate a BrokerOrder to the canonical QSOrder.
 */
export function brokerOrderToQSOrder(order: BrokerOrder): QSOrder {
  const qty = order.qty;
  const filledQty = order.filledQty;
  return {
    id: order.id,
    clientOrderId: '',
    brokerOrderId: order.id,
    symbol: order.symbol,
    side: order.side,
    type: order.type,
    status: mapBrokerStatusToQS(order.status),
    qty,
    filledQty,
    remainingQty: Math.max(0, qty - filledQty),
    avgFillPrice: order.avgFillPrice ?? null,
    price: order.limitPrice ?? null,
    stopPrice: order.stopPrice ?? null,
    timeInForce: order.timeInForce,
    deploymentId: (order.metadata?.deploymentId as string) ?? null,
    strategyId: (order.metadata?.deploymentId as string) ?? null,  // strategyId = deploymentId (ownership key)
    runId: null,  // no longer stored in metadata
    comment: order.comment ?? null,
    tags: (order.metadata?.tags as Record<string, string> | string[]) ?? {},
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    expiresAt: null,        // Not tracked in BrokerOrder
    rawBrokerPayload: order,
    brokerErrors: [],
  };
}

// ── Fill: Broker → QS ───────────────────────────────────────────────────────────

/**
 * Translate a BrokerTrade to the canonical QSFill.
 * Carries every field deal reconciliation consumes: orderId/positionId
 * matching keys, entryType (IN/OUT), commission, swap, pnl, time, and the
 * broker-derived metadata (e.g. deploymentMagic parsed from the ownership
 * comment tag).
 */
export function brokerTradeToQSFill(trade: BrokerTrade): QSFill {
  return {
    id: trade.id,
    brokerFillId: trade.id,
    orderId: trade.orderId ?? '',
    brokerOrderId: trade.orderId ?? null,
    positionId: trade.positionId ?? null,
    symbol: trade.symbol,
    side: trade.side,
    qty: trade.qty,
    price: trade.price,
    fee: trade.commission,
    feeCurrency: null, // BrokerTrade doesn't track fee currency
    swap: trade.swap,
    liquidityRole: 'unknown',
    timestamp: trade.timestamp,
    deploymentId: (trade.metadata?.deploymentId as string) ?? null,
    strategyId: (trade.metadata?.deploymentId as string) ?? null,  // strategyId = deploymentId (ownership key)
    comment: trade.comment ?? null,
    entryType: trade.entryType ?? null,
    pnl: trade.pnl,
    metadata: trade.metadata,
    rawBrokerPayload: trade,
  };
}

// ── Position: Broker → QS ───────────────────────────────────────────────────────

/**
 * Translate a BrokerPosition to the canonical QSPosition.
 */
export function brokerPositionToQSPosition(pos: BrokerPosition): QSPosition {
  return {
    id: pos.id,
    symbol: pos.symbol,
    side: pos.side,
    qty: pos.qty,
    avgEntryPrice: pos.avgPrice,
    markPrice: pos.currentPrice,
    openPnl: pos.unrealizedPnl,
    closedPnl: pos.realizedPnl,
    marginUsed: pos.margin,
    leverage: null,       // Not tracked per-position in BrokerPosition
    liquidationPrice: null,
    stopLoss: pos.stopLoss && pos.stopLoss > 0 ? pos.stopLoss : null,
    takeProfit: pos.takeProfit && pos.takeProfit > 0 ? pos.takeProfit : null,
    deploymentId: (pos.metadata?.deploymentId as string) ?? null,
    strategyId: (pos.metadata?.deploymentId as string) ?? null,  // strategyId = deploymentId (ownership key)
    comment: pos.comment ?? null,
    openedAt: pos.openedAt,
    updatedAt: pos.openedAt, // BrokerPosition doesn't have updatedAt; use openedAt
    rawBrokerPayload: pos,
  };
}

// ── Account: Broker → QS ────────────────────────────────────────────────────────

/**
 * Translate a BrokerAccountInfo to the canonical QSAccount.
 */
export function brokerAccountToQSAccount(info: BrokerAccountInfo): QSAccount {
  return {
    id: info.id,
    brokerId: info.id,
    accountType: 'margin', // Default; broker doesn't distinguish in BrokerAccountInfo
    currency: info.currency,
    balance: info.balance,
    equity: info.equity,
    cash: info.balance,    // Best approximation: cash ≈ balance
    buyingPower: info.freeMargin,
    marginUsed: info.usedMargin,
    marginAvailable: info.freeMargin,
    openPnl: info.unrealizedPnl,
    closedPnl: info.realizedPnl,
    leverage: info.leverage,
    tradingPermissions: [],
    isPaper: false,
    positionMode: 'netting', // Default; overridden by connection info if available
    rawBrokerPayload: info,
  };
}

// ── Instrument: Broker → QS ─────────────────────────────────────────────────────

/**
 * The venue's own view of an instrument as a catalog overlay. The canonical
 * catalog (and any script declaration) stays the identity source; the venue
 * record supplies live mechanics and sessions on top of it.
 */
function brokerInstrumentVenueRecord(info: BrokerInstrumentInfo): VenueSymbolRecord {
  return {
    symbol: info.symbol,
    assetClass: info.assetClass,
    isCfd: info.isCfd,
    description: info.description,
    point: info.point,
    digits: info.digits,
    contractSize: info.contractSize,
    lotStep: info.lotStep,
    minLot: info.minLot,
    maxLot: info.maxLot,
    minNotional: info.minNotional,
    currencyProfit: info.currency,
    sessions: info.sessions,
  };
}

/** Resolved asset class with the naming heuristic only as a last resort. */
function resolvedAssetClass(
  symbol: string,
  resolved: ReturnType<typeof resolveSymbol>,
): QSSymbolInfo['assetClass'] {
  return resolved.identity.assetClass === 'unknown'
    ? inferAssetClass(symbol)
    : resolved.identity.assetClass;
}

/**
 * Translate a BrokerInstrumentInfo to the canonical QSSymbolInfo.
 *
 * Identity comes from the canonical catalog via resolveSymbol() — catalog and
 * script definitions first, the venue's own asset class second, and the naming
 * regex only when none of them know the symbol.
 */
export function brokerInstrumentToQSSymbolInfo(info: BrokerInstrumentInfo): QSSymbolInfo {
  const tradingHours: QSTradingHours | null = info.tradingHours
    ? {
        open: info.tradingHours.open,
        close: info.tradingHours.close,
        timezone: info.tradingHours.timezone,
        isOpen: info.tradingHours.isOpen,
      }
    : null;

  // Infer session status from trading hours
  let sessionStatus: QSSymbolInfo['sessionStatus'] = 'open';
  if (tradingHours) {
    sessionStatus = tradingHours.isOpen ? 'open' : 'closed';
  }

  const resolved = resolveSymbol(info.symbol, { venue: brokerInstrumentVenueRecord(info) });
  const assetClass = resolvedAssetClass(info.symbol, resolved);

  // Catalog / script currencies first; the FX suffix split is the fallback.
  const hasDeclaredCurrencies = resolved.provenance?.source === 'catalog' || resolved.provenance?.source === 'user';
  const { baseCurrency, quoteCurrency } = hasDeclaredCurrencies
    ? { baseCurrency: resolved.identity.currencyBase, quoteCurrency: resolved.identity.currencyQuote }
    : inferCurrencies(info.symbol, info.currency);

  // Determine if fractional qty is supported (lotStep < 1)
  const fractionalQty = info.lotStep < 1;

  return {
    symbol: info.symbol,
    brokerSymbol: info.symbol,
    assetClass,
    baseCurrency,
    quoteCurrency,
    tickSize: info.minTick,
    stepSize: info.lotStep * info.contractSize,  // Convert lot-space to base units
    minQty: info.minLot * info.contractSize,      // Convert lot-space to base units
    maxQty: info.maxLot * info.contractSize,      // Convert lot-space to base units
    minNotional: resolved.mechanics.minNotional,
    contractSize: info.contractSize,
    lotSize: info.lotSize,
    pointValue: info.point,
    tradingHours,
    sessionStatus,
    shortable: true, // Conservative default; could be refined per broker
    marginable: info.marginRate > 0,
    fractionalQty,
    supportedOrderTypes: ['market', 'limit', 'stop', 'stop_limit'],
    rawBrokerPayload: info,
  };
}

// ── Account: Broker → QS View ────────────────────────────────────────────────────

/**
 * Translate a BrokerAccountInfo to the script-visible QSAccountView.
 * The exact shape trade.account() exposes in .qs; `positions` is the count of
 * currently open positions (0 when unknown) and quotes are not part of this
 * view. Used by canonical gateways server-side and by canonical clients.
 */
export function brokerAccountToQSAccountView(info: BrokerAccountInfo, positions = 0): QSAccountView {
  return {
    id: info.id,
    name: info.name,
    currency: info.currency,
    balance: info.balance,
    equity: info.equity,
    cash: info.balance, // Aligned with .qs semantics: cash reports balance
    buyingPower: info.freeMargin,
    marginUsed: info.usedMargin,
    marginAvailable: info.freeMargin,
    openPnl: info.unrealizedPnl,
    closedPnl: info.realizedPnl,
    leverage: info.leverage,
    positions,
    marginLevel: info.usedMargin > 0 ? info.equity / info.usedMargin : 0,
    credits: info.credits ?? 0,
  };
}

// ── Instrument: Broker → QS View ─────────────────────────────────────────────────

/**
 * Translate a BrokerInstrumentInfo to the script-visible QSSymbolInfoView.
 * Quote fields default to 0 — canonical gateways don't push quotes through the
 * symbol-info endpoint; callers overlay live quotes separately.
 *
 * Identity resolves through the canonical catalog with the venue record as an
 * overlay. Sessions are venue-only: the schedule comes from the venue record
 * (NO_SESSIONS when none is published) and sessionStatus from the venue's
 * trading hours ('open' when the venue is silent).
 */
export function brokerInstrumentToQSSymbolInfoView(info: BrokerInstrumentInfo): QSSymbolInfoView {
  const resolved = resolveSymbol(info.symbol, { venue: brokerInstrumentVenueRecord(info) });
  return {
    symbol: info.symbol,
    description: info.description,
    minTick: info.minTick,
    lotSize: info.lotSize,
    minLot: info.minLot,
    maxLot: info.maxLot,
    lotStep: info.lotStep,
    contractSize: info.contractSize,
    marginRate: info.marginRate,
    currency: info.currency,
    digits: info.digits,
    point: info.point,
    spread: info.spread,
    bid: 0,
    ask: 0,
    last: 0,
    assetClass: resolvedAssetClass(info.symbol, resolved),
    isCfd: resolved.identity.isCfd,
    sessions: resolved.sessions,
    sessionStatus: info.tradingHours ? (info.tradingHours.isOpen ? 'open' : 'closed') : 'open',
  };
}

// ── Reverse Mappers: QS → Broker ─────────────────────────────────────────────────
// Used where canonical wire data must feed broker-native consumers (e.g.
// selection.instrumentCache typed BrokerInstrumentInfo, or the introspection
// cache which caches Broker* entities for all legacy consumers).

/**
 * Translate a script-visible QSSymbolInfoView back to BrokerInstrumentInfo.
 * Quote fields (bid/ask/last) are not part of the instrument record and are
 * dropped; tradingHours is unknown on the canonical view (null = 24/7).
 * Identity and sessions ride along so the live adapter's instrument cache
 * round-trips what the gateway published.
 */
export function qsSymbolInfoViewToBrokerInstrument(view: QSSymbolInfoView): BrokerInstrumentInfo {
  return {
    symbol: view.symbol,
    description: view.description,
    minTick: view.minTick,
    lotSize: view.lotSize,
    minLot: view.minLot,
    maxLot: view.maxLot,
    lotStep: view.lotStep,
    contractSize: view.contractSize,
    marginRate: view.marginRate,
    currency: view.currency,
    digits: view.digits,
    point: view.point,
    spread: view.spread,
    tradingHours: null,
    assetClass: view.assetClass,
    isCfd: view.isCfd,
    sessions: view.sessions,
  };
}

/**
 * Translate a script-visible QSSymbolInfoView to the canonical QSSymbolInfo.
 * QSSymbolInfo carries no session schedules or CFD flag; those stay on the
 * script-visible view.
 */
export function qsSymbolInfoViewToQSSymbolInfo(view: QSSymbolInfoView): QSSymbolInfo {
  return {
    symbol: view.symbol,
    brokerSymbol: view.symbol,
    assetClass: view.assetClass ?? 'unknown',
    baseCurrency: null,
    quoteCurrency: view.currency,
    tickSize: view.minTick,
    stepSize: view.lotStep * view.contractSize,
    minQty: view.minLot * view.contractSize,
    maxQty: view.maxLot * view.contractSize,
    minNotional: view.minNotional ?? 0,
    contractSize: view.contractSize,
    lotSize: view.lotSize,
    pointValue: view.point,
    tradingHours: null,
    sessionStatus: view.sessionStatus ?? 'open',
    shortable: true,
    marginable: view.marginRate > 0,
    fractionalQty: view.lotStep < 1,
    supportedOrderTypes: ['market', 'limit', 'stop', 'stop_limit'],
    rawBrokerPayload: view,
  };
}

/** Decimal places encoded by a tick size (e.g. 0.00001 → 5, 0.01 → 2). */
function tickDecimals(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 0;
  const text = tickSize.toExponential();
  const exp = Number(text.split('e')[1] ?? 0);
  return Math.min(8, Math.max(0, -exp));
}

/**
 * Translate a canonical QSSymbolInfo to the script-visible QSSymbolInfoView.
 * Lossy for fields QSSymbolInfo does not carry (description, sessions, margin
 * rate): the view gets the canonical symbol as description, a zero margin rate
 * and no session schedule.
 */
export function qsSymbolInfoToQSSymbolInfoView(info: QSSymbolInfo): QSSymbolInfoView {
  const cs = info.contractSize > 0 ? info.contractSize : 1;
  return {
    symbol: info.symbol,
    description: info.symbol,
    minTick: info.tickSize,
    lotSize: info.lotSize,
    minLot: info.minQty / cs,
    maxLot: (info.maxQty ?? 0) / cs,
    lotStep: info.stepSize / cs,
    contractSize: info.contractSize,
    marginRate: 0,
    currency: info.quoteCurrency ?? 'USD',
    digits: tickDecimals(info.tickSize),
    point: info.pointValue,
    spread: 0,
    bid: 0,
    ask: 0,
    last: 0,
    assetClass: info.assetClass,
    sessionStatus: info.sessionStatus === 'closed' ? 'closed' : 'open',
    ...(info.minNotional > 0 ? { minNotional: info.minNotional } : {}),
  };
}

/**
 * Translate a canonical QSPosition back to BrokerPosition.
 * Used by CanonicalIntrospectionSource so the introspection cache (and every
 * broker-native consumer of it) works unchanged over canonical wire reads.
 * metadata is reconstructed from the canonical ownership fields.
 */
export function qsPositionToBrokerPosition(pos: QSPosition): BrokerPosition {
  // Extract scriptId from raw broker payload metadata (if available)
  const rawMetadata = pos.rawBrokerPayload?.metadata;
  const scriptIdFromRaw = typeof rawMetadata?.scriptId === 'string' ? rawMetadata.scriptId : undefined;
  const metadata: Record<string, unknown> | undefined =
    pos.deploymentId || pos.strategyId || scriptIdFromRaw
      ? {
          ...(pos.deploymentId ? { deploymentId: pos.deploymentId } : {}),
          ...(pos.strategyId ? { strategyId: pos.strategyId } : {}),
          ...(scriptIdFromRaw ? { scriptId: scriptIdFromRaw } : {}),
        }
      : undefined;
  return {
    id: pos.id,
    symbol: pos.symbol,
    side: pos.side,
    qty: pos.qty,
    avgPrice: pos.avgEntryPrice,
    currentPrice: pos.markPrice ?? pos.avgEntryPrice,
    unrealizedPnl: pos.openPnl,
    realizedPnl: pos.closedPnl,
    margin: pos.marginUsed,
    openedAt: pos.openedAt,
    stopLoss: pos.stopLoss ?? undefined,
    takeProfit: pos.takeProfit ?? undefined,
    comment: pos.comment ?? undefined,
    metadata,
  };
}

/** Reverse of mapBrokerStatusToQS — lossy by design (QS has more states). */
function mapQSStatusToBroker(status: string): BrokerOrderStatus {
  switch (status) {
    case 'filled':            return 'filled';
    case 'partially_filled':  return 'partially_filled';
    case 'cancelled':         return 'cancelled';
    case 'expired':           return 'cancelled';
    case 'rejected_by_broker': return 'rejected';
    default:                  return 'working';
  }
}

/**
 * Translate a canonical QSOrder back to BrokerOrder.
 * metadata is reconstructed from the canonical ownership fields; tags are
 * preserved under metadata.tags when present.
 * Note: strategyId and runId are not written to broker metadata (redundant/ephemeral).
 */
export function qsOrderToBrokerOrder(order: QSOrder): BrokerOrder {
  const metadata: Record<string, unknown> | undefined =
    order.deploymentId || (order.tags && (Array.isArray(order.tags) ? order.tags.length > 0 : Object.keys(order.tags).length > 0))
      ? {
          ...(order.deploymentId ? { deploymentId: order.deploymentId } : {}),
          ...(order.tags ? { tags: order.tags } : {}),
        }
      : undefined;
  return {
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    type: order.type,
    qty: order.qty,
    filledQty: order.filledQty,
    limitPrice: order.price ?? undefined,
    stopPrice: order.stopPrice ?? undefined,
    avgFillPrice: order.avgFillPrice ?? undefined,
    status: mapQSStatusToBroker(order.status),
    timeInForce: (order.timeInForce || 'GTC') as BrokerTimeInForce,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    comment: order.comment ?? undefined,
    metadata,
    positionId: undefined,
  };
}

/**
 * Translate a canonical QSAccountView back to BrokerAccountInfo.
 * cash/buyingPower/marginLevel are derived views — freeMargin maps back from
 * marginAvailable (same field brokerAccountToQSAccountView sourced it from).
 */
export function qsAccountViewToBrokerAccountInfo(view: QSAccountView): BrokerAccountInfo {
  return {
    id: view.id,
    name: view.name,
    balance: view.balance,
    equity: view.equity,
    usedMargin: view.marginUsed,
    freeMargin: view.marginAvailable,
    leverage: view.leverage,
    currency: view.currency,
    unrealizedPnl: view.openPnl,
    realizedPnl: view.closedPnl,
    credits: view.credits ?? 0,
    marginLevel: view.marginLevel > 0 ? view.marginLevel : undefined,
  };
}

/**
 * Translate a canonical QSFill back to BrokerTrade.
 * Carries every deal-reconciliation field (orderId/positionId, entryType,
 * commission, swap, pnl, metadata).
 */
export function qsFillToBrokerTrade(fill: QSFill): BrokerTrade {
  return {
    id: fill.id,
    orderId: fill.orderId || fill.brokerOrderId || undefined,
    symbol: fill.symbol,
    side: fill.side,
    price: fill.price,
    qty: fill.qty,
    commission: fill.fee,
    swap: fill.swap,
    timestamp: fill.timestamp,
    positionId: fill.positionId ?? undefined,
    pnl: fill.pnl,
    entryType: fill.entryType ?? undefined,
    comment: fill.comment ?? undefined,
    metadata: fill.metadata,
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────────

/**
 * Best-effort asset class inference from symbol naming conventions.
 */
function inferAssetClass(symbol: string): QSSymbolInfo['assetClass'] {
  const s = symbol.toUpperCase();
  // Crypto: BTC/USDT, ETHUSD, etc.
  if (/^(BTC|ETH|SOL|XRP|DOGE|ADA|AVAX|DOT|MATIC|LINK|UNI|ATOM|LTC|BNB)\/?(USDT|USDC|BUSD|USD|EUR|BTC|ETH)$/.test(s)) {
    return 'crypto';
  }
  // FX: EUR/USD, EURUSD, etc.
  if (/^[A-Z]{3}\/?[A-Z]{3}$/.test(s) && s.length <= 7) {
    return 'forex';
  }
  // Futures: ES, NQ, CL, GC with expiry suffix
  if (/^[A-Z]{1,4}[0-9]{1,2}[YymM]?$/.test(s)) {
    return 'futures';
  }
  // Indices
  if (/^(SPX|NDX|DJI|IXIC|VIX|DAX|FTSE|NIKKEI|HSI)/.test(s)) {
    return 'index';
  }
  // Commodities
  if (/^(XAU|XAG|CL|NG|GC|SI|HG|ZS|ZC|ZW)/.test(s)) {
    return 'commodity';
  }
  // Unrecognised: the catalog is the authority; never guess a class.
  return 'unknown';
}

/**
 * Infer base and quote currencies from symbol.
 */
function inferCurrencies(symbol: string, fallbackCurrency: string): {
  baseCurrency: string | null;
  quoteCurrency: string | null;
} {
  const s = symbol.toUpperCase().replace('/', '');
  // FX-style 6-char symbol: EURUSD → base=EUR, quote=USD
  if (/^[A-Z]{6}$/.test(s)) {
    return {
      baseCurrency: s.substring(0, 3),
      quoteCurrency: s.substring(3, 6),
    };
  }
  // Crypto-style: BTCUSDT → base=BTC, quote=USDT
  const cryptoQuotes = ['USDT', 'USDC', 'BUSD', 'USD', 'EUR', 'BTC', 'ETH'];
  for (const q of cryptoQuotes) {
    if (s.endsWith(q) && s.length > q.length) {
      return {
        baseCurrency: s.substring(0, s.length - q.length),
        quoteCurrency: q,
      };
    }
  }
  return {
    baseCurrency: null,
    quoteCurrency: fallbackCurrency,
  };
}
