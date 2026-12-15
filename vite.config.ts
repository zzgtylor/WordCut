import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  worker: {
    format: 'es',
    // ORT uses a stable relative URL in dev and production. Emit Vite's copy
    // at that same location so a self-hosted build contains only one runtime.
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.names.includes('ort-wasm-simd-threaded.jsep.wasm')
            ? 'ort/[name][extname]'
            : 'assets/[name]-[hash][extname]',
      },
    },
  },
  build: { target: 'es2022', rollupOptions: { input: ['index.html', 'listening.html', 'feedback.html'] } },
})
