import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const BASE = '/labs/';

// Serve the app under /labs/ and send the bare root (and /labs without the
// trailing slash) there, so `npm run dev:labs` lands straight on the workbench.
function redirectRootToLabs(): Plugin {
  return {
    name: 'redirect-root-to-labs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path === '/' || path === '/labs') {
          res.statusCode = 302;
          res.setHeader('Location', BASE);
          res.end();
          return;
        }
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path === '/' || path === '/labs') {
          res.statusCode = 302;
          res.setHeader('Location', BASE);
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  base: BASE,
  plugins: [react(), redirectRootToLabs()],
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    // Source-export workspace package (.tsx); Vite transpiles it as source.
    exclude: ['@quantscript/labs-ui'],
  },
});