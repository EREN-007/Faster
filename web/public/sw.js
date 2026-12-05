// Chemins relatifs : fonctionne à la racine d'un domaine comme dans un sous-dossier (GitHub Pages).
// Service worker minimal : met en cache l'application et les tuiles déjà vues
// pour un fonctionnement dégradé hors ligne (tournée déjà calculée).
const CACHE = "faster-v3";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"])));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // L'API et les WebSockets passent toujours en direct : jamais de données personnelles en cache.
  if (e.request.method !== "GET" || url.pathname.includes("/api/") || url.pathname.includes("/ws/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && (url.origin === location.origin || /tiles|pbf|png|json/.test(url.pathname))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("./index.html"))),
  );
});
