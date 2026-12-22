import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    // Source-export workspace package (.tsx); Vite transpiles it as source.
    exclude: ['@quantscript/labs-ui'],
  },
});