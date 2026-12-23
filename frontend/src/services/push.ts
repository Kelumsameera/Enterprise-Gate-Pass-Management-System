// Push messages on this browser. Nothing is installed or asked for until the person turns them on.
import { api } from './api';
import { inApp } from './apps';

// The web view inside our own apps has these names, but no push service behind them.
const supported = () => typeof navigator !== 'undefined' && !inApp() && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const registered = async () => (supported() ? navigator.serviceWorker.getRegistration('/') : undefined);
const current = async () => (await registered())?.pushManager.getSubscription() ?? null;
const hash = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const part = (s: PushSubscription, name: 'p256dh' | 'auth') => btoa(String.fromCharCode(...new Uint8Array(s.getKey(name)!))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export type PushState = 'unsupported' | 'blocked' | 'on' | 'off';
export async function pushState(devices: string[]): Promise<PushState> {
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const s = await current();
  return s && devices.includes(await hash(s.endpoint)) ? 'on' : 'off';
}
/** Must be called from a click: browsers only ask for permission then. */
export async function turnOn(key: string): Promise<PushState> {
  if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'blocked' : 'off';
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  const { pushManager } = await navigator.serviceWorker.ready, bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const old = await pushManager.getSubscription(), same = old?.options.applicationServerKey && String(new Uint8Array(old.options.applicationServerKey)) === String(bytes);
  if (old && !same) await old.unsubscribe(); // made with an earlier key of this system
  const s = old && same ? old : await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  await api.post('/push', { endpoint: s.endpoint, p256dh: part(s, 'p256dh'), auth: part(s, 'auth') });
  return 'on';
}
export async function turnOff() {
  const s = await current();
  if (!s) return;
  await api.post('/push/off', { endpoint: s.endpoint });
  await s.unsubscribe();
}
/** After signing in: messages for someone who used this browser before stop here. */
export async function checkHere() {
  const s = await current();
  if (s && !(await api.post('/push/here', { endpoint: s.endpoint })).on) await s.unsubscribe();
}
