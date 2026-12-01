// iPhone uygulaması bildirimleri — APNs (4.5.0, karar 337), veritabanıyla. Apple'a GERÇEK istek yapılmaz: gönderim
// `apnsConnect` ile yerel sahte HTTP/2 sunucusuna (127.0.0.1) gider; offline: global fetch hata verir.
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http2 from 'node:http2';
import { closeDb, dbTest, getDb, offline, resetDb } from './helpers.js';

const p = await import('../../server/push/service.js');
const st = await import('../../server/push/apns-settings.js');
const { anonymizeUser } = await import('../../server/users/lifecycle.js');

const SECRET = 'p'.repeat(40);
const PEM = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const CFG = { keyId: 'ABC123DEFG', teamId: '8S5WS8FFT4', bundleId: 'ro.gkh.takip' };
let db, U, A;
const actor = (u) => ({ id: u.id, role: u.appRole, ip: '127.0.0.1' });
const user = (email, name, appRole, customerId, extra = {}) =>
  db.user.create({ data: { email, name, type: appRole === 'MUSTERI' ? 'CUSTOMER' : 'INTERNAL', appRole, customerId, passwordHash: 'x', ...extra } });
const tok = () => crypto.randomBytes(32).toString('hex');
const note = (u, extra = {}) => db.notification.create({
  data: { userId: u.id, type: 'ORDER_OFFER_SENT', params: { orderNo: 'GLA7', aud: 'customer', amount: '9.999' }, message: 'x', link: '/siparisler/abc#teklif', dedupeKey: crypto.randomUUID(), ...extra },
});

/** Yerel sahte APNs: status(token) → HTTP kodu ya da [kod, neden] */
async function fakeApns(status = 200) {
  const seen = [];
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => {
      const token = headers[':path'].split('/').pop();
      seen.push({ token, headers, body: Buffer.concat(chunks).toString() });
      const v = typeof status === 'function' ? status(token) : status;
      const [code, reason] = Array.isArray(v) ? v : [v, null];
      stream.respond({ ':status': code });
      stream.end(reason ? JSON.stringify({ reason }) : '');
    });
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const { port } = server.address();
  const sessions = [];
  const apnsConnect = () => {
    const s = http2.connect(`http://127.0.0.1:${port}`);
    sessions.push(s);
    return s;
  };
  const stop = async () => {
    for (const s of sessions) s.destroy();
    await new Promise((res) => server.close(res));
  };
  return { seen, apnsConnect, stop };
}
const noFetch = async () => { throw new Error('web push beklenmiyordu'); };
const run = (f, extra = {}) => p.dispatchPush(db, { secret: SECRET, subject: 'https://takip.test', fetchImpl: noFetch, apnsConnect: f.apnsConnect, timeoutMs: 3000, ...extra });

before(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  db = await getDb();
  await resetDb(db);
  const factory = await db.customer.create({ data: { name: 'GKH', type: 'FACTORY' } });
  A = await db.customer.create({ data: { name: 'GLASSANDMORE SRL', prefix: 'GLA', email: 'a@gla.test' } });
  U = {
    admin: await user('admin@ios.test', 'Yönetici', 'ADMIN', factory.id),
    sales: await user('satis@ios.test', 'Satış', 'SATIS', factory.id),
    a1: await user('a1@ios.test', 'Ion', 'MUSTERI', A.id, { language: 'ro' }),
    a2: await user('a2@ios.test', 'Ayşe', 'MUSTERI', A.id, { language: 'tr' }),
  };
});
after(closeDb);

dbTest('ayar: yalnızca yönetici; anahtar mühürlü saklanır, ekrana ve denetime yazılmaz; boş anahtar kayıtlı olanı korur', offline(async () => {
  assert.deepEqual(await st.getApnsSettings(db), { keyId: '', teamId: '', bundleId: '', hasKey: false, ready: false });
  assert.equal((await st.saveApnsSettings(db, { ...CFG, pem: PEM }, actor(U.sales), { secret: SECRET })).code, 'FORBIDDEN');
  assert.equal((await st.saveApnsSettings(db, { ...CFG, pem: '' }, actor(U.admin), { secret: SECRET })).code, 'KEY_REQUIRED');
  assert.equal((await st.saveApnsSettings(db, { ...CFG, pem: 'x' }, actor(U.admin), { secret: SECRET })).code, 'KEY');
  assert.equal((await st.saveApnsSettings(db, { ...CFG, keyId: 'x', pem: PEM }, actor(U.admin), { secret: SECRET })).code, 'KEY_ID');
  assert.equal(await db.integrationSetting.count({ where: { key: 'apns' } }), 0);
  // Telefon bildirimi kapalıyken / Apple ayarı yokken cihaz kaydedilmez
  await p.ensureVapidKeys(db, { secret: SECRET });
  assert.equal((await p.saveApnsDevice(db, { user: U.a1, token: tok() })).code, 'DISABLED');
  assert.equal((await st.saveApnsSettings(db, { ...CFG, pem: PEM }, actor(U.admin), { secret: SECRET })).ok, true);
  assert.deepEqual(await st.getApnsSettings(db), { ...CFG, hasKey: true, ready: true });
  const row = await db.integrationSetting.findUnique({ where: { key: 'apns' } });
  assert.equal(Object.keys(row.value).sort().join(','), 'bundleId,keyId,keySealed,teamId');
  assert.ok(!JSON.stringify(row.value).includes('PRIVATE KEY'));
  assert.equal((await st.openApnsConfig(db, { secret: SECRET })).pem, PEM.trim());
  assert.equal(await st.openApnsConfig(db, { secret: 'q'.repeat(40) }), null, 'başka sırla açılmaz');
  // Anahtar alanı boş → kayıtlı anahtar kalır
  const sealed = row.value.keySealed;
  assert.equal((await st.saveApnsSettings(db, { ...CFG, keyId: 'ZZZ123DEFG', pem: '' }, actor(U.admin), { secret: SECRET })).ok, true);
  const row2 = await db.integrationSetting.findUnique({ where: { key: 'apns' } });
  assert.equal(row2.value.keySealed, sealed);
  assert.equal(row2.value.keyId, 'ZZZ123DEFG');
  await st.saveApnsSettings(db, { ...CFG, pem: '' }, actor(U.admin), { secret: SECRET });
  const audits = await db.auditLog.findMany({ where: { action: 'SETTINGS_UPDATE', entityId: 'apns' }, orderBy: { createdAt: 'asc' } });
  assert.equal(audits.length, 3);
  assert.equal(audits[0].details.keyChanged, true);
  assert.equal(audits[1].details.keyChanged, false);
  const dump = JSON.stringify(audits);
  assert.ok(!dump.includes('PRIVATE KEY') && !dump.includes(sealed) && !dump.includes('keySealed'));
}));

dbTest('cihaz kaydı: geçerli belirteç, aynı cihaz başka kullanıcıya geçer, en çok 10, yalnızca kendi kaydını siler', offline(async () => {
  await p.savePushSettings(db, { enabled: false }, actor(U.admin));
  assert.equal((await p.saveApnsDevice(db, { user: U.a1, token: tok() })).code, 'DISABLED');
  await p.savePushSettings(db, { enabled: true }, actor(U.admin));
  assert.equal((await p.saveApnsDevice(db, { user: U.a1, token: 'kısa' })).code, 'TOKEN');
  assert.equal((await p.saveApnsDevice(db, { user: null, token: tok() })).code, 'FORBIDDEN');
  const t = tok();
  assert.equal((await p.saveApnsDevice(db, { user: U.a1, token: t.toUpperCase() })).ok, true);
  assert.equal((await p.saveApnsDevice(db, { user: U.a1, token: t })).ok, true);
  assert.equal(await db.apnsDevice.count({ where: { token: t } }), 1);
  assert.equal(await p.hasApnsDevice(db, { userId: U.a1.id, token: t }), true);
  assert.equal(await p.hasAnyDevice(db, U.a1.id), true);
  assert.equal(await p.hasAnyDevice(db, U.a2.id), false);
  // Aynı telefon başka kullanıcıyla
  assert.equal((await p.saveApnsDevice(db, { user: U.a2, token: t })).ok, true);
  assert.equal(await p.hasApnsDevice(db, { userId: U.a1.id, token: t }), false);
  assert.equal(await p.removeApnsDevice(db, { userId: U.a1.id, token: t }), 0, 'başkasının kaydı silinmez');
  assert.equal(await p.removeApnsDevice(db, { userId: U.a2.id, token: t }), 1);
  for (let i = 0; i < 12; i += 1) await p.saveApnsDevice(db, { user: U.a1, token: tok() });
  assert.equal(await db.apnsDevice.count({ where: { userId: U.a1.id } }), 10);
  const s = await st.apnsStats(db);
  assert.equal(s.devices, 10);
  assert.equal(s.users, 1);
  await db.apnsDevice.deleteMany({});
}));

dbTest('gönderim: yalnızca kayıttan sonraki yeni bildirim, bir kez; sözleşmeye uygun içerik; tutar / ayrıntı yok', offline(async () => {
  await db.notification.deleteMany({});
  const old = await note(U.a1, { createdAt: new Date(Date.now() - 60_000) });
  const t1 = tok();
  const t2 = tok();
  await p.saveApnsDevice(db, { user: U.a1, token: t1 });
  await p.saveApnsDevice(db, { user: U.a1, token: t2 });
  const n = await note(U.a1);
  const other = await note(U.a2); // cihazı yok
  const f = await fakeApns(200);
  try {
    const [x, y] = await Promise.all([run(f), run(f)]);
    assert.equal(x.sent + y.sent, 2, 'iki koşu birlikte her cihaza bir kez');
    assert.equal(f.seen.length, 2);
    assert.deepEqual(f.seen.map((s) => s.token).sort(), [t1, t2].sort());
    const h = f.seen[0].headers;
    assert.equal(h['apns-topic'], 'ro.gkh.takip');
    assert.equal(h['apns-push-type'], 'alert');
    assert.equal(h['apns-collapse-id'], n.id);
    assert.match(h.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    const body = JSON.parse(f.seen[0].body);
    assert.deepEqual(Object.keys(body).sort(), ['aps', 'path']);
    assert.equal(body.path, '/siparisler/abc#teklif');
    assert.equal(typeof body.aps.alert.title, 'string');
    assert.equal('badge' in body.aps, false);
    assert.ok(!f.seen[0].body.includes('9.999'), 'tutar bildirime girmez');
    assert.deepEqual(await run(f), { notifications: 0, sent: 0, gone: 0, failed: 0 });
    assert.equal(f.seen.length, 2);
  } finally {
    await f.stop();
  }
  // kayıttan önceki bildirim: işaretlenir ama gönderilmez (yukarıda yalnızca 2 istek görüldü)
  assert.ok((await db.notification.findUnique({ where: { id: old.id } })).pushedAt);
  assert.equal((await db.notification.findUnique({ where: { id: other.id } })).pushedAt, null);
  assert.ok((await db.apnsDevice.findFirst({ where: { token: t1 } })).lastSentAt);
  assert.equal((await st.apnsStats(db)).state, 'OK');
  await db.apnsDevice.deleteMany({});
}));

dbTest('Apple yanıtları: 410 ve BadDeviceToken cihazı siler; diğer hata sayılır; kötü yol bildirime girmez', offline(async () => {
  await db.notification.deleteMany({});
  const [gone, bad, fail, ok] = [tok(), tok(), tok(), tok()];
  for (const t of [gone, bad, fail, ok]) await p.saveApnsDevice(db, { user: U.a1, token: t });
  await note(U.a1, { link: '//evil.example/x' });
  const f = await fakeApns((t) => (t === gone ? [410, 'Unregistered'] : t === bad ? [400, 'BadDeviceToken'] : t === fail ? [400, 'DeviceTokenNotForTopic'] : 200));
  const logs = [];
  try {
    const r = await run(f, { log: (...a) => logs.push(a.join(' ')) });
    assert.deepEqual(r, { notifications: 1, sent: 1, gone: 2, failed: 1 });
    assert.equal(JSON.parse(f.seen[0].body).path, '/');
  } finally {
    await f.stop();
  }
  assert.equal(await db.apnsDevice.count({ where: { token: { in: [gone, bad] } } }), 0);
  assert.equal((await db.apnsDevice.findFirst({ where: { token: fail } })).failures, 1);
  assert.equal((await db.apnsDevice.findFirst({ where: { token: ok } })).failures, 0);
  assert.deepEqual(logs, ['iPhone bildirimi gönderilemedi: HTTP_400_DeviceTokenNotForTopic']);
  for (const t of [gone, bad, fail, ok]) assert.ok(!logs.join(' ').includes(t));
  // 20. hatada cihaz silinir
  await db.apnsDevice.updateMany({ where: { token: fail }, data: { failures: 19 } });
  await db.apnsDevice.deleteMany({ where: { token: ok } });
  await note(U.a1);
  const g = await fakeApns([400, 'DeviceTokenNotForTopic']);
  try { await run(g); } finally { await g.stop(); }
  assert.equal(await db.apnsDevice.count({ where: { token: fail } }), 0);
  await db.apnsDevice.deleteMany({});
}));

dbTest('Apple anahtarı reddederse / ulaşılamazsa: cihaz suçlanmaz, tek istekte durulur, bildirim sonraki tura kalır', offline(async () => {
  await db.notification.deleteMany({});
  const [t1, t2] = [tok(), tok()];
  await p.saveApnsDevice(db, { user: U.a1, token: t1 });
  await p.saveApnsDevice(db, { user: U.a2, token: t2 });
  const n1 = await note(U.a1);
  const n2 = await note(U.a2);
  for (const [status, state] of [[[403, 'InvalidProviderToken'], 'AUTH'], [503, 'DOWN'], [429, 'DOWN']]) {
    const f = await fakeApns(status);
    try {
      const r = await run(f);
      assert.equal(f.seen.length, 1, `${state}: bu turda tek istek`);
      assert.equal(r.sent, 0);
      assert.equal(r.notifications, 0);
    } finally {
      await f.stop();
    }
    assert.equal(await db.notification.count({ where: { id: { in: [n1.id, n2.id] }, pushedAt: null } }), 2, `${state}: bildirimler bekler`);
    assert.equal(await db.apnsDevice.count({ where: { failures: { gt: 0 } } }), 0, `${state}: cihaz hatası sayılmaz`);
    assert.equal(await db.apnsDevice.count(), 2);
    assert.equal((await st.apnsStats(db)).state, state);
  }
  // Apple düzelince aynı bildirimler gider
  const ok = await fakeApns(200);
  try {
    assert.deepEqual(await run(ok), { notifications: 2, sent: 2, gone: 0, failed: 0 });
  } finally {
    await ok.stop();
  }
  assert.equal((await st.apnsStats(db)).state, 'OK');
  // Bağlantı hiç kurulamazsa da aynı
  await note(U.a1);
  const r = await p.dispatchPush(db, { secret: SECRET, subject: 'https://takip.test', fetchImpl: noFetch, apnsConnect: () => http2.connect('http://127.0.0.1:1'), timeoutMs: 3000 });
  assert.equal(r.sent, 0);
  assert.equal(await db.notification.count({ where: { userId: U.a1.id, pushedAt: null } }), 1);
  assert.equal((await st.apnsStats(db)).state, 'DOWN');
  await db.apnsDevice.deleteMany({});
  await db.notification.deleteMany({});
}));

dbTest('Apple kesintisi tarayıcı bildirimlerini geciktirmez: bekletilen iPhone satırları partinin başını tutmaz', offline(async () => {
  await db.notification.deleteMany({});
  await db.apnsDevice.deleteMany({});
  await db.pushSubscription.deleteMany({});
  await p.saveApnsDevice(db, { user: U.a1, token: tok() });
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const sub = { endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, keys: { p256dh: ua.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  assert.equal((await p.saveSubscription(db, { user: U.a2, subscription: sub })).ok, true);
  const t0 = Date.now();
  // Önce iki iPhone satırı, sonra tarayıcı kullanıcısının satırı (cihaz kaydından SONRA oluşmuş bildirimler)
  const i1 = await note(U.a1, { createdAt: new Date(t0 + 1000) });
  const i2 = await note(U.a1, { createdAt: new Date(t0 + 2000) });
  const w = await note(U.a2, { createdAt: new Date(t0 + 3000) });
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response(null, { status: 201 }); };
  const f = await fakeApns(503);
  try {
    const r = await run(f, { fetchImpl, limit: 1 });
    assert.equal(calls.length, 1, 'tarayıcı bildirimi aynı turda gider');
    assert.equal(r.sent, 1);
    assert.equal(f.seen.length, 1, 'Apple\'a tek istek');
  } finally {
    await f.stop();
  }
  assert.ok((await db.notification.findUnique({ where: { id: w.id } })).pushedAt);
  assert.equal(await db.notification.count({ where: { id: { in: [i1.id, i2.id] }, pushedAt: null } }), 2, 'iPhone satırları bekler');
  await db.pushSubscription.deleteMany({});
  await db.apnsDevice.deleteMany({});
  await db.notification.deleteMany({});
}));

dbTest('kapatma ve temizlik: telefon bildirimi kapalıyken gönderim yok; kullanıcı silme cihazı siler; kimlik değişince cihazlar silinir', offline(async () => {
  const t = tok();
  await p.saveApnsDevice(db, { user: U.a2, token: t });
  await note(U.a2);
  await p.savePushSettings(db, { enabled: false }, actor(U.admin));
  const f = await fakeApns(200);
  try {
    assert.deepEqual(await run(f), { skipped: 'DISABLED' });
    assert.equal(f.seen.length, 0);
  } finally {
    await f.stop();
  }
  await p.savePushSettings(db, { enabled: true }, actor(U.admin));
  const victim = await user('sil@ios.test', 'Silinecek', 'MUSTERI', A.id);
  await p.saveApnsDevice(db, { user: victim, token: tok() });
  await db.$transaction((tx) => anonymizeUser(tx, victim.id, new Date()));
  assert.equal(await db.apnsDevice.count({ where: { userId: victim.id } }), 0);
  // Bundle ID değişirse eski kayıtlar geçersizdir
  assert.equal(await db.apnsDevice.count(), 1);
  assert.equal((await st.saveApnsSettings(db, { ...CFG, bundleId: 'ro.gkh.baska', pem: '' }, actor(U.admin), { secret: SECRET })).ok, true);
  assert.equal(await db.apnsDevice.count(), 0);
  // Ayarı sil: anahtar gider, kayıt yapılamaz
  await p.saveApnsDevice(db, { user: U.a2, token: t });
  assert.equal((await st.saveApnsSettings(db, { clear: true }, actor(U.admin), { secret: SECRET })).ok, true);
  assert.equal((await st.getApnsSettings(db)).ready, false);
  assert.equal(await db.apnsDevice.count(), 0);
  assert.equal((await p.saveApnsDevice(db, { user: U.a2, token: t })).code, 'DISABLED');
  assert.equal(await st.openApnsConfig(db, { secret: SECRET }), null);
}));
