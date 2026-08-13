// ── QuantScript — Broker Factory ────────────────────────────────────────────────
// Central registry that maps adapter names to constructor functions.
// Eliminates hardcoded broker name arrays and if/else instantiation chains
// across the interpreter, worker, CLI, and cf-worker.
//
// Adding a new broker only requires registering it in the default factory.

import type { BrokerAPI } from './broker-api.ts';
import type { LogLevel, LogTag } from '../logger.ts';

// ── Types ──────────────────────────────────────────────────────────────────────

/** Common options passed to broker adapters by the factory. */
export interface BrokerFactoryOptions {
  /** Log callback. */
  log?: (message: string, level: LogLevel, tag?: LogTag) => void;
  /** Account ID override (optional — many adapters auto-detect). */
  accountId?: string;
}

/** Factory function signature for creating broker adapter instances. */
export type BrokerFactoryFn = (options?: BrokerFactoryOptions) => BrokerAPI;

// ── Factory ────────────────────────────────────────────────────────────────────

/**
 * Registry that maps adapter names to constructor functions.
 *
 * The default singleton (`defaultBrokerFactory`) comes pre-populated
 * with built-in adapters. Additional adapters can be registered at
 * startup for extensibility.
 */
export class BrokerFactory {
  private factories = new Map<string, BrokerFactoryFn>();

  /** Register a broker adapter factory function under the given name. */
  register(name: string, factoryFn: BrokerFactoryFn): void {
    this.factories.set(name, factoryFn);
  }

  /** Create a broker adapter instance by name. Throws if the name is not registered. */
  create(name: string, options?: BrokerFactoryOptions): BrokerAPI {
    const factoryFn = this.factories.get(name);
    if (!factoryFn) {
      const available = this.getAvailableNames();
      throw new Error(
        `Unknown broker adapter "${name}". Available adapters: ${available.join(', ')}.`,
      );
    }
    return factoryFn(options);
  }

  /** Check if an adapter name is registered. */
  has(name: string): boolean {
    return this.factories.has(name);
  }

  /** Get all registered adapter names. */
  getAvailableNames(): string[] {
    return [...this.factories.keys()];
  }
}

// ── Default Factory ────────────────────────────────────────────────────────────

/**
 * Shared singleton registry.
 *
 * The core package ships it EMPTY — live adapters (e.g. `'demotrader.net'`) are
 * registered by @quantscript/live-brokers at import time. Brokers served by a
 * canonical gateway (e.g. `'mintmarkets.mu'`) connect via the canonical gateway
 * registry and never go through the BrokerAPI factory.
 */
export const defaultBrokerFactory = new BrokerFactory();
