// sw.js - the "service worker": a small script the browser keeps running in the background
// for this site. It's what makes Chrome/Edge offer "Install app", and here it does one
// more job: if the PC is off (so the server can't be reached), it shows a friendly
// "can't reach your PC" page instead of the browser's error screen.
//
// It never stores your notes: every page still comes live from the PC.

const CACHE = "pm-offline-v1";
const OFFLINE_URL = "/offline";

self.addEventListener("install", (event) => {
  // Save the offline page ahead of time, while we're still online.
  event.waitUntil(caches.open(CACHE).then((c) => c.add(OFFLINE_URL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Only page loads (not images/API calls) get the offline fallback.
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(OFFLINE_URL))
  );
});
