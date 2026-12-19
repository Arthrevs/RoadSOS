import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'autoUpdate',
      // The test APK serves its files from the app package, so a service
      // worker would only risk keeping an old build after an APK update.
      injectRegister: mode === 'apk' ? false : 'auto',
      injectManifest: {
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
      manifest: {
        name: 'RoadSOS',
        short_name: 'RoadSOS',
        description: 'Emergency contact finder for road accidents. Works offline.',
        theme_color: '#080808',
        background_color: '#080808',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
        ],
      },
    }),
  ],
}));
