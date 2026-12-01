'use server';

import { db } from '@/lib/db';
import { requireUser } from '@/lib/auth/session';
import { audit } from '@/lib/audit';
import { createRateLimiter } from '@/server/security/rate-limit.js';
import { createNotifications } from '@/server/notifications/inapp.js';
import {
  getPushSettings, hasAnyDevice, hasApnsDevice, hasSubscription, removeApnsDevice, removeSubscription, saveApnsDevice, saveSubscription,
} from '@/server/push/service.js';
import { apnsReady } from '@/server/push/apns-settings.js';

// Telefon bildirimi (4.2.33, karar 331): yalnızca oturumdaki kullanıcının KENDİ cihaz kaydı. Uç nokta tarayıcıdan gelir ve
// yalnızca bilinen push hizmetlerinden biri olabilir (server/push/webpush.js). Denetim kaydına uç nokta yazılmaz.
const limiter = createRateLimiter({ limit: 30, windowMs: 10 * 60_000 });
const testLimiter = createRateLimiter({ limit: 3, windowMs: 10 * 60_000 });

export type PushState = { ready: boolean, registered: boolean };

export async function pushStatusAction(endpoint: string | null): Promise<PushState> {
  const user = await requireUser();
  const s = await getPushSettings(db);
  const registered = s.ready && !!endpoint ? await hasSubscription(db, { userId: user.id, endpoint }) : false;
  return { ready: s.ready, registered };
}

export async function savePushAction(subscription: unknown): Promise<{ ok: boolean, code?: string }> {
  const user = await requireUser();
  if (!limiter.take(`push:${user.id}`).ok) return { ok: false, code: 'RATE_LIMIT' };
  const r = await saveSubscription(db, { user, subscription });
  if (r.ok) await audit('PUSH_SUBSCRIBED', 'User', user.id, user.id, {});
  return r.ok ? { ok: true } : { ok: false, code: r.code };
}

export async function removePushAction(endpoint: string): Promise<{ ok: boolean }> {
  const user = await requireUser();
  if (!limiter.take(`push:${user.id}`).ok) return { ok: false };
  const n = await removeSubscription(db, { userId: user.id, endpoint });
  if (n) await audit('PUSH_UNSUBSCRIBED', 'User', user.id, user.id, {});
  return { ok: true };
}

/** Deneme bildirimi: zile bir satır yazılır, işçi birkaç saniye içinde telefona gönderir (10 dakikada en çok 3). */
export async function testPushAction(): Promise<{ ok: boolean, code?: string }> {
  const user = await requireUser();
  if (!testLimiter.take(`push-test:${user.id}`).ok) return { ok: false, code: 'RATE_LIMIT' };
  const s = await getPushSettings(db);
  // Tarayıcı kanalı hazır değilse yalnızca iPhone uygulaması kanalı (4.5.0) hazır olabilir; kayıtlı cihaz yoksa deneme yazılmaz
  // (tarayıcı kanalı hazırsa davranış 4.2.33'teki gibidir: cihaz kaydı aranmaz)
  if (!s.enabled) return { ok: false, code: 'DISABLED' };
  if (!s.ready && !(await apnsReady(db) && await hasAnyDevice(db, user.id))) return { ok: false, code: 'DISABLED' };
  await createNotifications(db, {
    key: `push-test:${user.id}:${Date.now()}`, type: 'PUSH_TEST', link: '/ayarlar',
    users: [{ id: user.id, appRole: user.appRole, aud: user.type === 'CUSTOMER' ? 'customer' : 'staff' }],
  });
  return { ok: true };
}

// iPhone uygulaması (App Store kabuğu, 4.5.0, karar 337): cihaz belirtecini kabuk verir, sayfa kullanıcının oturumuyla buraya
// gönderir. Yalnızca oturumdaki kullanıcının KENDİ cihaz kaydı; belirteç denetim kaydına yazılmaz.
export async function apnsStatusAction(token: string | null): Promise<PushState> {
  const user = await requireUser();
  const s = await getPushSettings(db);
  const ready = s.enabled && await apnsReady(db);
  const registered = ready && !!token ? await hasApnsDevice(db, { userId: user.id, token }) : false;
  return { ready, registered };
}

export async function saveApnsAction(token: string): Promise<{ ok: boolean, code?: string }> {
  const user = await requireUser();
  if (!limiter.take(`push:${user.id}`).ok) return { ok: false, code: 'RATE_LIMIT' };
  const r = await saveApnsDevice(db, { user, token });
  if (r.ok) await audit('PUSH_SUBSCRIBED', 'User', user.id, user.id, { channel: 'ios' });
  return r.ok ? { ok: true } : { ok: false, code: r.code };
}

export async function removeApnsAction(token: string): Promise<{ ok: boolean }> {
  const user = await requireUser();
  if (!limiter.take(`push:${user.id}`).ok) return { ok: false };
  const n = await removeApnsDevice(db, { userId: user.id, token });
  if (n) await audit('PUSH_UNSUBSCRIBED', 'User', user.id, user.id, { channel: 'ios' });
  return { ok: true };
}
