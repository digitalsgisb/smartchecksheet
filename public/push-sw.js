// Loaded into the app's service worker (vite.config.js importScripts). Shows phone reminders and opens the app on tap.
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Production Digital', {
    body: data.body || '', tag: data.tag || 'production-digital', renotify: true,
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: data.url || '/#overview' }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/#overview', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const open = windows.find(w => new URL(w.url).origin === self.location.origin);
    if (open) return open.focus().then(w => w && w.navigate ? w.navigate(url) : w);
    return self.clients.openWindow(url);
  }));
});
