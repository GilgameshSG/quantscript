// ── QuantScript — Adapter Registry ────────────────────────────────────────────
// Registry for data providers with capability-based lookup.
// Follows the same pattern as RendererRegistry.

import type { DataProvider, DataCapability } from './types.ts';

/**
 * Registry for data providers.
 * Supports capability-based lookup for dynamic adapter discovery.
 */
export class AdapterRegistry {
  private providers = new Map<string, DataProvider>();

  /** Register a provider. Overwrites any previous provider with the same ID. */
  register(provider: DataProvider): void {
    this.providers.set(provider.id, provider);
  }

  /** Unregister a provider by ID. */
  unregister(id: string): boolean {
    return this.providers.delete(id);
  }

  /** Get a provider by its ID. */
  get(id: string): DataProvider | undefined {
    return this.providers.get(id);
  }

  /** Get all registered provider IDs. */
  getIds(): string[] {
    return [...this.providers.keys()];
  }

  /** Get all registered providers. */
  getAll(): DataProvider[] {
    return [...this.providers.values()];
  }

  /** Find all providers that support a given capability. */
  findByCapability(capability: DataCapability): DataProvider[] {
    const result: DataProvider[] = [];
    for (const provider of this.providers.values()) {
      if (provider.capabilities.has(capability)) {
        result.push(provider);
      }
    }
    return result;
  }

  /** Check if a provider with the given ID is registered. */
  has(id: string): boolean {
    return this.providers.has(id);
  }

  /** Clear all registered providers. */
  clear(): void {
    this.providers.clear();
  }

  /** Type-safe cast: get a provider as a specific adapter type. */
  as<T extends DataProvider>(id: string): T | undefined {
    return this.providers.get(id) as T | undefined;
  }
}
