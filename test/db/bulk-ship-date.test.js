// Toplu yükleme tarihi değişikliği (4.6.0, karar 344): gün / müşteri / tek sipariş taşıma, profil ve yüklenmiş sipariş
// dışlanır, yönetici / satış yetkisi, ortak sandık, onaylar değişmez, bildirim (müşteri başına tek, gerekçesiz, kapalıysa
// yok), geçmiş ve geri alma, geri sarma ve eşzamanlılık, tek sipariş tarih değişikliğinin değişmemesi.
import { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, dbTest, getDb, offline, resetDb } from './helpers.js';
import { BULK_EVENT, commitBulkMove, listBulkBatches, planBulkMove, previewBulkMove, undoBulkMove } from '../../server/loading/bulk-ship-date.js';
import { runOrderAction } from '../../server/orders/transitions.js';
import { dispatchInAppFor, renderInApp } from '../../server/notifications/inapp.js';
import { renderNotification } from '../../server/notifications/email.js';

let db;
let firmA;
let firmB;
let admin;
let sales;
let sales2;
let custA;
let custB;
const o = {};
const FROM = '2027-08-02';
const TO = '2027-08-09';
const at = (day) => new Date(`${day}T09:00:00Z`);
const actor = (u) => ({ id: u.id, role: u.appRole, customerId: u.type === 'CUSTOMER' ? u.customerId : null, ip: '127.0.0.1' });
let keyNo = 0;
const key = () => `testkey-${Date.now()}-${++keyNo}-abcdef`;
const dayOf = async (id) => (await db.order.findUniqueOrThrow({ where: { id } })).estimatedShipDate.toISOString().slice(0, 10);

before(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  db = await getDb();
});
after(closeDb);

beforeEach(async () => {
  if (!db) return;
  await resetDb(db);
  const factory = await db.customer.create({ data: { name: 'GKH', type: 'FACTORY' } });
  firmA = await db.customer.create({ data: { name: 'Alfa Cam Test', prefix: 'ALF' } });
  firmB = await db.customer.create({ data: { name: 'Beta Cam Test', prefix: 'BET' } });
  admin = await db.user.create({ data: { email: 'admin@bulk.test', name: 'Yönetici', type: 'INTERNAL', appRole: 'ADMIN', customerId: factory.id } });
  sales = await db.user.create({ data: { email: 's1@bulk.test', name: 'Satış 1', type: 'INTERNAL', appRole: 'SATIS', customerId: factory.id } });
  sales2 = await db.user.create({ data: { email: 's2@bulk.test', name: 'Satış 2', type: 'INTERNAL', appRole: 'SATIS', customerId: factory.id } });
  custA = await db.user.create({ data: { email: 'a@bulk.test', name: 'Müşteri A', type: 'CUSTOMER', appRole: 'MUSTERI', customerId: firmA.id } });
  custB = await db.user.create({ data: { email: 'b@bulk.test', name: 'Müşteri B', type: 'CUSTOMER', appRole: 'MUSTERI', customerId: firmB.id } });
  const mk = async (k, firm, no, extra = {}) => {
    o[k] = await db.order.create({
      data: { orderNo: `${firm.prefix}${no}`, customerOrderNo: String(no), customerId: firm.id, createdById: firm.id === firmA.id ? custA.id : custB.id, status: 'URETIMDE', estimatedShipDate: at(FROM), ...extra },
    });
  };
  await mk('a1', firmA, 1);
  await mk('a2', firmA, 2);
  await mk('a3', firmA, 3);
  await mk('b1', firmB, 1);
  await mk('loaded', firmA, 4, { status: 'YUKLENDI' });
  await mk('profile', firmA, 5, { orderTypeCode: 'PROFILE_ORDER', orderNo: 'ALFP5', status: 'HAZIRLANIYOR' });
  await mk('held', firmB, 2, { onHold: true });
  await mk('other', firmA, 6, { estimatedShipDate: at('2027-08-20') });
});

const commit = (u, orderIds, extra = {}) => previewBulkMove(db, { actor: actor(u), day: FROM, toDay: extra.toDay ?? TO, orderIds, reason: extra.reason ?? null })
  .then((p) => {
    assert.equal(p.ok, true, JSON.stringify(p));
    return commitBulkMove(db, { actor: actor(u), day: FROM, toDay: extra.toDay ?? TO, orderIds, fingerprint: p.plan.fingerprint, reason: extra.reason ?? null, notify: extra.notify ?? true, formKey: extra.formKey ?? key() });
  });

dbTest('gün: yalnızca yüklenmemiş cam siparişleri listelenir ve tek işlemde taşınır', offline(async () => {
  const plan = await planBulkMove(db, { actor: actor(admin), day: FROM });
  assert.deepEqual(plan.move.map((x) => x.orderNo), ['ALF1', 'ALF2', 'ALF3', 'BET1']);
  assert.deepEqual(plan.totals, { inScope: 4, movable: 4, blocked: 0 });
  assert.equal(plan.scope, 'DAY');
  const r = await commit(admin, plan.move.map((x) => x.id), { reason: 'Fabrika gecikmesi' });
  assert.equal(r.ok, true);
  assert.equal(r.moved, 4);
  for (const k of ['a1', 'a2', 'a3', 'b1']) assert.equal(await dayOf(o[k].id), TO);
  for (const k of ['loaded', 'profile', 'held', 'other']) assert.notEqual(await dayOf(o[k].id), TO, k);
  assert.equal(await db.orderEvent.count({ where: { event: 'SHIP_DATE', orderId: { in: [o.a1.id, o.b1.id] } } }), 2);
  const batch = await db.loadingDateBatch.findUniqueOrThrow({ where: { id: r.batchId } });
  assert.deepEqual([batch.scope, batch.orderCount, batch.customerCount, batch.reason, batch.notify], ['DAY', 4, 2, 'Fabrika gecikmesi', true]);
  assert.equal(await db.auditLog.count({ where: { action: 'LOADING_DATE_BULK_MOVED', entityId: batch.id } }), 1);
  assert.equal(await db.auditLog.count({ where: { action: 'ORDER_TRANSITION', entityId: { in: [o.a1.id, o.a2.id, o.a3.id, o.b1.id] } } }), 4);
  // Bildirim: müşteri başına tek toplu olay; sipariş başına olaylar bildirime dönüşmez; gerekçe ve eski gün yok, yeni gün var
  const bulk = await db.notificationOutbox.findMany({ where: { type: BULK_EVENT } });
  assert.equal(bulk.length, 2);
  for (const b of bulk) {
    const text = JSON.stringify(b.payload);
    assert.ok(!text.includes('Fabrika gecikmesi') && !text.includes(FROM), text);
    assert.equal(b.payload.newDay, TO);
  }
  const single = await db.notificationOutbox.findMany({ where: { type: 'ORDER_SHIP_DATE', orderId: { in: [o.a1.id, o.a2.id, o.a3.id, o.b1.id] } } });
  assert.equal(single.length, 4);
  assert.ok(single.every((x) => x.status === 'SKIPPED' && x.inAppAt));
  // Zil: her müşteri kullanıcısına tek bildirim, metin "Yükleme gününüz değişti. Yeni yükleme günü: 09.08.2027."
  await dispatchInAppFor(db, bulk.map((x) => x.id));
  const notes = await db.notification.findMany({ where: { type: BULK_EVENT } });
  assert.deepEqual(notes.map((n) => n.userId).sort(), [custA.id, custB.id].sort());
  // Uygulama içi: metin yalnızca cümle; sipariş no, bağlantı, sipariş kimliği yok
  for (const n of notes) assert.deepEqual([n.orderId, n.link ?? null], [null, null], JSON.stringify(n));
  const rendered = renderInApp('tr', notes.find((n) => n.userId === custA.id));
  assert.equal(rendered.title, 'Yükleme gününüz değişti. Yeni yükleme günü: 09.08.2027.');
  assert.ok(!rendered.body, JSON.stringify(rendered));
  const ro = renderInApp('ro', notes.find((n) => n.userId === custB.id));
  assert.equal(ro.title, 'Data încărcării dumneavoastră a fost modificată. Noua dată de încărcare: 09.08.2027.');
  assert.ok(!ro.body, JSON.stringify(ro));
  for (const r of [rendered, ro]) assert.ok(!/ALF|BET|Fabrika|02\.08|siparisler/.test(JSON.stringify(r)), JSON.stringify(r));
  // Yeni günü taşımayan eski kuyruk satırı eski cümleyle görünür
  assert.equal(renderInApp('tr', { type: BULK_EVENT, params: { aud: 'customer' } }).title, 'Yükleme gününüz değişti.');
  // E-posta: konu ve metin yalnızca cümle + yeni gün — sipariş no, eski gün, gerekçe, bağlantı yok
  const mailA = bulk.find((b) => b.payload.orderNos.includes('ALF1'));
  const mail = renderNotification({ type: BULK_EVENT, order: { orderNo: 'ALF1', customer: { name: 'Alfa' } }, createdAt: new Date(), recipient: { email: 'a@bulk.test', locale: 'tr', role: 'MUSTERI' }, appUrl: 'https://takip.invalid', timeZone: 'Europe/Bucharest', payload: mailA.payload });
  assert.equal(mail.subject, 'Yükleme gününüz değişti. Yeni yükleme günü: 09.08.2027.');
  assert.equal(mail.text, 'Yükleme gününüz değişti. Yeni yükleme günü: 09.08.2027.');
  assert.ok(mail.html.includes('09.08.2027'), mail.html);
  assert.ok(!/ALF|BET|Fabrika|02\.08\.2027|takip\.invalid|href/.test(mail.html.replace(/<img[^>]*>/g, '')), mail.html);
  const legacy = renderNotification({ type: BULK_EVENT, order: { orderNo: 'ALF1', customer: { name: 'Alfa' } }, createdAt: new Date(), recipient: { email: 'a@bulk.test', locale: 'tr', role: 'MUSTERI' }, appUrl: 'https://takip.invalid', timeZone: 'Europe/Bucharest', payload: { orderNos: ['ALF1'] } });
  assert.equal(legacy.subject, 'Yükleme gününüz değişti.');
  const mailRo = renderNotification({ type: BULK_EVENT, order: { orderNo: 'BET1', customer: { name: 'Beta' } }, createdAt: new Date(), recipient: { email: 'b@bulk.test', locale: 'ro', role: 'MUSTERI' }, appUrl: 'https://takip.invalid', timeZone: 'Europe/Bucharest', payload: bulk.find((b) => b.payload.orderNos.includes('BET1')).payload });
  const roLine = 'Data încărcării dumneavoastră a fost modificată. Noua dată de încărcare: 09.08.2027.';
  assert.deepEqual([mailRo.subject, mailRo.text], [roLine, roLine]);
}));

dbTest('müşteri ve tek sipariş kapsamı; bildirim kapalıysa toplu olay yazılmaz', offline(async () => {
  const p = await planBulkMove(db, { actor: actor(admin), day: FROM, orderIds: [o.a1.id, o.a2.id, o.a3.id] });
  assert.equal(p.scope, 'CUSTOMER');
  assert.deepEqual(p.notSelected.map((x) => x.orderNo), ['BET1']);
  const r = await commit(admin, [o.a1.id, o.a2.id, o.a3.id], { notify: false });
  assert.equal(r.ok, true);
  assert.equal(await db.notificationOutbox.count({ where: { type: BULK_EVENT } }), 0);
  // Bildirim kapalı: hiçbir kanalda müşteri bildirimi yok (tek tek olaylar da gönderilmez), geri almada da
  assert.deepEqual(r.outboxIds ?? [], []);
  const singles = await db.notificationOutbox.findMany({ where: { orderId: { in: [o.a1.id, o.a2.id, o.a3.id] } } });
  assert.ok(singles.every((x) => x.status === 'SKIPPED' && x.inAppAt), JSON.stringify(singles));
  await dispatchInAppFor(db, singles.map((x) => x.id));
  assert.equal(await db.notification.count(), 0);
  const undone = await undoBulkMove(db, { actor: actor(admin), batchId: r.batchId, formKey: key(), notify: false });
  assert.equal(undone.ok, true);
  assert.deepEqual(undone.outboxIds ?? [], []);
  assert.equal(await db.notificationOutbox.count({ where: { type: BULK_EVENT } }), 0);
  assert.ok((await db.notificationOutbox.findMany({ where: { orderId: { in: [o.a1.id, o.a2.id, o.a3.id] } } })).every((x) => x.status === 'SKIPPED'));
  assert.equal(await db.notification.count(), 0);
  const back = await commit(admin, [o.a1.id, o.a2.id, o.a3.id], { notify: false });
  assert.equal(back.ok, true);
  assert.equal(await dayOf(o.b1.id), FROM);
  const one = await commit(admin, [o.b1.id]);
  assert.equal(one.ok, true);
  assert.equal((await db.loadingDateBatch.findUniqueOrThrow({ where: { id: one.batchId } })).scope, 'DAY', 'günün kalan tek siparişi = bütün gün');
  assert.equal(await db.notificationOutbox.count({ where: { type: BULK_EVENT } }), 1);
}));

dbTest('profil ve yüklenmiş sipariş doğrudan istekte de reddedilir; hedef onaylı gün ve aynı gün reddedilir', offline(async () => {
  const a = actor(admin);
  assert.equal((await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.profile.id] })).code, 'PROFILE_ORDER');
  assert.equal((await commitBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.profile.id], fingerprint: 'x', formKey: key() })).code, 'PROFILE_ORDER');
  assert.equal((await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.loaded.id] })).code, 'BAD_ORDER');
  assert.equal((await previewBulkMove(db, { actor: a, day: FROM, toDay: FROM, orderIds: [o.a1.id] })).code, 'SAME_DAY');
  await db.loadingConfirmation.create({ data: { shipDay: new Date(`${TO}T00:00:00Z`), confirmedById: admin.id } });
  assert.equal((await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id] })).code, 'TARGET_CONFIRMED');
  assert.equal(await dayOf(o.profile.id), FROM);
  // Geçmiş gün (açık) kabul edilir
  const past = await commit(admin, [o.a1.id], { toDay: '2026-01-05' });
  assert.equal(past.ok, true);
}));

dbTest('yetki: satış adları maskeli görür ve taşır; müşteri, çizim, denetimci yapamaz; satış yalnızca kendi işlemini geri alır', offline(async () => {
  const p = await planBulkMove(db, { actor: actor(sales), day: FROM });
  assert.ok(p.move.every((x) => /^[A-Za-z]{3}\*{10}$/.test(x.customerName.replace(/\s/g, '')) || x.customerName.endsWith('**********')), JSON.stringify(p.move.map((x) => x.customerName)));
  assert.ok(!JSON.stringify(p).includes('Alfa Cam Test'));
  for (const role of ['MUSTERI', 'CIZIM', 'DENETIMCI']) {
    const u = { id: custA.id, role, customerId: role === 'MUSTERI' ? firmA.id : null };
    assert.equal((await previewBulkMove(db, { actor: u, day: FROM, toDay: TO, orderIds: [o.a1.id] })).code, 'FORBIDDEN', role);
    assert.equal((await commitBulkMove(db, { actor: u, day: FROM, toDay: TO, orderIds: [o.a1.id], fingerprint: 'x', formKey: key() })).code, 'FORBIDDEN', role);
  }
  const r = await commit(sales, [o.a1.id]);
  assert.equal(r.ok, true);
  const list = await listBulkBatches(db, { actor: actor(sales2) });
  assert.equal(list[0].canUndo, false);
  assert.ok(list[0].orders.every((x) => !x.customerName.includes('Alfa')));
  assert.equal((await undoBulkMove(db, { actor: actor(sales2), batchId: r.batchId, formKey: key() })).code, 'NOT_OWNER');
  const adminView = await listBulkBatches(db, { actor: actor(admin) });
  assert.equal(adminView[0].canUndo, true);
  assert.equal(adminView[0].orders[0].customerName, 'Alfa Cam Test');
  const u = await undoBulkMove(db, { actor: actor(sales), batchId: r.batchId, formKey: key() });
  assert.equal(u.ok, true);
  assert.equal(await dayOf(o.a1.id), FROM);
}));

dbTest('ortak sandık: kısmi seçim taşınmaz (uyarı), tam seçimde sandık bağlarıyla taşınır; numara doluysa kayar', offline(async () => {
  const shared = await db.crate.create({ data: { shipDay: new Date(`${FROM}T00:00:00Z`), customerId: firmA.id, crateNo: 7, orders: { create: [{ orderId: o.a1.id }, { orderId: o.a2.id }] } } });
  const own = await db.crate.create({ data: { shipDay: new Date(`${FROM}T00:00:00Z`), customerId: firmA.id, crateNo: 8, orders: { create: [{ orderId: o.a3.id }] } } });
  await db.crate.create({ data: { shipDay: new Date(`${TO}T00:00:00Z`), customerId: firmB.id, crateNo: 7 } });
  const partial = await planBulkMove(db, { actor: actor(admin), day: FROM, toDay: TO, orderIds: [o.a1.id, o.a3.id] });
  assert.deepEqual(partial.blocked.map((x) => [x.orderNo, x.reason]), [['ALF1', 'SHARED_CRATE_PARTIAL']]);
  assert.deepEqual(partial.notSelected.map((x) => x.orderNo), ['ALF2', 'BET1']);
  assert.ok(partial.blocked.some((x) => x.orderNo === 'ALF1' && x.reason === 'SHARED_CRATE_PARTIAL'));
  assert.ok(!partial.move.some((x) => x.orderNo === 'ALF2'), 'kalanı kendiliğinden seçilmez');
  assert.deepEqual(partial.move.map((x) => x.orderNo), ['ALF3']);
  const r1 = await commit(admin, [o.a1.id, o.a3.id]);
  assert.equal(r1.ok, true);
  assert.equal(r1.moved, 1);
  assert.equal(await dayOf(o.a1.id), FROM);
  const ownNow = await db.crate.findUniqueOrThrow({ where: { id: own.id }, include: { orders: true } });
  assert.deepEqual([ownNow.shipDay.toISOString().slice(0, 10), ownNow.crateNo, ownNow.orders.map((x) => x.orderId)], [TO, 8, [o.a3.id]]);
  const r2 = await commit(admin, [o.a1.id, o.a2.id]);
  assert.equal(r2.ok, true);
  const sharedNow = await db.crate.findUniqueOrThrow({ where: { id: shared.id }, include: { orders: true } });
  assert.equal(sharedNow.shipDay.toISOString().slice(0, 10), TO);
  assert.equal(sharedNow.crateNo, 9, '7 dolu (Beta), 8 dolu (Alfa) → 9');
  assert.deepEqual(sharedNow.orders.map((x) => x.orderId).sort(), [o.a1.id, o.a2.id].sort());
  assert.equal(await db.crate.count(), 3, 'sandık silinmez');
}));

const GUEST_NOTICES = ['GUEST_CRATE_REMOVED', 'GUEST_CRATE_ASSIGNED'];

dbTest('misafir yük: tüm gün taşınınca misafir ve sandık sahibi birlikte yeni güne geçer; sandık ve bağ korunur; geri alınır', offline(async () => {
  const host = await db.crate.create({ data: { shipDay: new Date(`${FROM}T00:00:00Z`), customerId: firmB.id, crateNo: 3, orders: { create: [{ orderId: o.b1.id }, { orderId: o.a1.id }] } } });
  for (const u of [sales, admin]) {
    const p = await planBulkMove(db, { actor: actor(u), day: FROM });
    assert.deepEqual(p.move.map((x) => x.orderNo), ['ALF1', 'ALF2', 'ALF3', 'BET1'], u.appRole);
    assert.deepEqual(p.blocked, [], u.appRole);
    assert.deepEqual(p.crates.filter((c) => c.id === host.id).map((c) => [c.from, c.to, c.shared, [...c.orderNos].sort()]), [[3, 3, true, ['ALF1', 'BET1']]]);
  }
  const r = await commit(sales, [o.a1.id, o.a2.id, o.a3.id, o.b1.id]);
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const k of ['a1', 'a2', 'a3', 'b1']) assert.equal(await dayOf(o[k].id), TO, k);
  const now = await db.crate.findUniqueOrThrow({ where: { id: host.id }, include: { orders: true } });
  assert.deepEqual([now.shipDay.toISOString().slice(0, 10), now.customerId, now.crateNo], [TO, firmB.id, 3]);
  assert.deepEqual(now.orders.map((x) => x.orderId).sort(), [o.a1.id, o.b1.id].sort(), 'misafir bağı yerinde');
  assert.equal(await db.notificationOutbox.count({ where: { type: { in: GUEST_NOTICES } } }), 0, 'sandık bildirimi yok');
  assert.equal(await db.orderEvent.count({ where: { event: { in: ['GUEST_CRATE_REMOVED', 'GUEST_HOST_REMOVED'] } } }), 0);
  assert.equal(await db.crate.count(), 1, 'sandık silinmez, yenisi açılmaz');
  // Geri alma: hepsi birlikte eski güne, sandık ve bağ yine korunur
  const u = await undoBulkMove(db, { actor: actor(sales), batchId: r.batchId, formKey: key(), notify: false });
  assert.equal(u.ok, true, JSON.stringify(u));
  for (const k of ['a1', 'a2', 'a3', 'b1']) assert.equal(await dayOf(o[k].id), FROM, k);
  const back = await db.crate.findUniqueOrThrow({ where: { id: host.id }, include: { orders: true } });
  assert.equal(back.shipDay.toISOString().slice(0, 10), FROM);
  assert.deepEqual(back.orders.map((x) => x.orderId).sort(), [o.a1.id, o.b1.id].sort());
  assert.equal(await db.notificationOutbox.count({ where: { type: { in: GUEST_NOTICES } } }), 0);
}));

dbTest('misafir yük: yalnızca misafir ya da yalnızca sandık sahibi seçilirse taşınmaz (parçalı); kalanlar taşınır', offline(async () => {
  const host = await db.crate.create({ data: { shipDay: new Date(`${FROM}T00:00:00Z`), customerId: firmB.id, crateNo: 3, orders: { create: [{ orderId: o.b1.id }, { orderId: o.a1.id }] } } });
  const a = actor(admin);
  const guestOnly = await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.a2.id] });
  assert.deepEqual(guestOnly.plan.blocked.map((x) => [x.orderNo, x.reason]), [['ALF1', 'GUEST_PARTIAL']]);
  assert.deepEqual(guestOnly.plan.move.map((x) => x.orderNo), ['ALF2']);
  const r = await commitBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.a2.id], fingerprint: guestOnly.plan.fingerprint, formKey: key() });
  assert.equal(r.ok, true);
  assert.deepEqual([await dayOf(o.a1.id), await dayOf(o.a2.id)], [FROM, TO]);
  assert.equal(await db.crateOrder.count({ where: { crateId: host.id } }), 2, 'bağ yerinde');
  const hostOnly = await previewBulkMove(db, { actor: actor(sales), day: FROM, toDay: TO, orderIds: [o.b1.id] });
  assert.deepEqual(hostOnly.plan.blocked.map((x) => [x.orderNo, x.reason]), [['BET1', 'GUEST_PARTIAL']]);
  assert.equal((await commitBulkMove(db, { actor: actor(sales), day: FROM, toDay: TO, orderIds: [o.b1.id], fingerprint: hostOnly.plan.fingerprint, formKey: key() })).code, 'NOTHING_TO_MOVE');
  assert.equal(await dayOf(o.b1.id), FROM);
  assert.equal(await db.notificationOutbox.count({ where: { type: { in: GUEST_NOTICES } } }), 0);
}));

dbTest('misafir yük: sandığında ev sahibinin siparişi olmayan misafir, ev sahibi firmanın o günkü siparişleriyle birlikte taşınır', offline(async () => {
  const host = await db.crate.create({ data: { shipDay: new Date(`${FROM}T00:00:00Z`), customerId: firmB.id, crateNo: 5, orders: { create: [{ orderId: o.a1.id }] } } });
  const part = await planBulkMove(db, { actor: actor(admin), day: FROM, orderIds: [o.a1.id] });
  assert.deepEqual(part.blocked.map((x) => [x.orderNo, x.reason]), [['ALF1', 'GUEST_PARTIAL']]);
  const r = await commit(admin, [o.a1.id, o.b1.id]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([await dayOf(o.a1.id), await dayOf(o.b1.id)], [TO, TO]);
  const now = await db.crate.findUniqueOrThrow({ where: { id: host.id }, include: { orders: true } });
  assert.deepEqual([now.shipDay.toISOString().slice(0, 10), now.orders.map((x) => x.orderId)], [TO, [o.a1.id]]);
  assert.equal(await db.notificationOutbox.count({ where: { type: { in: GUEST_NOTICES } } }), 0);
}));

dbTest('misafir yük (ev sahibi seçili, sandık seçilmemiş): ev sahibiyle birlikte taşınır, bağ kalır; ev sahibi o gün yoksa taşınmaz', offline(async () => {
  await db.order.update({ where: { id: o.a1.id }, data: { guestHostId: firmB.id } });
  const part = await planBulkMove(db, { actor: actor(admin), day: FROM, orderIds: [o.a1.id] });
  assert.deepEqual(part.blocked.map((x) => [x.orderNo, x.reason]), [['ALF1', 'GUEST_PARTIAL']]);
  const r = await commit(admin, [o.a1.id, o.b1.id]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([await dayOf(o.a1.id), await dayOf(o.b1.id)], [TO, TO]);
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: o.a1.id } })).guestHostId, firmB.id, 'ev sahibi bağı kalır');
  assert.equal(await db.orderEvent.count({ where: { event: 'GUEST_HOST_REMOVED' } }), 0);
  // Ev sahibi firma yeni günde yüklemiyor (sipariş başka güne alındı) → misafir grubu kilitli
  const cur = await db.order.findUniqueOrThrow({ where: { id: o.b1.id } });
  await runOrderAction(db, { orderId: o.b1.id, action: 'set_ship_date', actor: actor(admin), payload: { date: new Date('2027-08-20T12:00:00Z'), expectedVersion: cur.version } });
  const locked = await planBulkMove(db, { actor: actor(admin), day: TO });
  assert.deepEqual(locked.blocked.map((x) => [x.orderNo, x.reason]), [['ALF1', 'GUEST_LOCKED']]);
}));

dbTest('tekil tarih değişikliği değişmedi (ev sahibi seçili misafir)', offline(async () => {
  await db.order.update({ where: { id: o.a1.id }, data: { guestHostId: firmB.id } });
  const cur = await db.order.findUniqueOrThrow({ where: { id: o.a1.id } });
  await runOrderAction(db, { orderId: o.a1.id, action: 'set_ship_date', actor: actor(admin), payload: { date: new Date(`${TO}T12:00:00Z`), expectedVersion: cur.version } });
  assert.equal(await dayOf(o.a1.id), TO, 'tekil değişiklik eskisi gibi çalışır');
}));

dbTest('geri alma: aynı gündeki ilgisiz engelli sipariş geri almayı durdurmaz; işlemin kendi siparişi engelliyse durur', offline(async () => {
  const r = await commit(admin, [o.a1.id, o.a2.id]);
  // Hedef günde (geri almanın kaynağı) ilgisiz, engelli siparişler: gerçek yükleme tarihli ve misafir
  await db.order.create({ data: { orderNo: 'ALF7', customerOrderNo: '7', customerId: firmA.id, createdById: custA.id, status: 'URETIMDE', estimatedShipDate: at(TO), actualShipDate: at(TO) } });
  const guest = await db.order.create({ data: { orderNo: 'ALF8', customerOrderNo: '8', customerId: firmA.id, createdById: custA.id, status: 'URETIMDE', estimatedShipDate: at(TO), guestHostId: firmB.id } });
  const plan = await planBulkMove(db, { actor: actor(admin), day: TO });
  assert.ok(plan.blocked.some((x) => x.orderNo === 'ALF8'));
  const u = await undoBulkMove(db, { actor: actor(admin), batchId: r.batchId, formKey: key(), notify: false });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(await dayOf(o.a1.id), FROM);
  assert.equal(await dayOf(o.a2.id), FROM);
  assert.equal(await dayOf(guest.id), TO, 'ilgisiz sipariş yerinde');
  // İşlemin kendi siparişi engelli (misafir bağı sonradan kuruldu) → bütün geri alma durur
  const r2 = await commit(admin, [o.a1.id, o.a2.id]);
  await db.order.update({ where: { id: o.a2.id }, data: { guestHostId: firmB.id } });
  const b = await undoBulkMove(db, { actor: actor(admin), batchId: r2.batchId, formKey: key() });
  assert.equal(b.code, 'UNDO_BLOCKED');
  assert.deepEqual(b.orders, ['ALF2']);
  assert.equal(await dayOf(o.a1.id), TO, 'hiçbiri geri alınmadı');
}));

dbTest('geri alma: işlemin siparişi yetki dışına çıkarsa (iptal / kaldırılmış) bütün geri alma durur', offline(async () => {
  const r = await commit(sales, [o.a1.id, o.a2.id]);
  await db.order.update({ where: { id: o.a2.id }, data: { status: 'IPTAL' } });
  const b = await undoBulkMove(db, { actor: actor(sales), batchId: r.batchId, formKey: key() });
  assert.equal(b.ok, false);
  assert.equal(await dayOf(o.a1.id), TO);
}));

dbTest('onaylar, durum ve teklif değişmez', offline(async () => {
  await db.order.update({ where: { id: o.a1.id }, data: { productionApprovalRequired: true } });
  const offer = await db.offer.create({ data: { orderId: o.a1.id, status: 'GONDERILDI', sentAt: new Date('2027-07-01T10:00:00Z'), approvedAt: new Date('2027-07-02T10:00:00Z'), approvedById: custA.id, createdById: admin.id } });
  const r = await commit(admin, [o.a1.id]);
  assert.equal(r.ok, true);
  const after = await db.order.findUniqueOrThrow({ where: { id: o.a1.id } });
  assert.deepEqual([after.status, after.productionApprovalRequired, after.onHold], ['URETIMDE', true, false]);
  const off = await db.offer.findUniqueOrThrow({ where: { id: offer.id } });
  assert.deepEqual([off.status, off.approvedAt?.toISOString(), off.approvedById, off.approvalRequestedAt], ['GONDERILDI', '2027-07-02T10:00:00.000Z', custA.id, null]);
}));

dbTest('geri alma: tarih eski güne döner; ikinci kez geri alınmaz; sonradan değişen ya da yüklenen sipariş geri almayı engeller', offline(async () => {
  const r = await commit(admin, [o.a1.id, o.a2.id]);
  const u = await undoBulkMove(db, { actor: actor(admin), batchId: r.batchId, formKey: key(), notify: false });
  assert.equal(u.ok, true);
  assert.equal(await dayOf(o.a1.id), FROM);
  assert.equal(await db.notificationOutbox.count({ where: { type: BULK_EVENT } }), 1, 'geri almada bildirim kapalı');
  assert.equal((await undoBulkMove(db, { actor: actor(admin), batchId: r.batchId, formKey: key() })).code, 'ALREADY_UNDONE');
  assert.equal((await undoBulkMove(db, { actor: actor(admin), batchId: u.batchId, formKey: key() })).code, 'NOT_UNDOABLE');
  // Tarihi tek sipariş işlemiyle yeniden değişen
  const r2 = await commit(admin, [o.a1.id, o.a2.id]);
  const cur = await db.order.findUniqueOrThrow({ where: { id: o.a2.id } });
  await runOrderAction(db, { orderId: o.a2.id, action: 'set_ship_date', actor: actor(admin), payload: { date: new Date('2027-08-16T12:00:00Z'), expectedVersion: cur.version } });
  const blocked = await undoBulkMove(db, { actor: actor(admin), batchId: r2.batchId, formKey: key() });
  assert.equal(blocked.code, 'UNDO_BLOCKED');
  assert.equal(await dayOf(o.a1.id), TO, 'hiçbiri geri alınmadı');
  // Yüklenen sipariş
  const r3 = await commit(admin, [o.a3.id]);
  await db.order.update({ where: { id: o.a3.id }, data: { status: 'YUKLENDI' } });
  const b3 = await undoBulkMove(db, { actor: actor(admin), batchId: r3.batchId, formKey: key() });
  assert.equal(b3.ok, false);
  assert.equal(await dayOf(o.a3.id), TO);
  assert.equal(await db.loadingDateBatch.count(), 4, 'kayıtlar silinmez');
}));

dbTest('önizlemeden sonra değişiklik → STALE; hata olursa hiçbir şey yazılmaz', offline(async () => {
  const a = actor(admin);
  const p = await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.a2.id] });
  await db.order.update({ where: { id: o.a2.id }, data: { version: { increment: 1 } } });
  const stale = await commitBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.a2.id], fingerprint: p.plan.fingerprint, formKey: key() });
  assert.equal(stale.code, 'STALE');
  assert.equal(await dayOf(o.a1.id), FROM);
  // İşlemin sonunda hata: siparişlerin taşınması da geri sarılır
  const p2 = await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.a2.id] });
  const wrapTx = (tx) => new Proxy(tx, {
    get(t, k) {
      if (k === 'loadingDateBatch') {
        return new Proxy(t.loadingDateBatch, { get(d, kk) { return kk === 'create' ? async () => { throw new Error('test: yazma hatası'); } : (typeof d[kk] === 'function' ? d[kk].bind(d) : d[kk]); } });
      }
      const v = t[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  const failing = new Proxy(db, {
    get(t, k) {
      if (k === '$transaction') return (fn, opts) => t.$transaction((tx) => fn(wrapTx(tx)), opts);
      const v = t[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  await assert.rejects(commitBulkMove(failing, { actor: a, day: FROM, toDay: TO, orderIds: [o.a1.id, o.a2.id], fingerprint: p2.plan.fingerprint, formKey: key() }), /yazma hatası/);
  assert.equal(await dayOf(o.a1.id), FROM);
  assert.equal(await dayOf(o.a2.id), FROM);
  assert.equal(await db.orderEvent.count({ where: { event: 'SHIP_DATE' } }), 0);
  assert.equal(await db.notificationOutbox.count(), 0);
  assert.equal(await db.loadingDateBatch.count(), 0);
}));

dbTest('çift tıklama ve eşzamanlı istek: tek işlem yazılır', offline(async () => {
  const a = actor(admin);
  const ids = [o.a1.id, o.a2.id, o.b1.id];
  const p = await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: ids });
  const formKey = key();
  const same = await Promise.all([1, 2, 3].map(() => commitBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: ids, fingerprint: p.plan.fingerprint, formKey })));
  assert.ok(same.every((r) => r.ok), JSON.stringify(same));
  assert.equal(same.filter((r) => !r.duplicate).length, 1);
  assert.equal(await db.loadingDateBatch.count(), 1);
  assert.equal(await db.notificationOutbox.count({ where: { type: BULK_EVENT } }), 2);
  // Farklı form anahtarı, aynı önizleme (ikinci sekme): yalnızca biri geçer, diğeri STALE / taşınacak yok
  const p2 = await previewBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a3.id] });
  const two = await Promise.all([key(), key()].map((k) => commitBulkMove(db, { actor: a, day: FROM, toDay: TO, orderIds: [o.a3.id], fingerprint: p2.plan.fingerprint, formKey: k })));
  assert.equal(two.filter((r) => r.ok).length, 1, JSON.stringify(two));
  assert.equal(await db.loadingDateBatch.count(), 2);
  assert.equal(await db.orderEvent.count({ where: { event: 'SHIP_DATE', orderId: o.a3.id } }), 1);
}));

dbTest('tek sipariş tarih değişikliği değişmedi: kendi bildirimi bekler, toplu olay yok', offline(async () => {
  const cur = await db.order.findUniqueOrThrow({ where: { id: o.a1.id } });
  await runOrderAction(db, { orderId: o.a1.id, action: 'set_ship_date', actor: actor(sales), payload: { date: new Date(`${TO}T12:00:00Z`), expectedVersion: cur.version } });
  const rows = await db.notificationOutbox.findMany({ where: { orderId: o.a1.id } });
  assert.deepEqual(rows.map((r) => [r.type, r.status]), [['ORDER_SHIP_DATE', 'PENDING']]);
  assert.equal(await db.loadingDateBatch.count(), 0);
}));

dbTest('işlem kaydı veritabanında değiştirilemez ve silinemez', offline(async () => {
  const r = await commit(admin, [o.a1.id]);
  await assert.rejects(db.loadingDateBatch.update({ where: { id: r.batchId }, data: { reason: 'x' } }));
  await assert.rejects(db.loadingDateBatch.delete({ where: { id: r.batchId } }));
}));

dbTest('aynı sipariş 18 → 22 → 18 → 22 Aralık: ilk işlem geri alınamaz, son işlem geri alınır', offline(async () => {
  const D18 = '2027-12-18';
  const D22 = '2027-12-22';
  await db.order.update({ where: { id: o.a1.id }, data: { estimatedShipDate: at(D18) } });
  const move = async (from, to) => {
    const p = await previewBulkMove(db, { actor: actor(admin), day: from, toDay: to, orderIds: [o.a1.id], reason: null });
    assert.equal(p.ok, true, JSON.stringify(p));
    const r = await commitBulkMove(db, { actor: actor(admin), day: from, toDay: to, orderIds: [o.a1.id], fingerprint: p.plan.fingerprint, reason: null, notify: false, formKey: key() });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(await dayOf(o.a1.id), to);
    return r;
  };
  const b1 = await move(D18, D22);
  await move(D22, D18);
  const b3 = await move(D18, D22);
  assert.equal(await db.orderEvent.count({ where: { event: 'SHIP_DATE', orderId: o.a1.id } }), 3);

  // İlk işlem: sipariş sonradan yeniden taşındı → reddedilir, hiçbir şey değişmez
  const first = await undoBulkMove(db, { actor: actor(admin), batchId: b1.batchId, formKey: key(), notify: false });
  assert.equal(first.ok, false);
  assert.equal(first.code, 'UNDO_BLOCKED');
  assert.equal(await dayOf(o.a1.id), D22);
  assert.equal(await db.orderEvent.count({ where: { event: 'SHIP_DATE', orderId: o.a1.id } }), 3);
  assert.equal(await db.loadingDateBatch.count({ where: { undoOfId: b1.batchId } }), 0);

  // Son işlem: siparişin son tarih değişikliği bu işlem → geri alınır (22 → 18)
  const last = await undoBulkMove(db, { actor: actor(admin), batchId: b3.batchId, formKey: key(), notify: false });
  assert.equal(last.ok, true, JSON.stringify(last));
  assert.equal(await dayOf(o.a1.id), D18);
  assert.equal(await db.orderEvent.count({ where: { event: 'SHIP_DATE', orderId: o.a1.id } }), 4);
  assert.equal(await db.loadingDateBatch.count({ where: { undoOfId: b3.batchId } }), 1);
}));
