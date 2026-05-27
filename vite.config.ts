import { defineConfig } from 'vite';

// WebUSB requires a secure context. Vite's dev server is http://localhost
// which counts as secure for WebUSB. For LAN testing use `--host` plus a
// self-signed cert, or front it with mkcert.
export default defineConfig({
  root: '.',
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: undefined,
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
});
