import { appShell } from './scripts/appShell'
import { edgeModels } from './scripts/edgeModels'
import { defineConfig } from 'vite'
import { chosenModels, onlyChosenModels } from './scripts/chosenModels'
import { contentPolicy } from './scripts/contentPolicy'
import { localMetrics } from './scripts/localMetrics'
import { runtimeDir } from './src/runtimePath'
import manifest from './src/localModels.json' with { type: 'json' }

export default defineConfig({
  base: './',
  // Do not expose any legacy VITE_ credentials to the browser.
  envPrefix: [],
  define: {
    __WORDCUT_CLOUD__: false,
    __WORDCUT_LOCAL_METRICS__: false,
    __WORDCUT_MODELS__: JSON.stringify(chosenModels()),
  },
  plugins: [localMetrics(), onlyChosenModels(), edgeModels(), contentPolicy(), appShell()],
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  worker: {
    format: 'es',
    // ORT uses a stable relative URL in dev and production. Emit Vite's copy
    // at that same location so a self-hosted build contains only one runtime.
    rolldownOptions: {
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
    rolldownOptions: { input: ['index.html', 'listening.html', 'feedback.html'] },
  },
})
