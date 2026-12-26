import { edgeBuild, modelCache, modelFetch, releaseParts } from './modelParts'
import { env } from '@huggingface/transformers'
import { runtimeUrl } from './localModel'
import manifest from './localModels.json' with { type: 'json' }

/** Only read models and the runtime from this app's own origin. */
export function useLocalFiles(modelPath: string, appBase: string) {
  if (new URL(appBase).origin !== self.location.origin) throw new Error('origin')
  env.allowLocalModels = true
  env.allowRemoteModels = false
  env.localModelPath = modelPath
  // Both cache keys must refer to this revision on this origin.
  env.remoteHost = env.localModelPath
  env.remotePathTemplate = '{model}/'
  try {
    env.useBrowserCache = typeof caches !== 'undefined'
  } catch {
    env.useBrowserCache = false
  }
  if (edgeBuild) {
    env.useBrowserCache = false
    env.useCustomCache = true
    env.customCache = modelCache
  }
  const wasm = env.backends.onnx.wasm!
  wasm.wasmPaths = new URL('.', runtimeUrl(appBase)).href
  wasm.numThreads = 1
  return wasm
}

/** Read a pinned file of this app once and share it through the browser cache. */
export async function cachedFile(url: string, bytes: number, progress?: (bytes: number) => void) {
  let cache: Cache | undefined
  try {
    cache = await caches.open('transformers-cache')
    const hit = await cache.match(url)
    if (hit?.ok) {
      const data = await hit.arrayBuffer()
      if (data.byteLength === bytes) {
        progress?.(bytes)
        return data
      }
    }
  } catch {
    // CacheStorage can be denied in private or restricted browsing sessions.
  }
  const response = await modelFetch(url)
  if (!response.ok || !response.body) throw new Error('runtime')
  const reader = response.body.getReader()
  const binary = new Uint8Array(bytes)
  let offset = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (offset + value.length > bytes) throw new Error('runtime')
    binary.set(value, offset)
    offset += value.length
    progress?.(offset)
  }
  if (offset !== bytes) throw new Error('runtime')
  if (cache)
    await cache
      .put(url, new Response(binary))
      .then(() => releaseParts(url))
      .catch(() => {})
  return binary.buffer
}

// ORT normally loads WASM internally, outside the model progress callback.
// Read its pinned binary once and share the browser cache between all models.
export const runtimeBinary = (base: string, progress: (name: string, bytes: number) => void) =>
  cachedFile(runtimeUrl(base), manifest.runtime.bytes, (n) => progress(manifest.runtime.name, n))
