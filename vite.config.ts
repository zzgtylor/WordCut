import { defineConfig } from 'vite'
import { runtimeDir } from './src/runtimePath'
import manifest from './src/localModels.json' with { type: 'json' }

export default defineConfig({
  base: './',
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  worker: {
    format: 'es',
    // ORT uses a stable relative URL in dev and production. Emit Vite's copy
    // at that same location so a self-hosted build contains only one runtime.
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.names.includes(manifest.runtime.name)
            ? runtimeDir + '[name][extname]'
            : 'assets/[name]-[hash][extname]',
      },
    },
  },
  build: {
    target: 'es2022',
    assetsInlineLimit: (file) => (file.endsWith('.wasm') ? false : undefined),
    rollupOptions: { input: ['index.html', 'listening.html', 'feedback.html'] },
  },
})
