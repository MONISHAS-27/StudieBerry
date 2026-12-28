import { api } from './api';

export function supportsRecallNotifications() {
  return 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
}

export async function registerRecallNotifications() {
  if (!supportsRecallNotifications() || await Notification.requestPermission() !== 'granted') return;
  const [{ publicKey }] = await Promise.all([
    api<{ publicKey: string }>('/tracking/push'),
    navigator.serviceWorker.register('/recall-worker.js', { scope: '/' }),
  ]);
  const worker = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (character) => character.charCodeAt(0));
  const subscription = await worker.pushManager.getSubscription() ?? await worker.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: key,
  });
  const { id } = await api<{ id: string }>('/tracking/push', { method: 'PUT', body: subscription.toJSON() });
  return id;
}
