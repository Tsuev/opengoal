/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

declare const self: ServiceWorkerGlobalScope;

cleanupOutdatedCaches();
precacheAndRoute((self as any).__WB_MANIFEST || []);

registerRoute(
  new NavigationRoute(
    async ({ request }) => {
      try {
        const fresh = await fetch(request);
        if (fresh && fresh.ok) return fresh;
      } catch {
        /* offline */
      }
      const cached = await caches.match('/index.html');
      if (cached) return cached;
      return fetch(request);
    },
    { denylist: [/^\/api\//] },
  ),
);

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data: any = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'OpenGoal', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'OpenGoal';
  const options: NotificationOptions = {
    body: data.body || '',
    tag: data.tag || 'opengoal',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: data.url || '/today' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/today', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) {
            try {
              await (client as WindowClient).navigate(target);
            } catch {
              /* ignore navigation failure */
            }
          }
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});

export {};
