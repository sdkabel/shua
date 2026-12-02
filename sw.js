// Shuā service worker: offline app shell + Android share-target inbox.
const CACHE = 'shua-v2';
const SHELL = ['./', 'index.html', 'app.js', 'app.css', 'asr-worker.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png'];  // dict.json is cached on first use, not downloaded twice

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('shua-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

function saveShared(files) {
  return new Promise((res) => {
    const r = indexedDB.open('shua-inbox', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { autoIncrement: true });
    r.onsuccess = () => {
      const t = r.result.transaction('files', 'readwrite');
      for (const f of files) t.objectStore('files').add(f);
      t.oncomplete = res; t.onerror = res;
    };
    r.onerror = res;
  });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const form = await e.request.formData();
      await saveShared(form.getAll('clips').filter((f) => f instanceof File));
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Dictionary: cache first (large, rarely changes). Everything else: network first.
  if (url.pathname.endsWith('/data/dict.json')) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); return r; })));
    return;
  }
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
