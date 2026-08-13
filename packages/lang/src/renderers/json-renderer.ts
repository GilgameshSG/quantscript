// ── QuantScript — JSON Renderer ─────────────────────────────────────────────────────
// Dumps the entire ExecutionResult as pretty-printed JSON to stdout.
// Batch renderer: renders ExecutionResult as pretty-printed JSON to stdout.

import type { Renderer, ExecutionResult } from './types.ts';

export class JsonRenderer implements Renderer {
  readonly name = 'json';
  readonly description = 'Output execution result as formatted JSON';

  render(result: ExecutionResult): void {
    const json = JSON.stringify(result, null, 2);
    console.log(json);
  }
}
