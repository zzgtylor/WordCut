/* global version, resources, self, caches */
// Only registered after opting in or launching in standalone mode.
// Never cache recordings, remote jobs, credentials, AI responses or model data.
const scope = self.registration.scope
const prefix = 'wordcut-shell:' + scope + ':'
const key = prefix + version
const publicFiles = new Map(resources.map(([path, hash]) => [new URL(path, scope).href, hash]))

async function ready() {
  if (!(await caches.has(key))) return false
  const entries = new Set((await (await caches.open(key)).keys()).map((request) => request.url))
  return [...publicFiles.keys()].every((url) => entries.has(url))
}
let pending
async function fill() {
  if (await ready()) return
  const cache = await caches.open(key)
  // addAll is atomic. Pin each public asset to the exact build so a fallback
  // HTML page, redirect or rolling deployment cannot replace an editor chunk.
  const requests = Array.from(
    publicFiles,
    ([url, integrity]) =>
      new Request(url, {
        credentials: 'omit',
        mode: 'same-origin',
        cache: 'reload',
        redirect: 'error',
        integrity,
      }),
  )
  await cache.addAll(requests)
  if (!(await ready())) throw Error('cache')
}
function prepare() {
  if (!pending)
    pending = fill().finally(() => {
      pending = undefined
    })
  return pending
}
self.addEventListener('install', (event) => {
  event.waitUntil(prepare())
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const old = (await caches.keys()).filter((name) => name.startsWith(prefix) && name !== key)
        await Promise.allSettled(old.map((name) => caches.delete(name)))
      } catch {
        // Storage can become read-only after install. Keep the online editor usable.
      }
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('message', (event) => {
  const reply = event.ports[0]
  const action = event.data?.type
  if (!reply || !['prepare', 'status'].includes(action) || !event.source?.url?.startsWith(scope)) return
  event.waitUntil(
    (async () => {
      try {
        if (action === 'prepare') await prepare()
        reply.postMessage(await ready())
      } catch {
        reply.postMessage(false)
      }
    })(),
  )
})
// Allow an active editor to finish with its own chunks. An updated build becomes
// active when its predecessor has no clients left. Never reload a work in progress.
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' || request.headers.has('Range') || request.headers.has('Authorization'))
    return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search) return
  const page =
    request.mode === 'navigate' && (url.href === scope || url.href === new URL('index.html', scope).href)
  if (!page && !publicFiles.has(url.href)) return
  event.respondWith(
    (async () => {
      try {
        const cache = await caches.open(key)
        const hit = await cache.match(page ? scope : url.href, { ignoreVary: true })
        if (hit) return hit
      } catch {
        // CacheStorage can become inaccessible after eviction or privacy changes.
      }
      return fetch(request)
    })(),
  )
})
