// TELEIBO service worker — keeps the app shell available without a network so
// the messenger can launch offline and show cached chats/account data.
const CACHE = 'teleibo-shell-v10';

const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/logo.svg',
  '/assets/icon-192.png',
  '/assets/icon-512.png',
  '/css/styles.css?v=9',
  '/css/tokens.css?v=9',
  '/css/layout.css?v=9',
  '/css/chat.css?v=9',
  '/css/components.css?v=9',
  '/css/app.css?v=9',
  '/css/settings.css?v=9',
  '/css/calls.css?v=9',
  '/css/features.css?v=9',
  '/css/responsive.css?v=9',
  '/js/emoji-data.js?v=9',
  '/js/app.js?v=9',
  '/js/api.js',
  '/js/auth.js',
  '/js/calls.js',
  '/js/chat.js',
  '/js/chats.js',
  '/js/emoji.js',
  '/js/i18n.js',
  '/js/i18n-en.js',
  '/js/i18n-uz.js',
  '/js/icons.js',
  '/js/panels.js',
  '/js/premium.js',
  '/js/state.js',
  '/js/stories.js',
  '/js/ui.js',
  '/js/views.js',
  '/sw.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function matchCached(cache, request) {
  return (await cache.match(request, { ignoreVary: true }))
    || (await cache.match(request.url, { ignoreVary: true }));
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone());
      return response;
    }
    // Some proxies answer with 5xx instead of failing when the origin is down.
    if (response && response.status >= 500) {
      const cached = await matchCached(cache, request);
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await cache.match('/index.html') || await cache.match('/');
        if (shell) return shell;
      }
    }
    return response;
  } catch (error) {
    const cached = await matchCached(cache, request);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await cache.match('/index.html') || await cache.match('/');
      if (shell) return shell;
    }
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;
  event.respondWith(networkFirst(request));
});
