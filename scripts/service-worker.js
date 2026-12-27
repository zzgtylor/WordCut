/* global version, resources, self, caches */
// Only registered after opting in or launching in standalone mode.
// Never cache recordings, remote jobs, credentials, AI responses or model data.
const scope = self.registration.scope
const prefix = 'wordcut-shell:' + scope + ':'
const key = prefix + version
const publicFiles = new Set(resources.map((path) => new URL(path, scope).href))
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(key)
      try {
        const requests = Array.from(
          publicFiles,
          (url) => new Request(url, { credentials: 'omit', cache: 'reload' }),
        )
        await cache.addAll(requests)
      } catch (error) {
        await caches.delete(key)
        throw error
      }
    })(),
  )
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter((name) => name.startsWith(prefix) && name !== key)
      await Promise.all(old.map((name) => caches.delete(name)))
      await self.clients.claim()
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
      const cache = await caches.open(key)
      const hit = await cache.match(page ? scope : url.href)
      if (hit) return hit
      return fetch(request)
    })(),
  )
})
