/* Service worker: app shell + notificaciones push */
const CACHE_NAME = 'barberia-turnos-v73';
const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/button-fx.js',
  '/pwa.js',
  '/turno',
  '/turno.js',
  '/acceso',
  '/admin.js',
  '/staff-push.js',
  '/panel.webmanifest',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/logo.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // PÃ¡ginas: siempre lo Ãºltimo de la red; sin internet, la copia guardada.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html')))
    );
    return;
  }

  // CSS, JS, imÃ¡genes y manifest: se sirven al instante desde cachÃ© y se
  // actualizan en segundo plano. AsÃ­ la PWA abre sin esperar a la red.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      return cached || (await network) || new Response('', { status: 504, statusText: 'Sin conexiÃ³n' });
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = data.title || 'Turniqo';
  const options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || 'turno',
    renotify: true,
    requireInteraction: true,
    vibrate: [300, 120, 300],
    lang: 'es',
    silent: false,
    timestamp: Date.now(),
    data: { url: data.url || '/turno' }
  };
  event.waitUntil(Promise.all([
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((list) => list.forEach((client) => client.postMessage({ type: 'turniqo-push', payload: data }))),
    self.registration.showNotification(title, options)
  ]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/turno', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((client) => client.url === target)
        || windows.find((client) => client.url.startsWith(self.location.origin));
      if (open) {
        await open.focus();
        if (open.url !== target && 'navigate' in open) {
          try { await open.navigate(target); } catch (e) {}
        }
        return open;
      }
      return self.clients.openWindow(target);
    })
  );
});
