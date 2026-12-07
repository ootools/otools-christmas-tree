import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { otoolsTauriShimPlugin } from 'otools-plugin-sdk/vite';

export default defineConfig({
  base: './',
  plugins: [otoolsTauriShimPlugin(), react()],
  define: { __OTOOLS_PLUGIN_UUID__: JSON.stringify('otools-christmas-tree') },
  server: { host: '127.0.0.1', port: 6681, strictPort: true },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@mediapipe')) return 'gesture-vision';
          if (id.includes('node_modules/three') || id.includes('@react-three')) return 'three-scene';
          return undefined;
        },
      },
    },
  },
});
