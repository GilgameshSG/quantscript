// ── QuantScript — Engine Lifecycle Manager ──────────────────────────────────────
// Manages the backtest/forwardtest trading engine and canonical sim broker.
// Live-mode engine creation, broker state sync, risk guard, and preflight
// validation live in @quantscript/live-brokers (see live-runtime.ts).
//
// Responsibilities:
// - Trading engine state (creation, reconfiguration, clearing)
// - Sim broker references (backtest/forwardtest)
//
// The interpreter composes this module and delegates engine-related operations.
// Engine creation for a specific mode is handled by createEngineForMode().

import type { ITradeEngine } from './trading/trade-engine.ts';
import type { BrokerAPI } from './broker/broker-api.ts';
import { SimBroker, type StrategyConfig, type CanonicalBroker } from '@quantscript/sim-broker';
import { LogLevel, type LogTag } from './logger.ts';

type LogFn = (message: string, level: LogLevel, tag?: LogTag) => void;

// ── EngineLifecycle ─────────────────────────────────────────────────────────────

export class EngineLifecycle {
  // ── Engine State ──────────────────────────────────────────────────────────
  tradingEngine?: ITradeEngine;
  brokerAPI?: BrokerAPI;
  /** Canonical sim broker (backtest/forwardtest) — owns the SimEngine. */
  simBroker?: SimBroker;
  /**
   * Mode-agnostic trading surface the trade.* builtins dispatch through:
   * SimBroker in backtest/forwardtest; the live runtime provides its own
   * canonical broker in live mode (via interpreter.attachLiveRuntime()).
   */
  canonicalBroker?: CanonicalBroker;

  private logFn: LogFn;

  constructor(logFn: LogFn) {
    this.logFn = logFn;
  }

  // ── Engine Creation ────────────────────────────────────────────────────────

  /**
   * Create a trading engine for the given execution mode.
   * Supports forwardtest and backtest. Live mode is handled by the live
   * runtime (interpreter.attachLiveRuntime) — not this module.
   * Returns references to the created objects so the interpreter can use them
   * for builtin registration.
   */
  createEngineForMode(mode: string, initialConfig: Record<string, unknown>): {
    tradingEngine: ITradeEngine;
    brokerAPI?: BrokerAPI;
    simBroker?: SimBroker;
    canonicalBroker?: CanonicalBroker;
  } {
    if (mode === 'forwardtest') {
      const broker = new SimBroker({ config: initialConfig as Partial<StrategyConfig>, log: this.logFn });
      broker.setExecutionMode('forwardtest');
      this.simBroker = broker;
      this.tradingEngine = broker.engine_;
      // No BrokerAPI adapter in sim modes — the trade.* builtins dispatch
      // through SimBroker's CanonicalBroker surface.
      this.brokerAPI = undefined;
      this.canonicalBroker = broker;
      return { tradingEngine: this.tradingEngine, simBroker: broker, canonicalBroker: broker };
    }

    // Backtest mode (default)
    const broker = new SimBroker({ config: initialConfig as Partial<StrategyConfig>, log: this.logFn });
    broker.setExecutionMode('backtest');
    this.simBroker = broker;
    this.tradingEngine = broker.engine_;
    this.brokerAPI = undefined;
    this.canonicalBroker = broker;
    return { tradingEngine: this.tradingEngine, simBroker: broker, canonicalBroker: broker };
  }

  /**
   * Clear engine state for indicator mode (no engine needed).
   */
  clearForIndicator(): void {
    this.tradingEngine = undefined;
    this.brokerAPI = undefined;
    this.simBroker = undefined;
    this.canonicalBroker = undefined;
  }
}
