/* Flic Timer — offline cache so the timer works in a darkroom with no signal. */
const CACHE = "flic-timer-v48";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./icons.js",
  "./data.js",
  "./app.js",
  "./manifest.json",
  "./icon.png",
  "./icon-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Serve from cache straight away (works offline in the darkroom) and refresh the
// cached copy in the background, so updates arrive on the next launch.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(e.request);
      const fresh = fetch(e.request).then((res) => {
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      }).catch(() => null);
      if (hit) { e.waitUntil(fresh); return hit; }
      return (await fresh) || (await cache.match("./index.html"));
    })
  );
});
