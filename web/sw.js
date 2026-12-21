// sw.js - makes the app installable and lets its screens load even on a bad connection.
// It caches only the app's own files (HTML/JS/CSS/icons), never your notes.
// Strategy "network first": always try the internet; use the saved copy if that fails.

const CACHE = "pm-shell-v8";
const SHELL = ["./", "index.html", "style.css?v=8", "app.js?v=8", "names.js?v=8", "filing.js?v=8", "config.js?v=8",
               "vendor/supabase.js", "manifest.json", "icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;  // Supabase etc.: untouched
  e.respondWith(
    // cache: "no-cache" = ask the server "has this file changed?" every time, so an update
    // reaches your phone on the next open instead of the browser reusing an old copy.
    fetch(e.request, { cache: "no-cache" })
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
