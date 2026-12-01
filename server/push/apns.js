// iPhone uygulaması (App Store, ro.gkh.takip) için Apple bildirimleri — APNs (4.5.0, karar 337). Bağımlılık yok: sağlayıcı
// belirteci (ES256 JWT) node:crypto ile, gönderim node:http2 ile yapılır.
//   - Sunucu adresi SABİTTİR (api.push.apple.com — üretim; TestFlight de üretimi kullanır). Adres hiçbir ayardan, istekten
//     ya da veritabanından okunmaz.
//   - Cihaz belirteci yalnızca onaltılık metindir (yol parçası olarak kullanılır — başka karakter kabul edilmez).
//   - İçerik kabukla anlaşılan sözleşmedir: metin aps.alert.title / aps.alert.body, hedef üst düzey `path` (uygulama içi
//     yol; kabuk yalnızca "/" ile başlayan ve https://takip.gkh.ro içinde kalan yolu açar). Simge rozeti yok.
//   - Hata metni olarak yalnızca sabit kodlar döner; belirteç, anahtar ya da Apple'ın ham yanıtı kayda / ekrana geçmez.
import crypto from 'node:crypto';
import http2 from 'node:http2';

export const APNS_HOST = 'api.push.apple.com';
/** Apple'ın kabul ettiği en büyük içerik (bayt) */
export const APNS_PAYLOAD_MAX = 4096;
/** Sağlayıcı belirteci bu süre boyunca yeniden kullanılır (Apple: 20 dakikadan sık yenileme reddedilir, 60 dakikadan eskisi geçersiz) */
export const APNS_JWT_TTL_MS = 40 * 60_000;
const RESPONSE_MAX = 4096;

const b64u = (v) => Buffer.from(v).toString('base64url');

/** Cihaz belirteci: küçük harfli onaltılık, 64–200 karakter, çift uzunluk. Değilse null. */
export function apnsToken(value) {
  if (typeof value !== 'string') return null;
  const t = value.trim().toLowerCase();
  return /^[0-9a-f]{64,200}$/.test(t) && t.length % 2 === 0 ? t : null;
}

const KEY_ID = /^[A-Z0-9]{10}$/;
const TEAM_ID = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** .p8 içeriği → özel anahtar nesnesi (P-256). Geçersizse null. */
export function apnsPrivateKey(pem) {
  try {
    const text = String(pem ?? '').trim();
    if (!text.includes('PRIVATE KEY') || text.length > 4000) return null;
    const key = crypto.createPrivateKey({ key: text, format: 'pem' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return key;
  } catch {
    return null;
  }
}

/**
 * Yöneticinin girdiği Apple ayarları. @returns {{ ok: true, keyId: string, teamId: string, bundleId: string, pem: string | null }
 *   | { ok: false, code: 'KEY_ID' | 'TEAM_ID' | 'BUNDLE_ID' | 'KEY' }}  pem null = anahtar alanı boş (kayıtlı olan kalır)
 */
export function parseApnsConfig({ keyId, teamId, bundleId, pem }) {
  const k = String(keyId ?? '').trim().toUpperCase();
  const t = String(teamId ?? '').trim().toUpperCase();
  const b = String(bundleId ?? '').trim();
  if (!KEY_ID.test(k)) return { ok: false, code: 'KEY_ID' };
  if (!TEAM_ID.test(t)) return { ok: false, code: 'TEAM_ID' };
  if (!BUNDLE_ID.test(b) || b.length > 155) return { ok: false, code: 'BUNDLE_ID' };
  const p = String(pem ?? '').replace(/\r\n?/g, '\n').trim();
  if (!p) return { ok: true, keyId: k, teamId: t, bundleId: b, pem: null };
  if (!apnsPrivateKey(p)) return { ok: false, code: 'KEY' };
  return { ok: true, keyId: k, teamId: t, bundleId: b, pem: p };
}

/** Sağlayıcı belirteci (JWT, ES256): başlık { alg, kid }, içerik { iss: ekip, iat } */
export function apnsJwt({ keyId, teamId, key, now = new Date() }) {
  const header = b64u(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const claims = b64u(JSON.stringify({ iss: teamId, iat: Math.floor(now.getTime() / 1000) }));
  const data = `${header}.${claims}`;
  const sig = crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
  return `${data}.${b64u(sig)}`;
}

/** Belirteç önbelleği: aynı anahtarla 40 dakika boyunca tek belirteç (Apple sık yenilemeyi reddeder) */
export function createJwtCache() {
  let held = null;
  return {
    get({ keyId, teamId, pem, now = new Date() }) {
      const id = crypto.createHash('sha256').update(`${keyId}|${teamId}|${pem}`).digest('hex');
      const age = held ? now.getTime() - held.at : Infinity;
      if (held && held.id === id && age >= 0 && age < APNS_JWT_TTL_MS) return held.jwt;
      const key = apnsPrivateKey(pem);
      if (!key) return null;
      held = { id, at: now.getTime(), jwt: apnsJwt({ keyId, teamId, key, now }) };
      return held.jwt;
    },
    clear() { held = null; },
  };
}

/**
 * Bildirim içeriği (JSON). Uzun metin kısaltılır; yol uygulama içi değilse "/".
 * @param {{ title: string, body: string, link: string | null }} n
 */
export function apnsPayload({ title, body, link }) {
  const cut = (s, n) => {
    const v = String(s ?? '').replace(/\s+/g, ' ').trim();
    return v.length > n ? `${v.slice(0, n - 1)}…` : v;
  };
  const b = cut(body, 240);
  const alert = { title: cut(title, 120) || 'TAKİP', ...(b ? { body: b } : {}) };
  return Buffer.from(JSON.stringify({ aps: { alert, sound: 'default' }, path: link ?? '/' }));
}

/**
 * Apple'ın yanıtı ne demek:
 *   SENT  — 200
 *   GONE  — 410, ya da 400 BadDeviceToken (cihaz kaydı bitti → silinir)
 *   AUTH  — 403 (anahtar / Key ID / Team ID reddedildi — cihazın suçu değil; ayar düzeltilmeli)
 *   DOWN  — 429, 5xx, ağ hatası, zaman aşımı (geçici — cihaz başarısızlığı sayılmaz)
 *   FAILED — diğer (bu cihaza özgü kalıcı hata)
 * @param {number} status
 * @param {string | null} reason
 */
export function apnsOutcome(status, reason) {
  if (status === 200) return 'SENT';
  if (status === 410) return 'GONE';
  if (status === 400 && reason === 'BadDeviceToken') return 'GONE';
  if (status === 403) return 'AUTH';
  if (status === 0 || status === 429 || status >= 500) return 'DOWN';
  return 'FAILED';
}

function reasonOf(buf) {
  try {
    const r = JSON.parse(buf.toString('utf8'))?.reason;
    return typeof r === 'string' && /^[A-Za-z]{1,40}$/.test(r) ? r : null;
  } catch {
    return null;
  }
}

/**
 * Apple'a bağlantı (HTTP/2). Bir çalıştırma boyunca tek oturum kullanılır; iş bitince close(). Testler `connect` ile
 * yerel sahte sunucuya bağlanır — testten Apple'a istek gitmez.
 * @param {{ connect?: (authority: string) => import('node:http2').ClientHttp2Session }} [o]
 */
export function createApnsClient({ connect = (authority) => http2.connect(authority) } = {}) {
  let session = null;
  const drop = () => {
    const s = session;
    session = null;
    try { s?.destroy(); } catch { /* yok sayılır */ }
  };
  const open = () => {
    if (!session || session.closed || session.destroyed) {
      session = connect(`https://${APNS_HOST}`);
      session.on('error', () => {});
    }
    return session;
  };
  return {
    /**
     * Tek cihaza gönderim. @returns {Promise<{ status: number, reason: string | null }>}  status 0 = yanıt alınamadı
     * @param {{ token: string, jwt: string, topic: string, payload: Buffer, id?: string, now?: Date, timeoutMs?: number }} m
     */
    send({ token, jwt, topic, payload, id = undefined, now = new Date(), timeoutMs = 10_000 }) {
      const device = apnsToken(token);
      if (!device) return Promise.resolve({ status: 400, reason: 'BadDeviceToken' });
      if (payload.length > APNS_PAYLOAD_MAX) return Promise.resolve({ status: 413, reason: 'PayloadTooLarge' });
      return new Promise((resolve) => {
        let done = false;
        let req = null;
        const finish = (v, broken = false) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (broken) {
            try { req?.close(http2.constants.NGHTTP2_CANCEL); } catch { /* yok sayılır */ }
            drop();
          }
          resolve(v);
        };
        const timer = setTimeout(() => finish({ status: 0, reason: 'TIMEOUT' }, true), timeoutMs);
        try {
          req = open().request({
            ':method': 'POST',
            ':path': `/3/device/${device}`,
            authorization: `bearer ${jwt}`,
            'apns-topic': topic,
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-expiration': String(Math.floor(now.getTime() / 1000) + 86_400),
            ...(id && /^[\w-]{1,64}$/.test(id) ? { 'apns-collapse-id': id } : {}),
            'content-type': 'application/json',
            'content-length': String(payload.length),
          });
          let status = 0;
          let size = 0;
          const chunks = [];
          req.on('response', (h) => { status = Number(h[':status']) || 0; });
          req.on('data', (c) => {
            size += c.length;
            if (size <= RESPONSE_MAX) chunks.push(c);
          });
          req.on('end', () => finish({ status, reason: status === 200 ? null : reasonOf(Buffer.concat(chunks)) }, status === 0));
          req.on('error', () => finish({ status: 0, reason: 'NETWORK' }, true));
          req.end(payload);
        } catch {
          finish({ status: 0, reason: 'NETWORK' }, true);
        }
      });
    },
    close() {
      const s = session;
      session = null;
      try { s?.close(); } catch { /* yok sayılır */ }
    },
  };
}
