// Müşterilere genel e-posta (4.10.0, karar 348) — veritabanıyla. SMTP'ye gerçek bağlantı yok: sahte taşıyıcı.
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, dbTest, getDb, offline, resetDb } from './helpers.js';

const cm = await import('../../server/mail/customer-mail.js');
const p = await import('../../server/push/service.js');

let db, U, A, B, C;
const actor = (u) => ({ id: u.id, role: u.appRole, ip: '127.0.0.1' });
const user = (email, name, appRole, customerId, extra = {}) =>
  db.user.create({ data: { email, name, type: appRole === 'MUSTERI' ? 'CUSTOMER' : 'INTERNAL', appRole, customerId, passwordHash: 'x', ...extra } });
const draft = (extra = {}) => ({ template: 'NEW_YEAR', lang: 'ro', subject: 'La mulți ani 2027!', heading: 'Un An Nou fericit!', body: 'Vă mulțumim.\n\nLa mulți ani!', ctaLabel: '', ctaUrl: '', ...extra });
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);

before(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  db = await getDb();
  await resetDb(db);
  const factory = await db.customer.create({ data: { name: 'GKH', type: 'FACTORY' } });
  A = await db.customer.create({ data: { name: 'ALEGRAD SRL', prefix: 'ALE', email: 'office@ale.test', billingEmail: 'fatura@ale.test' } });
  B = await db.customer.create({ data: { name: 'BETA SRL', prefix: 'BET', email: 'office@beta.test' } });
  C = await db.customer.create({ data: { name: 'CETA SRL', prefix: 'CET' } }); // adres yok
  U = {
    admin: await user('admin@cm.test', 'Yönetici', 'ADMIN', factory.id),
    asst: await user('yardimci@cm.test', 'Yardımcı', 'YONETICI_YARDIMCISI', factory.id),
    sales: await user('satis@cm.test', 'Satış', 'SATIS', factory.id),
    a1: await user('a1@ale.test', 'Ion', 'MUSTERI', A.id),
    b1: await user('b1@beta.test', 'Ana', 'MUSTERI', B.id),
    c1: await user('c1@ceta.test', 'Dan', 'MUSTERI', C.id),
  };
});
after(closeDb);

dbTest('taslak: yalnızca yönetici oluşturur / düzenler / görsel ekler; kuyruğa alınınca değişmez', offline(async () => {
  for (const u of [U.sales, U.asst, U.a1]) assert.equal((await cm.createCustomerMail(db, { actor: actor(u), input: draft() })).code, 'FORBIDDEN');
  assert.equal((await cm.createCustomerMail(db, { actor: actor(U.admin), input: draft({ subject: '' }) })).code, 'SUBJECT');
  const r = await cm.createCustomerMail(db, { actor: actor(U.admin), input: draft() });
  assert.ok(r.ok);
  const id = r.ok ? r.id : '';
  assert.equal((await cm.updateCustomerMail(db, { actor: actor(U.admin), id, input: draft({ body: 'Yeni metin' }) })).ok, true);
  assert.equal((await cm.setCustomerMailImage(db, { actor: actor(U.admin), id, image: { data: PNG, mime: 'image/gif', size: PNG.length, checksum: null } })).code, 'IMAGE');
  assert.equal((await cm.setCustomerMailImage(db, { actor: actor(U.admin), id, image: { data: Buffer.alloc(cm.CUSTOMER_MAIL_IMAGE_MAX + 1), mime: 'image/png', size: 1, checksum: null } })).code, 'IMAGE');
  assert.equal((await cm.setCustomerMailImage(db, { actor: actor(U.admin), id, image: { data: PNG, mime: 'image/png', size: PNG.length, checksum: 'c' } })).ok, true);
  const view = await cm.loadCustomerMail(db, actor(U.admin), id);
  assert.ok(view.ok && view.mail.hasImage && view.mail.body === 'Yeni metin' && !('imageData' in view.mail));
  assert.equal((await cm.loadCustomerMail(db, actor(U.sales), id)).code, 'FORBIDDEN');
  const img = await cm.customerMailImage(db, actor(U.admin), id);
  assert.ok(img.ok && img.mime === 'image/png' && img.data.equals(PNG));
  assert.equal((await cm.customerMailImage(db, actor(U.a1), id)).code, 'FORBIDDEN');
  // Kuyruk
  const now = new Date();
  const sendAt = new Date(now.getTime() + 3600_000);
  assert.equal((await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: false, sendAt })).code, 'CONFIRM');
  assert.equal((await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt: new Date(now.getTime() - 1000) })).code, 'SEND_AT');
  assert.equal((await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt, overrides: { [B.id]: 'iki@a.ro, uc@b.ro' } })).code, 'ADDRESS');
  assert.equal((await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt, excluded: [A.id, B.id] })).code, 'NO_RECIPIENTS');
  const [q1, q2] = await Promise.all([
    cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt, excluded: [B.id] }),
    cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt, excluded: [B.id] }),
  ]);
  assert.deepEqual([q1.ok, q2.ok].sort(), [false, true], 'iki istek → bir kuyruk');
  assert.equal(q1.ok ? q2.code : q1.code, 'NOT_DRAFT');
  const rows = await db.notificationOutbox.findMany({ where: { type: cm.CUSTOMER_MAIL, payload: { path: ['mailId'], equals: id } } });
  assert.deepEqual(rows.map((x) => x.payload.to), ['fatura@ale.test'], 'BETA çıkarıldı, CETA adressiz');
  assert.ok(rows.every((x) => x.inAppAt && x.availableAt.getTime() === sendAt.getTime()));
  assert.equal((await cm.updateCustomerMail(db, { actor: actor(U.admin), id, input: draft() })).code, 'NOT_DRAFT');
  assert.equal((await cm.setCustomerMailImage(db, { actor: actor(U.admin), id, image: null })).code, 'NOT_DRAFT');
  assert.equal((await cm.deleteCustomerMailDraft(db, { actor: actor(U.admin), id })).code, 'NOT_DRAFT');
  assert.equal(await db.auditLog.count({ where: { action: 'CUSTOMER_MAIL_QUEUED', entityId: id } }), 1);
  // Bekleyenleri iptal et (yalnızca yönetici, onaylı) → sonraki testi etkilemez
  assert.equal((await cm.cancelCustomerMail(db, { actor: actor(U.sales), id, confirm: true })).code, 'FORBIDDEN');
  assert.equal((await cm.cancelCustomerMail(db, { actor: actor(U.admin), id, confirm: false })).code, 'CONFIRM');
  assert.equal((await cm.cancelCustomerMail(db, { actor: actor(U.admin), id, confirm: true })).ok, true);
}));

dbTest('gönderim: deneme yalnızca yöneticinin kendi adresine; müşteriye seçilen saatte, görsel gömülü, adres başına bir ileti; iptal', offline(async () => {
  const r = await cm.createCustomerMail(db, { actor: actor(U.admin), input: draft({ template: 'CHRISTMAS', subject: 'Crăciun fericit!' }) });
  const id = r.ok ? r.id : '';
  await cm.setCustomerMailImage(db, { actor: actor(U.admin), id, image: { data: PNG, mime: 'image/png', size: PNG.length, checksum: null } });
  const sent = [];
  const transport = { sendMail: async (m) => { sent.push(m); return { messageId: 'x' }; } };
  const send = (at) => cm.dispatchCustomerMails(db, { transport, from: 'noreply@takip.test', now: at });
  // Deneme
  assert.equal((await cm.queueCustomerMailTest(db, { actor: actor(U.sales), id })).code, 'FORBIDDEN');
  const t1 = await cm.queueCustomerMailTest(db, { actor: actor(U.admin), id });
  assert.ok(t1.ok && t1.to === 'admin@cm.test');
  assert.equal((await cm.queueCustomerMailTest(db, { actor: actor(U.admin), id })).code, 'TEST_PENDING');
  assert.equal((await cm.deleteCustomerMailDraft(db, { actor: actor(U.admin), id })).code, 'TEST_PENDING');
  await send(new Date(Date.now() + 1000));
  assert.deepEqual(sent.map((m) => m.to), ['admin@cm.test']);
  assert.match(sent[0].subject, /Crăciun fericit!/);
  assert.match(sent[0].html, /cid:gorsel@takip/);
  assert.ok(sent[0].attachments.some((a) => a.cid === 'gorsel@takip' && a.contentType === 'image/png'));
  assert.ok(sent[0].attachments.some((a) => a.cid === 'gkh-logo@takip'), 'logo da gömülü');
  // Müşterilere: BETA adresi bu e-posta için düzeltildi
  const sendAt = new Date(Date.now() + 2 * 3600_000);
  const q = await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt, overrides: { [B.id]: 'muhasebe@beta.test' } });
  assert.ok(q.ok && q.queued === 2);
  sent.length = 0;
  assert.deepEqual(await send(new Date()), { sent: 0, failed: 0, skipped: 0 }, 'saatinden önce gitmez');
  // Zaman değiştir → yalnızca denenmemiş satırlar
  const later = new Date(sendAt.getTime() + 3600_000);
  assert.equal((await cm.rescheduleCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt: later })).moved, 2);
  // ALEGRAD fatura adresi değişti → eski adrese gitmez
  await db.customer.update({ where: { id: A.id }, data: { billingEmail: 'yeni@ale.test' } });
  const r1 = await send(new Date(later.getTime() + 1000));
  assert.deepEqual(r1, { sent: 1, failed: 0, skipped: 1 });
  assert.deepEqual(sent.map((m) => m.to), ['muhasebe@beta.test']);
  // Gönderilmiş olanın yeniden gönderimi yok; bekleyen kalmadı → iptal NOTHING_PENDING
  assert.deepEqual(await send(new Date(later.getTime() + 2000)), { sent: 0, failed: 0, skipped: 0 });
  assert.equal((await cm.cancelCustomerMail(db, { actor: actor(U.admin), id, confirm: true })).code, 'NOTHING_PENDING');
  // İptal: yeni e-posta, kuyruğa al, iptal et → hiçbir şey gitmez
  const r2 = await cm.createCustomerMail(db, { actor: actor(U.admin), input: draft({ template: 'IMPORTANT', subject: 'Anunț' }) });
  const id2 = r2.ok ? r2.id : '';
  await cm.queueCustomerMail(db, { actor: actor(U.admin), id: id2, confirm: true, sendAt });
  const c = await cm.cancelCustomerMail(db, { actor: actor(U.admin), id: id2, confirm: true });
  assert.ok(c.ok && c.cancelled === 2);
  sent.length = 0;
  await send(new Date(later.getTime() + 5000));
  assert.equal(sent.length, 0);
  const list = await cm.listCustomerMails(db, actor(U.admin));
  const row = list.ok ? list.mails.find((m) => m.id === id2) : null;
  assert.equal(row?.status, 'CANCELLED');
  assert.equal(row?.jobs?.skipped, 2);
}));

dbTest('telefon bildirimleri her zaman açık: saklanmış "kapalı" değeri yok sayılır', offline(async () => {
  await db.integrationSetting.upsert({ where: { key: 'push' }, create: { key: 'push', value: { enabled: false } }, update: { value: { enabled: false } } });
  assert.equal((await p.getPushSettings(db)).enabled, true);
}));

dbTest('sadece resim: metinsiz taslak olur; resim yokken deneme / kuyruk reddedilir, resimle gider', offline(async () => {
  const r = await cm.createCustomerMail(db, { actor: actor(U.admin), input: draft({ template: 'IMAGE_ONLY', heading: '', body: '' }) });
  assert.ok(r.ok);
  const id = r.ok ? r.id : '';
  const sendAt = new Date(Date.now() + 3600_000);
  assert.equal((await cm.queueCustomerMailTest(db, { actor: actor(U.admin), id })).code, 'IMAGE_REQUIRED');
  assert.equal((await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt })).code, 'IMAGE_REQUIRED');
  assert.equal((await db.customerMail.findUnique({ where: { id } }))?.status, 'DRAFT');
  await cm.setCustomerMailImage(db, { actor: actor(U.admin), id, image: { data: PNG, mime: 'image/png', size: PNG.length, checksum: null } });
  const t = await cm.queueCustomerMailTest(db, { actor: actor(U.admin), id, now: new Date(Date.now() - 1000) });
  assert.ok(t.ok);
  const sent = [];
  const transport = { sendMail: async (m) => { sent.push(m); return {}; } };
  await cm.dispatchCustomerMails(db, { transport, from: 'takip@gkh.test' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'admin@cm.test');
  assert.match(String(sent[0].html), /data-template="IMAGE_ONLY"/);
  assert.ok(sent[0].attachments.some((a) => a.cid === 'gorsel@takip'));
  assert.ok((await cm.queueCustomerMail(db, { actor: actor(U.admin), id, confirm: true, sendAt })).ok);
  await cm.cancelCustomerMail(db, { actor: actor(U.admin), id, confirm: true });
}));
