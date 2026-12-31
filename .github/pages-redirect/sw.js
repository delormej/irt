// Self-destructing service worker to evict previously installed GitHub Pages PWA
// caches and redirect existing open clients to the Cloud Run deployment.
const TARGET_URL = 'https://irt-emotion.cloud.run/';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      } catch {
        // Ignore cache cleanup errors.
      }
      try {
        await self.registration.unregister();
      } catch {
        // Ignore unregister errors.
      }
      try {
        const clients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        await Promise.all(clients.map((client) => client.navigate(TARGET_URL).catch(() => {})));
      } catch {
        // Ignore navigation errors.
      }
    })(),
  );
});
