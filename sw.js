// Keeps the player itself on the device so it opens with no connection. Books are never cached here.
const CACHE = 'player-3';
const SHELL = ['./', 'app.js', 'm4b.js', 'store.js', 'mac.js', 'pages.js', 'reader.js', 'style.css', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('player-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

// To ship a change, raise the number in CACHE: every file is then fetched again together.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })).then(hit => hit || fetch(e.request)));
});
