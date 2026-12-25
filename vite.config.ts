import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig(({ command }) => {
  const isDev = command === 'serve';
  return {
    root: '.',
    base: './',
    plugins: [
      react(),
      {
        name: 'dbx-csp-dev',
        transformIndexHtml(html: string) {
          if (!isDev) return html;
          return html
            .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
            .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*");
        }
      }
    ],
    resolve: {
      alias: {
        '@shared': path.resolve(__dirname, 'shared')
      }
    },
    server: {
      port: 5183,
      strictPort: true
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 2000
    }
  };
});
