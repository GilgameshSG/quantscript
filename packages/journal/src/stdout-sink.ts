// ── QuantScript — StdoutSink ─────────────────────────────────────────────────
// Formats RunEvents into human-readable lines and delegates to the existing
// logFn/stderrFn callbacks. Does NOT call console.log directly — this ensures
// the same sink works in both the playground (DOM console panel) and CLI.

import type { RunEvent, RunSink } from './types.ts';
import { LogLevel, type LogTag } from '@quantscript/data';
import { RUN_EVENT_LEVEL_RANK } from './types.ts';

// ── Level Mapping ────────────────────────────────────────────────────────────

/** Strip IEEE-754 noise (3788.6800000000003 → 3788.68) without losing real precision. */
function fmtNum(n: unknown): string {
  return typeof n === 'number' && Number.isFinite(n) ? String(Number(n.toPrecision(12))) : String(n);
}

/** Map RunEventLevel to the existing LogLevel enum. */
function toLogLevel(level: string): LogLevel {
  switch (level) {
    case 'DEBUG':  return LogLevel.DEBUG;
    case 'INFO':   return LogLevel.INFO;
    case 'NOTICE': return LogLevel.NOTICE;
    case 'WARN':   return LogLevel.WARN;
    case 'ERROR':  return LogLevel.ERROR;
    default:       return LogLevel.INFO;
  }
}

// ── StdoutSink ───────────────────────────────────────────────────────────────

/**
 * Formats RunEvents as readable one-liners and delegates to injected callbacks.
 *
 * In the playground: logFn appends to the DOM console panel.
 * In CLI: logFn writes to console.log / FrameModel.
 */
export class StdoutSink implements RunSink {
  private logFn: (msg: string, level: LogLevel, tag?: LogTag) => void;
  private stderrFn?: (msg: string) => void;

  constructor(
    logFn: (msg: string, level: LogLevel, tag?: LogTag) => void,
    stderrFn?: (msg: string) => void,
  ) {
    this.logFn = logFn;
    this.stderrFn = stderrFn;
  }

  write(event: RunEvent): void {
    // account.snapshot fires once per simulated day and its stdout line has no
    // data summary — echoing every snapshot floods the console on long
    // backtests. The JSONL sink still records every snapshot for parsers.
    if (event.type === 'account.snapshot') return;

    const line = this.format(event);
    // trade.requested and console.journal are high-volume machine-readable
    // events (per-bar reconcile / basket geometry in grid strategies) — demote
    // their console echo to DEBUG so default log levels stay readable. The JSONL
    // journal sink still records them at their original level for agents/scripts.
    const consoleQuiet = event.type === 'trade.requested' || event.type === 'console.journal';
    const level = consoleQuiet ? LogLevel.DEBUG : toLogLevel(event.level);

    // Errors go to stderr if available
    if (RUN_EVENT_LEVEL_RANK[event.level] >= RUN_EVENT_LEVEL_RANK.ERROR && this.stderrFn) {
      this.stderrFn(line);
    } else {
      this.logFn(line, level, 'status');
    }
  }

  // ── Formatting ─────────────────────────────────────────────────────────

  /**
   * Format a RunEvent into a human-readable one-liner.
   * Exposed for testing.
   */
  format(event: RunEvent): string {
    const parts: string[] = [];

    // Event type (padded for alignment)
    parts.push(padRight(event.type, 22));

    // Symbol + timeframe + mode context
    const ctx: string[] = [];
    if (event.symbol) ctx.push(event.symbol);
    if (event.timeframe) ctx.push(event.timeframe);
    if (event.mode) ctx.push(event.mode);
    if (ctx.length > 0) parts.push(ctx.join(' '));

    // Key data fields (event-type-specific summary)
    const summary = this.formatDataSummary(event.type, event.data);
    if (summary) parts.push(summary);

    return parts.join(' | ');
  }

  /**
   * Extract a short summary from the event data payload.
   * Keeps the stdout line useful but compact.
   */
  private formatDataSummary(type: string, data: Record<string, unknown>): string {
    switch (type) {
      case 'run.started': {
        const parts: string[] = [];
        if (data.symbol) parts.push(String(data.symbol));
        if (data.timeframe) parts.push(String(data.timeframe));
        return parts.length > 0 ? parts.join(' ') : '';
      }

      case 'run.summary': {
        const metrics = (data.metrics ?? {}) as Record<string, unknown>;
        const trades = metrics.totalTrades != null ? `${metrics.totalTrades} trades` : '';
        const pnl = metrics.netProfit != null ? `netProfit=${fmtNum(metrics.netProfit)}` : '';
        const equity = data.finalEquity != null ? `finalEquity=${fmtNum(data.finalEquity)}` : '';
        return [trades, pnl, equity].filter(Boolean).join(', ');
      }

      case 'run.ended': {
        const events = data.eventCount ?? '?';
        const errors = data.errorCount ?? 0;
        const trades = data.tradeCount ?? 0;
        return `${events} events, ${trades} trades, ${errors} errors`;
      }

      case 'trade.requested': {
        const side = data.side ?? '';
        const qty = data.qty != null ? String(data.qty) : '';
        const sym = data.symbol ?? '';
        const orderType = data.type ?? '';
        const price = data.price != null ? `@ ${fmtNum(data.price)}` : '';
        const reason = data.reason ? `"${data.reason}"` : '';
        const bits = [side, qty, sym, orderType, price].filter(Boolean);
        if (reason) bits.push(reason);
        // Include bar OHLCV summary if present
        if (data.bar && typeof data.bar === 'object') {
          const b = data.bar as Record<string, unknown>;
          bits.push(`| bar: O=${b.open} H=${b.high} L=${b.low} C=${b.close}`);
        }
        return bits.join(' ');
      }

      case 'trade.filled': {
        const side = data.side ?? '';
        // Standardized fields (qty/price/pnl) with legacy fallbacks (fillQty/avgFillPrice)
        const qty = data.qty ?? data.fillQty;
        const qtyStr = qty != null ? String(qty) : '';
        const sym = data.symbol ?? '';
        const price = data.price ?? data.avgFillPrice;
        const priceStr = price != null ? `@ ${fmtNum(price)}` : '';
        const pnl = data.pnl != null ? `pnl=${fmtNum(data.pnl)}` : '';
        const ids: string[] = [];
        if (data.orderId != null) ids.push(`entry: ${data.orderId}`);
        if (data.ticket != null) ids.push(`ticket: ${data.ticket}`);
        if (data.brokerOrderId) ids.push(`order: ${data.brokerOrderId}`);
        if (data.dealId) ids.push(`deal: ${data.dealId}`);
        if (data.positionId) ids.push(`pos: ${data.positionId}`);
        const idStr = ids.length > 0 ? `[${ids.join(', ')}]` : '';
        return `FILLED ${side} ${qtyStr} ${sym} ${priceStr} ${pnl} ${idStr}`.replace(/\s+/g, ' ').trim();
      }

      case 'trade.rejected': {
        const side = data.side ?? '';
        const qty = data.qty != null ? String(data.qty) : '';
        const sym = data.symbol ?? '';
        const orderType = data.orderType ?? '';
        const reason = data.reason ?? 'unknown';
        const parts = [`REJECTED ${side} ${qty} ${sym} ${orderType}`];
        if (data.brokerOrderId) parts.push(`[order: ${data.brokerOrderId}]`);
        if (data.errorCode != null) parts.push(`err=${data.errorCode}`);
        if (data.brokerReason != null) parts.push(`reason=${data.brokerReason}`);
        parts.push(`: ${reason}`);
        return parts.join(' ').trim();
      }

      case 'order.submitted': {
        const side = data.side ?? '';
        const qty = data.qty != null ? String(data.qty) : '';
        const orderType = data.orderType ?? '';
        return `${side} ${qty} ${orderType}`.trim();
      }

      case 'order.cancelled': {
        const orderId = data.orderId ? `"${data.orderId}"` : '';
        const count = data.cancelledCount != null ? `${data.cancelledCount} cancelled` : '';
        return [orderId, count].filter(Boolean).join(' ');
      }

      case 'order.rejected': {
        const reason = data.rejectReason ?? data.reason ?? 'unknown';
        return `reason: ${reason}`;
      }

      case 'position.opened':
      case 'position.updated':
      case 'position.closed': {
        const side = data.side ?? '';
        const qty = data.qty != null ? String(data.qty) : '';
        // Standardized `price` with legacy fallback `avgEntryPrice`
        const price = data.price ?? data.avgEntryPrice;
        const priceStr = price != null ? `@ ${fmtNum(price)}` : '';
        const pnl = data.pnl != null ? `pnl=${fmtNum(data.pnl)}` : '';
        const reason = data.reason ? `(${data.reason})` : '';
        return `${side} ${qty} ${priceStr} ${pnl} ${reason}`.replace(/\s+/g, ' ').trim();
      }

      case 'broker.sync': {
        const positions = data.positionCount != null ? `${data.positionCount} positions` : '';
        const balance = data.balance != null ? `balance=${data.balance}` : '';
        return [positions, balance].filter(Boolean).join(', ');
      }

      case 'broker.warning': {
        return data.message ? String(data.message) : '';
      }

      case 'console.journal': {
        return data.message ? String(data.message) : '';
      }

      case 'strategy.decision': {
        return data.message ? String(data.message) : '';
      }

      case 'error': {
        return data.message ? String(data.message) : '';
      }

      default:
        return '';
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function padRight(s: string, len: number): string {
  return s.length >= len ? s : s + ' '.repeat(len - s.length);
}
