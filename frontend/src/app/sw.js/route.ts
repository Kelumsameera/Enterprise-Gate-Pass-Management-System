/** The service worker. It only shows push messages: it stores no pages or records, so nothing old can ever be shown at a gate. */
const worker = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(String(m.title || 'Gate Pass Management System'), { tag: String(m.tag || 'gpms'), icon: '/api/v1/branding/logo', data: { link: m.link } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = String((e.notification.data || {}).link || '/notifications'), url = new URL(link, self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (open) => {
    for (const w of open) if ('navigate' in w) { try { await w.focus(); await w.navigate(url.href); return; } catch {} }
    await self.clients.openWindow(url.href);
  }));
});
`;
export const GET = () => new Response(worker, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
