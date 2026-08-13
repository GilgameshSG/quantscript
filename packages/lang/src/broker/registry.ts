// ── QuantScript — Broker Registry ───────────────────────────────────────────────
// Simple map-based registry for broker adapters, analogous to AdapterRegistry.

import type { BrokerAPI } from './broker-api.ts';

/**
 * Registry for broker adapters.
 *
 * Typically there is one active broker at a time, but the registry
 * supports multiple brokers for scenarios like comparing fills across
 * brokers or routing orders to different venues.
 */
export class BrokerRegistry {
  private brokers = new Map<string, BrokerAPI>();

  /** Register a broker adapter. Overwrites any existing broker with the same ID. */
  register(broker: BrokerAPI): void {
    this.brokers.set(broker.id, broker);
  }

  /** Unregister a broker by ID. Returns true if it was found and removed. */
  unregister(id: string): boolean {
    return this.brokers.delete(id);
  }

  /** Get a broker by ID. Returns undefined if not found. */
  get(id: string): BrokerAPI | undefined {
    return this.brokers.get(id);
  }

  /** Get a broker by ID with type narrowing. */
  as<T extends BrokerAPI>(id: string): T | undefined {
    return this.brokers.get(id) as T | undefined;
  }

  /** Check if a broker with the given ID is registered. */
  has(id: string): boolean {
    return this.brokers.has(id);
  }

  /** Get all registered brokers. */
  getAll(): BrokerAPI[] {
    return [...this.brokers.values()];
  }

  /** Get all registered broker IDs. */
  getIds(): string[] {
    return [...this.brokers.keys()];
  }

  /** Get the number of registered brokers. */
  get size(): number {
    return this.brokers.size;
  }

  /** Remove all registered brokers. */
  clear(): void {
    this.brokers.clear();
  }
}
