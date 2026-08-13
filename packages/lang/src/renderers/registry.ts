// ── QuantScript — Renderer Registry ─────────────────────────────────────────────────
// Lookup table for renderers by name. Supports registration of custom renderers.

import type { Renderer } from './types.ts';
import { JsonRenderer } from './json-renderer.ts';
import { AsciiRenderer } from './ascii-renderer.ts';

export class RendererRegistry {
  private renderers = new Map<string, Renderer>();

  /** Register a renderer. Overwrites any previous renderer with the same name. */
  register(renderer: Renderer): void {
    this.renderers.set(renderer.name, renderer);
  }

  /** Look up a renderer by name. Returns undefined if not found. */
  get(name: string): Renderer | undefined {
    return this.renderers.get(name);
  }

  /** Check if a renderer is registered by name. */
  has(name: string): boolean {
    return this.renderers.has(name);
  }

  /** Get all registered renderer names. */
  getNames(): string[] {
    return [...this.renderers.keys()];
  }
}

/**
 * Create a registry pre-populated with all built-in renderers.
 */
export function createDefaultRegistry(): RendererRegistry {
  const registry = new RendererRegistry();
  registry.register(new JsonRenderer());
  registry.register(new AsciiRenderer());
  // Future: registry.register(new HtmlRenderer());
  return registry;
}
