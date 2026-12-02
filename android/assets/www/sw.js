const CACHE_NAME = 'duocall-v213-teleparty-own-player';
const CORE_ASSETS = [
  './',
  './index.html',
  './tailwind.css',
  './avatar-default.jpg',
  './app.js',
  './app.js?v=158',
  './app.js?v=161',
  './app.js?v=162',
  './app.js?v=163',
  './permissions.js?v=1',
  './camera-extras.js?v=2',
  './player-ui.js?v=1',
  './pip-mode.js?v=3',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon-32.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // API calls must always hit the network — never serve stale cached JSON.
  if (url.pathname.startsWith('/api/')) return;

  // Navigation: always try fresh HTML first, fall back to the cached app shell.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // CDN assets: serve cached copy immediately, refresh in the background.
  if (url.origin !== self.location.origin) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const network = fetch(event.request)
          .then((response) => {
            if (response && (response.ok || response.type === 'opaque')) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
            }
            return response;
          })
          .catch(() => cached);

        return cached || network;
      })
    );
    return;
  }

  // Same-origin assets: cache first, then network.
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      });
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {}

  // ntfy sends { event, message: { title, message, click, ... } }.
  const ntfyMessage = payload && payload.message && typeof payload.message === 'object'
    ? payload.message
    : payload;
  const isExpiring = payload.event === 'subscription_expiring' ||
    ntfyMessage.event === 'subscription_expiring';

  let target = ntfyMessage.click || payload.click || self.registration.scope;
  try { target = new URL(target, self.registration.scope).href; } catch (e) {
    target = self.registration.scope;
  }

  let callId = '';
  try { callId = new URL(target).searchParams.get('incoming') || ''; } catch (e) {}

  const messageTime = Number(ntfyMessage.time || payload.time || 0);
  const isStale = !isExpiring && messageTime > 0 &&
    (Date.now() / 1000 - messageTime > 90);

  const title = isExpiring
    ? 'Call notifications need a refresh'
    : isStale
      ? 'Missed DuoCall'
      : (ntfyMessage.title || 'Incoming DuoCall');
  const body = isExpiring
    ? 'Open DuoCall once to keep background call notifications working.'
    : isStale
      ? 'The call ended before this device came online.'
      : (ntfyMessage.message || 'You have an incoming call');

  const options = {
    body,
    icon: new URL('icon-192.png', self.registration.scope).href,
    badge: new URL('icon-192.png', self.registration.scope).href,
    tag: isExpiring ? 'push-subscription-expiring' : (isStale ? 'missed-call' : 'incoming-call'),
    renotify: !isExpiring && !isStale,
    requireInteraction: !isExpiring && !isStale,
    silent: isStale,
    data: { url: target, callId }
  };
  if (!isExpiring && !isStale) options.vibrate = [600, 350, 600, 350, 600];

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const target = (event.notification.data && event.notification.data.url)
    ? event.notification.data.url
    : self.registration.scope;

  event.waitUntil((async () => {
    const clientList = await clients.matchAll({ type: 'window', includeUncontrolled: true });

    for (const client of clientList) {
      if (client.url.startsWith(self.registration.scope)) {
        // If the app is already open, let it switch room/role without a full
        // reload that could interrupt an active call.
        try { client.postMessage({ type: 'duocall-notification-click', url: target }); } catch (e) {}
        await client.focus();
        return;
      }
    }

    await clients.openWindow(target);
  })());
});
