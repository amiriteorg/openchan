import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { openchanApiPlugin } from './server/api';

export default defineConfig({
  // Web production is mounted at /feed/ behind openchan-gate (jschan owns /).
  // The Android build keeps relative paths.
  base: process.env.OPENCHAN_BASE || '/',
  plugins: [react(), tailwindcss(), openchanApiPlugin()],
  server: {
    port: 5173,
    strictPort: true,
    host: true,
    watch: {
      ignored: ['**/data/**'],
    },
  },
  preview: {
    port: 4173,
    host: true,
    // behind openchan-gate the Host header is the public domain
    allowedHosts: ['openchan.app', 'ochan.app', 'www.openchan.app', 'www.ochan.app', 'localhost', '127.0.0.1'],
  },
  build: {
    target: 'es2022',
  },
});
