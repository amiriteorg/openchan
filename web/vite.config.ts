import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// openchan web app. Served by openchan-gate: "/" → dist/index.html,
// "/_/…" → dist/… (hashed, immutable). Dev: `npx vite --config web/vite.config.ts`
// with OPENCHAN_ORIGIN pointing at a running gate.
const origin = process.env.OPENCHAN_ORIGIN || 'https://openchan.app';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/_/',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsDir: '',
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
  },
  server: {
    port: 5174,
    proxy: Object.fromEntries(
      ['/api', '/auth', '/file', '/forms', '/boards.json', '^/[a-z0-9]+/(catalog|thread)'].map((p) => [
        p,
        { target: origin, changeOrigin: true },
      ]),
    ),
  },
});
