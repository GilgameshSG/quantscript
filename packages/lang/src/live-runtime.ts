// ── QuantScript — Live Broker Runtime Contract ──────────────────────────────────
// The core language package is backtest-only: it never imports a live broker,
// canonical gateway, or tick-engine implementation. Harnesses that need live
// trading (strategy-do, CLI `run`) attach a runtime implementation from
// @quantscript/live-brokers via interpreter.attachLiveRuntime().
//
// This module defines the structural interfaces the interpreter and core
// builtins depend on. Implementations satisfy these shapes structurally, so the
// core never needs the concrete classes — the coupling is one-way (live-brokers
// depends on lang, never the reverse).

import type * as AST from './ast.ts';
import type { LiveWire } from './broker/live-wire.ts';
import type {
  BrokerAccountInfo,
  BrokerOrder,
  BrokerOrderStatusResult,
  BrokerPosition,
  BrokerTrade,
} from './broker/types.ts';
import type { RiskGuardConfig, LiveConfig } from './live/types.ts';
import type { LogLevel, LogTag } from './logger.ts';
import type { RunLogger } from '@quantscript/journal';
import type { ITradeEngine } from './trading/trade-engine.ts';
import type { CanonicalBroker } from '@quantscript/sim-broker';
import type { QuoteStreamAdapter } from '@quantscript/data';
import type { Candle } from './types.ts';
import type { TickEvent } from './tick-engine/types.ts';

// ── Structural Interfaces ──────────────────────────────────────────────────────

/** Minimal RiskGuard surface consumed by the core risk.* builtins. */
export interface RiskGuardLike {
  getConfig(): Readonly<RiskGuardConfig>;
  updateConfig(config: Partial<RiskGuardConfig>): void;
}

/** Read-only virtual-account surface consumed by harness code (strategy-do). */
export interface VirtualAccountLike {
  readonly allocatedCapital: number;
  readonly balance: number;
  readonly equity: number;
  readonly unrealizedPnl: number;
  readonly usedMargin: number;
  readonly freeMargin: number;
  readonly marginLevel: number;
  readonly realizedPnl: number;
  /** Rebuild balance from fills history (cold-start recovery of realized P&L). */
  rebuildFromFills(fills: Array<{ pnl: number; fee: number }>): void;
  /** Overlay unrealized P&L and margin from open positions (cold-start recovery). */
  syncPositions(positions: Array<{ unrealizedPnl: number; margin?: number }>): void;
  /** Incrementally apply a new fill to the balance. */
  recordFill(pnl: number, fee: number): void;
  /** Apply one newly observed owned deal (pnl − fee − swap) to the running balance. */
  applyDelta(pnl: number, fee: number, swap?: number): void;
  /** Restore the balance directly from a persisted running total (no replay). */
  setBalance(balance: number): void;
}

/** BrokerStateSync surface consumed by the interpreter and harness code. */
export interface LiveBrokerStateSyncLike {
  getVirtualAccount(): VirtualAccountLike | null;
  getCachedAccountInfo(): BrokerAccountInfo | null;
  updateConfig(config: Partial<LiveConfig>): void;
  setSelectionState(selectionState: unknown): void;
  configureVirtualAccount(allocatedCapital: number, initialBalance?: number): void;
  /** Mark the start of a new live execution cycle (invalidates the introspection cache). */
  beginCycle(): void;
  /** Standing-demand broker → engine sync before processing a bar. */
  syncBeforeBar(lastBarIndex: number, lastBar: Candle): Promise<void>;
  /** Set the RunLogger reference for journal event emission. */
  setRunLogger(logger: RunLogger | null): void;
  /** Supplemental owned position IDs (supports metadata-less brokers). */
  setOwnedPositionIds(ids: Set<string> | null): void;
  /** Supplemental owned order IDs (supports metadata-less brokers). */
  setOwnedOrderIds(ids: Set<string> | null): void;
  /** Demand-driven broker introspection cache (wired to trade builtins). */
  getIntrospection(): {
    getPositions(): Promise<BrokerPosition[]>;
    getOrders(): Promise<BrokerOrder[]>;
  };
  shutdown(): Promise<void>;
}

/** Broker-native facade surface consumed by harness code (strategy-do). */
export interface LiveBrokerBridgeLike {
  readonly getDeploymentPositions?: (deploymentId: string) => Promise<BrokerPosition[]>;
  readonly getDeploymentPendingOrders?: (deploymentId: string) => Promise<BrokerOrder[]>;
  readonly getOrderStatus?: (orderId: string) => Promise<BrokerOrderStatusResult | null>;
  readonly getAccountDeals?: (from?: number, deploymentId?: string) => Promise<BrokerTrade[]>;
  getAccountId(): string;
  getAccountInfo(): Promise<BrokerAccountInfo>;
  getPositions(): Promise<BrokerPosition[]>;
  getOrders(): Promise<BrokerOrder[]>;
  cancelOrder(orderId: string): Promise<void>;
  closePosition(positionId: string, qty?: number, metadata?: Record<string, unknown>): Promise<{ id: string; status?: string }>;
}

/** Result of creating the live trading engine (replaces createEngineForMode('live')). */
export interface LiveEngineResult {
  tradingEngine: ITradeEngine;
  canonicalBroker?: CanonicalBroker;
  riskGuard: RiskGuardLike;
}

/**
 * Callbacks the interpreter provides to the runtime's tick engine. The core
 * EventDispatcher and FrameModel remain the dispatch target, so tick/bar
 * orchestration can live in live-brokers without importing the interpreter.
 */
export interface TickOrchestrationDeps {
  logFn: (message: string, level: LogLevel, tag?: LogTag) => void;
  /** Dispatch an enriched tick to the core EventDispatcher (event.onTick). */
  dispatchTick: (event: TickEvent) => Promise<void>;
  /** Append a completed bar to the core FrameModel (reactive onNewCandle). */
  onBarComplete: (symbol: string, candle: Candle) => void;
  /** Symbols declared in ticks() — subscribed by the tick engine. */
  tickSymbols: string[];
  /** Primary candle symbol (auto-subscribed alongside ticks() symbols). */
  primaryCandleSymbol: string;
}

/**
 * The full live-trading contract the interpreter delegates to. Implemented by
 * @quantscript/live-brokers and injected via interpreter.attachLiveRuntime().
 */
export interface LiveBrokerRuntime {
  // ── Connection ────────────────────────────────────────────────────────────
  hasLiveConnection(): boolean;
  setLiveWire(wire: LiveWire): void;
  setLiveConfig(config: Partial<LiveConfig>): void;
  clearLiveBroker(): void;
  getLiveWire(): LiveWire | undefined;
  getLiveBrokerBridge(): LiveBrokerBridgeLike | undefined;
  autoConnectLiveBroker(ast: AST.ScriptRoot): Promise<void>;

  // ── Engine orchestration ──────────────────────────────────────────────────
  /** Create the LiveEngine + BrokerStateSync + LiveBrokerAdapter for live mode. */
  ensureLiveEngine(initialConfig: Record<string, unknown>): LiveEngineResult;
  setAllocatedCapital(amount: number, initialBalance?: number): void;
  applyScriptRiskConfig(riskConfig: Record<string, unknown> | undefined): void;
  /** Wire strategy identity into introspection + broker-side deployment scope. */
  setStrategyIdentity(identity: { strategyId?: string; scriptId?: string; deploymentId?: string }): void;
  /** Rebind the freshly created selectionState/tradeContext after registration. */
  rebindSelectionState(selectionState: unknown, tradeContext?: unknown): void;

  // ── Risk / state sync ─────────────────────────────────────────────────────
  setLiveRiskConfig(config: Partial<RiskGuardConfig>): void;
  getRiskGuard(): RiskGuardLike | undefined;
  getBrokerStateSync(): LiveBrokerStateSyncLike | undefined;
  shutdownLive(): Promise<void>;

  // ── Tick engine ───────────────────────────────────────────────────────────
  setQuoteStreamAdapter(adapter: QuoteStreamAdapter): void;
  startTickEngine(deps: TickOrchestrationDeps): void;
  onTickEngineStatusChange(callback: (status: string) => void): void;
}
