import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __OTA_BUILD_ID__: JSON.stringify(
      process.env.VITE_OTA_BUILD_ID || `${pkg.version}-local`
    ),
    __COMMIT_SHA__: JSON.stringify(process.env.VITE_COMMIT_SHA || 'local'),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'icon-256.png'],
      manifest: {
        name: 'NoteSync — Notes, S Pen & Apple Pencil',
        short_name: 'NoteSync',
        description: 'Offline-first notes & stylus annotation app synced via Google Drive',
        theme_color: '#f8fafc',
        background_color: '#f8fafc',
        display: 'standalone',
        orientation: 'any',
        share_target: {
          action: './',
          method: 'GET',
          params: {
            title: 'share_title',
            text: 'share_text',
            url: 'share_url',
          },
        },
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
          {
            src: 'icon-256.png',
            sizes: '256x256',
            type: 'image/png',
          },
          {
            src: 'apple-touch-icon.png',
            sizes: '1024x1024',
            type: 'image/png',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/accounts\.google\.com\/gsi\/client/i,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'google-gsi-cache',
              expiration: {
                maxEntries: 5,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
        ],
      },
    }),
  ],
});
