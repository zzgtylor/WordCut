// Only the split-assets build uses this table. An ordinary download, a local
// checkout and the offline package all use the original file paths.
export type Chunks = { size: number; hash: string }[]
declare const __WORDCUT_MODEL_PARTS__: Record<string, Chunks> | undefined
const manifest = typeof __WORDCUT_MODEL_PARTS__ === 'undefined' ? undefined : __WORDCUT_MODEL_PARTS__
export const edgeBuild = !!manifest
export function partsFor(url: string) {
  if (!manifest) return
  const path = new URL(url).pathname
  for (const name of Object.keys(manifest)) if (path.endsWith('/' + name)) return manifest[name]
}
const address = (url: string, hash: string) => url + '.parts/' + hash
async function partCache() {
  try {
    return await caches.open('wordcut-model-parts-v1')
  } catch {
    return undefined
  }
}
export async function partsCached(url: string, parts = partsFor(url)) {
  if (!parts?.length) return false
  const cache = await partCache()
  const keys = await cache?.keys().catch(() => undefined)
  if (!keys) return false
  const available = new Set(keys.map((k) => k.url))
  return parts.every(({ hash }) => available.has(address(url, hash)))
}

async function checked(data: Response, part: Chunks[number], activity?: () => void) {
  if (!data.ok || !data.body) throw new Error('model download')
  const bytes = new Uint8Array(part.size)
  const reader = data.body.getReader()
  let offset = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.length > bytes.length - offset) {
      await reader.cancel().catch(() => {})
      throw new Error('model integrity')
    }
    if (value.length) activity?.()
    bytes.set(value, offset)
    offset += value.length
  }
  if (offset === part.size) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === part.hash) return bytes
  }
  throw new Error('model integrity')
}
export async function releaseParts(url: string, parts = partsFor(url)) {
  if (!parts) return
  const cache = await partCache()
  if (cache) await Promise.all(parts.map(({ hash }) => cache.delete(address(url, hash)).catch(() => false)))
}

// A fresh response is assembled incrementally. The consumer only stores the
// final URL once the complete, verified file is available.
export function partResponse(url: string, parts: Chunks, signal?: AbortSignal, activity?: () => void) {
  let index = 0
  const cancel = new AbortController()
  const stop = () => cancel.abort(signal?.reason)
  const cleanup = () => signal?.removeEventListener('abort', stop)
  const stream = new ReadableStream<Uint8Array>({
    start() {
      if (signal?.aborted) stop()
      else signal?.addEventListener('abort', stop, { once: true })
    },
    async pull(controller) {
      try {
        const part = parts[index++]
        const key = address(url, part.hash)
        const cache = await partCache()
        const hit = await cache?.match(key).catch(() => undefined)
        let bytes = hit && (await checked(hit, part).catch(() => undefined))
        cancel.signal.throwIfAborted()
        if (!bytes) {
          bytes = await checked(await fetch(key, { signal: cancel.signal }), part, activity)
          cancel.signal.throwIfAborted()
          await cache?.put(key, new Response(bytes)).catch(() => {})
        }
        cancel.signal.throwIfAborted()
        controller.enqueue(bytes)
        if (index === parts.length) {
          cleanup()
          controller.close()
        }
      } catch (error) {
        cleanup()
        throw error
      }
    },
    cancel() {
      cleanup()
      cancel.abort()
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Length': String(parts.reduce((n, p) => n + p.size, 0)),
      'Content-Type': 'application/octet-stream',
    },
  })
}
export function modelFetch(url: string, signal?: AbortSignal, activity?: () => void) {
  const parts = partsFor(url)
  return parts ? Promise.resolve(partResponse(url, parts, signal, activity)) : fetch(url, { signal })
}

// Transformers.js consults this before fetching a file itself. Phone users
// and private windows may have skipped the early download entirely.
export const modelCache = {
  async match(url: string) {
    const cache = await transformerCache()
    const hit = await cache?.match(url).catch(() => undefined)
    if (hit) return hit
    const parts = partsFor(url)
    if (parts) return partResponse(url, parts)
  },
  async put(url: string, response: Response) {
    const cache = await transformerCache()
    await cache?.put(url, response).catch(() => {})
  },
}
async function transformerCache() {
  try {
    return await caches.open('transformers-cache')
  } catch {
    return undefined
  }
}
