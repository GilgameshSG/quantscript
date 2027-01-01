// ── QuantScript — Trade Namespace (CCXT-style) ────────────────────────────────────
// Provides trade.* builtins that speak the mode-agnostic CanonicalBroker contract:
// SimBroker in backtest/forwardtest, LiveBrokerAdapter in live. This file owns the
// host concerns only — QSValue parsing, the historical-bar guard, journal/audit
// emission, and the post-placement status probe. Mode-specific behavior (risk
// guards, introspection, metadata stamping) lives in the adapters.

import type { QSValue, QSCallable } from '../environment.ts';
import { qsNumber, qsString, qsNull, qsBool, toNumber, toBool, toString as qsToString, resolveValue } from '../environment.ts';
import type { BrokerAccountInfo, BrokerInstrumentInfo, BrokerOrder, BrokerOrderStatusResult } from '../broker/types.ts';
import { type BuiltinDef, strVal, numVal, extractObjectFields } from './types.ts';
import type { QSOrderRequest, QSSizeSpec, QSOrder, QSPosition, QSFill, QSTradeResult, QSAccountView, QSSymbolInfoView } from '../trading/canonical-types.ts';
import type { CanonicalBroker } from '@quantscript/sim-broker';
import type { RunLogger } from '@quantscript/journal';
import type { AuditSinkFn } from '@quantscript/journal';
import type { Candle } from '../types.ts';
import {
  CANONICAL_SESSION_DAYS,
  type CanonicalSymbolSessionPair,
  type CanonicalSymbolSessions,
} from '@quantscript/data';
import { LogLevel, type LogTag } from '../logger.ts';
import { QuantScriptTradeOutcomeUnknownError } from '../errors.ts';
import type { RiskGuardLike } from '../live-runtime.ts';
import type { IRiskManagement } from '../trading/trade-engine.ts';
import type { Direction, RiskValueType } from '../trading/types.ts';

type LogFn = (message: string, level: LogLevel, tag?: LogTag) => void;

// Clean up floating point precision issues (e.g., 0.44000000000000006 → 0.44)
function cleanNumber(n: number, decimals = 8): number {
  return parseFloat(n.toFixed(decimals));
}

/** Recursively unwrap a QSValue to a plain JS value for JSON serialization. */
function qsValueToPlain(v: QSValue): unknown {
  switch (v.kind) {
    case 'number': return v.value;
    case 'string': return v.value;
    case 'boolean': return v.value;
    case 'null': return null;
    case 'array': return v.values.map(qsValueToPlain);
    case 'object': {
      const obj: Record<string, unknown> = {};
      for (const [k, val] of v.fields) obj[k] = qsValueToPlain(val);
      return obj;
    }
    default: return null;
  }
}

// ── Trade Execution Context ───────────────────────────────────────────────────────
// Auto-attached to every order's metadata JSONB so trades can be filtered by strategy.

export interface TradeContext {
  /**
   * Canonical ownership key (4-char hex, e.g. "A3F7"). Unique per deployment.
   * Stamped into metadata.deploymentId — the field all brokers filter on.
   * CF-DO: persisted in Deployment.ownership_key, stable across code updates.
   * Playground/CLI: random per session.
   */
  deploymentId: string;
  /**
   * Broker's internal script DB identifier (provenance only). Not used for
   * ownership filtering.
   */
  scriptId: string;
  /** Alias for deploymentId (backward compat). */
  strategyId: string;
  /** Provenance-only: raw deployment instance ref (e.g. "dep_..."). Never used for ownership. */
  deployRef?: string;
  runId: string;        // run job id
  symbol: string;       // deployment symbol
  mode: string;         // LIVE | PAPER | DEMO | BACKTEST
}

// ── Selection State (canonical types) ─────────────────────────────────────────────
// Updated immediately from order responses (placeOrder → getOrderStatus).
// Uses canonical QSOrder/QSFill/QSPosition instead of MQL5-style intermediaries.

export interface SelectionState {
  orders: QSOrder[];
  fills: QSFill[];
  positions: QSPosition[];
  accountInfo: BrokerAccountInfo | null;
  instrumentCache: Map<string, BrokerInstrumentInfo>;
  /** Latest known quote per symbol. Updated each bar from current candle data. */
  latestQuotes: Map<string, { bid: number; ask: number; last: number }>;
  /** Forming (incomplete) bar per symbol. Set by host before execution. */
  formingBars: Map<string, Candle>;
}

export function createSelectionState(): SelectionState {
  return { orders: [], fills: [], positions: [], accountInfo: null, instrumentCache: new Map(), latestQuotes: new Map(), formingBars: new Map() };
}

// ── Canonical → QSValue Converters ────────────────────────────────────────────────
// Exported so strategy.* introspection builtins share the exact same
// marshalling (single source of truth).

export function qsOrderToQSValue(order: QSOrder): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('id', qsString(order.id));
  fields.set('clientOrderId', qsString(order.clientOrderId));
  fields.set('brokerOrderId', order.brokerOrderId ? qsString(order.brokerOrderId) : qsNull());
  fields.set('symbol', qsString(order.symbol));
  fields.set('side', qsString(order.side));
  fields.set('type', qsString(order.type));
  fields.set('status', qsString(order.status));
  fields.set('qty', qsNumber(order.qty));
  fields.set('filledQty', qsNumber(order.filledQty));
  fields.set('remainingQty', qsNumber(order.remainingQty));
  fields.set('avgFillPrice', order.avgFillPrice != null ? qsNumber(order.avgFillPrice) : qsNull());
  fields.set('price', order.price != null ? qsNumber(order.price) : qsNull());
  fields.set('stopPrice', order.stopPrice != null ? qsNumber(order.stopPrice) : qsNull());
  fields.set('timeInForce', qsString(order.timeInForce));
  fields.set('strategyId', order.strategyId ? qsString(order.strategyId) : qsNull());
  fields.set('runId', order.runId ? qsString(order.runId) : qsNull());
  fields.set('comment', order.comment ? qsString(order.comment) : qsNull());
  fields.set('createdAt', qsNumber(order.createdAt));
  fields.set('updatedAt', qsNumber(order.updatedAt));
  return { kind: 'object', fields };
}

export function qsFillToQSValue(fill: QSFill): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('id', qsString(fill.id));
  fields.set('brokerFillId', fill.brokerFillId ? qsString(fill.brokerFillId) : qsNull());
  fields.set('orderId', qsString(fill.orderId));
  fields.set('brokerOrderId', fill.brokerOrderId ? qsString(fill.brokerOrderId) : qsNull());
  fields.set('positionId', fill.positionId ? qsString(fill.positionId) : qsNull());
  fields.set('symbol', qsString(fill.symbol));
  fields.set('side', qsString(fill.side));
  fields.set('qty', qsNumber(fill.qty));
  fields.set('price', qsNumber(fill.price));
  fields.set('fee', qsNumber(fill.fee));
  fields.set('feeCurrency', fill.feeCurrency ? qsString(fill.feeCurrency) : qsNull());
  fields.set('liquidityRole', qsString(fill.liquidityRole));
  fields.set('timestamp', qsNumber(fill.timestamp));
  fields.set('strategyId', fill.strategyId ? qsString(fill.strategyId) : qsNull());
  fields.set('comment', fill.comment ? qsString(fill.comment) : qsNull());
  return { kind: 'object', fields };
}

export function qsPositionToQSValue(pos: QSPosition): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('id', qsString(pos.id));
  fields.set('symbol', qsString(pos.symbol));
  fields.set('side', qsString(pos.side));
  fields.set('qty', qsNumber(pos.qty));
  fields.set('avgEntryPrice', qsNumber(pos.avgEntryPrice));
  fields.set('markPrice', pos.markPrice != null ? qsNumber(pos.markPrice) : qsNull());
  fields.set('openPnl', qsNumber(pos.openPnl));
  fields.set('closedPnl', qsNumber(pos.closedPnl));
  fields.set('marginUsed', pos.marginUsed != null ? qsNumber(pos.marginUsed) : qsNull());
  fields.set('leverage', pos.leverage != null ? qsNumber(pos.leverage) : qsNull());
  fields.set('liquidationPrice', pos.liquidationPrice != null ? qsNumber(pos.liquidationPrice) : qsNull());
  fields.set('stopLoss', pos.stopLoss != null ? qsNumber(pos.stopLoss) : qsNull());
  fields.set('takeProfit', pos.takeProfit != null ? qsNumber(pos.takeProfit) : qsNull());
  fields.set('strategyId', pos.strategyId ? qsString(pos.strategyId) : qsNull());
  fields.set('comment', qsString(pos.comment ?? ''));
  fields.set('openedAt', qsNumber(pos.openedAt));
  fields.set('updatedAt', qsNumber(pos.updatedAt));
  return { kind: 'object', fields };
}

// ── Sim-Broker View Converters ────────────────────────────────────────────────────
// SimBroker already returns the exact script-visible canonical shapes
// (QSAccountView / QSSymbolInfoView) — these converters only marshal to QSValue.

export function qsAccountViewToQSValue(view: QSAccountView): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('id', qsString(view.id));
  fields.set('name', qsString(view.name));
  fields.set('currency', qsString(view.currency));
  fields.set('balance', qsNumber(view.balance));
  fields.set('equity', qsNumber(view.equity));
  fields.set('cash', qsNumber(view.cash));
  fields.set('buyingPower', qsNumber(view.buyingPower));
  fields.set('marginUsed', qsNumber(view.marginUsed));
  fields.set('marginAvailable', qsNumber(view.marginAvailable));
  fields.set('openPnl', qsNumber(view.openPnl));
  fields.set('closedPnl', qsNumber(view.closedPnl));
  fields.set('leverage', qsNumber(view.leverage));
  fields.set('positions', qsNumber(view.positions));
  fields.set('marginLevel', qsNumber(view.marginLevel));
  fields.set('credits', qsNumber(view.credits ?? 0));
  return { kind: 'object', fields };
}

function qsSessionScheduleToQSValue(schedule: CanonicalSymbolSessions | null): QSValue {
  if (!schedule) return qsNull();
  const fields = new Map<string, QSValue>();
  fields.set('timeZoneOffset', qsString(schedule.timeZoneOffset));
  for (const day of CANONICAL_SESSION_DAYS) {
    const values: QSValue[] = (schedule[day] ?? []).map((interval) => {
      const iv = new Map<string, QSValue>();
      iv.set('start', qsString(interval.start));
      iv.set('end', qsString(interval.end));
      return { kind: 'object', fields: iv };
    });
    fields.set(day, { kind: 'array', values });
  }
  return { kind: 'object', fields };
}

function qsSymbolSessionsToQSValue(pair: CanonicalSymbolSessionPair): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('quotes', qsSessionScheduleToQSValue(pair.quotes));
  fields.set('tradable', qsSessionScheduleToQSValue(pair.tradable));
  return { kind: 'object', fields };
}

function qsSymbolInfoViewToQSValue(view: QSSymbolInfoView): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('symbol', qsString(view.symbol));
  fields.set('description', qsString(view.description));
  fields.set('minTick', qsNumber(view.minTick));
  fields.set('lotSize', qsNumber(view.lotSize));
  fields.set('minLot', qsNumber(view.minLot));
  fields.set('maxLot', qsNumber(view.maxLot));
  fields.set('lotStep', qsNumber(view.lotStep));
  fields.set('contractSize', qsNumber(view.contractSize));
  fields.set('marginRate', qsNumber(view.marginRate));
  fields.set('currency', qsString(view.currency));
  fields.set('digits', qsNumber(view.digits));
  fields.set('point', qsNumber(view.point));
  fields.set('spread', qsNumber(view.spread));
  fields.set('bid', qsNumber(view.bid));
  fields.set('ask', qsNumber(view.ask));
  fields.set('last', qsNumber(view.last));
  fields.set('assetClass', qsString(view.assetClass ?? 'unknown'));
  fields.set('isCfd', qsBool(view.isCfd ?? false));
  // Sessions are live-only: sim/backtest views omit them, so they stay absent.
  if (view.sessionStatus !== undefined) fields.set('sessionStatus', qsString(view.sessionStatus));
  if (view.sessions !== undefined) {
    fields.set('sessions', view.sessions ? qsSymbolSessionsToQSValue(view.sessions) : qsNull());
  }
  return { kind: 'object', fields };
}

// ── QS Canonical Request Parsing ─────────────────────────────────────────────────

/**
 * Parse a nested `size` object from QSValue fields into a QSSizeSpec.
 * Returns undefined if no valid size object is present.
 */
function parseSizeSpec(obj: Record<string, QSValue>): QSSizeSpec | undefined {
  if (!obj.size || obj.size.kind !== 'object') return undefined;
  const sizeObj: Record<string, QSValue> = {};
  for (const [k, v] of obj.size.fields) sizeObj[k] = v;
  const size: QSSizeSpec = {};
  const units = numVal(sizeObj.units);
  if (units != null) size.units = units;
  const lots = numVal(sizeObj.lots);
  if (lots != null) size.lots = lots;
  const cash = numVal(sizeObj.cash);
  if (cash != null) size.cash = cash;
  const equityPct = numVal(sizeObj.equity_percent);
  if (equityPct != null) size.equity_percent = equityPct;
  return size;
}

/**
 * Parse a QSValue object into a QSOrderRequest (canonical format).
 */
function parseCanonicalRequest(obj: Record<string, QSValue>): QSOrderRequest {
  const req: QSOrderRequest = {
    symbol: strVal(obj.symbol, ''),
    side: strVal(obj.side, 'buy') as 'buy' | 'sell',
    type: strVal(obj.type, 'market') as 'market' | 'limit' | 'stop' | 'stop_limit',
  };

  // Optional numeric fields
  const qty = numVal(obj.qty);
  if (qty != null) req.qty = qty;
  const price = numVal(obj.price);
  if (price != null) req.price = price;
  const stopPrice = numVal(obj.stopPrice);
  if (stopPrice != null) req.stopPrice = stopPrice;
  const stopLoss = numVal(obj.stopLoss);
  if (stopLoss != null) req.stopLoss = stopLoss;
  const takeProfit = numVal(obj.takeProfit);
  if (takeProfit != null) req.takeProfit = takeProfit;
  const leverage = numVal(obj.leverage);
  if (leverage != null) req.leverage = leverage;

  // Optional string fields
  const tif = strVal(obj.timeInForce);
  if (tif) req.timeInForce = tif as QSOrderRequest['timeInForce'];
  const clientOrderId = strVal(obj.clientOrderId);
  if (clientOrderId) req.clientOrderId = clientOrderId;
  const strategyId = strVal(obj.strategyId);
  if (strategyId) req.strategyId = strategyId;
  const comment = strVal(obj.comment);
  if (comment) req.comment = comment;
  const runId = strVal(obj.runId);
  if (runId) req.runId = runId;

  // Optional boolean fields
  const reduceOnly = obj.reduceOnly;
  if (reduceOnly && reduceOnly.kind === 'boolean') req.reduceOnly = reduceOnly.value;
  const postOnly = obj.postOnly;
  if (postOnly && postOnly.kind === 'boolean') req.postOnly = postOnly.value;

  // Enum fields
  const marginMode = strVal(obj.marginMode);
  if (marginMode === 'cross' || marginMode === 'isolated') req.marginMode = marginMode;
  const positionMode = strVal(obj.positionMode);
  if (positionMode === 'one-way' || positionMode === 'hedge') req.positionMode = positionMode;

  // Size object (nested)
  const size = parseSizeSpec(obj);
  if (size) req.size = size;

  // Object fields (tags, metadata, broker)
  if (obj.tags && obj.tags.kind === 'object') {
    const tags: Record<string, string> = {};
    for (const [k, v] of obj.tags.fields) {
      if (v.kind === 'string') tags[k] = v.value;
    }
    req.tags = tags;
  }
  if (obj.metadata && obj.metadata.kind === 'object') {
    const meta: Record<string, any> = {};
    for (const [k, v] of obj.metadata.fields) {
      meta[k] = qsValueToPlain(v);
    }
    req.metadata = meta;
  }
  if (obj.broker && obj.broker.kind === 'object') {
    const brokerExt: Record<string, any> = {};
    for (const [k, v] of obj.broker.fields) {
      brokerExt[k] = qsValueToPlain(v);
    }
    req.broker = brokerExt;
  }

  return req;
}

/**
 * Parse a convenience method param object into a QSOrderRequest.
 * Used by buy(), sell(), buyLimit(), etc.
 */
function parseConvenienceRequest(obj: Record<string, QSValue>, side: 'buy' | 'sell', type: 'market' | 'limit' | 'stop'): QSOrderRequest {
  const req: QSOrderRequest = {
    symbol: strVal(obj.symbol, ''),
    side,
    type,
  };

  const qty = numVal(obj.qty);
  if (qty != null) req.qty = qty;

  // Size object (nested)
  const size = parseSizeSpec(obj);
  if (size) req.size = size;

  const price = numVal(obj.price);
  if (price != null) req.price = price;
  const stopPrice = numVal(obj.stopPrice);
  if (stopPrice != null) req.stopPrice = stopPrice;
  const stopLoss = numVal(obj.stopLoss);
  if (stopLoss != null) req.stopLoss = stopLoss;
  const takeProfit = numVal(obj.takeProfit);
  if (takeProfit != null) req.takeProfit = takeProfit;
  const comment = strVal(obj.comment);
  if (comment) req.comment = comment;
  const clientOrderId = strVal(obj.clientOrderId);
  if (clientOrderId) req.clientOrderId = clientOrderId;
  const timeInForce = strVal(obj.timeInForce);
  if (timeInForce) req.timeInForce = timeInForce as QSOrderRequest['timeInForce'];

  const reduceOnly = obj.reduceOnly;
  if (reduceOnly && reduceOnly.kind === 'boolean') req.reduceOnly = reduceOnly.value;
  const postOnly = obj.postOnly;
  if (postOnly && postOnly.kind === 'boolean') req.postOnly = postOnly.value;

  // Object fields (tags, metadata)
  if (obj.tags && obj.tags.kind === 'object') {
    const tags: Record<string, string> = {};
    for (const [k, v] of obj.tags.fields) {
      if (v.kind === 'string') tags[k] = v.value;
    }
    req.tags = tags;
  }
  if (obj.metadata && obj.metadata.kind === 'object') {
    const meta: Record<string, any> = {};
    for (const [k, v] of obj.metadata.fields) {
      meta[k] = qsValueToPlain(v);
    }
    req.metadata = meta;
  }

  return req;
}

// ── Result Builders ───────────────────────────────────────────────────────────────

function successResult(extra?: Map<string, QSValue>): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('success', qsBool(true));
  if (extra) {
    for (const [k, v] of extra) fields.set(k, v);
  }
  return { kind: 'object', fields };
}

function errorResult(code: string, message: string): QSValue {
  const fields = new Map<string, QSValue>();
  fields.set('success', qsBool(false));
  const errorFields = new Map<string, QSValue>();
  errorFields.set('code', qsString(code));
  errorFields.set('message', qsString(message));
  fields.set('error', { kind: 'object', fields: errorFields });
  return { kind: 'object', fields };
}

/** True when a trade result object carries success: true. */
function resultSuccess(v: QSValue): boolean {
  const r = resolveValue(v);
  if (r.kind !== 'object') return false;
  const s = r.fields.get('success');
  return s != null && s.kind === 'boolean' && s.value === true;
}

/** Extract error.code from a trade result object ('UNKNOWN' when absent). */
function resultErrorCode(v: QSValue): string {
  const r = resolveValue(v);
  if (r.kind !== 'object') return 'UNKNOWN';
  const e = r.fields.get('error');
  if (!e || e.kind !== 'object') return 'UNKNOWN';
  const c = e.fields.get('code');
  return c && c.kind === 'string' ? c.value : 'UNKNOWN';
}

// ── Introspection Filters ──────────────────────────────────────────────────────
// Optional filter object for trade.positions()/trade.orders(). All fields are
// ANDed; unset fields match everything. `tag` is a comment-prefix match — the
// standard ownership/grouping convention. For orders, terminal statuses are
// excluded by default when filtering (working orders are the safe default for
// order-management logic); includeTerminal: true restores them.

const TERMINAL_ORDER_STATUSES = new Set<string>(['filled', 'cancelled', 'canceled', 'rejected', 'expired']);

export interface EntityFilter {
  tag?: string;
  symbol?: string;
  side?: string;
  type?: string;
  includeTerminal?: boolean;
}

/** Parse the optional filter object; null/undefined means "no filter". Throws
 * on a non-object filter (fail-loud). `ns` names the caller's namespace in
 * error messages ('trade' for trade.*, 'strategy' for strategy.*). */
export function parseEntityFilter(v: QSValue | undefined, op: string, ns = 'trade'): EntityFilter | null {
  if (v === undefined) return null;
  const resolved = resolveValue(v);
  if (resolved.kind === 'null') return null;
  if (resolved.kind !== 'object') {
    throw new Error(`${ns}.${op}() filter must be an object, e.g. ${ns}.${op}({ tag: "MyStrat|" })`);
  }
  const f: EntityFilter = {};
  for (const [k, fv] of resolved.fields) {
    const r = resolveValue(fv);
    if (r.kind === 'null') continue;
    if (k === 'includeTerminal') { f.includeTerminal = toBool(r); continue; }
    if (r.kind !== 'string') continue;
    if (k === 'tag') f.tag = r.value;
    else if (k === 'symbol') f.symbol = r.value;
    else if (k === 'side') f.side = r.value;
    else if (k === 'type') f.type = r.value;
  }
  return f;
}

export function filterPositions(positions: QSPosition[], f: EntityFilter): QSPosition[] {
  return positions.filter(p =>
    (!f.tag || (p.comment ?? '').startsWith(f.tag))
    && (!f.symbol || p.symbol === f.symbol)
    && (!f.side || p.side === f.side));
}

export function filterOrders(orders: QSOrder[], f: EntityFilter): QSOrder[] {
  return orders.filter(o =>
    (!f.tag || (o.comment ?? '').startsWith(f.tag))
    && (!f.symbol || o.symbol === f.symbol)
    && (!f.side || o.side === f.side)
    && (!f.type || o.type === f.type)
    && (f.includeTerminal === true || !TERMINAL_ORDER_STATUSES.has(o.status)));
}

/** Extract string ids from a QSValue array of order/position objects. Throws
 * on non-array input (fail-loud); skips items missing a usable id field. */
function extractEntityIds(v: QSValue | undefined, op: string): string[] {
  const resolved = v ? resolveValue(v) : null;
  if (!resolved || resolved.kind !== 'array') {
    throw new Error(`trade.${op}() expects an array of order/position objects (e.g. trade.orders() or trade.positions())`);
  }
  const ids: string[] = [];
  for (const item of resolved.values) {
    const obj = resolveValue(item);
    if (obj.kind !== 'object') continue;
    const id = obj.fields.get('id');
    if (id && id.kind === 'string' && id.value) ids.push(id.value);
  }
  return ids;
}

// ── Historical Bar Guard ─────────────────────────────────────────────────────────────────

/** Ref shared with the interpreter: `current` flips per frame during historical
 * replay; `suppressedCount` is reset each execution so the WARN fires once per run. */
export interface HistoricalBarRef { current: boolean; suppressedCount?: number }

// Reject mutating broker operations while the dataframe loop is replaying
// historical bars (live/forwardtest). Mirrors LiveEngine.isOldBar() — only
// the latest bar may mutate broker state. Returns null when allowed.
// Logs a single WARN per execution (replay can span thousands of bars).
function historicalBarRejection(ref: HistoricalBarRef | undefined, op: string, logFn?: LogFn): QSValue | null {
  if (!ref?.current) return null;
  ref.suppressedCount = (ref.suppressedCount ?? 0) + 1;
  if (ref.suppressedCount === 1) {
    logFn?.(`[trade] ${op} suppressed — historical bar replay (orders allowed only on the latest bar; further suppressions this run are silent)`, LogLevel.WARN, 'trade');
  }
  return errorResult('HISTORICAL_BAR', `${op} rejected: historical bar replay — only the latest bar may trade`);
}

// ── Order Status Enrichment ──────────────────────────────────────────────────────

/**
 * Emit a best-effort trade.order_status event from a post-placement status probe.
 *
 * The placement response alone is not enough for every broker: MT5 resolves the
 * fill and its positionId synchronously, while Bruno ACKs with a bare orderId and
 * settles asynchronously — for Bruno the status probe is the ONLY place the real
 * status and positionId appear. Hosts persist this to upgrade the order row.
 *
 * Best-effort by design: emits nothing when the probe returned no order or no
 * field worth recording, so a row keeps its placement-time values rather than
 * being overwritten with blanks.
 */
function emitOrderStatusEnrichment(
  auditSinkRef: { current: AuditSinkFn | null } | undefined,
  statusResult: BrokerOrderStatusResult | null | undefined,
  brokerOrder: BrokerOrder,
  clientOrderId: string,
  fallbackPositionId?: string,
): void {
  const sink = auditSinkRef?.current;
  if (!sink) return;
  const order = statusResult?.order;
  if (!order) return;

  // positionId precedence mirrors the Bruno status contract: the position object
  // is authoritative while the position is open, the order carries it once
  // assigned, and deals still hold it after the position has been closed.
  const positionId =
    statusResult?.position?.id ??
    order.positionId ??
    statusResult?.deals?.find(d => d.positionId)?.positionId ??
    fallbackPositionId;

  // Nothing the host can learn from this probe — stay silent.
  if (!order.status && positionId == null && order.filledQty == null && order.avgFillPrice == null) return;

  sink({
    kind: 'trade.order_status',
    brokerOrderId: brokerOrder.id,
    clientOrderId,
    symbol: order.symbol || brokerOrder.symbol,
    side: order.side || brokerOrder.side,
    qty: order.qty ?? brokerOrder.qty,
    filledQty: order.filledQty ?? brokerOrder.filledQty,
    status: order.status || brokerOrder.status,
    avgFillPrice: order.avgFillPrice ?? brokerOrder.avgFillPrice,
    limitPrice: order.limitPrice,
    stopPrice: order.stopPrice,
    createdAt: order.createdAt,
    positionId,
  });
}

// ── Journal Metadata Extraction ──────────────────────────────────────────────────

/**
 * Extract strategy intent metadata (reason, context, tags) from raw QSValue fields.
 * These are NOT part of QSOrderRequest — they are logging metadata for the Run Journal.
 * Exception: `reason` and `tags` are additionally merged into req.metadata by
 * dispatchRequest so brokers that persist order metadata (e.g. Bruno)
 * carry them on the order.
 */
function extractJournalMeta(fields: Record<string, QSValue>): {
  reason: string; context: Record<string, unknown> | null; tags: string[];
} {
  const reason = strVal(fields.reason, '');

  // Extract tags array
  const tags: string[] = [];
  if (fields.tags) {
    if (fields.tags.kind === 'array') {
      for (const v of fields.tags.values) {
        if (v.kind === 'string') tags.push(v.value);
      }
    } else if (fields.tags.kind === 'object') {
      // Also support tags as object keys
      for (const [k] of fields.tags.fields) tags.push(k);
    }
  }

  // Extract context object
  let context: Record<string, unknown> | null = null;
  if (fields.context && fields.context.kind === 'object') {
    context = {};
    for (const [k, v] of fields.context.fields) {
      if (v.kind === 'string') context[k] = v.value;
      else if (v.kind === 'number') context[k] = v.value;
      else if (v.kind === 'boolean') context[k] = v.value;
    }
  }

  return { reason, context, tags };
}

// ── Canonical Dispatch Helpers (mode-agnostic) ──────────────────────────────────
// One emission pipeline shared by both modes: SimBroker (backtest/forwardtest)
// and LiveBrokerAdapter (live). The broker owns size resolution, validation,
// risk checks, and dispatch; these helpers own journal/audit emission and the
// post-placement status probe. Payload shapes are byte-compatible with the
// pre-refactor emission in both modes.

type JournalMeta = { reason: string; context: Record<string, unknown> | null; tags: string[] };

/** Marshal a canonical QSTradeResult to the QSValue result shape strategies see. */
function qsTradeResultToQSValue(result: QSTradeResult): QSValue {
  if (!result.success) {
    return errorResult(result.error?.code ?? 'BROKER_ERROR', result.error?.message ?? 'Unknown broker error');
  }
  const extra = new Map<string, QSValue>();
  if (result.orderId != null) extra.set('orderId', qsString(result.orderId));
  if (result.status != null) extra.set('status', qsString(result.status));
  if (result.symbol != null) extra.set('symbol', qsString(result.symbol));
  if (result.side != null) extra.set('side', qsString(result.side));
  if (result.type != null) extra.set('type', qsString(result.type));
  if (result.qty != null) extra.set('qty', qsNumber(result.qty));
  if (result.filledQty != null) extra.set('filledQty', qsNumber(result.filledQty));
  if (result.price != null) extra.set('price', qsNumber(result.price));
  if (result.clientOrderId != null) extra.set('clientOrderId', qsString(result.clientOrderId));
  if (result.positionId != null) extra.set('positionId', qsString(result.positionId));
  return successResult(extra);
}

/** Emit trade.requested to the Run Journal + audit sink. `price` is included in
 * the journal event for order placement (null for market orders) and omitted
 * for close orders; `limitPrice`/`stopPrice` are audit-only extras. */
function emitTradeRequested(opts: {
  side: string;
  qty: number | undefined;
  symbol: string;
  orderType: string;
  price?: number | null;
  comment?: string;
  meta?: JournalMeta;
  auditOrderId: string;
  limitPrice?: number;
  stopPrice?: number;
  runLogger?: RunLogger | null;
  barHadTradeRef?: { current: boolean };
  currentBarRef?: { current: Candle | null };
  auditSinkRef?: { current: AuditSinkFn | null };
}): void {
  const bar = opts.currentBarRef?.current;
  const barSnap = bar ? { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume ?? 0 } : undefined;
  if (opts.runLogger) {
    const eventData: Record<string, unknown> = {
      side: opts.side.toUpperCase(),
      qty: opts.qty ?? null,
      symbol: opts.symbol,
      type: opts.orderType,
    };
    if (opts.price !== undefined) eventData.price = opts.price;
    if (barSnap) eventData.bar = barSnap;
    if (opts.meta) {
      if (opts.meta.reason) eventData.reason = opts.meta.reason;
      if (opts.meta.tags.length > 0) eventData.tags = opts.meta.tags;
      if (opts.meta.context) eventData.context = opts.meta.context;
    }
    if (opts.comment) eventData.comment = opts.comment;
    opts.runLogger.emit('trade.requested', 'NOTICE', 'strategy', eventData);
    // Signal to interpreter that a trade occurred on this bar (for bar.closed journal events)
    if (opts.barHadTradeRef) opts.barHadTradeRef.current = true;
  }
  opts.auditSinkRef?.current?.({
    kind: 'trade.requested',
    orderId: opts.auditOrderId,
    symbol: opts.symbol,
    side: opts.side,
    qty: cleanNumber(opts.qty ?? 0),
    orderType: opts.orderType,
    limitPrice: opts.limitPrice,
    stopPrice: opts.stopPrice,
    bar: barSnap,
  });
}

/** Emit trade.rejected to the Run Journal + audit sink (strategy-visible
 * rejections: validation, sizing, risk). */
function emitTradeRejected(opts: {
  side: string;
  qty: number | undefined;
  symbol: string;
  orderType: string;
  reason: string;
  auditOrderId: string;
  runLogger?: RunLogger | null;
  auditSinkRef?: { current: AuditSinkFn | null };
}): void {
  opts.runLogger?.emit('trade.rejected', 'WARN', 'strategy', {
    side: opts.side.toUpperCase(),
    qty: opts.qty ?? null,
    symbol: opts.symbol,
    type: opts.orderType,
    reason: opts.reason,
  });
  opts.auditSinkRef?.current?.({
    kind: 'trade.rejected',
    orderId: opts.auditOrderId,
    symbol: opts.symbol,
    side: opts.side,
    qty: cleanNumber(opts.qty ?? 0),
    orderType: opts.orderType,
    reason: opts.reason,
  });
}

/** Emit trade.order_placed to the audit sink. Keys with undefined values are
 * dropped by JSON serialization, so close orders (no limit/stop/SL/TP) and sim
 * placements (no positionId/avgFillPrice) stay byte-identical. */
function emitOrderPlaced(auditSinkRef: { current: AuditSinkFn | null } | undefined, opts: {
  brokerOrderId: string;
  clientOrderId: string;
  symbol: string;
  side: string;
  qty: number;
  orderType: string;
  status: string;
  limitPrice?: number;
  stopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  positionId?: string;
  filledQty?: number;
  avgFillPrice?: number;
}): void {
  auditSinkRef?.current?.({
    kind: 'trade.order_placed',
    brokerOrderId: opts.brokerOrderId,
    clientOrderId: opts.clientOrderId,
    symbol: opts.symbol,
    side: opts.side,
    qty: opts.qty,
    orderType: opts.orderType,
    status: opts.status,
    limitPrice: opts.limitPrice,
    stopPrice: opts.stopPrice,
    stopLoss: opts.stopLoss,
    takeProfit: opts.takeProfit,
    positionId: opts.positionId,
    filledQty: opts.filledQty,
    avgFillPrice: opts.avgFillPrice,
  });
}

/** Shape a canonical QSOrder as the wire BrokerOrder the enrichment event
 * reads, for brokers whose status response omits the optional raw payload. */
function canonicalOrderForEnrichment(o: QSOrder): BrokerOrder {
  return {
    id: o.brokerOrderId ?? o.id,
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    qty: o.qty,
    filledQty: o.filledQty,
    limitPrice: o.price ?? undefined,
    stopPrice: o.stopPrice ?? undefined,
    avgFillPrice: o.avgFillPrice ?? undefined,
    status: o.status as unknown as BrokerOrder['status'],
    timeInForce: o.timeInForce as unknown as BrokerOrder['timeInForce'],
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

/**
 * Post-placement verification probe. A 200 from order placement does NOT
 * guarantee the order is valid — the broker may internally reject it (SL/TP
 * distance, margin). MT5 resolves synchronously; Bruno settles asynchronously,
 * so the probe is the only place the true status/positionId appears.
 *
 * Returns the rejection reason when the broker rejected the order, else null.
 * Skipped entirely when the broker lacks getOrderStatus (SimBroker).
 */
async function probeOrderPlacement(
  broker: CanonicalBroker,
  auditSinkRef: { current: AuditSinkFn | null } | undefined,
  logFn: LogFn | undefined,
  opts: {
    orderId: string;
    clientOrderId: string;
    fallbackPositionId?: string;
    rejectSymbol: string;
    rejectQty: number;
    rejectOrderType: string;
    defaultRejectReason: string;
    /** 'order' | 'closePosition order' — log wording differs per operation. */
    rejectPrefix: string;
    /** 'post-placement' | 'closePosition post-placement'. */
    failPrefix: string;
  },
): Promise<string | null> {
  if (!broker.getOrderStatus) return null;
  // Brief delay to allow broker-side propagation (avoids 404 race).
  await new Promise(r => setTimeout(r, 50));
  try {
    const statusResult = await broker.getOrderStatus(opts.orderId);
    const qsOrder = statusResult?.order ?? null;
    // Recover the wire objects — QSOrder.rawBrokerPayload IS the original
    // BrokerOrder, so enrichment emits byte-identical wire payloads. When the
    // optional copy is absent, fall back to the canonical order (#167).
    const wireOrder = (qsOrder?.rawBrokerPayload ?? null) as BrokerOrder | null;
    const enrichmentOrder = wireOrder ?? (qsOrder ? canonicalOrderForEnrichment(qsOrder) : null);
    // Brokers that settle in their own vocabulary name the rejection on the wire
    // ('rejected'); a canonical gateway has already normalized it to
    // 'rejected_by_broker' and leaves the wire spelling absent. Matching only
    // the wire spelling reported every gateway-rejected order as a success.
    const rejected =
      qsOrder?.status === 'rejected_by_broker' || qsOrder?.status === 'rejected_by_risk' ||
      wireOrder?.status === 'rejected';
    if (qsOrder && rejected) {
      // Canonical first: the gateway maps the dealer error (code + text) onto
      // brokerErrors; broker-native wires only carry their numeric fields.
      const detail = qsOrder.brokerErrors?.[0];
      const errorCode = detail?.brokerCode != null ? Number(detail.brokerCode) : wireOrder?.errorCode;
      const rejectReason = wireOrder?.rejectReason;
      const errorDescription = detail?.brokerMessage ?? undefined;
      const reason = detail?.message
        || [errorCode, errorDescription].filter(v => v != null && v !== '').join(' ')
        || (rejectReason != null ? String(rejectReason) : null)
        || opts.defaultRejectReason;
      logFn?.(`[trade] ${opts.rejectPrefix} ${opts.orderId} rejected post-placement: ${reason}`, LogLevel.WARN, 'trade');
      auditSinkRef?.current?.({
        kind: 'trade.rejected',
        orderId: opts.orderId,
        symbol: opts.rejectSymbol,
        side: wireOrder?.side ?? qsOrder.side,
        qty: opts.rejectQty,
        orderType: opts.rejectOrderType,
        reason,
        errorCode: errorCode != null ? Number(errorCode) : undefined,
        brokerReason: rejectReason != null ? Number(rejectReason) : undefined,
        errorDescription,
      });
      return reason;
    }
    // Best-effort enrichment: the probe already paid the round-trip, so hand
    // the host whatever execution detail the broker has settled on. Brokers
    // that fill asynchronously (Bruno) surface status/positionId only here; if
    // nothing has landed yet the event is skipped and the persisted order
    // keeps its placement-time values.
    if (enrichmentOrder) {
      emitOrderStatusEnrichment(
        auditSinkRef,
        {
          order: enrichmentOrder,
          position: statusResult!.position?.rawBrokerPayload ?? undefined,
          deals: statusResult!.deals?.map(d => d.rawBrokerPayload ?? d) ?? undefined,
        },
        enrichmentOrder,
        opts.clientOrderId,
        opts.fallbackPositionId,
      );
    }
  } catch (e) {
    // Status check failed (network, timeout, 500). Log loudly — the order was
    // accepted (200) so callers still return success, but this must be visible.
    logFn?.(`[trade] ${opts.failPrefix} status check failed for order ${opts.orderId}: ${e instanceof Error ? e.message : String(e)}`, LogLevel.WARN, 'trade');
  }
  return null;
}


// ── Trade Builtins Factory ────────────────────────────────────────────────────────

export function getTradeBuiltins(broker: CanonicalBroker, runLoggerRef?: { current: RunLogger | null }, barHadTradeRef?: { current: boolean }, logFn?: LogFn, currentBarRef?: { current: Candle | null }, auditSinkRef?: { current: AuditSinkFn | null }, tradeContext?: TradeContext, isHistoricalBarRef?: HistoricalBarRef): BuiltinDef[] {
  const builtins: BuiltinDef[] = [];

  // Orders may omit symbol: default to the deployment's resolved symbol so a
  // multi-broker script never hardcodes the wrong instrument. An explicit
  // symbol in the script still wins. With neither present, validation below
  // fails loudly (convenience orders) or the broker rejects the empty symbol.
  function applyDefaultSymbol(fields: Record<string, QSValue>): void {
    const sym = fields['symbol'];
    const missing = !sym || (typeof sym === 'object' && sym.kind === 'null');
    if (missing && tradeContext?.symbol) {
      fields['symbol'] = qsString(tradeContext.symbol);
    }
  }

  // Validate required convenience-order fields (symbol, qty or size).
  // Logs a visible ERROR so the user sees it even without awaiting the result.
  function validateConvenienceFields(fields: Record<string, QSValue>, method: string): string | null {
    const missing: string[] = [];
    const symbol = fields['symbol'];
    if (!symbol || (typeof symbol === 'object' && symbol.kind === 'null')) missing.push('symbol');
    // Accept either qty or size
    const qty = fields['qty'];
    const size = fields['size'];
    const hasQty = qty && qty.kind !== 'null';
    const hasSize = size && size.kind === 'object';
    if (!hasQty && !hasSize) missing.push('qty or size');
    if (missing.length > 0) {
      const msg = `trade.${method}() missing required field(s): ${missing.join(', ')}`;
      logFn?.(msg, LogLevel.ERROR, 'trade');
      return msg;
    }
    return null;
  }

  // Single dispatch point for order placement — mode-agnostic. The
  // CanonicalBroker (SimBroker in backtest/forwardtest, LiveBrokerAdapter in
  // live) owns size resolution, validation, risk checks, and dispatch; this
  // closure owns the historical-bar guard, reason/tags metadata defaults, and
  // all journal/audit emission.
  async function dispatchRequest(
    req: QSOrderRequest,
    meta: JournalMeta,
  ): Promise<QSValue> {
    const histRejection = historicalBarRejection(isHistoricalBarRef, `${req.side} ${req.symbol}`, logFn);
    if (histRejection) return histRejection;

    // Attach strategy-supplied reason and tags to order metadata. Brokers that
    // persist order metadata (e.g. Bruno JSONB) carry the explanation on the
    // order and its deals/position; adapters without metadata support simply
    // drop it. Explicit metadata.reason/metadata.tags from the script take
    // precedence.
    if (meta.reason) req.metadata = { reason: meta.reason, ...req.metadata };
    // tags: object form (req.tags) wins over the documented array form (meta.tags)
    const orderTags = req.tags ?? (meta.tags.length > 0 ? meta.tags : undefined);
    if (orderTags) req.metadata = { tags: orderTags, ...req.metadata };

    const result = await broker.createOrder(req);

    if (!result.success) {
      const code = result.error?.code ?? 'BROKER_ERROR';
      // Emit trade.rejected for strategy-visible rejections (validation,
      // sizing, risk, invalid stops). Transport failures (BROKER_ERROR) and
      // emergency stops (KILL_SWITCH/HALTED) surface only through the
      // returned error result — matching the pre-refactor emission in both
      // modes.
      if (code === 'VALIDATION_ERROR' || code === 'REJECTED' || code === 'INVALID_STOP') {
        emitTradeRejected({
          side: req.side,
          qty: req.qty,
          symbol: req.symbol,
          orderType: req.type,
          reason: result.error?.message ?? 'Unknown broker error',
          auditOrderId: req.clientOrderId ?? '',
          runLogger: runLoggerRef?.current,
          auditSinkRef,
        });
      }
      return qsTradeResultToQSValue(result);
    }

    emitTradeRequested({
      side: req.side,
      qty: req.qty,
      symbol: req.symbol,
      orderType: req.type,
      price: req.price ?? null,
      comment: req.comment,
      meta,
      auditOrderId: req.clientOrderId ?? '',
      limitPrice: req.price,
      stopPrice: req.stopPrice,
      runLogger: runLoggerRef?.current,
      barHadTradeRef,
      currentBarRef,
      auditSinkRef,
    });

    emitOrderPlaced(auditSinkRef, {
      brokerOrderId: result.orderId ?? '',
      clientOrderId: req.clientOrderId ?? '',
      symbol: result.symbol ?? req.symbol,
      side: result.side ?? req.side,
      qty: cleanNumber(req.qty ?? 0),
      orderType: result.type ?? req.type,
      status: result.status ?? 'pending',
      limitPrice: result.price ?? req.price,
      stopPrice: result.stopPrice ?? req.stopPrice,
      stopLoss: req.stopLoss,
      takeProfit: req.takeProfit,
      positionId: result.positionId,
      filledQty: result.filledQty,
      avgFillPrice: result.avgFillPrice,
    });

    // Post-placement verification — a 200 from the broker does NOT guarantee
    // the order is valid (SL/TP distance, margin). SimBroker has no
    // getOrderStatus, so the probe is live-only.
    if (result.orderId) {
      const rejection = await probeOrderPlacement(broker, auditSinkRef, logFn, {
        orderId: result.orderId,
        clientOrderId: req.clientOrderId ?? '',
        rejectSymbol: result.symbol ?? req.symbol,
        rejectQty: result.qty ?? cleanNumber(req.qty ?? 0),
        rejectOrderType: result.type ?? req.type,
        defaultRejectReason: 'Order rejected by broker',
        rejectPrefix: 'order',
        failPrefix: 'post-placement',
      });
      if (rejection) return errorResult('REJECTED', rejection);
      // The placement response reported the rejection but the probe could not
      // confirm it (Bruno's first status read can transiently 404/500, or the
      // status is still settling). Without this the order would be returned to
      // the strategy as a success with no audit trace of the rejection.
      const placementStatus = result.status;
      if (placementStatus === 'rejected' || placementStatus === 'rejected_by_broker' || placementStatus === 'rejected_by_risk') {
        const reason = `Broker reported ${placementStatus}`;
        emitTradeRejected({
          side: req.side,
          qty: req.qty,
          symbol: req.symbol,
          orderType: req.type,
          reason,
          auditOrderId: result.orderId,
          runLogger: runLoggerRef?.current,
          auditSinkRef,
        });
        return errorResult('REJECTED', reason);
      }
    }

    logFn?.(`[trade] order ${result.orderId} (${req.type}) placed`, LogLevel.DEBUG, 'trade');
    return qsTradeResultToQSValue(result);
  }

  // ── Order Placement ───────────────────────────────────────────────────────────

  // trade.createOrder({symbol, side, type, qty, price, stopLoss, takeProfit, ...})
  builtins.push({
    name: 'createOrder', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const req = parseCanonicalRequest(fields);
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // trade.buy({symbol, qty, stopLoss, takeProfit, comment, ...})
  builtins.push({
    name: 'buy', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const err = validateConvenienceFields(fields, 'buy');
      if (err) return errorResult('INVALID_PARAM', err);
      const req = parseConvenienceRequest(fields, 'buy', 'market');
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // trade.sell({symbol, qty, stopLoss, takeProfit, comment, ...})
  builtins.push({
    name: 'sell', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const err = validateConvenienceFields(fields, 'sell');
      if (err) return errorResult('INVALID_PARAM', err);
      const req = parseConvenienceRequest(fields, 'sell', 'market');
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // trade.buyLimit({symbol, qty, price, stopLoss, takeProfit, comment, ...})
  builtins.push({
    name: 'buyLimit', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const err = validateConvenienceFields(fields, 'buyLimit');
      if (err) return errorResult('INVALID_PARAM', err);
      const req = parseConvenienceRequest(fields, 'buy', 'limit');
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // trade.sellLimit({symbol, qty, price, stopLoss, takeProfit, comment, ...})
  builtins.push({
    name: 'sellLimit', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const err = validateConvenienceFields(fields, 'sellLimit');
      if (err) return errorResult('INVALID_PARAM', err);
      const req = parseConvenienceRequest(fields, 'sell', 'limit');
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // trade.buyStop({symbol, qty, stopPrice, stopLoss, takeProfit, ...})
  builtins.push({
    name: 'buyStop', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const err = validateConvenienceFields(fields, 'buyStop');
      if (err) return errorResult('INVALID_PARAM', err);
      const req = parseConvenienceRequest(fields, 'buy', 'stop');
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // trade.sellStop({symbol, qty, stopPrice, stopLoss, takeProfit, ...})
  builtins.push({
    name: 'sellStop', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      applyDefaultSymbol(fields);
      const err = validateConvenienceFields(fields, 'sellStop');
      if (err) return errorResult('INVALID_PARAM', err);
      const req = parseConvenienceRequest(fields, 'sell', 'stop');
      const meta = extractJournalMeta(fields);
      return dispatchRequest(req, meta);
    },
  });

  // ── Order Management ──────────────────────────────────────────────────────────

  // trade.modifyOrder({orderId, qty, price, stopPrice})
  builtins.push({
    name: 'modifyOrder', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      const orderId = strVal(fields.orderId);
      if (!orderId) return errorResult('INVALID_PARAM', 'orderId is required');

      const histRejection = historicalBarRejection(isHistoricalBarRef, `modifyOrder ${orderId}`, logFn);
      if (histRejection) return histRejection;

      let result: QSTradeResult;
      try {
        result = await broker.modifyOrder({
          orderId,
          qty: numVal(fields.qty),
          price: numVal(fields.price),
          stopPrice: numVal(fields.stopPrice),
          stopLoss: numVal(fields.stopLoss),
          takeProfit: numVal(fields.takeProfit),
        });
      } catch (e) {
        // An unknown trade outcome must reach the host, not become a false
        // "failed" result: the order may exist, and a script told it failed
        // trades on a position it does not have.
        // (docs/adr/0013-no-retry-on-unknown-trade-outcome.md)
        if (e instanceof QuantScriptTradeOutcomeUnknownError) throw e;
        return errorResult('BROKER_ERROR', e instanceof Error ? e.message : String(e));
      }
      return qsTradeResultToQSValue(result);
    },
  });

  // trade.cancelOrder({orderId})
  builtins.push({
    name: 'cancelOrder', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    argExample: '{ orderId }',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      const orderId = strVal(fields.orderId);
      if (!orderId) return errorResult('INVALID_PARAM', 'orderId is required');

      const histRejection = historicalBarRejection(isHistoricalBarRef, `cancelOrder ${orderId}`, logFn);
      if (histRejection) return histRejection;

      let result: QSTradeResult;
      try {
        result = await broker.cancelOrder({ orderId });
      } catch (e) {
        // An unknown trade outcome must reach the host, not become a false
        // "failed" result: the order may exist, and a script told it failed
        // trades on a position it does not have.
        // (docs/adr/0013-no-retry-on-unknown-trade-outcome.md)
        if (e instanceof QuantScriptTradeOutcomeUnknownError) throw e;
        return errorResult('BROKER_ERROR', e instanceof Error ? e.message : String(e));
      }
      return qsTradeResultToQSValue(result);
    },
  });

  // trade.orderStatus(orderId) → { status, errorCode, rejectReason, ... }
  builtins.push({
    name: 'orderStatus', namespace: 'trade',
    params: ['orderId'],
    handler: async (args) => {
      const orderId = strVal(args[0]);
      if (!orderId) return errorResult('INVALID_PARAM', 'orderId is required');
      if (broker.id === 'sim') return errorResult('NOT_SUPPORTED', 'Sim broker does not support getOrderStatus');
      if (!broker.getOrderStatus) return errorResult('NOT_SUPPORTED', 'Broker does not support getOrderStatus');

      try {
        const result = await broker.getOrderStatus(orderId);
        if (!result) return errorResult('NOT_FOUND', `Order ${orderId} not found`);

        // Wire-level fields (status, errorCode, rejectReason, positionId) come
        // from the raw broker payload — scripts see the broker's own
        // vocabulary, exactly as before the canonical refactor.
        const wire = (result.order.rawBrokerPayload ?? {}) as Record<string, any>;
        const fields = new Map<string, QSValue>();
        fields.set('orderId', qsString(result.order.id));
        fields.set('status', qsString(wire.status ?? result.order.status));
        fields.set('symbol', qsString(result.order.symbol));
        fields.set('side', qsString(result.order.side));
        fields.set('type', qsString(result.order.type));
        fields.set('filledQty', qsNumber(result.order.filledQty));
        fields.set('errorCode', wire.errorCode != null ? qsNumber(wire.errorCode) : qsNull());
        fields.set('rejectReason', wire.rejectReason != null ? qsNumber(wire.rejectReason) : qsNull());
        fields.set('positionId', wire.positionId ? qsString(wire.positionId) : qsNull());
        fields.set('comment', result.order.comment ? qsString(result.order.comment) : qsNull());
        if (result.position) {
          fields.set('positionId', qsString(result.position.id));
        }
        return { kind: 'object', fields };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return errorResult('BROKER_ERROR', msg);
      }
    },
  });

  // trade.closePosition({positionId, qty, reason, tags})
  builtins.push({
    name: 'closePosition', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      const positionId = strVal(fields.positionId);
      if (!positionId) return errorResult('INVALID_PARAM', 'positionId is required');
      // size is entry-order vocabulary; closePosition takes qty in base units.
      // Reject loudly rather than silently ignoring it and closing 100%.
      const sizeVal = fields.size;
      if (sizeVal != null && sizeVal.kind !== 'null') {
        return errorResult('INVALID_PARAM', 'closePosition does not support size — use qty (base units)');
      }

      const histRejection = historicalBarRejection(isHistoricalBarRef, `closePosition ${positionId}`, logFn);
      if (histRejection) return histRejection;

      // Look up position for qty and side determination — best-effort: on
      // fetch failure the close proceeds with whatever the script supplied.
      let positions: QSPosition[] = [];
      try {
        positions = await broker.positions();
      } catch (e) {
        logFn?.(`[trade] closePosition position fetch failed: ${e instanceof Error ? e.message : e}`, LogLevel.WARN, 'trade');
      }
      const pos = positions.find(p => p.id === positionId);
      // Full close only when qty is omitted/null. An explicit qty <= 0 (e.g. a
      // sizing calc that rounded down to 0) must not silently flatten 100%.
      const qtyVal = fields.qty;
      let qty = numVal(qtyVal);
      if (qtyVal != null && qtyVal.kind !== 'null' && (qty == null || qty <= 0)) {
        return errorResult('INVALID_PARAM', 'closePosition qty must be a number > 0 — omit qty to close the full position');
      }
      if (qty == null) qty = pos?.qty;
      // Close side is opposite of position direction: buy→sell, sell→buy
      const closeSide = pos?.side === 'buy' ? 'sell' : 'buy';
      // Audit symbol: the position's actual broker symbol — NOT tradeContext.symbol,
      // which is the data-feed symbol and may differ from the traded symbol
      // (e.g. candles on XAUUSD, trades on XAUUSD.ibs).
      const closeSymbol = pos?.symbol ?? tradeContext?.symbol ?? 'unknown';
      const closeMeta = extractJournalMeta(fields);

      emitTradeRequested({
        side: closeSide,
        qty,
        symbol: closeSymbol,
        orderType: 'market',
        meta: closeMeta,
        auditOrderId: '',
        runLogger: runLoggerRef?.current,
        barHadTradeRef,
        currentBarRef,
        auditSinkRef,
      });

      let result: QSTradeResult;
      try {
        result = await broker.closePosition({
          positionId,
          qty,
          reason: closeMeta.reason || undefined,
          tags: closeMeta.tags.length > 0 ? closeMeta.tags : undefined,
        });
      } catch (e) {
        // An unknown trade outcome must reach the host, not become a false
        // "failed" result: the order may exist, and a script told it failed
        // trades on a position it does not have.
        // (docs/adr/0013-no-retry-on-unknown-trade-outcome.md)
        if (e instanceof QuantScriptTradeOutcomeUnknownError) throw e;
        return errorResult('BROKER_ERROR', e instanceof Error ? e.message : String(e));
      }
      if (!result.success) return qsTradeResultToQSValue(result);

      // SimBroker closes return no orderId — order_placed/probe only apply when
      // the broker actually produced a close order.
      if (result.orderId) {
        emitOrderPlaced(auditSinkRef, {
          brokerOrderId: result.orderId,
          clientOrderId: '',
          symbol: closeSymbol,
          side: result.side ?? closeSide,
          qty: cleanNumber(qty ?? 0),
          orderType: 'market',
          status: result.status ?? 'pending',
          // A close order belongs to the position it closes by definition, so the
          // script-supplied positionId is a safe fallback for adapters that do not
          // echo it back — this links close rows to their position for every broker.
          positionId: result.positionId ?? positionId,
          filledQty: result.filledQty,
          avgFillPrice: result.avgFillPrice,
        });

        const rejection = await probeOrderPlacement(broker, auditSinkRef, logFn, {
          orderId: result.orderId,
          clientOrderId: '',
          fallbackPositionId: positionId,
          rejectSymbol: closeSymbol,
          rejectQty: cleanNumber(qty ?? 0),
          rejectOrderType: 'market',
          defaultRejectReason: 'Close order rejected by broker',
          rejectPrefix: 'closePosition order',
          failPrefix: 'closePosition post-placement',
        });
        if (rejection) return errorResult('REJECTED', rejection);
        // Placement response reported a terminal rejection the probe could not
        // confirm (e.g. the follow-up status read failed) — same rule as entry orders.
        const placementStatus = result.status;
        if (placementStatus === 'rejected' || placementStatus === 'rejected_by_broker' || placementStatus === 'rejected_by_risk') {
          const reason = `Broker reported ${placementStatus}`;
          emitTradeRejected({
            side: result.side ?? closeSide,
            qty: cleanNumber(qty ?? 0),
            symbol: closeSymbol,
            orderType: 'market',
            reason,
            auditOrderId: result.orderId,
            runLogger: runLoggerRef?.current,
            auditSinkRef,
          });
          return errorResult('REJECTED', reason);
        }
      }

      return qsTradeResultToQSValue(result);
    },
  });

  // trade.modifyPosition({positionId, stopLoss, takeProfit})
  builtins.push({
    name: 'modifyPosition', namespace: 'trade',
    params: ['params'],
    argStyle: 'object',
    handler: async (args) => {
      const fields = extractObjectFields(args[0] ?? qsNull());
      const positionId = strVal(fields.positionId);
      if (!positionId) return errorResult('INVALID_PARAM', 'positionId is required');

      const histRejection = historicalBarRejection(isHistoricalBarRef, `modifyPosition ${positionId}`, logFn);
      if (histRejection) return histRejection;

      const sl = numVal(fields.stopLoss);
      const tp = numVal(fields.takeProfit);
      let result: QSTradeResult;
      try {
        result = await broker.modifyPosition({ positionId, stopLoss: sl, takeProfit: tp });
      } catch (e) {
        // An unknown trade outcome must reach the host, not become a false
        // "failed" result: the order may exist, and a script told it failed
        // trades on a position it does not have.
        // (docs/adr/0013-no-retry-on-unknown-trade-outcome.md)
        if (e instanceof QuantScriptTradeOutcomeUnknownError) throw e;
        return errorResult('BROKER_ERROR', e instanceof Error ? e.message : String(e));
      }
      return qsTradeResultToQSValue(result);
    },
  });

  // ── Bulk Operations ───────────────────────────────────────────────────────────
  // Best-effort loops over collections from trade.orders()/trade.positions().
  // Each item is routed through the identical single-op builtin handler, so
  // kill-switch, historical-bar guard, journal meta, and audit events apply
  // exactly as they do for individual calls. Failures are logged and counted;
  // HISTORICAL_BAR rejections are expected replay artifacts — silently skipped,
  // not counted — which removes per-call guards from strategy code.

  const cancelOrderHandler = builtins.find(b => b.namespace === 'trade' && b.name === 'cancelOrder')!.handler;
  const closePositionHandler = builtins.find(b => b.namespace === 'trade' && b.name === 'closePosition')!.handler;

  // trade.cancelAll(orders) → { success, cancelled, cancelFailed }
  builtins.push({
    name: 'cancelAll', namespace: 'trade',
    params: ['orders'],
    handler: async (args, ctx) => {
      const ids = extractEntityIds(args[0], 'cancelAll');
      let cancelled = 0;
      let cancelFailed = 0;
      for (const orderId of ids) {
        const argFields = new Map<string, QSValue>();
        argFields.set('orderId', qsString(orderId));
        const result = await cancelOrderHandler([{ kind: 'object', fields: argFields }], ctx);
        if (resultSuccess(result)) { cancelled++; continue; }
        if (resultErrorCode(result) === 'HISTORICAL_BAR') continue;
        cancelFailed++;
        logFn?.(`[trade] cancelAll: cancel failed ord=${orderId}: ${resultErrorCode(result)}`, LogLevel.ERROR, 'trade');
      }
      const extra = new Map<string, QSValue>();
      extra.set('cancelled', qsNumber(cancelled));
      extra.set('cancelFailed', qsNumber(cancelFailed));
      return successResult(extra);
    },
  });

  // trade.closeAll(positions, { reason?, tags? }?) → { success, closed, closeFailed }
  builtins.push({
    name: 'closeAll', namespace: 'trade',
    params: ['positions', 'meta'],
    handler: async (args, ctx) => {
      const ids = extractEntityIds(args[0], 'closeAll');
      const metaFields = extractObjectFields(args[1]);
      let closed = 0;
      let closeFailed = 0;
      for (const positionId of ids) {
        const argFields = new Map<string, QSValue>();
        argFields.set('positionId', qsString(positionId));
        if (metaFields.reason) argFields.set('reason', metaFields.reason);
        if (metaFields.tags) argFields.set('tags', metaFields.tags);
        const result = await closePositionHandler([{ kind: 'object', fields: argFields }], ctx);
        if (resultSuccess(result)) { closed++; continue; }
        if (resultErrorCode(result) === 'HISTORICAL_BAR') continue;
        closeFailed++;
        logFn?.(`[trade] closeAll: close failed pos=${positionId}: ${resultErrorCode(result)}`, LogLevel.ERROR, 'trade');
      }
      const extra = new Map<string, QSValue>();
      extra.set('closed', qsNumber(closed));
      extra.set('closeFailed', qsNumber(closeFailed));
      return successResult(extra);
    },
  });

  // ── Introspection (array-returning, CCXT-style) ────────────────────────────────
  // Laziness is preserved by the adapters: live pulls through the
  // BrokerIntrospection cache (one broker fetch per execution cycle,
  // invalidated by mutations) and broker fetch failures throw — never a silent
  // []. In backtest/forwardtest SimBroker reads the SimEngine directly.
  //
  // Namespace note: account/positions/orders/fills are strategy-scoped
  // introspection and are deprecated here in favor of the strategy.*
  // equivalents (see builtins/strategy.ts). They remain fully functional
  // aliases during the deprecation cycle.

  // trade.positions(filter?) → Position[]
  // Optional filter: { tag?, symbol?, side? } — all fields ANDed; `tag` is a
  // comment-prefix match. Zero args returns all owned positions (unchanged).
  builtins.push({
    name: 'positions', namespace: 'trade',
    deprecated: 'Use strategy.positions() for strategy-scoped introspection.',
    params: ['filter'],
    handler: async (args) => {
      const filter = parseEntityFilter(args[0], 'positions');
      const all = await broker.positions();
      const items = filter ? filterPositions(all, filter) : all;
      return { kind: 'array', values: items.map(qsPositionToQSValue) };
    },
  });

  // trade.orders(filter?) → Order[]
  // Optional filter: { tag?, symbol?, side?, type?, includeTerminal? }. When a
  // filter is passed, terminal statuses (filled/cancelled/canceled/rejected/
  // expired) are excluded by default — working orders are the safe default for
  // order-management logic. Zero args returns everything (unchanged).
  builtins.push({
    name: 'orders', namespace: 'trade',
    deprecated: 'Use strategy.orders() for strategy-scoped introspection.',
    params: ['filter'],
    handler: async (args) => {
      const filter = parseEntityFilter(args[0], 'orders');
      const all = await broker.orders();
      const items = filter ? filterOrders(all, filter) : all;
      return { kind: 'array', values: items.map(qsOrderToQSValue) };
    },
  });

  // trade.fills() → Fill[]
  builtins.push({
    name: 'fills', namespace: 'trade',
    deprecated: 'Use strategy.fills() for strategy-scoped introspection.',
    params: [],
    handler: async () => {
      return { kind: 'array', values: (await broker.fills()).map(qsFillToQSValue) };
    },
  });

  // ── Forming Bar / Live Price Introspection ──────────────────────────────────────

  // trade.formingCandle(symbol?) → forming bar object or null
  builtins.push({
    name: 'formingCandle', namespace: 'trade',
    params: ['symbol'],
    handler: async (args) => {
      const symbol = args.length > 0 ? strVal(args[0]) : undefined;
      const bar = await broker.formingCandle(symbol);
      if (!bar) return qsNull();
      const displaySymbol = symbol ?? tradeContext?.symbol ?? '';
      const fields = new Map<string, QSValue>();
      fields.set('time', qsNumber(bar.time));
      fields.set('open', qsNumber(bar.open));
      fields.set('high', qsNumber(bar.high));
      fields.set('low', qsNumber(bar.low));
      fields.set('close', qsNumber(bar.close));
      fields.set('volume', bar.volume != null ? qsNumber(bar.volume) : qsNull());
      fields.set('incomplete', qsBool(true));
      fields.set('symbol', qsString(displaySymbol));
      return { kind: 'object', fields };
    },
  });

  // trade.last(symbol?) → number (forming bar close, fallback to quotes)
  builtins.push({
    name: 'last', namespace: 'trade',
    params: ['symbol'],
    handler: async (args) => {
      const symbol = args.length > 0 ? strVal(args[0]) : undefined;
      const bar = await broker.formingCandle(symbol);
      if (bar) return qsNumber(bar.close);
      const q = await broker.quotes(symbol);
      return qsNumber(q.last);
    },
  });

  // trade.bid(symbol?) → number
  builtins.push({
    name: 'bid', namespace: 'trade',
    params: ['symbol'],
    handler: async (args) => {
      const symbol = args.length > 0 ? strVal(args[0]) : undefined;
      const q = await broker.quotes(symbol);
      return qsNumber(q.bid);
    },
  });

  // trade.ask(symbol?) → number
  builtins.push({
    name: 'ask', namespace: 'trade',
    params: ['symbol'],
    handler: async (args) => {
      const symbol = args.length > 0 ? strVal(args[0]) : undefined;
      const q = await broker.quotes(symbol);
      return qsNumber(q.ask);
    },
  });


  // ── Account & Symbol Info ──────────────────────────────────────────────────────

  // trade.account() → AccountInfo object
  builtins.push({
    name: 'account', namespace: 'trade',
    deprecated: 'Use strategy.account() for the strategy-scoped (virtual account) view.',
    params: [],
    handler: async () => {
      const view = await broker.account();
      return view ? qsAccountViewToQSValue(view) : qsNull();
    },
  });

  // trade.symbolInfo(symbol?) → InstrumentInfo object
  // Symbol resolution matches order placement: explicit arg -> tradeContext
  // symbol -> broker default symbol (set from the strategy's series). When
  // nothing resolves, return null and warn — never a generic-instrument view.
  builtins.push({
    name: 'symbolInfo', namespace: 'trade',
    params: ['symbol'],
    handler: async (args) => {
      const sym = strVal(args[0]) || tradeContext?.symbol || '';
      const info = await broker.symbolInfo(sym);
      if (!info || (!sym && !info.symbol)) {
        logFn?.(`[trade] symbolInfo: no symbol context (pass an explicit symbol) — returning null`, LogLevel.WARN, 'trade');
        return qsNull();
      }
      return qsSymbolInfoViewToQSValue(info);
    },
  });

  // trade.contractSize(symbol?) → number | null
  // Contract size for the symbol (defaults to the strategy symbol). Returns
  // null when symbolInfo is unavailable — no silent 1.0 default, so strategies
  // must handle the gap explicitly (fail-loud).
  builtins.push({
    name: 'contractSize', namespace: 'trade',
    params: ['symbol'],
    handler: async (args) => {
      const symbol = strVal(args[0]) || tradeContext?.symbol || '';
      const info = await broker.symbolInfo(symbol);
      if (!info || (!symbol && !info.symbol)) {
        logFn?.(`[trade] contractSize: symbolInfo unavailable for '${symbol || '(no symbol context)'}' — returning null`, LogLevel.WARN, 'trade');
        return qsNull();
      }
      return qsNumber(info.contractSize);
    },
  });

  // ── Capabilities & Instruments ─────────────────────────────────────────────────

  // trade.capabilities() → BrokerCapabilities as QSValue object
  builtins.push({
    name: 'capabilities', namespace: 'trade',
    params: [],
    handler: () => {
      const caps = broker.capabilities();
      const fields = new Map<string, QSValue>();
      for (const [k, v] of Object.entries(caps)) {
        fields.set(k, qsBool(v));
      }
      return { kind: 'object', fields };
    },
  });

  // trade.instruments() → InstrumentInfo[] as QSValue array
  builtins.push({
    name: 'instruments', namespace: 'trade',
    params: [],
    handler: async () => {
      const infos = await broker.instruments();
      return { kind: 'array', values: infos.map(qsSymbolInfoViewToQSValue) };
    },
  });

  return builtins;
}

// ── Risk Builtins (risk.*) ──────────────────────────────────────────────────────
// All risk management builtins live under the risk.* namespace, organised into
// sub-namespaces that mirror RiskGuard's four control categories:
//   risk.trade.*      — per-order validation
//   risk.portfolio.*  — aggregate exposure, drawdown, losses, concentration
//   risk.protection.* — circuit breakers, rate limits, emergency halt
//   risk.require.*    — broker/account suitability (reserved, no functions yet)
// Layer 1 (engine): script-level risk constraints enforced in SimEngine backtest.
// Layer 2 (RiskGuard): Application-level circuit breakers for live mode.

function resolveRiskDirection(cv: QSValue | undefined): Direction {
  const s = strVal(cv, 'buy');
  return s === 'sell' ? 'sell' : 'buy';
}

export function getRiskBuiltins(engine: IRiskManagement, riskGuard?: RiskGuardLike): BuiltinDef[] {
  const builtins: BuiltinDef[] = [];

  // ── risk.trade.* — Per-order validation ─────────────────────────────────────

  // risk.trade.allowEntryIn(direction, value, type)
  builtins.push({
    name: 'trade.allowEntryIn', namespace: 'risk',
    params: ['direction', 'value', 'type'],
    handler: (args) => {
      const direction = resolveRiskDirection(args[0]);
      const value = numVal(args[1]) ?? 0;
      const typeStr = strVal(args[2], 'cash');
      const valueType: RiskValueType = typeStr === 'percent_of_equity' ? 'percent_of_equity' : 'cash';
      engine.setRiskAllowEntryIn(direction, value, valueType);
      return qsNull();
    },
  });

  // risk.trade.maxOrderQty(value)
  builtins.push({
    name: 'trade.maxOrderQty', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxOrderQty: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.trade.maxLossPerTrade(value)
  builtins.push({
    name: 'trade.maxLossPerTrade', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxLossPerTrade: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // ── risk.portfolio.* — Aggregate exposure, drawdown, losses, concentration ──

  // risk.portfolio.maxDrawdown(value, type)
  builtins.push({
    name: 'portfolio.maxDrawdown', namespace: 'risk',
    params: ['value', 'type'],
    handler: (args) => {
      const value = numVal(args[0]) ?? 0;
      const typeStr = strVal(args[1], 'cash');
      const valueType: RiskValueType = typeStr === 'percent_of_equity' ? 'percent_of_equity' : 'cash';
      engine.setRiskMaxDrawdown(value, valueType);
      return qsNull();
    },
  });

  // risk.portfolio.maxIntradayFilledLoss(value, type)
  builtins.push({
    name: 'portfolio.maxIntradayFilledLoss', namespace: 'risk',
    params: ['value', 'type'],
    handler: (args) => {
      const value = numVal(args[0]) ?? 0;
      const typeStr = strVal(args[1], 'cash');
      const valueType: RiskValueType = typeStr === 'percent_of_equity' ? 'percent_of_equity' : 'cash';
      engine.setRiskMaxIntradayFilledLoss(value, valueType);
      return qsNull();
    },
  });

  // risk.portfolio.maxIntradayLoss(value, type)
  builtins.push({
    name: 'portfolio.maxIntradayLoss', namespace: 'risk',
    params: ['value', 'type'],
    handler: (args) => {
      const value = numVal(args[0]) ?? 0;
      const typeStr = strVal(args[1], 'cash');
      const valueType: RiskValueType = typeStr === 'percent_of_equity' ? 'percent_of_equity' : 'cash';
      engine.setRiskMaxIntradayLoss(value, valueType);
      return qsNull();
    },
  });

  // ── risk.protection.* — Circuit breakers, rate limits, emergency halt ───────

  // risk.protection.maxConsLossDays(value)
  builtins.push({
    name: 'protection.maxConsLossDays', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      const value = numVal(args[0]) ?? 0;
      engine.setRiskMaxConsLossDays(Math.round(value));
      return qsNull();
    },
  });

  // risk.protection.maxDailyOrders(value)
  builtins.push({
    name: 'protection.maxDailyOrders', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxDailyOrders: Math.round(numVal(args[0]) ?? 0) });
      return qsNull();
    },
  });

  // risk.protection.maxTradesPerDay(value)
  builtins.push({
    name: 'protection.maxTradesPerDay', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxTradesPerDay: Math.round(numVal(args[0]) ?? 0) });
      return qsNull();
    },
  });

  // risk.portfolio.dailyLossLimit(value)
  builtins.push({
    name: 'portfolio.dailyLossLimit', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ dailyLossLimit: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.portfolio.dailyProfitTarget(value)
  builtins.push({
    name: 'portfolio.dailyProfitTarget', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ dailyProfitTarget: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.portfolio.weeklyLossLimit(value)
  builtins.push({
    name: 'portfolio.weeklyLossLimit', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ weeklyLossLimit: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.protection.maxConsecutiveLosses(value)
  builtins.push({
    name: 'protection.maxConsecutiveLosses', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxConsecutiveLosses: Math.round(numVal(args[0]) ?? 0) });
      return qsNull();
    },
  });

  // risk.portfolio.maxPositions(value)
  builtins.push({
    name: 'portfolio.maxPositions', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxOpenPositions: Math.round(numVal(args[0]) ?? 0) });
      return qsNull();
    },
  });

  // risk.portfolio.minBalance(value)
  builtins.push({
    name: 'portfolio.minBalance', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ minBalance: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.portfolio.minEquity(value)
  builtins.push({
    name: 'portfolio.minEquity', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ minEquity: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.portfolio.maxMarginPct(value)
  builtins.push({
    name: 'portfolio.maxMarginPct', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxMarginPct: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.portfolio.maxPositionPct(value)
  builtins.push({
    name: 'portfolio.maxPositionPct', namespace: 'risk',
    params: ['value'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      riskGuard.updateConfig({ maxPositionPct: numVal(args[0]) ?? 0 });
      return qsNull();
    },
  });

  // risk.protection.killSwitch(enabled)
  builtins.push({
    name: 'protection.killSwitch', namespace: 'risk',
    params: ['enabled'],
    handler: (args) => {
      if (!riskGuard) return qsNull();
      const val = args[0];
      const enabled = val ? toBool(val) : false;
      riskGuard.updateConfig({ killSwitch: enabled });
      return qsNull();
    },
  });

  return builtins;
}

// ── Risk Indicator-Mode Stubs ───────────────────────────────────────────────────

const RISK_STUB_NAMES = [
  // risk.trade.*
  'trade.allowEntryIn', 'trade.maxOrderQty', 'trade.maxLossPerTrade',
  // risk.portfolio.*
  'portfolio.maxDrawdown', 'portfolio.maxIntradayFilledLoss', 'portfolio.maxIntradayLoss',
  'portfolio.dailyLossLimit', 'portfolio.dailyProfitTarget', 'portfolio.weeklyLossLimit',
  'portfolio.maxPositions', 'portfolio.minBalance', 'portfolio.minEquity',
  'portfolio.maxMarginPct', 'portfolio.maxPositionPct',
  // risk.protection.*
  'protection.maxConsLossDays', 'protection.maxDailyOrders', 'protection.maxTradesPerDay',
  'protection.maxConsecutiveLosses', 'protection.killSwitch',
] as const;

export function getRiskIndicatorStubs(logFn: (msg: string) => void): BuiltinDef[] {
  return RISK_STUB_NAMES.map(name => ({
    name,
    namespace: 'risk',
    params: [] as string[],
    // Warn-and-skip stubs accept anything — they must never throw.
    argStyle: 'mixed' as const,
    handler: ((_args, _ctx) => {
      logFn(`[WARN] risk.${name}() is not available in indicator mode`);
      return qsNull();
    }) as QSCallable,
  }));
}

// ── Indicator-Mode Stubs ─────────────────────────────────────────────────────────
// Warn-and-skip stubs for trade.* when no trading engine exists (indicator mode).

const TRADE_INDICATOR_STUB_NAMES = [
  'createOrder', 'buy', 'sell', 'buyLimit', 'sellLimit', 'buyStop', 'sellStop',
  'modifyOrder', 'cancelOrder', 'closePosition', 'modifyPosition',
  'cancelAll', 'closeAll',
  'positions', 'orders', 'fills', 'account', 'symbolInfo',
  'contractSize',
  'capabilities', 'instruments',
] as const;

export function getTradeIndicatorStubs(logFn: (msg: string) => void): BuiltinDef[] {
  return TRADE_INDICATOR_STUB_NAMES.map(name => ({
    name,
    namespace: 'trade',
    params: [] as string[],
    // Warn-and-skip stubs accept anything — they must never throw.
    argStyle: 'mixed' as const,
    handler: ((_args, _ctx) => {
      logFn(`[WARN] trade.${name}() is not available in indicator mode`);
      return qsNull();
    }) as QSCallable,
  }));
}
