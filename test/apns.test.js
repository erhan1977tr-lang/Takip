// iPhone uygulaması bildirimleri — APNs istemcisi (4.5.0, karar 337). Apple'a GERÇEK istek yapılmaz: istemci, `connect`
// ile verilen yerel sahte HTTP/2 sunucusuna (127.0.0.1) bağlanır.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APNS_HOST, APNS_JWT_TTL_MS, APNS_PAYLOAD_MAX, apnsJwt, apnsOutcome, apnsPayload, apnsPrivateKey, apnsToken,
  createApnsClient, createJwtCache, parseApnsConfig,
} from '../server/push/apns.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const TOKEN = 'ab'.repeat(32);

test('cihaz belirteci: yalnızca onaltılık, 64–200 karakter, çift uzunluk', () => {
  assert.equal(apnsToken(TOKEN), TOKEN);
  assert.equal(apnsToken(` ${TOKEN.toUpperCase()} `), TOKEN);
  assert.equal(apnsToken('a'.repeat(200)), 'a'.repeat(200));
  for (const bad of [null, undefined, 5, {}, '', 'a'.repeat(63), 'a'.repeat(65), 'a'.repeat(202), `${'a'.repeat(62)}/x`, `${'a'.repeat(60)}..%2f`, `${'a'.repeat(63)}g`, `${TOKEN}\n`.replace('\n', '\nx')]) {
    assert.equal(apnsToken(bad), null, String(bad).slice(0, 20));
  }
});

test('ayar doğrulama: Key ID / Team ID / Bundle ID / anahtar; boş anahtar = kayıtlı olan kalır', () => {
  const ok = parseApnsConfig({ keyId: ' abc123defg ', teamId: '8s5ws8fft4', bundleId: ' ro.gkh.takip ', pem: PEM.replace(/\n/g, '\r\n') });
  assert.equal(ok.ok, true);
  assert.equal(ok.keyId, 'ABC123DEFG');
  assert.equal(ok.teamId, '8S5WS8FFT4');
  assert.equal(ok.bundleId, 'ro.gkh.takip');
  assert.ok(!ok.pem.includes('\r'));
  assert.equal(parseApnsConfig({ keyId: 'ABC123DEFG', teamId: '8S5WS8FFT4', bundleId: 'ro.gkh.takip', pem: '  ' }).pem, null);
  const base = { keyId: 'ABC123DEFG', teamId: '8S5WS8FFT4', bundleId: 'ro.gkh.takip', pem: PEM };
  assert.equal(parseApnsConfig({ ...base, keyId: 'ABC' }).code, 'KEY_ID');
  assert.equal(parseApnsConfig({ ...base, keyId: 'ABC123DEF/' }).code, 'KEY_ID');
  assert.equal(parseApnsConfig({ ...base, teamId: '' }).code, 'TEAM_ID');
  assert.equal(parseApnsConfig({ ...base, bundleId: 'takip' }).code, 'BUNDLE_ID');
  assert.equal(parseApnsConfig({ ...base, bundleId: 'ro.gkh.takip\r\nx: y' }).code, 'BUNDLE_ID');
  assert.equal(parseApnsConfig({ ...base, pem: 'merhaba' }).code, 'KEY');
  // P-256 olmayan anahtarlar kabul edilmez
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.equal(parseApnsConfig({ ...base, pem: rsa }).code, 'KEY');
  assert.equal(parseApnsConfig({ ...base, pem: p384 }).code, 'KEY');
  assert.equal(apnsPrivateKey(pair.publicKey.export({ type: 'spki', format: 'pem' })), null);
  // Hata sonucu anahtarı taşımaz
  assert.deepEqual(Object.keys(parseApnsConfig({ ...base, pem: 'x PRIVATE KEY x' })).sort(), ['code', 'ok']);
});

test('sağlayıcı belirteci: ES256, kid / iss / iat; imza açık anahtarla doğrulanır; 40 dakika yeniden kullanılır', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const jwt = apnsJwt({ keyId: 'ABC123DEFG', teamId: '8S5WS8FFT4', key: apnsPrivateKey(PEM), now });
  const [h, c, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'ES256', kid: 'ABC123DEFG' });
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url').toString()), { iss: '8S5WS8FFT4', iat: Math.floor(now.getTime() / 1000) });
  const sig = Buffer.from(s, 'base64url');
  assert.equal(sig.length, 64);
  assert.equal(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, sig), true);

  const cache = createJwtCache();
  const cfg = { keyId: 'ABC123DEFG', teamId: '8S5WS8FFT4', pem: PEM };
  const a = cache.get({ ...cfg, now });
  assert.equal(cache.get({ ...cfg, now: new Date(now.getTime() + APNS_JWT_TTL_MS - 1) }), a, 'süre içinde aynı belirteç');
  const b = cache.get({ ...cfg, now: new Date(now.getTime() + APNS_JWT_TTL_MS) });
  assert.notEqual(b, a, 'süre dolunca yenilenir');
  assert.notEqual(cache.get({ ...cfg, keyId: 'ZZZ123DEFG', now: new Date(now.getTime() + APNS_JWT_TTL_MS + 1) }), b, 'ayar değişince yenilenir');
  cache.clear();
  assert.equal(cache.get({ ...cfg, pem: 'bozuk', now }), null);
  // Saat geri giderse eski belirteç kullanılmaz
  const c1 = cache.get({ ...cfg, now });
  assert.notEqual(cache.get({ ...cfg, now: new Date(now.getTime() - 5000) }), c1);
});

test('içerik: kabukla sözleşme — aps.alert.title / body, üst düzey path; rozet yok; uzun metin kısalır', () => {
  const p = JSON.parse(apnsPayload({ title: 'Teklif gönderildi', body: 'GLA7', link: '/siparisler/abc#teklif' }).toString());
  assert.deepEqual(p, { aps: { alert: { title: 'Teklif gönderildi', body: 'GLA7' }, sound: 'default' }, path: '/siparisler/abc#teklif' });
  const q = JSON.parse(apnsPayload({ title: '', body: '', link: null }).toString());
  assert.deepEqual(q, { aps: { alert: { title: 'TAKİP' }, sound: 'default' }, path: '/' });
  assert.equal('badge' in q.aps, false);
  const long = apnsPayload({ title: 'ş'.repeat(5000), body: 'ğ\n'.repeat(5000), link: '/x' });
  assert.ok(long.length < APNS_PAYLOAD_MAX);
  assert.equal(JSON.parse(long.toString()).aps.alert.title.length, 120);
});

test('yanıt sınıfları: cihaz yalnızca kendi hatasından sorumlu tutulur', () => {
  assert.equal(apnsOutcome(200, null), 'SENT');
  assert.equal(apnsOutcome(410, 'Unregistered'), 'GONE');
  assert.equal(apnsOutcome(400, 'BadDeviceToken'), 'GONE');
  assert.equal(apnsOutcome(400, 'DeviceTokenNotForTopic'), 'FAILED');
  assert.equal(apnsOutcome(400, null), 'FAILED');
  assert.equal(apnsOutcome(413, 'PayloadTooLarge'), 'FAILED');
  for (const r of ['InvalidProviderToken', 'ExpiredProviderToken', 'BadCertificate', null]) assert.equal(apnsOutcome(403, r), 'AUTH');
  for (const st of [0, 429, 500, 503]) assert.equal(apnsOutcome(st, null), 'DOWN');
});

/** Yerel sahte APNs (şifresiz HTTP/2, yalnızca 127.0.0.1) */
async function fakeApns(handler) {
  const seen = [];
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => {
      const req = { headers, body: Buffer.concat(chunks).toString() };
      seen.push(req);
      handler(stream, req);
    });
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const { port } = server.address();
  const authorities = [];
  const sessions = [];
  const connect = (authority) => {
    authorities.push(authority);
    const s = http2.connect(`http://127.0.0.1:${port}`);
    sessions.push(s);
    return s;
  };
  const stop = async () => {
    for (const s of sessions) s.destroy();
    await new Promise((res) => server.close(res));
  };
  return { seen, connect, authorities, stop };
}

test('istemci: sabit adres, doğru başlıklar, tek oturum; yanıt kodu ve nedeni okunur', async () => {
  const f = await fakeApns((stream, req) => {
    const t = req.headers[':path'].split('/').pop();
    if (t.startsWith('cd')) {
      stream.respond({ ':status': 410, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ reason: 'Unregistered', timestamp: 1 }));
    } else if (t.startsWith('ef')) {
      stream.respond({ ':status': 400 });
      stream.end('{"reason":"<script>alert(1)</script>"}');
    } else if (t.startsWith('01')) {
      stream.respond({ ':status': 403 });
      stream.end(`{"reason":"InvalidProviderToken","x":"${'y'.repeat(20_000)}"}`);
    } else {
      stream.respond({ ':status': 200 });
      stream.end();
    }
  });
  const client = createApnsClient({ connect: f.connect });
  try {
    const now = new Date('2026-12-01T10:00:00Z');
    const payload = apnsPayload({ title: 'Başlık', body: 'GLA7', link: '/siparisler/x' });
    const base = { jwt: 'aaa.bbb.ccc', topic: 'ro.gkh.takip', payload, now };
    assert.deepEqual(await client.send({ ...base, token: TOKEN, id: 'cmabc123' }), { status: 200, reason: null });
    assert.deepEqual(await client.send({ ...base, token: 'cd'.repeat(32) }), { status: 410, reason: 'Unregistered' });
    assert.deepEqual(await client.send({ ...base, token: 'ef'.repeat(32), id: 'kötü id\r\n' }), { status: 400, reason: null }, 'güvenli olmayan neden metni dönmez');
    assert.deepEqual(await client.send({ ...base, token: '01'.repeat(32) }), { status: 403, reason: null }, 'büyük yanıt kesilir, ham metin dönmez');
    assert.deepEqual(f.authorities, [`https://${APNS_HOST}`], 'tek oturum, sabit adres');
    assert.equal(f.seen.length, 4);
    const h = f.seen[0].headers;
    assert.equal(h[':method'], 'POST');
    assert.equal(h[':path'], `/3/device/${TOKEN}`);
    assert.equal(h.authorization, 'bearer aaa.bbb.ccc');
    assert.equal(h['apns-topic'], 'ro.gkh.takip');
    assert.equal(h['apns-push-type'], 'alert');
    assert.equal(h['apns-priority'], '10');
    assert.equal(h['apns-expiration'], String(Math.floor(now.getTime() / 1000) + 86_400));
    assert.equal(h['apns-collapse-id'], 'cmabc123');
    assert.equal(f.seen[0].body, payload.toString());
    assert.equal('apns-collapse-id' in f.seen[2].headers, false);
    // Geçersiz belirteç / büyük içerik: hiç istek atılmaz
    assert.deepEqual(await client.send({ ...base, token: '../../x' }), { status: 400, reason: 'BadDeviceToken' });
    assert.deepEqual(await client.send({ ...base, token: TOKEN, payload: Buffer.alloc(APNS_PAYLOAD_MAX + 1) }), { status: 413, reason: 'PayloadTooLarge' });
    assert.equal(f.seen.length, 4);
  } finally {
    client.close();
    await f.stop();
  }
});

test('istemci: yanıt gelmezse zaman aşımı; bağlantı kurulamazsa ağ hatası; ikisi de 0 döner ve sonraki istek yeni oturum açar', async () => {
  let hang = true;
  const f = await fakeApns((stream) => {
    if (hang) return; // yanıt yok
    stream.respond({ ':status': 200 });
    stream.end();
  });
  const client = createApnsClient({ connect: f.connect });
  const payload = apnsPayload({ title: 'x', body: '', link: '/' });
  try {
    assert.deepEqual(await client.send({ token: TOKEN, jwt: 'j', topic: 't.t', payload, timeoutMs: 150 }), { status: 0, reason: 'TIMEOUT' });
    hang = false;
    assert.deepEqual(await client.send({ token: TOKEN, jwt: 'j', topic: 't.t', payload, timeoutMs: 2000 }), { status: 200, reason: null });
    assert.equal(f.authorities.length, 2, 'bozulan oturum bırakılır');
  } finally {
    client.close();
    await f.stop();
  }
  // Kapalı kapı
  const dead = createApnsClient({ connect: () => http2.connect('http://127.0.0.1:1') });
  assert.deepEqual(await dead.send({ token: TOKEN, jwt: 'j', topic: 't.t', payload, timeoutMs: 3000 }), { status: 0, reason: 'NETWORK' });
  dead.close();
  // connect hata fırlatırsa
  const broken = createApnsClient({ connect: () => { throw new Error('gizli ayrıntı'); } });
  assert.deepEqual(await broken.send({ token: TOKEN, jwt: 'j', topic: 't.t', payload }), { status: 0, reason: 'NETWORK' });
  broken.close();
});

test('yapı: Apple adresi sabit; anahtar yalnızca işçi tarafında açılır; gizli değer kayda yazılmaz', () => {
  const apns = read('server/push/apns.js');
  assert.match(apns, /export const APNS_HOST = 'api\.push\.apple\.com'/);
  assert.match(apns, /connect\(`https:\/\/\$\{APNS_HOST\}`\)/);
  assert.doesNotMatch(apns, /process\.env|console\./);
  const settings = read('server/push/apns-settings.js');
  assert.doesNotMatch(settings, /process\.env|console\./);
  // getApnsSettings anahtarı döndürmez
  assert.doesNotMatch(settings.slice(settings.indexOf('export async function getApnsSettings'), settings.indexOf('export async function apnsReady')), /keySealed[,\s}]*\}/);
  // Uygulama (sayfa / işlem / bileşen) açılmış anahtara ulaşmaz
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(ts|tsx|js|mjs)$/.test(e.name) ? [p] : [];
  });
  for (const f of [...walk('app'), ...walk('components'), ...walk('lib')]) {
    assert.doesNotMatch(read(f), /openApnsConfig|createApnsClient|apnsJwt/, f);
  }
  // Gönderim kaydı: belirteç / anahtar / ham yanıt yok — yalnızca sınıf, durum kodu ve Apple'ın sabit neden adı
  const service = read('server/push/service.js');
  const logs = service.match(/log\('iPhone[^\n]+/g) ?? [];
  assert.equal(logs.length, 2);
  for (const l of logs) assert.doesNotMatch(l, /token|jwt|pem|payload/);
  // Köprü: kabuk çerez okumaz; belirteci sayfa sunucu işlemiyle gönderir (fetch / XHR yok)
  const bridge = read('components/apns-bridge.ts');
  assert.match(bridge, /GKHTakipIOS\\\//);
  assert.match(bridge, /takip:apns/);
  assert.match(bridge, /takipPush/);
  assert.doesNotMatch(bridge, /fetch\(|XMLHttpRequest|document\.cookie/);
  // Kullanıcı silme ve e-posta değişikliği iPhone kayıtlarını da kaldırır
  assert.ok((read('server/users/lifecycle.js').match(/apnsDevice\.deleteMany/g) ?? []).length >= 2);
  assert.match(read('app/(panel)/actions.ts'), /removeApnsDevice/);
});
