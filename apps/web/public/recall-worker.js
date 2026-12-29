self.addEventListener('push', (event) => {
  let roundId;
  try { roundId = event.data?.json().roundId; } catch { return; }
  if (typeof roundId !== 'string' || !/^[a-f0-9-]{36}$/i.test(roundId)) return;
  const url = `/journal?recall=${roundId}`;
  event.waitUntil(self.registration.showNotification('Time to recall', {
    body: 'Recall what you did since you started this round. Tap to return to your journal.',
    icon: '/icons/studieberry-192.png',
    tag: `recall-${roundId}`,
    renotify: true,
    data: { url },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destination = new URL(event.notification.data?.url ?? '/journal', self.location.origin);
  if (destination.origin !== self.location.origin || destination.pathname !== '/journal') return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const openJournal = windows.find(({ url }) => new URL(url).pathname === '/journal');
    if (openJournal) {
      const navigated = await openJournal.navigate(destination.href).catch(() => null);
      if (navigated) return navigated.focus();
    }
    return self.clients.openWindow(destination.href);
  })());
});
