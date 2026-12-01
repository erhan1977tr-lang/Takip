// iPhone uygulaması bildirimleri (APNs) — ayarlar (4.5.0, karar 337). Apple anahtarı (.p8) yalnızca Ayarlar →
// Entegrasyonlar'dan girilir, AUTH_SECRET ile mühürlü saklanır ve ekrana / kayda / denetime bir daha yazılmaz
// (yalnızca "kayıtlı" olduğu bilinir). Sunucunun .env dosyasında ayar gerekmez.
import { can } from '../auth/permissions.js';
import { writeAudit } from '../orders/journal.js';
import { openSecret, sealSecret } from '../crypto/secret.js';
import { apnsPrivateKey, parseApnsConfig } from './apns.js';

export const APNS_KEY = 'apns';
export const APNS_STATUS_KEY = 'apns-status';
const SECRET_PURPOSE = 'push-apns';
/** İşçinin yazdığı son durum kodları (ekranda sabit metne çevrilir) */
export const APNS_STATES = Object.freeze(['OK', 'AUTH', 'DOWN']);

async function readRow(db) {
  const row = await db.integrationSetting.findUnique({ where: { key: APNS_KEY } });
  const v = row?.value && typeof row.value === 'object' && !Array.isArray(row.value) ? row.value : {};
  const str = (x) => (typeof x === 'string' ? x : '');
  return { keyId: str(v.keyId), teamId: str(v.teamId), bundleId: str(v.bundleId), keySealed: str(v.keySealed) };
}

/** Ekran için: alanlar ve anahtarın kayıtlı olup olmadığı. Anahtarın kendisi DÖNMEZ. */
export async function getApnsSettings(db) {
  const s = await readRow(db);
  const hasKey = !!s.keySealed;
  return { keyId: s.keyId, teamId: s.teamId, bundleId: s.bundleId, hasKey, ready: !!(s.keyId && s.teamId && s.bundleId && hasKey) };
}

/** Kullanıcı ekranı için tek soru: iPhone uygulaması bildirimi kurulmuş mu */
export async function apnsReady(db) {
  return (await getApnsSettings(db)).ready;
}

/**
 * Gönderim için açılmış ayar (yalnızca işçi). Eksik ya da açılamayan anahtar → null.
 * @returns {Promise<{ keyId: string, teamId: string, bundleId: string, pem: string } | null>}
 */
export async function openApnsConfig(db, { secret }) {
  const s = await readRow(db);
  if (!s.keyId || !s.teamId || !s.bundleId || !s.keySealed) return null;
  const pem = openSecret(s.keySealed, secret, SECRET_PURPOSE);
  if (!pem || !apnsPrivateKey(pem)) return null;
  return { keyId: s.keyId, teamId: s.teamId, bundleId: s.bundleId, pem };
}

/**
 * Yönetici: Apple ayarlarını kaydeder (SETTINGS_MANAGE, denetim kaydıyla — anahtar denetime yazılmaz). Anahtar alanı boş
 * bırakılırsa kayıtlı anahtar kalır; `clear` ile tüm ayar ve kayıtlı iPhone cihazları silinir.
 * @returns {Promise<{ ok: true } | { ok: false, code: 'FORBIDDEN' | 'KEY_ID' | 'TEAM_ID' | 'BUNDLE_ID' | 'KEY' | 'KEY_REQUIRED' }>}
 */
export async function saveApnsSettings(db, input, actor, { secret }) {
  if (!can(actor?.role, 'SETTINGS_MANAGE')) return { ok: false, code: 'FORBIDDEN' };
  const clear = input?.clear === true;
  const parsed = clear ? null : parseApnsConfig(input ?? {});
  if (parsed && !parsed.ok) return parsed;
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('push-apns', 0))`;
    const before = await readRow(tx);
    const seen = (s) => ({ keyId: s.keyId, teamId: s.teamId, bundleId: s.bundleId, hasKey: !!s.keySealed });
    let value;
    if (clear) {
      value = { keyId: '', teamId: '', bundleId: '', keySealed: '' };
    } else {
      const keySealed = parsed.pem ? sealSecret(parsed.pem, secret, SECRET_PURPOSE) : before.keySealed;
      if (!keySealed) return { ok: false, code: 'KEY_REQUIRED' };
      value = { keyId: parsed.keyId, teamId: parsed.teamId, bundleId: parsed.bundleId, keySealed };
    }
    await tx.integrationSetting.upsert({ where: { key: APNS_KEY }, create: { key: APNS_KEY, value, updatedById: actor.id }, update: { value, updatedById: actor.id } });
    // Uygulama kimliği değişirse (ya da ayar silinirse) eski cihaz kayıtları artık geçersizdir → silinir; kullanıcı yeniden açar
    let devices = 0;
    if (clear || (before.bundleId && before.bundleId !== value.bundleId)) devices = (await tx.apnsDevice.deleteMany({})).count;
    await tx.integrationSetting.deleteMany({ where: { key: APNS_STATUS_KEY } });
    await writeAudit(tx, {
      action: 'SETTINGS_UPDATE', entityType: 'IntegrationSetting', entityId: APNS_KEY, userId: actor.id,
      details: { before: seen(before), after: seen(value), keyChanged: clear ? !!before.keySealed : !!parsed.pem, devicesRemoved: devices },
    }, actor);
    return { ok: true };
  });
}

/** Ekran için: kayıtlı iPhone cihazı ve kullanıcı sayısı + işçinin yazdığı son durum */
export async function apnsStats(db) {
  const [devices, users, row] = await Promise.all([
    db.apnsDevice.count(),
    db.apnsDevice.groupBy({ by: ['userId'] }).then((r) => r.length),
    db.integrationSetting.findUnique({ where: { key: APNS_STATUS_KEY } }),
  ]);
  const v = row?.value && typeof row.value === 'object' && !Array.isArray(row.value) ? row.value : {};
  const state = APNS_STATES.includes(v.state) ? v.state : null;
  const at = typeof v.at === 'string' && !Number.isNaN(Date.parse(v.at)) ? new Date(v.at) : null;
  return { devices, users, state, at: state ? at : null };
}

/** İşçi: son durum yalnızca DEĞİŞTİĞİNDE yazılır (her turda yazma yok). Hata vermez. */
export async function noteApnsState(db, state, now = new Date()) {
  if (!APNS_STATES.includes(state)) return;
  try {
    const row = await db.integrationSetting.findUnique({ where: { key: APNS_STATUS_KEY } });
    if (row?.value && typeof row.value === 'object' && row.value.state === state) return;
    const value = { state, at: now.toISOString() };
    await db.integrationSetting.upsert({ where: { key: APNS_STATUS_KEY }, create: { key: APNS_STATUS_KEY, value }, update: { value } });
  } catch {
    // durum yazılamadıysa gönderim etkilenmez
  }
}
