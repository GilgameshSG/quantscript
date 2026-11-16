// ── QuantScript — Node Runtime Detection ─────────────────────────────────────
// One place to ask "am I in Node?" for the adapters that can read files from
// disk. Every one of those reads is guarded by this check plus a dynamic import
// of a node: builtin, so the same module loads in a browser and in an edge
// isolate — it just cannot use the file paths there.
//
// `process` is reached through globalThis rather than as a bare identifier: a
// bundler that targets the Edge Runtime reports every direct `process.<api>`
// read ("A Node.js API is used (process.versions) which is not supported in the
// Edge Runtime"), and these adapters are pulled into the playground's browser
// bundle through the language barrel's re-exports.

type NodeProcess = {
  versions?: { node?: string };
  getBuiltinModule?: (id: string) => unknown;
};

/** Node's `process` object, or undefined in a browser / edge isolate. */
export function nodeProcess(): NodeProcess | undefined {
  return (globalThis as { process?: NodeProcess }).process;
}

/** True only under Node — the only runtime where `node:` builtins resolve. */
export function isNodeRuntime(): boolean {
  return nodeProcess()?.versions?.node != null;
}

/**
 * Node's `fs/promises`, resolved through `process.getBuiltinModule` (Node ≥ 22.3)
 * instead of a literal `await import('node:fs/promises')`.
 *
 * A bundler follows every literal specifier it can see, so a file reader that is
 * unreachable in the browser still ends up in the playground's bundle and gets
 * reported as an Edge Runtime incompatibility — which it is not, because every
 * call site below sits inside `isNodeRuntime()`. Resolving the builtin at runtime
 * keeps the module graph honest about what a non-Node runtime can reach. This is
 * the same mechanism the journal package uses for `node:fs`.
 */
export async function loadNodeFsPromises(): Promise<typeof import('node:fs/promises')> {
  const proc = nodeProcess();
  const getBuiltin = proc?.getBuiltinModule;
  if (typeof getBuiltin !== 'function') {
    throw new Error('node:fs/promises is unavailable — resolving Node builtins needs Node >= 22.3');
  }
  const fs = getBuiltin.call(proc, 'node:fs/promises') as typeof import('node:fs/promises') | undefined;
  if (!fs) {
    throw new Error('node:fs/promises could not be resolved from the running Node process');
  }
  return fs;
}
