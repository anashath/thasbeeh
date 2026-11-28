import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Syntax Trap Accounting', short_name: 'ST Accounting', start_url: '/', display: 'standalone',
        background_color: '#0f1720', theme_color: '#0f1720',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      // Never cache API traffic or auth: money data must always come from the server.
      workbox: { navigateFallbackDenylist: [/^\/api\//], runtimeCaching: [] },
    }),
  ],
  server: { proxy: { '/api': { target: 'http://localhost:8080', rewrite: p => p.replace(/^\/api/, '') } } },
  test: { environment: 'jsdom', setupFiles: ['./test/setup.js'], globals: true, css: false },
});
