// Mesa Run app: keeps the game, its libraries and car models cached so the installed app starts fast and plays offline.
// The page itself always tries the network first, so updates show up straight away.
const CACHE = 'mesa-run-v1';
const CORE = ['mesa.html', 'app/mesa.webmanifest', 'app/mesa-192.png', 'app/mesa-512.png', 'app/mesa-180.png'];
const NO_CACHE = /0\.peerjs\.com|peerjs\.com\/peerjs/;
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mesa-run-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || NO_CACHE.test(u.href) || !/^https?:$/.test(u.protocol)) return;
  if (r.mode === 'navigate') {
    e.respondWith(fetch(r).then(res => { const c = res.clone(); caches.open(CACHE).then(ca => ca.put(r, c)); return res; })
      .catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('mesa.html'))));
    return;
  }
  const mine = u.origin === location.origin, lib = /cdn\.jsdelivr\.net|fonts\.(googleapis|gstatic)\.com/.test(u.host);
  if (!mine && !lib) return;
  e.respondWith(caches.open(CACHE).then(ca => ca.match(r).then(m => {
    const net = fetch(r).then(res => { if (res.ok) ca.put(r, res.clone()); return res; }).catch(() => m);
    return m || net;
  })));
});
