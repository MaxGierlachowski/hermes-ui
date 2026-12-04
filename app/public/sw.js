// Hermes UI service worker (the web build of app/, served by the backend or from a static host such as
// GitHub Pages). It lives at the same path as the old web UI's sw.js, so an installed old PWA updates in
// place: the browser finds a changed sw.js, this worker takes over at once (skipWaiting + claim) and
// drops every cache it does not own. Three jobs:
//   1. App shell: pages network-first with the last index.html as the offline fallback; the build's
//      hashed files (_expo/static, assets) cache-first; vendor files and icons stale-while-revalidate.
//      Never cached: anything below api/ (requests, media, the event stream), other origins, non-GET.
//   2. Web Push: shows the backend's notifications (payload without chat content:
//      { title, body, tag, url, badge, actions?, confirm? }).
//   3. Notification click: focuses an open window and tells it where to go, or opens the app there.
const SHELL = 'hermes-ui-shell-v1'
const ASSETS = 'hermes-ui-assets-v1'
const MAX_ASSETS = 80
const scope = () => self.registration.scope

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(caches.open(SHELL).then((c) => c.add(new Request(scope(), { cache: 'reload' }))).catch(() => {}))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== SHELL && k !== ASSETS) await caches.delete(k)
    await self.clients.claim()
  })())
})

const isApi = (url) => url.pathname.slice(new URL(scope()).pathname.length - 1).startsWith('/api/')

async function trim(cache) {
  const keys = await cache.keys()
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ASSETS))) await cache.delete(k)
}

async function networkFirstPage(request) {
  const cache = await caches.open(SHELL)
  try {
    const res = await fetch(request)
    if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) await cache.put(scope(), res.clone())
    return res
  } catch (err) {
    const hit = await cache.match(scope())
    if (hit) return hit
    throw err
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSETS)
  const hit = await cache.match(request)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok) { await cache.put(request, res.clone()); trim(cache) }
  return res
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(ASSETS)
  const hit = await cache.match(event.request)
  const fresh = fetch(event.request).then(async (res) => {
    if (res.ok) { await cache.put(event.request, res.clone()); trim(cache) }
    return res
  })
  if (hit) { event.waitUntil(fresh.catch(() => {})); return hit }
  return fresh
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || !url.href.startsWith(scope()) || isApi(url)) return
  if ((request.headers.get('accept') || '').includes('text/event-stream')) return
  if (request.mode === 'navigate') return event.respondWith(networkFirstPage(request))
  const rel = url.pathname.slice(new URL(scope()).pathname.length)
  if (rel.startsWith('_expo/static/') || rel.startsWith('assets/')) return event.respondWith(cacheFirst(request))
  if (rel === 'sw.js') return
  event.respondWith(staleWhileRevalidate(event))
})

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { data = { body: event.data && event.data.text() } }
  event.waitUntil((async () => {
    if (typeof data.badge === 'number' && self.navigator && self.navigator.setAppBadge) {
      try { await (data.badge ? self.navigator.setAppBadge(data.badge) : self.navigator.clearAppBadge()) } catch { /* unsupported */ }
    }
    await self.registration.showNotification(data.title || 'Hermes UI', {
      body: data.body || '',
      tag: data.tag || undefined,
      renotify: !!data.tag,
      icon: `${scope()}icon-192.png`,
      badge: `${scope()}icon-192.png`,
      data: { url: data.url || '#/inbox', confirm: data.confirm || null },
      actions: Array.isArray(data.actions) ? data.actions.slice(0, 2) : [],
    })
  })())
})

// The app opens the route of the hash (#/board/<id>, #/inbox/item/<id>, … see app/src/lib/notify-target.ts).
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { url, confirm } = event.notification.data || {}
  let hash = url || '#/inbox'
  // "Allow …" / "Deny …" never answer directly: they open the app with a confirmation dialog.
  if (confirm && (event.action === 'allow' || event.action === 'deny')) {
    hash += `?confirm=${encodeURIComponent(confirm.promptId)}&choice=${encodeURIComponent(event.action === 'deny' ? 'deny' : confirm.allow)}`
  }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const win = windows.find((w) => w.url.startsWith(scope()))
    if (win) {
      await win.focus()
      win.postMessage({ type: 'hermes-ui:navigate', hash })
      return
    }
    await self.clients.openWindow(scope() + hash)
  })())
})
