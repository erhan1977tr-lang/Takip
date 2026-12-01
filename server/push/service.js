// Telefon (Web Push) bildirimleri — veritabanı tarafı (4.2.33, karar 331).
//   - Kaynak TEKTİR: zil bildirimleri (Notification). Yeni olay, yeni kitle ya da ikinci bir kuyruk yoktur; her zil satırı,
//     sahibinin "Bu cihazda bildirimleri aç" dediği cihazlara bir kez gider. Kim neyi görür kuralı zildekiyle aynıdır
//     (satır alıcıya göre zaten süzülmüş / maskeli yazılır — server/notifications/inapp.js).
//   - Metin kısadır: başlık + sipariş no (+ iç ekip için firma). Ayrıntı satırı (tutar, kullanıcı adı, hata metni, adres)
//     kilit ekranına YAZILMAZ.
//   - Anahtarlar (VAPID) işçi tarafından ilk açılışta üretilir ve saklanır (özel anahtar AUTH_SECRET ile mühürlü); sunucuda
//     elle ayar gerekmez. Yönetici tümünü Ayarlar → Entegrasyonlar'dan kapatabilir (acil durdurma).
//   - Gönderim yalnızca işçide, iş akışı işleminin DIŞINDA yapılır; push hizmetine en çok bir kez (satır önce koşullu
//     işaretlenir, sonra gönderilir — yeniden deneme yoktur; zil bildirimi zaten kalır).
import { can } from '../auth/permissions.js';
import { writeAudit } from '../orders/journal.js';
import { openSecret, sealSecret } from '../crypto/secret.js';
import { translate } from '../i18n/index.js';
import { renderInApp } from '../notifications/inapp.js';
import { safeLink } from '../notifications/feed.js';
import {
  SUBSCRIPTION_LIMITS, encryptPayload, generateVapidKeys, parseSubscription, pushEndpoint, pushOutcome, pushPayload,
  vapidAuthorization, vapidKeysValid,
} from './webpush.js';
import { apnsOutcome, apnsPayload, apnsToken, createApnsClient, createJwtCache } from './apns.js';
import { apnsReady, noteApnsState, openApnsConfig } from './apns-settings.js';

export const PUSH_KEY = 'push';
const SECRET_PURPOSE = 'push-vapid';
/** Bundan eski zil satırı telefona gönderilmez (işçi uzun süre durduysa eski bildirimler yağmaz) */
export const PUSH_WINDOW_MS = 15 * 60_000;
/** Art arda bu kadar başarısız gönderimden sonra abonelik silinir (cihaz kaybolmuş / tarayıcı silinmiş) */
export const MAX_FAILURES = 20;

async function readRow(db) {
  const row = await db.integrationSetting.findUnique({ where: { key: PUSH_KEY } });
  const v = row?.value && typeof row.value === 'object' ? row.value : {};
  return {
    enabled: v.enabled !== false, // varsayılan açık; yalnızca yönetici kapatır
    publicKey: typeof v.publicKey === 'string' ? v.publicKey : null,
    privateSealed: typeof v.privateSealed === 'string' ? v.privateSealed : null,
  };
}

/** Ekran / tarayıcı için: açık mı ve tarayıcıya verilecek açık anahtar (yoksa henüz hazır değil) */
export async function getPushSettings(db) {
  const s = await readRow(db);
  return { enabled: s.enabled, publicKey: s.publicKey, ready: s.enabled && !!s.publicKey };
}

/**
 * Anahtar çifti yoksa (ya da bozuksa) üretip saklar; varsa dokunmaz. İşçi açılışında çağrılır. Aynı anda iki çağrı tek
 * çift üretir (danışma kilidi). @returns {Promise<'EXISTS' | 'CREATED'>}
 */
export async function ensureVapidKeys(db, { secret }) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('push-vapid', 0))`;
    const s = await readRow(tx);
    const priv = s.privateSealed ? openSecret(s.privateSealed, secret, SECRET_PURPOSE) : null;
    if (s.publicKey && priv && vapidKeysValid(s.publicKey, priv)) return 'EXISTS';
    const k = generateVapidKeys();
    // Anahtar değişince eski abonelikler (eski açık anahtarla alınmış) artık çalışmaz → silinir; kullanıcı yeniden açar
    await tx.pushSubscription.deleteMany({});
    const value = { enabled: s.enabled, publicKey: k.publicKey, privateSealed: sealSecret(k.privateKey, secret, SECRET_PURPOSE) };
    await tx.integrationSetting.upsert({ where: { key: PUSH_KEY }, create: { key: PUSH_KEY, value }, update: { value } });
    return 'CREATED';
  });
}

/**
 * Yönetici: telefon bildirimlerini aç / kapat (SETTINGS_MANAGE, denetim kaydıyla). Anahtarlara ve aboneliklere dokunmaz.
 * @returns {Promise<{ ok: true } | { ok: false, code: 'FORBIDDEN' }>}
 */
export async function savePushSettings(db, { enabled }, actor) {
  if (!can(actor?.role, 'SETTINGS_MANAGE')) return { ok: false, code: 'FORBIDDEN' };
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('push-vapid', 0))`;
    const before = await readRow(tx);
    const value = { enabled: !!enabled, publicKey: before.publicKey, privateSealed: before.privateSealed };
    await tx.integrationSetting.upsert({ where: { key: PUSH_KEY }, create: { key: PUSH_KEY, value, updatedById: actor.id }, update: { value, updatedById: actor.id } });
    await writeAudit(tx, {
      action: 'SETTINGS_UPDATE', entityType: 'IntegrationSetting', entityId: PUSH_KEY, userId: actor.id,
      details: { before: { enabled: before.enabled }, after: { enabled: !!enabled } },
    }, actor);
    return { ok: true };
  });
}

/** Ekran için sayılar (yönetici kartı): abonelik ve kullanıcı sayısı */
export async function pushStats(db) {
  const [subscriptions, users] = await Promise.all([
    db.pushSubscription.count(),
    db.pushSubscription.groupBy({ by: ['userId'] }).then((r) => r.length),
  ]);
  return { subscriptions, users };
}

/**
 * Oturumdaki kullanıcının bu cihaz aboneliğini kaydeder. Aynı uç nokta başka bir kullanıcıdaysa (aynı telefonda başka
 * hesapla giriş) o kayıt bu kullanıcıya geçer — bir cihaz tek kişiye bildirim alır. Kullanıcı başına en çok 10 cihaz
 * (fazlası en eskiden silinir). Uç nokta yalnızca bilinen push hizmetleri (pushEndpoint).
 * @param {{ id: string, isActive?: boolean }} user  oturumdaki kullanıcı
 * @returns {Promise<{ ok: true } | { ok: false, code: 'ENDPOINT' | 'KEYS' | 'DISABLED' | 'FORBIDDEN' }>}
 */
export async function saveSubscription(db, { user, subscription }) {
  if (!user?.id) return { ok: false, code: 'FORBIDDEN' };
  const s = await readRow(db);
  if (!s.enabled || !s.publicKey) return { ok: false, code: 'DISABLED' };
  const sub = parseSubscription(subscription);
  if (!sub.ok) return sub;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`push-user:${user.id}`}, 0))`;
    await tx.pushSubscription.deleteMany({ where: { endpoint: sub.endpoint } });
    await tx.pushSubscription.create({ data: { userId: user.id, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth } });
    const all = await tx.pushSubscription.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    const extra = all.slice(SUBSCRIPTION_LIMITS.perUser).map((r) => r.id);
    if (extra.length) await tx.pushSubscription.deleteMany({ where: { id: { in: extra } } });
  });
  return { ok: true };
}

/**
 * Bu cihazın aboneliğini siler — yalnızca oturumdaki kullanıcının kendi kaydı (başkasının uç noktası silinmez).
 * Çıkışta da çağrılır. @returns {Promise<number>} silinen
 */
export async function removeSubscription(db, { userId, endpoint }) {
  const ep = pushEndpoint(endpoint);
  if (!userId || !ep) return 0;
  const r = await db.pushSubscription.deleteMany({ where: { userId, endpoint: ep } });
  return r.count;
}

/** Kullanıcının bu uç noktası kayıtlı mı (ayar ekranındaki düğmenin durumu) */
export async function hasSubscription(db, { userId, endpoint }) {
  const ep = pushEndpoint(endpoint);
  if (!userId || !ep) return false;
  return (await db.pushSubscription.count({ where: { userId, endpoint: ep } })) > 0;
}

/**
 * iPhone uygulaması (4.5.0, karar 337): oturumdaki kullanıcının bu cihazını kaydeder. Belirteci uygulama kabuğu verir,
 * sayfa kullanıcının oturumuyla gönderir. Web aboneliğiyle aynı kurallar: aynı cihaz başka kullanıcıdaysa bu kullanıcıya
 * geçer; kullanıcı başına en çok 10 cihaz. Telefon bildirimi kapalıysa ya da Apple ayarı yoksa kaydedilmez.
 * @param {{ id: string }} user  oturumdaki kullanıcı
 * @returns {Promise<{ ok: true } | { ok: false, code: 'TOKEN' | 'DISABLED' | 'FORBIDDEN' }>}
 */
export async function saveApnsDevice(db, { user, token }) {
  if (!user?.id) return { ok: false, code: 'FORBIDDEN' };
  const t = apnsToken(token);
  if (!t) return { ok: false, code: 'TOKEN' };
  const s = await readRow(db);
  if (!s.enabled || !(await apnsReady(db))) return { ok: false, code: 'DISABLED' };
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`push-user:${user.id}`}, 0))`;
    await tx.apnsDevice.deleteMany({ where: { token: t } });
    await tx.apnsDevice.create({ data: { userId: user.id, token: t } });
    const all = await tx.apnsDevice.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    const extra = all.slice(SUBSCRIPTION_LIMITS.perUser).map((r) => r.id);
    if (extra.length) await tx.apnsDevice.deleteMany({ where: { id: { in: extra } } });
  });
  return { ok: true };
}

/** Bu iPhone'un kaydını siler — yalnızca oturumdaki kullanıcının kendi kaydı. Çıkışta da çağrılır. @returns {Promise<number>} */
export async function removeApnsDevice(db, { userId, token }) {
  const t = apnsToken(token);
  if (!userId || !t) return 0;
  return (await db.apnsDevice.deleteMany({ where: { userId, token: t } })).count;
}

/** Kullanıcının bu iPhone'u kayıtlı mı (ayar ekranındaki düğmenin durumu) */
export async function hasApnsDevice(db, { userId, token }) {
  const t = apnsToken(token);
  if (!userId || !t) return false;
  return (await db.apnsDevice.count({ where: { userId, token: t } })) > 0;
}

/** Deneme bildirimi için: kullanıcının en az bir kayıtlı cihazı (tarayıcı ya da iPhone) var mı */
export async function hasAnyDevice(db, userId) {
  if (!userId) return false;
  const [w, a] = await Promise.all([db.pushSubscription.count({ where: { userId } }), db.apnsDevice.count({ where: { userId } })]);
  return w + a > 0;
}

const jwtCache = createJwtCache();
/** Apple kesintisinde bekletilen satırların arkasındaki satırlara ulaşmak için okunacak en çok sayfa */
const MAX_PAGES = 5;

const localeOf = (u) => {
  const l = u?.fixedLanguage || u?.language;
  return l === 'tr' ? 'tr' : 'ro';
};

/**
 * Kilit ekranında görünecek metin: zil başlığı + sipariş no (+ iç ekip için alıcıya göre maskeli firma). Ayrıntı satırı
 * (tutar, kişi adı, hata, adres) yazılmaz.
 * @param {'ro' | 'tr'} locale
 * @param {{ type?: string | null, params?: any, message?: string | null }} n
 */
export function pushText(locale, n) {
  const p = n.params && typeof n.params === 'object' && !Array.isArray(n.params) ? n.params : {};
  const { title } = renderInApp(locale, n);
  const customer = p.aud === 'customer';
  const order = p.orderNo ? (customer ? translate(locale, 'notifications.order', { orderNo: p.orderNo }) : String(p.orderNo)) : '';
  const firm = !customer && typeof p.firm === 'string' ? p.firm : '';
  return { title: title || 'TAKİP', body: [order, firm].filter(Boolean).join(' · ') };
}

/**
 * Bekleyen zil satırlarını telefonlara gönderir (işçi). Yalnızca: telefon bildirimi açık, anahtar hazır, kullanıcı aktif
 * ve silinmemiş, satır son 15 dakikada yazılmış ve aboneliğin kendisinden YENİ (abonelikten önceki eski bildirimler
 * gönderilmez). Satır önce koşullu işaretlenir (pushedAt) → aynı satır ikinci kez gönderilmez.
 * İki kanal aynı satırdan beslenir: tarayıcı / Android (Web Push) ve iPhone uygulaması (APNs, 4.5.0). Biri hazır değilse
 * diğeri çalışır; hiçbiri hazır değilse NO_KEYS.
 * @param {any} db
 * @param {{ secret: string, subject: string, fetchImpl?: typeof fetch, apnsConnect?: Function, now?: Date, limit?: number, timeoutMs?: number, log?: Function }} o
 */
export async function dispatchPush(db, { secret, subject, fetchImpl = fetch, apnsConnect = undefined, now = new Date(), limit = 100, timeoutMs = 10_000, log = () => {} }) {
  const s = await readRow(db);
  if (!s.enabled) return { skipped: 'DISABLED' };
  const privateKey = s.privateSealed ? openSecret(s.privateSealed, secret, SECRET_PURPOSE) : null;
  const web = !!(s.publicKey && privateKey && vapidKeysValid(s.publicKey, privateKey));
  const apns = await openApnsConfig(db, { secret });
  if (!web && !apns) return { skipped: 'NO_KEYS' };
  const channels = [...(web ? [{ pushSubscriptions: { some: {} } }] : []), ...(apns ? [{ apnsDevices: { some: {} } }] : [])];
  // Bekletilen (işaretlenmeyen) yalnızca-iPhone satırları sonraki sayfada dışarıda tutulur: Apple kesintisinde bu satırlar
  // partinin başını doldurup tarayıcı / Android bildirimlerini geciktiremez.
  const held = [];
  const page = () => db.notification.findMany({
    where: {
      ...(held.length ? { id: { notIn: held } } : {}),
      pushedAt: null, createdAt: { gte: new Date(now.getTime() - PUSH_WINDOW_MS) },
      user: { isActive: true, deletedAt: null, OR: channels },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: {
      id: true, type: true, params: true, message: true, link: true, createdAt: true,
      user: {
        select: {
          language: true, fixedLanguage: true,
          pushSubscriptions: { select: { id: true, endpoint: true, p256dh: true, auth: true, createdAt: true } },
          apnsDevices: { select: { id: true, token: true, createdAt: true } },
        },
      },
    },
  });
  const r = { notifications: 0, sent: 0, gone: 0, failed: 0 };
  const client = apns ? createApnsClient(apnsConnect ? { connect: apnsConnect } : {}) : null;
  /** @type {'OK' | 'AUTH' | 'DOWN' | null} */
  let apnsState = null;
  try {
    // Web Push tarafında davranış aynıdır: bekletilen satır yoksa tek sayfa okunur. Yalnızca dolu sayfada satır bekletildiyse
    // (en çok MAX_PAGES kez) sonraki sayfa okunur.
    for (let pageNo = 0; pageNo < MAX_PAGES; pageNo += 1) {
    const rows = await page();
    const heldBefore = held.length;
    for (const n of rows) {
      const subs = web ? n.user.pushSubscriptions.filter((x) => x.createdAt <= n.createdAt) : [];
      const devices = apns ? n.user.apnsDevices.filter((x) => x.createdAt <= n.createdAt) : [];
      // Apple bu turda reddetti / ulaşılamadı ve satırın yalnızca iPhone cihazı var → satır İŞARETLENMEZ; 15 dakikalık
      // pencere içinde sonraki tur yeniden dener (kısa kesintide bildirim kaybolmaz)
      if (!subs.length && devices.length && (apnsState === 'AUTH' || apnsState === 'DOWN')) { held.push(n.id); continue; }
      const claim = await db.notification.updateMany({ where: { id: n.id, pushedAt: null }, data: { pushedAt: now } });
      if (claim.count !== 1) continue;
      if (!subs.length && !devices.length) continue;
      r.notifications += 1;
      const text = pushText(localeOf(n.user), n);
      const link = safeLink(n.link);
      if (subs.length) {
        const payload = pushPayload({ ...text, link, tag: n.id });
        for (const sub of subs) {
          const outcome = await sendOne(sub, payload, { publicKey: s.publicKey, privateKey, subject, fetchImpl, now, timeoutMs });
          if (outcome === 'SENT') {
            r.sent += 1;
            await db.pushSubscription.updateMany({ where: { id: sub.id }, data: { lastSentAt: now, failures: 0 } });
          } else if (outcome === 'GONE') {
            r.gone += 1;
            await db.pushSubscription.deleteMany({ where: { id: sub.id } });
          } else {
            r.failed += 1;
            await db.pushSubscription.updateMany({ where: { id: sub.id }, data: { failures: { increment: 1 } } });
            await db.pushSubscription.deleteMany({ where: { id: sub.id, failures: { gte: MAX_FAILURES } } });
            log('telefon bildirimi gönderilemedi:', outcome);
          }
        }
      }
      if (devices.length && client && apns) {
        const payload = apnsPayload({ ...text, link });
        let answered = false;
        for (const d of devices) {
          // Apple anahtarı reddettiyse (AUTH) ya da ulaşılamıyorsa (DOWN) bu turda başka istek atılmaz; cihazlar suçlanmaz
          if (apnsState === 'AUTH' || apnsState === 'DOWN') { r.failed += 1; continue; }
          const jwt = jwtCache.get({ ...apns, now });
          const res = jwt
            ? await client.send({ token: d.token, jwt, topic: apns.bundleId, payload, id: n.id, now, timeoutMs })
            : { status: 403, reason: 'InvalidProviderToken' };
          const outcome = apnsOutcome(res.status, res.reason);
          // Zaman aşımında istek Apple'a ulaşmış olabilir → satır yeniden denenmez (çift bildirim olmasın)
          if ((outcome !== 'AUTH' && outcome !== 'DOWN') || res.reason === 'TIMEOUT') answered = true;
          if (outcome === 'SENT') {
            r.sent += 1;
            apnsState = 'OK';
            await db.apnsDevice.updateMany({ where: { id: d.id }, data: { lastSentAt: now, failures: 0 } });
          } else if (outcome === 'GONE') {
            r.gone += 1;
            apnsState = apnsState ?? 'OK';
            await db.apnsDevice.deleteMany({ where: { id: d.id } });
          } else if (outcome === 'AUTH' || outcome === 'DOWN') {
            r.failed += 1;
            apnsState = outcome;
            log('iPhone bildirimi gönderilemedi:', `${outcome}_${res.status}${res.reason ? `_${res.reason}` : ''}`);
          } else {
            r.failed += 1;
            apnsState = apnsState ?? 'OK';
            await db.apnsDevice.updateMany({ where: { id: d.id }, data: { failures: { increment: 1 } } });
            await db.apnsDevice.deleteMany({ where: { id: d.id, failures: { gte: MAX_FAILURES } } });
            log('iPhone bildirimi gönderilemedi:', `HTTP_${res.status}${res.reason ? `_${res.reason}` : ''}`);
          }
        }
        // Yalnızca iPhone cihazı olan satırda Apple hiçbir cihaz için yanıt vermediyse (anahtar reddi / kesinti) satır
        // serbest bırakılır: 15 dakikalık pencere içinde sonraki tur yeniden dener (zaman aşımı hariç — yukarıda).
        if (!subs.length && !answered) {
          r.notifications -= 1;
          held.push(n.id);
          await db.notification.updateMany({ where: { id: n.id, pushedAt: now }, data: { pushedAt: null } });
        }
      }
    }
    if (rows.length < limit || held.length === heldBefore) break;
    }
  } finally {
    client?.close();
  }
  if (apnsState) await noteApnsState(db, apnsState, now);
  return r;
}

/** Tek cihaza gönderim. Uç nokta yeniden doğrulanır; yönlendirme izlenmez; yanıt gövdesi okunmaz. Hata metni dönmez. */
async function sendOne(sub, payload, { publicKey, privateKey, subject, fetchImpl, now, timeoutMs }) {
  const endpoint = pushEndpoint(sub.endpoint);
  if (!endpoint) return 'GONE';
  try {
    const body = encryptPayload({ p256dh: sub.p256dh, auth: sub.auth, payload });
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        TTL: '86400',
        Urgency: 'normal',
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        Authorization: vapidAuthorization({ endpoint, publicKey, privateKey, subject, now }),
      },
      body,
    });
    try {
      await res.body?.cancel();
    } catch {
      // yok sayılır
    }
    const o = pushOutcome(res.status);
    return o === 'FAILED' ? `HTTP_${res.status}` : o;
  } catch (e) {
    return e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK';
  }
}
