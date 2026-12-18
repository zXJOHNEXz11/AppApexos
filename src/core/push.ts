import { Api } from '../config/endpoints';
import { api } from '../services/apiClient';

/**
 * Recordatorios push (Web Push). El celular se suscribe con la llave pública del
 * servidor y le entrega su suscripción; el servidor es quien manda los avisos.
 */

export type PushSupport = 'ok' | 'sin_soporte' | 'bloqueado';

/** iOS solo admite push con la app instalada en la pantalla de inicio. */
export function isIos(ua = navigator.userAgent): boolean {
  return /iPad|iPhone|iPod/.test(ua);
}

export function pushSupport(): PushSupport {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'sin_soporte';
  if (Notification.permission === 'denied') return 'bloqueado';
  return 'ok';
}

/** La llave VAPID viene en base64url; el navegador la pide como bytes. */
export function urlBase64ToBytes(b64: string): Uint8Array {
  const padded = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  return navigator.serviceWorker.ready;
}

/** ¿Este celular ya tiene una suscripción activa en el navegador? */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() === 'sin_soporte') return null;
  return (await registration()).pushManager.getSubscription();
}

export interface PushServerStatus {
  enabled: boolean;
  devices: number;
}

export async function fetchPushStatus(): Promise<PushServerStatus> {
  const s = (await api.get<Record<string, unknown>>(Api.pushStatus)) ?? {};
  return { enabled: s.enabled === true, devices: Number(s.devices ?? 0) };
}

/** Pide permiso, se suscribe y registra el celular en el servidor. */
export async function enablePush(): Promise<void> {
  const cfg = (await api.get<Record<string, unknown>>(Api.pushConfig)) ?? {};
  const key = typeof cfg.public_key === 'string' ? cfg.public_key : '';
  if (cfg.enabled !== true || !key) throw new Error('Los recordatorios aún no están activados en el servidor.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('No diste permiso para las notificaciones. Puedes activarlo en los ajustes del navegador.');
  const reg = await registration();
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(key) as BufferSource }));
  const json = sub.toJSON();
  await api.post(Api.pushSubscriptions, {
    endpoint: json.endpoint,
    keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth },
    user_agent: navigator.userAgent.slice(0, 300),
  });
}

/** Quita el celular del servidor y cancela la suscripción del navegador. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.send('DELETE', Api.pushSubscriptions, { body: { endpoint: sub.endpoint } });
  await sub.unsubscribe();
}

export async function sendPushTest(): Promise<void> {
  await api.post(Api.pushTest, {});
}
