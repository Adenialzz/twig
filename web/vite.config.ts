import {defineConfig} from 'vitest/config';
import react from '@vitejs/plugin-react';

const backend = `http://127.0.0.1:${process.env.AGENTIC_WIKI_WEB_PORT ?? '8765'}`;

export default defineConfig(({command}) => ({
  plugins: [react(), {
    name: 'preview-web-assets',
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url?.startsWith('/web/')) req.url = req.url.slice(4);
        next();
      });
    },
  }],
  base: command === 'build' ? '/web/' : '/',
  server: {
    proxy: Object.fromEntries(['/api', '/wiki', '/source/', '/README.md', '/AGENTS.md']
      .map(path => [path, {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', request => {
            if (request.getHeader('origin')) request.setHeader('origin', backend);
          });
        },
      }])),
  },
  test: {
    // Node 26 shadows jsdom's per-window storage with its file-backed globals.
    execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage') ? ['--no-experimental-webstorage'] : [],
    environment: 'jsdom', restoreMocks: true,include:['src/**/*.test.{ts,tsx}']},
}));
