import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Resolve @quantscript/sim-broker to its source so lang tests run without a
// prior sim-broker dist build (mirrors the workspace build-time dependency).
const simBrokerSrc = fileURLToPath(new URL('../sim-broker/src/index.ts', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@quantscript/sim-broker': simBrokerSrc,
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/helpers/setup-symbols.ts'],
  },
});
