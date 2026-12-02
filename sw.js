const CACHE_NAME = 'staydesk-inspection-v27'
const APP_ROOT = self.registration.scope
const APP_SHELL = ['', 'index.html', 'manifest.webmanifest', 'inspection-icon.svg', 'inspection-icon-180.png', 'inspection-icon-192.png', 'inspection-icon-512.png', 'inspection-icon-maskable-512.png'].map((path) => new URL(path, APP_ROOT).href)

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/v1/')) return
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone()
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy))
        return response
      })
      .catch(() =>
        caches.match(event.request).then((response) => response || caches.match(new URL('index.html', APP_ROOT).href))
      )
  )
})
