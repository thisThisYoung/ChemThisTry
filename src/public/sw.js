/**
 * ChemThisTry service worker — minimal offline shell.
 *
 * Strategy:
 *   • Navigation requests  → network-first, fall back to the cached app shell.
 *   • Static same-origin GET → cache-first, then network (populate cache).
 *   • API / cross-origin GET → never cached (always go to the FastAPI backend).
 *
 * Asset filenames are content-hashed by the build, so we cache them lazily at
 * runtime (stale-while-revalidate style) rather than trying to enumerate them
 * up front.
 */
const CACHE = 'ctt-v2'
const CORE = ['./', './index.html', './manifest.webmanifest', './icon.svg']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(CORE))
      .catch(() => {}),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  // Only handle same-origin requests; let API/backend calls pass through.
  if (url.origin !== self.location.origin) return

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('./index.html').then((r) => r || caches.match('/index.html'))),
    )
    return
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached
      return fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(req, copy))
          }
          return res
        })
        .catch(() => cached)
    }),
  )
})
