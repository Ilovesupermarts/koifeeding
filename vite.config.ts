import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const base = process.env.VITE_BASE_PATH ?? '/';

export default defineConfig({
  base,
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'pwa-192.png', 'pwa-512.png'],
      manifest: {
        name: 'Koi Pond — Meditative Feeding',
        short_name: 'Koi Pond',
        description: 'A realistic, meditative top-down Japanese garden koi pond. Tap the water to feed the koi.',
        theme_color: '#0f3338',
        background_color: '#0f3338',
        // Not 'fullscreen': there Chrome on Android leaves the camera-cutout strip as a black bar
        // that a page can neither draw into nor colour. In 'standalone' that strip is the status
        // bar, tinted to match the water (StatusBarTint). The Fullscreen API is no alternative:
        // it makes the browser show its own "to exit full screen…" notice.
        display: 'standalone',
        orientation: 'any',
        start_url: base,
        scope: base,
        icons: [
          {
            src: 'pwa-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: 'pwa-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        cleanupOutdatedCaches: true
      }
    })
  ],
  build: {
    target: 'es2022',
    sourcemap: false
  }
});
