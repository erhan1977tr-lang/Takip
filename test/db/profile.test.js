// Profil siparişi (Aşama 6) — veritabanıyla uçtan uca iş kuralları.
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, dbTest, getDb, resetDb } from './helpers.js';
import { resetEnvCache } from '../../server/env.js';
import { BRAND } from '../../server/branding/index.js';

const UPLOAD = fs.mkdtempSync(path.join(os.tmpdir(), 'takip-profil-'));
process.env.UPLOAD_DIR = UPLOAD;
resetEnvCache();
const { suggestNextNo } = await import('../../server/orders/create.js');
const { createProfileOrder } = await import('../../server/profile/create.js');
const { profileOrderItems } = await import('../../server/profile/rules.js');
const { runProfileAction, depotActor } = await import('../../server/profile/transitions.js');
const { runOrderAction } = await import('../../server/orders/transitions.js');
const { dispatchDeliveredEmails, dispatchWarehouseEmails, findDepotOrder, hashToken } = await import('../../server/profile/warehouse.js');
const { stockLevels, addStockMovement } = await import('../../server/profile/stock.js');
const { dayDate, depotOpen, depotReadyDay, earliestPickup, localDay } = await import('../../server/profile/dates.js');
// Müşterinin seçebileceği alış günü (Paket 8, karar 194: sipariş şimdi depoya iletilse; 12:00 kuralı). Birkaç dakika ileriden
// hesaplanır: test ile işlem arasında 12:00 sınırı geçilse de gün geçerli kalır (kural zamanla geriye gitmez).
const pickDay = () => earliestPickup({ now: new Date(Date.now() + 5 * 60_000) });
const { orderScope } = await import('../../server/orders/scope.js');

let db;
const people = {};
let firm, otherFirm;
const actor = (u) => ({ id: u.id, role: u.appRole, canApprove: u.canApprove, customerId: u.customerId, ip: '127.0.0.1' });
const codeOf = async (p) => p.then(() => 'OK', (e) => e.code ?? e.message);
const run = (orderId, action, who, payload = {}) => runProfileAction(db, { orderId, action, actor: actor(people[who]), payload });
const today = () => dayDate(localDay(new Date(), 'Europe/Bucharest'));

async function newProfileOrder(lines, f = firm) {
  const products = await db.profileProduct.findMany({ where: { code: { in: lines.map((l) => l[0]) } }, include: { category: true } });
  const byCode = new Map(products.map((p) => [p.code, p.id]));
  const items = profileOrderItems(lines.map(([code, qty]) => ({ productId: byCode.get(code), qty })), products);
  assert.ok(items.ok);
  const next = await suggestNextNo(db, f.id, 'PROFILE_ORDER');
  return createProfileOrder(db, { actor: actor(f.id === firm.id ? people.cust : people.other), firm: f, title: null, requestedNo: next, suggestedNo: next, items: items.items });
}
const load = (id) => db.order.findUniqueOrThrow({ where: { id }, include: { profile: true, offers: { orderBy: { createdAt: 'desc' }, include: { lines: { orderBy: { sortOrder: 'asc' } } } } } });
const pricesOf = (o, price = '10') => o.offers[0].lines.map((l) => ({ id: l.id, offerPrice: price }));

before(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  db = await getDb();
  await resetDb(db); // katalog seed'i: 4 kategori, 27 ürün
  const factory = await db.customer.create({ data: { name: 'GKH', type: 'FACTORY' } });
  firm = await db.customer.create({ data: { name: 'Glass and More', prefix: 'GLA' } });
  otherFirm = await db.customer.create({ data: { name: 'Alegrad', prefix: 'ALE' } });
  const mk = (key, appRole, customerId, extra = {}) =>
    db.user.create({ data: { email: `${key}@profil.test`, name: key, type: appRole === 'MUSTERI' ? 'CUSTOMER' : 'INTERNAL', appRole, customerId, ...extra } })
      .then((u) => { people[key] = u; });
  await mk('admin', 'ADMIN', factory.id);
  await mk('sales', 'SATIS', factory.id);
  await mk('drawer', 'CIZIM', factory.id);
  await mk('inspector', 'DENETIMCI', factory.id);
  await mk('cust', 'MUSTERI', firm.id, { canApprove: true });
  await mk('viewer', 'MUSTERI', firm.id, { canApprove: false });
  await mk('other', 'MUSTERI', otherFirm.id, { canApprove: true });
  await db.profileProduct.update({ where: { code: 'GK15' }, data: { listPrice: '12.50' } });
});
after(async () => {
  await closeDb();
  fs.rmSync(UPLOAD, { recursive: true, force: true });
});

dbTest('profil kataloğu seed: 4 kategori, 27 ürün, görseller veritabanında', async () => {
  assert.equal(await db.profileCategory.count(), 4);
  assert.equal(await db.profileProduct.count(), 27);
  assert.ok((await db.profileProduct.count({ where: { imageId: { not: null } } })) >= 25);
  assert.equal((await db.orderType.findUnique({ where: { code: 'PROFILE_ORDER' } })).active, true);
});

dbTest('numara: profil siparişi GLAP1, GLAP2 … cam numaralarından ayrı sıra; eşzamanlı 5 sipariş benzersiz', async () => {
  await db.order.create({ data: { orderNo: 'GLA1', customerOrderNo: '1', customerId: firm.id, createdById: people.cust.id } });
  const a = await newProfileOrder([['GK15', 3]]);
  assert.equal(a.orderNo, 'GLAP1');
  const results = await Promise.all(Array.from({ length: 5 }, () => newProfileOrder([['AD45', 1]])));
  assert.deepEqual(results.map((r) => Number(r.customerOrderNo)).sort((x, y) => x - y), [2, 3, 4, 5, 6]);
  assert.ok(results.every((r) => r.orderNo === `GLAP${r.customerOrderNo}`));
});

dbTest('profil: satış ve çizim görmez, işlem yapamaz; teklif dolu ve yönetimde açılır', async () => {
  const { id } = await newProfileOrder([['GK15', 3], ['AD45', 2]]);
  const o = await load(id);
  assert.equal(o.status, 'YENI');
  assert.equal(o.profile.stage, 'FIYAT_BEKLIYOR');
  assert.equal(o.offers[0].status, 'YONETIMDE');
  assert.deepEqual(o.offers[0].lines.map((l) => [l.poz, l.adet, l.offerPrice?.toString() ?? null]), [['GK15', 3, '12.5'], ['AD45', 2, null]]);
  for (const who of ['sales', 'drawer']) {
    assert.equal(await db.order.count({ where: { id, ...orderScope(people[who]) } }), 0, `${who} görmemeli`);
    assert.equal(await codeOf(run(id, 'save_profile_prices', who, { lines: [] })), 'NOT_FOUND');
  }
  assert.equal(await codeOf(run(id, 'send_profile_offer', 'inspector', { lines: [] })), 'NOT_ALLOWED');
  assert.equal(await codeOf(run(id, 'send_profile_offer', 'cust', { lines: [] })), 'NOT_ALLOWED');
  // Cam iş akışı profil siparişinde çalışmaz
  assert.equal(await codeOf(runOrderAction(db, { orderId: id, action: 'no_drawing', actor: actor(people.admin) })), 'WRONG_ORDER_TYPE');
});

dbTest('profil: fiyat eksikken gönderilemez; gönderilince müşteri görür; güncellenince eski sürüm onaylanamaz', async () => {
  const { id } = await newProfileOrder([['GK15', 3], ['AD45', 2]]);
  let o = await load(id);
  assert.equal(await codeOf(run(id, 'send_profile_offer', 'admin', { lines: [] })), 'PROFILE_PRICE_MISSING');
  assert.equal(await codeOf(run(id, 'save_profile_prices', 'admin', { lines: [{ id: o.offers[0].lines[1].id, offerPrice: 'abc' }] })), 'BAD_PRICE');
  await run(id, 'send_profile_offer', 'admin', { lines: [{ id: o.offers[0].lines[1].id, offerPrice: '4,5' }] });
  o = await load(id);
  assert.equal(o.profile.stage, 'TEKLIF_GONDERILDI');
  assert.equal(o.status, 'HAZIRLANIYOR');
  assert.equal(o.offers[0].status, 'GONDERILDI');
  assert.equal(o.offers[0].offerAmount.toString(), '46.5'); // 3×12,50 + 2×4,50
  const firstOffer = o.offers[0].id;
  await run(id, 'update_profile_offer', 'admin', { lines: pricesOf(o, '11') });
  o = await load(id);
  assert.equal(o.offers.length, 2, 'eski sürüm kalır');
  assert.equal(o.offers[1].offerAmount.toString(), '46.5', 'gönderilmiş teklif değişmez');
  const pickupDate = pickDay();
  assert.equal(await codeOf(run(id, 'approve_profile_offer', 'cust', { offerId: firstOffer, pickupDate, phone: '+40 723 000 000', plate: 'B 1 ABC' })), 'STALE_OFFER');
  assert.equal(await codeOf(run(id, 'approve_profile_offer', 'viewer', { offerId: o.offers[0].id, pickupDate, phone: '+40 723 000 000', plate: 'B 1 ABC' })), 'NOT_ALLOWED');
  assert.equal(await codeOf(run(id, 'approve_profile_offer', 'other', { offerId: o.offers[0].id, pickupDate, phone: '+40 723 000 000', plate: 'B 1 ABC' })), 'NOT_FOUND');
});

dbTest('profil: tam akış — onay, proforma, ödeme, depo (stok, e-posta, PDF, bağlantı), teslim, fatura', async () => {
  await addStockMovement(db, { productId: (await db.profileProduct.findUnique({ where: { code: 'GK15' } })).id, kind: 'GIRIS', qty: 10 }, actor(people.admin));
  const { id, orderNo } = await newProfileOrder([['GK15', 4], ['SPIGOTI', 20]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o, '5') });
  o = await load(id);
  const sentId = o.offers[0].id;
  // Teslim bilgileri: hafta sonu ve erken gün reddedilir
  const sat = (() => { const d = today(); while (d.getUTCDay() !== 6) d.setUTCDate(d.getUTCDate() + 1); return d; })();
  assert.equal(await codeOf(run(id, 'approve_profile_offer', 'cust', { offerId: sentId, pickupDate: sat, phone: '+40 723 000 000', plate: 'B 1 ABC' })), 'PICKUP_WEEKEND');
  // "Erken gün": bugün ya da (test hafta sonu / Romanya tatilinde çalışıyorsa) bugünden önceki son açık gün — kapalı gün ayrı hata verir
  const early = (() => { const d = today(); while (!depotOpen(d)) d.setUTCDate(d.getUTCDate() - 1); return d; })();
  assert.equal(await codeOf(run(id, 'approve_profile_offer', 'cust', { offerId: sentId, pickupDate: early, phone: '+40 723 000 000', plate: 'B 1 ABC' })), 'PICKUP_TOO_EARLY');
  assert.equal(await codeOf(run(id, 'approve_profile_offer', 'cust', { offerId: sentId, pickupDate: pickDay(), phone: 'x', plate: 'B 1 ABC' })), 'BAD_PHONE');
  await run(id, 'approve_profile_offer', 'cust', { offerId: sentId, pickupDate: pickDay(), phone: '+40 723 000 000', plate: 'b 1 abc' });
  o = await load(id);
  assert.equal(o.profile.stage, 'ONAYLANDI');
  assert.equal(o.profile.vehiclePlate, 'B 1 ABC');
  assert.equal(o.profile.approvedOfferId, sentId);
  await run(id, 'update_pickup', 'cust', { plate: 'IF 22 XYZ' });
  assert.equal(await codeOf(run(id, 'mark_paid', 'admin', { paidDate: new Date(Date.now() + 3 * 86_400_000) })), 'PAID_IN_FUTURE');
  await run(id, 'mark_proforma', 'admin', { proformaNo: 'PF-123' });
  // Ödeme teyidi → sipariş hemen depoya; alış günü iletim anının depo kuralından (12:00, depo takvimi) erkense o güne kayar
  await db.profileOrder.update({ where: { orderId: id }, data: { pickupDate: today() } });
  const paid = await run(id, 'mark_paid', 'admin', { paidDate: today() });
  assert.equal(paid.result.moved, true);
  o = await load(id);
  assert.equal(o.profile.stage, 'DEPODA');
  assert.equal(o.profile.paidAt.toISOString().slice(0, 10), today().toISOString().slice(0, 10));
  assert.ok(o.profile.warehouseSentAt);
  assert.equal(o.profile.pickupDate.toISOString().slice(0, 10), depotReadyDay(o.profile.warehouseSentAt).toISOString().slice(0, 10), 'iletim anının kuralı (karar 194)');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'WAREHOUSE_EMAIL', status: 'PENDING' } }), 1);
  assert.equal(o.profile.stockDeducted, true);
  const gk = await db.profileProduct.findUnique({ where: { code: 'GK15' } });
  assert.equal((await stockLevels(db, [gk.id])).get(gk.id), 6, '10 − 4');
  assert.equal(await codeOf(run(id, 'update_pickup', 'cust', { plate: 'X 1 Y' })), 'NOT_ALLOWED', 'depoya gidince değişmez');
  const events = (await db.orderEvent.findMany({ where: { orderId: id } })).map((e) => e.event);
  assert.ok(events.includes('WAREHOUSE_SENT') && events.includes('PICKUP_MOVED') && events.includes('PAID'));
  const audited = (await db.auditLog.findMany({ where: { entityId: id, action: 'ORDER_TRANSITION' } })).map((a) => a.details?.action);
  for (const a of ['send_profile_offer', 'approve_profile_offer', 'update_pickup', 'mark_proforma', 'mark_paid']) assert.ok(audited.includes(a), `denetim kaydı: ${a}`);

  // E-posta: sahte taşıyıcı; PDF üretilir ve iç dosya olur, bağlantı oluşur
  const sent = [];
  const transport = { sendMail: async (m) => { sent.push(m); return { messageId: 'x' }; } };
  const r = await dispatchWarehouseEmails(db, { transport, from: 'info@gkh.ro', appUrl: 'https://takip.test' });
  assert.deepEqual(r, { sent: 1, failed: 0 });
  assert.equal(sent[0].to, 'adrian@partnertrans.ro, enis@gkh.ro');
  assert.match(sent[0].subject, new RegExp(`Comanda depozit ${orderNo}`));
  assert.equal(sent[0].attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  // Ortak GKH başlığı (karar 129): depo e-postası da logoyla gider (PDF önde, logo satır içi ek); Comanda Depozit PDF'i logoyu taşır
  assert.deepEqual(sent[0].attachments.map((a) => a.cid ?? 'pdf'), ['pdf', 'gkh-logo@takip']);
  assert.equal(sent[0].from, 'GKH Trading Invest SRL <info@gkh.ro>', 'depo e-postasının göndereni (karar 133)');
  assert.ok(sent[0].html.includes('<img src="cid:gkh-logo@takip"') && sent[0].html.indexOf('<img') < sent[0].html.indexOf('Bună ziua'));
  assert.deepEqual([sent[0].attachments[1].filename, sent[0].attachments[1].contentType], [BRAND.logo.file, 'image/png']);
  assert.match(sent[0].attachments[0].content.toString('latin1'), new RegExp(`/Subtype /Image /Width ${BRAND.logo.width} /Height ${BRAND.logo.height} [^>]*/SMask \\d+ 0 R`), 'PDF içinde aynı resmî logo gömülü (saydamlığıyla)');
  const token = /\/depo\/([A-Za-z0-9_-]+)/.exec(sent[0].text)[1];
  const pdf = await db.orderFile.findFirst({ where: { orderId: id, source: 'WAREHOUSE_FORM' } });
  assert.equal(pdf.kind, 'INTERNAL');
  assert.equal(pdf.uploadedById, null);
  assert.equal((await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'WAREHOUSE_EMAIL' } })).status, 'SENT');
  assert.ok(await findDepotOrder(db, token));
  assert.equal(await findDepotOrder(db, 'x'.repeat(43)), null);
  assert.equal((await db.profileOrder.findUnique({ where: { orderId: id } })).depotTokenHash, hashToken(token));

  // Depo bağlantısı: belge olmadan teslim onaylanmaz; belgeyle onaylanır
  const doc = { storageKey: '2026/10/imza.pdf', name: 'imza.pdf', size: 10, mime: 'application/pdf', checksum: 'c', scanStatus: 'CLEAN' };
  assert.equal(await codeOf(runProfileAction(db, { orderId: id, action: 'mark_delivered', actor: depotActor('1.2.3.4') })), 'DELIVERY_FILE');
  assert.equal(await codeOf(runProfileAction(db, { orderId: id, action: 'mark_invoiced', actor: depotActor('1.2.3.4') })), 'NOT_ALLOWED');
  await runProfileAction(db, { orderId: id, action: 'mark_delivered', actor: depotActor('1.2.3.4'), payload: { files: [doc] } });
  o = await load(id);
  assert.equal(o.profile.stage, 'TESLIM_EDILDI');
  assert.equal(o.profile.deliveredVia, 'DEPOT_LINK');
  assert.equal(await db.orderFile.count({ where: { orderId: id, source: 'DEPOT_LINK' } }), 1);
  // 4.2.15 (karar 311): depo onayıyla aynı işlemde TEK bildirim kuyruğa; işçi depo alıcılarına GKH düzeninde gönderir
  const dq = await db.notificationOutbox.findMany({ where: { orderId: id, type: 'WAREHOUSE_DELIVERED_EMAIL' } });
  assert.deepEqual(dq.map((r) => [r.status, r.payload.orderNo, typeof r.payload.deliveredAt]), [['PENDING', orderNo, 'string']]);
  const dsent = [];
  const dt = { sendMail: async (m) => { dsent.push(m); return { messageId: 'd1' }; } };
  assert.deepEqual(await dispatchDeliveredEmails(db, { transport: dt, from: 'info@gkh.ro' }), { sent: 1, failed: 0 });
  assert.equal(dsent.length, 1);
  assert.equal(dsent[0].to, 'adrian@partnertrans.ro, enis@gkh.ro', 'Ayarlar’daki depo alıcıları');
  assert.equal(dsent[0].from, 'GKH Trading Invest SRL <info@gkh.ro>');
  assert.match(dsent[0].subject, new RegExp(`^Predare confirmată — comanda ${orderNo} — `));
  assert.ok(dsent[0].text.includes(`comanda ${orderNo}`) && dsent[0].text.includes('SPIGOTI') && dsent[0].text.includes('imza.pdf'));
  assert.ok(dsent[0].html.includes('<img src="cid:gkh-logo@takip"'), 'GKH logolu düzen');
  assert.deepEqual(dsent[0].attachments.map((a) => a.cid), ['gkh-logo@takip'], 'yalnızca satır içi logo; PDF eki yok');
  assert.ok(!dsent[0].subject.includes('TEST') && !dsent[0].html.includes('E-MAIL DE TEST'));
  assert.equal((await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'WAREHOUSE_DELIVERED_EMAIL' } })).status, 'SENT');
  assert.equal(await db.orderEvent.count({ where: { orderId: id, event: 'DELIVERED_EMAILED' } }), 1);
  // Mükerrer: ikinci tur hiçbir şey göndermez; aynı sipariş için elle eklenen ikinci satır SKIPPED
  assert.deepEqual(await dispatchDeliveredEmails(db, { transport: dt, from: 'info@gkh.ro' }), { sent: 0, failed: 0 });
  await db.notificationOutbox.create({ data: { type: 'WAREHOUSE_DELIVERED_EMAIL', orderId: id, payload: { orderNo }, status: 'PENDING' } });
  assert.deepEqual(await dispatchDeliveredEmails(db, { transport: dt, from: 'info@gkh.ro' }), { sent: 0, failed: 0 });
  assert.equal(dsent.length, 1, 'aynı teslim için ikinci e-posta yok');
  assert.deepEqual((await db.notificationOutbox.findMany({ where: { orderId: id, type: 'WAREHOUSE_DELIVERED_EMAIL' }, orderBy: { createdAt: 'asc' } })).map((r) => [r.status, r.lastError]), [['SENT', null], ['SKIPPED', 'already sent']]);
  // SMTP yoksa hiçbir şey olmaz
  assert.deepEqual(await dispatchDeliveredEmails(db, { transport: null, from: 'x' }), { sent: 0, failed: 0, skipped: 'no_smtp' });
  await run(id, 'mark_invoiced', 'admin', { invoiceNo: 'F-9' });
  o = await load(id);
  assert.equal(o.profile.stage, 'FATURALANDI');
  assert.equal(o.status, 'ARSIVLENDI');
});

dbTest('profil: depoya gitmiş, ödenmemiş sipariş iptal edilince stok geri eklenir; bağlantı geçersiz olur; ödenmiş sipariş iptal edilmez (karar 288)', async () => {
  const { id } = await newProfileOrder([['AD45', 7]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o) });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 2 ABC' });
  await run(id, 'mark_proforma', 'admin');
  // Ödeme beklemeden "Siparişi depoya gönder"; ödeme sonradan girilir, depoya ikinci kez gitmez
  const res = await run(id, 'send_to_warehouse', 'admin');
  assert.equal(res.result.shortages.length, 1, 'stok yok → uyarı, engel yok');
  assert.equal(await codeOf(run(id, 'send_to_warehouse', 'admin')), 'NOT_ALLOWED');
  await run(id, 'mark_paid', 'admin', { paidDate: today() });
  o = await load(id);
  assert.equal(o.profile.stage, 'DEPODA');
  assert.ok(o.profile.paidAt);
  assert.equal(await codeOf(run(id, 'mark_paid', 'admin', { paidDate: today() })), 'NOT_ALLOWED', 'ödeme bir kez');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'WAREHOUSE_EMAIL' } }), 1);
  const ad = await db.profileProduct.findUnique({ where: { code: 'AD45' } });
  assert.equal((await stockLevels(db, [ad.id])).get(ad.id), -7);
  assert.equal(await codeOf(run(id, 'cancel', 'admin')), 'CANCEL_REASON');
  assert.equal(await codeOf(run(id, 'cancel', 'cust', { note: 'x' })), 'NOT_ALLOWED');
  // Ödemesi alınmış (tahsilat gerçekleşmiş) sipariş iptal edilmez — mutabakat gerekir (karar 288); stok değişmez
  assert.equal(await codeOf(run(id, 'cancel', 'admin', { note: 'Müşteri vazgeçti' })), 'CANCEL_LOCKED');
  assert.equal((await stockLevels(db, [ad.id])).get(ad.id), -7);
  // Ödenmemiş, depoya gitmiş sipariş: iptal edilir, stok geri eklenir, depo bağlantısı geçersiz, kuyruktaki e-posta gitmez
  const { id: id2 } = await newProfileOrder([['AD45', 3]]);
  let o2 = await load(id2);
  await run(id2, 'send_profile_offer', 'admin', { lines: pricesOf(o2) });
  o2 = await load(id2);
  await run(id2, 'approve_profile_offer', 'cust', { offerId: o2.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 3 ABC' });
  await run(id2, 'mark_proforma', 'admin');
  await run(id2, 'send_to_warehouse', 'admin');
  assert.equal((await stockLevels(db, [ad.id])).get(ad.id), -10);
  await run(id2, 'cancel', 'admin', { note: 'Müşteri vazgeçti' });
  assert.equal((await stockLevels(db, [ad.id])).get(ad.id), -7);
  o2 = await load(id2);
  assert.equal(o2.status, 'IPTAL');
  assert.equal(o2.profile.depotTokenHash, null);
  // Kuyruktaki e-posta gönderilmez
  const mails = [];
  await dispatchWarehouseEmails(db, { transport: { sendMail: async (m) => { mails.push(m); return {}; } }, from: 'x', appUrl: 'y' });
  assert.ok(!mails.some((m) => String(m.subject).includes(o2.orderNo)), 'iptal edilen siparişin e-postası gitmez');
  assert.equal((await db.notificationOutbox.findFirst({ where: { orderId: id2, type: 'WAREHOUSE_EMAIL' } })).status, 'SKIPPED');
});

dbTest('profil: e-posta gönderilemezse yeniden denenir; 8. denemede yöneticiye uyarı', async () => {
  const { id } = await newProfileOrder([['SPIGOTI', 1]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o) });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 3 ABC' });
  await run(id, 'mark_proforma', 'admin');
  await run(id, 'mark_paid', 'admin', { paidDate: today() });
  const failing = { sendMail: async () => { throw new Error('SMTP down'); } };
  let now = new Date();
  for (let i = 0; i < 8; i++) {
    await dispatchWarehouseEmails(db, { transport: failing, from: 'x', appUrl: 'y', now });
    now = new Date(now.getTime() + 24 * 3_600_000);
  }
  const row = await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'WAREHOUSE_EMAIL' } });
  assert.equal(row.status, 'FAILED');
  assert.equal(row.attempts, 8);
  assert.equal(await db.adminAlert.count({ where: { orderId: id, type: 'WAREHOUSE_EMAIL_FAILED' } }), 1);
  // Yeniden gönder: yeni kuyruk kaydı
  await run(id, 'resend_warehouse', 'admin');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'WAREHOUSE_EMAIL', status: 'PENDING' } }), 1);
});

dbTest('teslim onayı bildirimi (4.2.15): gönderim hatası teslimi / stoğu / siparişi etkilemez, yeniden denenir, 8. denemede FAILED + yönetici uyarısı; yöneticinin elle onayı bildirim kuyruğa yazmaz', async () => {
  const { id } = await newProfileOrder([['SPIGOTI', 2]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o) });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 3 ABC' });
  await run(id, 'mark_proforma', 'admin');
  await run(id, 'mark_paid', 'admin', { paidDate: today() });
  const doc = { storageKey: '2026/11/imza-2.pdf', name: 'imza-2.pdf', size: 10, mime: 'application/pdf', checksum: 'c', scanStatus: 'CLEAN' };
  await runProfileAction(db, { orderId: id, action: 'mark_delivered', actor: depotActor('1.2.3.4'), payload: { files: [doc] } });
  const before = await load(id);
  const moves = await db.stockMovement.count({ where: { orderId: id } });
  const failing = { sendMail: async () => { throw new Error('SMTP down'); } };
  let now = new Date();
  for (let i = 0; i < 8; i++) {
    const r = await dispatchDeliveredEmails(db, { transport: failing, from: 'x', now });
    assert.deepEqual(r, { sent: 0, failed: 1 });
    now = new Date(now.getTime() + 24 * 3_600_000);
  }
  const row = await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'WAREHOUSE_DELIVERED_EMAIL' } });
  assert.deepEqual([row.status, row.attempts], ['FAILED', 8]);
  assert.equal((await db.adminAlert.findFirst({ where: { orderId: id, type: 'WAREHOUSE_EMAIL_FAILED' } })).details.kind, 'DELIVERED');
  assert.equal(await db.orderEvent.count({ where: { orderId: id, event: 'DELIVERED_EMAIL_FAILED' } }), 1);
  const after = await load(id);
  assert.deepEqual([after.profile.stage, after.profile.deliveredVia, String(after.profile.deliveredAt), after.status], [before.profile.stage, before.profile.deliveredVia, String(before.profile.deliveredAt), before.status], 'teslim kaydı değişmez');
  assert.equal(await db.stockMovement.count({ where: { orderId: id } }), moves, 'stoğa dokunulmaz');
  assert.deepEqual(await dispatchDeliveredEmails(db, { transport: failing, from: 'x', now }), { sent: 0, failed: 0 }, 'FAILED satır bir daha denenmez');
  // Yönetici elle "teslim edildi" derse (depo bağlantısı değil): bildirim yok
  const { id: id2 } = await newProfileOrder([['SPIGOTI', 1]]);
  let o2 = await load(id2);
  await run(id2, 'send_profile_offer', 'admin', { lines: pricesOf(o2) });
  o2 = await load(id2);
  await run(id2, 'approve_profile_offer', 'cust', { offerId: o2.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 3 ABC' });
  await run(id2, 'mark_proforma', 'admin');
  await run(id2, 'mark_paid', 'admin', { paidDate: today() });
  await run(id2, 'mark_delivered', 'admin');
  assert.equal((await load(id2)).profile.stage, 'TESLIM_EDILDI');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id2, type: 'WAREHOUSE_DELIVERED_EMAIL' } }), 0);
});

// ---------- FGO (Aşama 6b) ----------
const { saveFgoSettings } = await import('../../server/integrations/fgo.js');
const { dispatchFgoJobs } = await import('../../server/profile/fgo-jobs.js');
const FGO_SECRET = 'f'.repeat(40);
const fgoOn = (enabled = true, dailyLimit = 0) => saveFgoSettings(db, {
  enabled, dailyLimit, env: 'test', cui: '123456', proformaSeries: 'PRF', invoiceSeries: 'GKH', proformaType: 'Proforma', invoiceType: 'Factura', vatRate: 21,
}, { key: 'GIZLI', secret: FGO_SECRET }, actor(people.admin));
/** Sahte BNR (ağa çıkılmaz): yayımlanan son kur ve günü */
const bnrOf = (rate, date) => async () => ({ ok: true, rate, date, url: 'https://curs.bnr.ro/nbrfxrates.xml' });
const noBnr = async () => { throw new Error('BNR çağrılmamalıydı'); };
function fakeFgo(numbers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const form = Object.fromEntries(new URLSearchParams(init.body));
    // Belge durumu (muhasebe): tutar ve ödenen
    if (String(url).endsWith('/factura/getstatus')) return new Response(JSON.stringify({ Success: true, Factura: { Numar: form.Numar, Serie: form.Serie, Valoare: '100.00', ValoareAchitata: '40.00' } }));
    calls.push({ url, form });
    const n = numbers.shift();
    return new Response(JSON.stringify({ Success: true, Factura: { Numar: String(n), Serie: form.Serie, Link: `https://fgo.example/${form.Serie}${n}.pdf` } }));
  };
  return { calls, fetchImpl };
}
const fgoCtx = (extra) => ({ secret: FGO_SECRET, appUrl: 'https://takip.test', timeZone: 'Europe/Bucharest', bnrImpl: noBnr, ...extra });

dbTest('FGO: onayda proforma müşterinin kur politikasıyla (BNR, RON), teslimde aynı kurla fatura; anahtar düz metin saklanmaz', async () => {
  await fgoOn();
  const row = await db.integrationSetting.findUnique({ where: { key: 'fgo' } });
  assert.ok(!JSON.stringify(row.value).includes('GIZLI'), 'anahtar şifreli');
  // Profil belgeleri de müşterinin kur politikasını kullanır (karar 98): burada BNR — BNR'nin son yayımladığı kur (cuma)
  await db.customer.update({ where: { id: firm.id }, data: { taxId: '998877', regCom: 'J40/1/2020', county: 'Ilfov', city: 'Voluntari', address: 'Str. X 1', fxPolicy: 'BNR', fxMarkupPercent: null } });
  const { id, orderNo } = await newProfileOrder([['GK15', 4], ['SPIGOTI', 20]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o, '12.5') });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 9 FGO' });
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'FGO_PROFORMA', status: 'PENDING' } }), 1);

  const fgo = fakeFgo([552, 684]);
  let rates = 0;
  const bnrImpl = async () => { rates++; return { ok: true, rate: '4.9765', date: '2026-10-02', url: 'https://curs.bnr.ro/nbrfxrates.xml' }; };
  const r1 = await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, bnrImpl }));
  assert.deepEqual(r1, { done: 1, failed: 0 });
  o = await load(id);
  assert.equal(o.profile.stage, 'PROFORMA');
  assert.equal(o.profile.proformaNo, 'PRF552');
  assert.equal(o.profile.proformaLink, 'https://fgo.example/PRF552.pdf');
  const pdoc = await db.fgoDocument.findUnique({ where: { series_number: { series: 'PRF', number: '552' } } });
  assert.equal(pdoc.kind, 'PROFORMA');
  assert.equal(pdoc.total.toString(), '100', 'tutar FGO\'dan hemen okunur');
  assert.equal(pdoc.paid.toString(), '40');
  assert.equal(Number(o.profile.fxRate), 4.9765);
  // Kur kaydı: politika, taban kur, kaynak ve BNR'nin kaynak günü (belge günü ayrı)
  assert.deepEqual(
    [o.profile.fxSource, o.profile.fxPolicy, o.profile.fxCurrency, o.profile.fxBaseRate.toString(), o.profile.fxMarkupPercent, o.profile.fxManual, o.profile.fxSourceDate.toISOString().slice(0, 10)],
    ['BNR', 'BNR', 'EUR', '4.9765', null, false, '2026-10-02'],
  );
  assert.equal(o.profile.fxDate.toISOString().slice(0, 10), localDay(new Date(), 'Europe/Bucharest'), 'belge günü');
  assert.equal(o.profile.proformaAmount.toString(), '1493.04'); // 24 × 62,21 RON
  const pf = fgo.calls[0].form;
  assert.match(fgo.calls[0].url, /api-testuat\.fgo\.ro\/v1\/factura\/emitere$/);
  assert.equal(pf.Serie, 'PRF');
  assert.equal(pf.Valuta, 'RON');
  assert.equal(pf.IdExtern, `${orderNo}-P`);
  assert.equal(pf['Client[CodUnic]'], '998877');
  assert.equal(pf['Continut[0][PretUnitar]'], '62.21');
  assert.equal(pf.Text, `Curs BNR: 4.9765 RON/EUR (data 02.10.2026). Comanda ${orderNo}.`, 'belgede BNR kuru ve BNR\'nin günü');
  // Ölçü birimi FGO eşlemesinden (en çok 5 karakter): CUTII → cutii, BUCATI ("bucăți") → buc
  assert.deepEqual([pf['Continut[0][UM]'], pf['Continut[1][UM]']].sort(), ['buc', 'cutii']);

  await run(id, 'mark_paid', 'admin', { paidDate: today() });
  await run(id, 'mark_delivered', 'admin');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'FGO_INVOICE', status: 'PENDING' } }), 1);
  // Sonradan politika ve BNR değişse de fatura proformanın kuruyla kesilir; kur yeniden çözülmez
  await db.customer.update({ where: { id: firm.id }, data: { fxPolicy: 'BNR_PLUS_PERCENT', fxMarkupPercent: '5' } });
  await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, bnrImpl }));
  o = await load(id);
  assert.equal(o.profile.stage, 'FATURALANDI');
  assert.deepEqual([Number(o.profile.fxRate), o.profile.fxPolicy, o.profile.fxSource], [4.9765, 'BNR', 'BNR'], 'kur kaydı değişmedi');
  assert.equal(o.status, 'ARSIVLENDI');
  assert.equal(o.profile.invoiceNo, 'GKH684');
  assert.equal(rates, 1, 'fatura için kur yeniden alınmaz');
  const inv = fgo.calls[1].form;
  assert.equal(inv.Serie, 'GKH');
  assert.equal(inv.IdExtern, `${orderNo}-F`);
  assert.ok(!('Numar' in inv), 'fatura numarasını FGO verir (karar 87); kaydedilen numara FGO\'nun döndürdüğü (GKH684)');
  assert.equal(inv['Continut[0][PretUnitar]'], pf['Continut[0][PretUnitar]'], 'aynı kur');
  assert.equal(inv.Text, pf.Text, 'fatura aynı kur kaydından: aynı cümle (politika sonradan BNR + %5 olsa da)');
  const audited = (await db.auditLog.findMany({ where: { entityId: id, action: 'ORDER_TRANSITION' } })).map((a) => a.details?.action);
  assert.ok(audited.includes('fgo_proforma') && audited.includes('fgo_invoice'));

  // --- Karar 111: kalemde kaynak sipariş; belge kesilince TAKİP e-posta işi; müşteri ekranında cam + profil birlikte
  for (const form of [pf, inv]) {
    const details = Object.keys(form).filter((k) => /^Continut\[\d+\]\[Descriere\]$/.test(k)).map((k) => form[k]);
    assert.deepEqual(details, [`Comanda ${orderNo}`, `Comanda ${orderNo}`], 'her profil kaleminde kaynak sipariş');
  }
  const { DOC_EMAIL, dispatchDocEmails } = await import('../../server/documents/delivery.js');
  const { customerDocuments, customerDocument } = await import('../../server/documents/customer.js');
  const { dispatchNotifications } = await import('../../server/notifications/email.js');
  const { dispatchInApp, DOC_NOTICE } = await import('../../server/notifications/inapp.js');
  const idoc = await db.fgoDocument.findUnique({ where: { series_number: { series: 'GKH', number: '684' } } });
  const jobs = await db.notificationOutbox.findMany({ where: { type: DOC_EMAIL, orderId: id }, orderBy: { createdAt: 'asc' } });
  assert.deepEqual(jobs.map((j) => [j.status, j.payload.docId]), [['PENDING', pdoc.id], ['PENDING', idoc.id]], 'proforma ve fatura için birer e-posta işi (belge kaydıyla birlikte)');
  // Belge e-postası (PDF ekli); sahte FGO: bağlantı factura/print ile alınır, PDF oradan (ağa çıkılmaz)
  await db.customer.update({ where: { id: firm.id }, data: { email: 'conta@glass.test' } });
  const mails = [];
  const pdfFetch = async (url) => (String(url).endsWith('/factura/print')
    ? new Response(JSON.stringify({ Success: true, Factura: { Link: 'https://www.fgo.ro/facturi/x.pdf' } }))
    : new Response(Buffer.from('%PDF-1.4 sahte')));
  const transport = { sendMail: async (m) => { mails.push(m); return {}; } };
  assert.equal((await dispatchDocEmails(db, { transport, from: 'info@gkh.ro', appUrl: 'https://takip.test', secret: FGO_SECRET, fetchImpl: pdfFetch })).sent, 2);
  assert.deepEqual(mails.map((m) => [m.to, m.subject, m.attachments[0].filename]), [
    ['conta@glass.test', `Proformă PRF552 — comanda ${orderNo}`, 'PRF552.pdf'],
    ['conta@glass.test', `Factură GKH684 — comanda ${orderNo}`, 'GKH684.pdf'],
  ]);
  assert.ok(mails.every((m) => m.html.includes('cid:gkh-logo@takip') && m.attachments.at(-1).cid === 'gkh-logo@takip'), 'belge e-postaları ortak GKH başlığıyla');
  assert.ok(mails.every((m) => m.from === 'GKH Trading Invest SRL <info@gkh.ro>'), 'mali belge e-postalarının göndereni (karar 133)');
  // 4.2.28: profil PROFORMA e-postasında depo konumu (Google Maps) + iletişim kişileri; fatura e-postasında yok
  const { DEPOT_MAPS_URL } = await import('../../server/profile/depot-info.js');
  for (const part of [mails[0].text, mails[0].html]) {
    for (const s of [DEPOT_MAPS_URL.replace(/&/g, part === mails[0].html ? '&amp;' : '&'), 'Adrian', '+40 723 344 443', 'Enis', '+40 750 492 221']) assert.ok(part.includes(s), `proforma e-postasında: ${s}`);
  }
  assert.ok(!/google\.com\/maps|maps\.app\.goo\.gl|Adrian|Enis/.test(`${mails[1].text} ${mails[1].html}`), 'fatura e-postası değişmedi (depo bilgisi yok)');
  // Aynı olay için ikinci (genel bildirim) e-postası gitmez: PROFORMA / INVOICED olayı belge e-postasıyla karşılanır
  const before = mails.length;
  await db.integrationSetting.upsert({ where: { key: 'notify.since' }, create: { key: 'notify.since', value: { at: new Date(0).toISOString() } }, update: { value: { at: new Date(0).toISOString() } } });
  const own = { orderId: id, type: { in: ['ORDER_PROFORMA', 'ORDER_INVOICED'] } };
  // (kuyrukta önceki testlerin olayları da var: bu siparişin olayları işlenene kadar)
  for (let i = 0; i < 60 && (await db.notificationOutbox.count({ where: { ...own, status: 'PENDING' } })) > 0; i++) {
    await dispatchNotifications(db, { transport, from: 'info@gkh.ro', appUrl: 'https://takip.test' });
  }
  const generic = await db.notificationOutbox.findMany({ where: own });
  assert.deepEqual(generic.map((x) => [x.type, x.status, x.lastError]).sort(), [['ORDER_INVOICED', 'SKIPPED', 'belge e-postası gönderilir'], ['ORDER_PROFORMA', 'SKIPPED', 'belge e-postası gönderilir']]);
  assert.ok(!mails.slice(before).some((m) => /PRF552|GKH684/.test(`${m.subject} ${m.text}`)), 'belge için ikinci e-posta yok');
  // Bu arada gönderilen sipariş bildirim e-postaları da (hangi olay olursa olsun) aynı ortak başlıkla gider
  assert.ok(mails.slice(before).every((m) => m.html.includes('<img src="cid:gkh-logo@takip"') && m.attachments.length === 1 && m.attachments[0].cid === 'gkh-logo@takip' && m.text && !m.text.includes('cid:')));
  assert.ok(mails.slice(before).every((m) => m.from === 'GKH Trading Invest SRL <info@gkh.ro>'), 'sipariş bildirimlerinin göndereni (karar 133)');
  // Uygulama içi: profilde mevcut PROFORMA / INVOICED bildirimi yeter — "belge hazır" bildirimi ikinci kez yazılmaz
  for (let i = 0; i < 20 && (await dispatchInApp(db)).events > 0; i++) { /* kuyruk boşalana kadar */ }
  assert.equal(await db.notification.count({ where: { orderId: id, type: { in: Object.values(DOC_NOTICE) } } }), 0);
  assert.ok((await db.notification.count({ where: { orderId: id, type: 'ORDER_PROFORMA', userId: people.cust.id } })) === 1);
  // 4.2.28: müşterinin proforma bildirimi depo konumu + iletişim kişilerini taşır (okuyanın dilinde)
  const { renderInApp } = await import('../../server/notifications/inapp.js');
  const pn = await db.notification.findFirst({ where: { orderId: id, type: 'ORDER_PROFORMA', userId: people.cust.id } });
  for (const l of ['ro', 'tr']) {
    const body = renderInApp(l, pn).body;
    for (const s of [DEPOT_MAPS_URL, 'Adrian: +40 723 344 443', 'Enis: +40 750 492 221']) assert.ok(body.includes(s), `${l} bildirim: ${s}`);
  }
  const invN = await db.notification.findFirst({ where: { orderId: id, type: 'ORDER_INVOICED', userId: people.cust.id } });
  if (invN) assert.ok(!/Adrian|maps\.app\.goo\.gl|google\.com\/maps/.test(JSON.stringify(renderInApp('ro', invN))), 'fatura bildirimi değişmedi');
  // Müşteri ekranı: profil belgeleri + aynı firmanın cam belgesi tek listede; başka firma göremez
  const glass = await db.order.create({ data: { orderNo: 'GLA9001', customerOrderNo: '9001', title: 'Cam', orderTypeCode: 'GLASS_ORDER', customerId: firm.id, createdById: people.admin.id, status: 'URETIMDE' } });
  await db.fgoDocument.create({ data: { orderId: glass.id, kind: 'PROFORMA', series: 'PRF', number: '9001', issuedAt: new Date(Date.now() + 1000), total: '605.00', paid: '605.00' } });
  const list = await customerDocuments(db, firm.id);
  assert.deepEqual(list.filter((x) => ['PRF9001', 'PRF552', 'GKH684'].includes(x.ref)).map((x) => [x.ref, x.kind, x.orders[0].orderNo, x.payment]), [
    ['PRF9001', 'PROFORMA', 'GLA9001', 'PAID'], ['GKH684', 'INVOICE', orderNo, 'PARTIAL'], ['PRF552', 'PROFORMA', orderNo, 'REPLACED'],
  ]);
  assert.ok(!(await customerDocuments(db, otherFirm.id)).some((x) => ['PRF9001', 'PRF552', 'GKH684'].includes(x.ref)));
  assert.equal(await customerDocument(db, { docId: idoc.id, customerId: otherFirm.id }), null);
  // Sonraki testler için: bu testin eklediği cam siparişi ve firma e-postası geri alınır
  await db.fgoDocument.deleteMany({ where: { orderId: glass.id } });
  await db.order.delete({ where: { id: glass.id } });
  await db.customer.update({ where: { id: firm.id }, data: { email: null } });
});

dbTest('FGO: fatura bilgisi eksik firma → yeniden denenmez, uyarı; elle kur ile yeniden dene; elle proformada kur zorunlu', async () => {
  await fgoOn();
  const { id } = await newProfileOrder([['AD45', 2]], otherFirm);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o) });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'other', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 8 FGO' });
  const fgo = fakeFgo([553]);
  const r = await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl }));
  assert.deepEqual(r, { done: 0, failed: 1 });
  assert.equal(fgo.calls.length, 0, "FGO'ya gidilmedi");
  assert.equal((await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'FGO_PROFORMA' } })).status, 'FAILED');
  assert.equal(await db.adminAlert.count({ where: { orderId: id, type: 'FGO_FAILED' } }), 1);
  assert.equal(await codeOf(run(id, 'retry_fgo', 'admin', { fxRate: '99' })), 'BAD_FX_RATE');
  await run(id, 'retry_fgo', 'admin', { fxRate: '4,9800' });
  o = await load(id);
  assert.equal(Number(o.profile.fxRate), 4.98);
  assert.equal(o.profile.fxSource, 'MANUAL');
  assert.deepEqual([o.profile.fxPolicy, o.profile.fxManual, o.profile.fxBaseRate.toString(), o.profile.fxMarkupPercent], ['BT_UNIT_SELL', true, '4.98', null], 'elle kur: müşterinin politikası kayıtta, ELLE işaretli');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'FGO_PROFORMA', status: 'PENDING' } }), 1);
  // Elle proforma: kuyruktaki iş atlanır
  await run(id, 'mark_proforma', 'admin', { proformaNo: 'PRF999' });
  await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl }));
  assert.equal(await db.notificationOutbox.count({ where: { orderId: id, type: 'FGO_PROFORMA', status: 'SKIPPED' } }), 1);
  assert.equal(fgo.calls.length, 0);

  // Yeni sipariş: kur yokken elle proforma reddedilir
  const second = await newProfileOrder([['AD45', 1]], otherFirm);
  o = await load(second.id);
  await run(second.id, 'send_profile_offer', 'admin', { lines: pricesOf(o) });
  o = await load(second.id);
  await run(second.id, 'approve_profile_offer', 'other', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 8 FGO' });
  assert.equal(await codeOf(run(second.id, 'mark_proforma', 'admin', { proformaNo: 'X' })), 'FX_RATE_REQUIRED');
  await run(second.id, 'mark_proforma', 'admin', { proformaNo: 'X', fxRate: '5,01' });
  await fgoOn(false);
  assert.equal(await codeOf(run(second.id, 'retry_fgo', 'admin')), 'NOT_ALLOWED', 'proforma adımında yeniden deneme yok');
});

dbTest('FGO: BT politikasında günün BT kuru (elle) kullanılır; girilmemişse beklenir, girilince hemen kesilir', async () => {
  const { saveDailyRate } = await import('../../server/fx/bt.js');
  const { writeAudit } = await import('../../server/orders/journal.js');
  await fgoOn(true);
  await db.customer.update({ where: { id: firm.id }, data: { fxPolicy: 'BT_UNIT_SELL', fxMarkupPercent: null } });
  const { id } = await newProfileOrder([['GK15', 1]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o, '10') });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 7 FGO' });
  const fgo = fakeFgo([560]);
  const now = new Date();
  const r1 = await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, now }));
  assert.deepEqual(r1, { done: 0, failed: 1 });
  const job = await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'FGO_PROFORMA' } });
  assert.equal(job.status, 'PENDING', 'geçici hata: yeniden denenir');
  assert.match(job.lastError, /otomatik alınamıyor/);
  assert.equal(fgo.calls.length, 0, 'kur yokken FGO\'ya gidilmez');
  await saveDailyRate(db, { day: localDay(now, 'Europe/Bucharest'), rate: 5.345 }, actor(people.admin), writeAudit);
  await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, now: new Date(now.getTime() + 60_000) })); // kur girilince bekleyen iş hemen denenir
  o = await load(id);
  assert.equal(o.profile.proformaNo, 'PRF560');
  assert.equal(Number(o.profile.fxRate), 5.345);
  assert.equal(o.profile.fxSource, 'MANUAL_DAY');
  assert.deepEqual([o.profile.fxPolicy, o.profile.fxManual], ['BT_UNIT_SELL', true]);
  assert.equal(fgo.calls[0].form['Continut[0][PretUnitar]'], '53.45');
  assert.match(fgo.calls[0].form.Text, /^Curs de vânzare BT: 5\.3450 RON\/EUR\. Comanda /);
  await fgoOn(false);
});

dbTest('FGO: BNR + % politikasında profil proforması BNR × (1 + %) ile; BNR alınamazsa günün BT kuruna düşülmez, belge bekler', async () => {
  await fgoOn(true);
  // Günün BT kuru girili (önceki test): BNR politikasında kullanılmamalı
  await db.customer.update({ where: { id: firm.id }, data: { fxPolicy: 'BNR_PLUS_PERCENT', fxMarkupPercent: '2' } });
  const { id } = await newProfileOrder([['GK15', 1]]);
  let o = await load(id);
  await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o, '10') });
  o = await load(id);
  await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 6 FGO' });
  const fgo = fakeFgo([570]);
  const now = new Date();
  const r1 = await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, now, bnrImpl: async () => ({ ok: false, error: 'HTTP 503' }) }));
  assert.deepEqual(r1, { done: 0, failed: 1 });
  assert.equal(fgo.calls.length, 0);
  const job = await db.notificationOutbox.findFirst({ where: { orderId: id, type: 'FGO_PROFORMA' } });
  assert.equal(job.status, 'PENDING');
  assert.match(job.lastError, /BNR kuru alınamadı \(HTTP 503\)/);
  await db.notificationOutbox.update({ where: { id: job.id }, data: { availableAt: new Date(0) } });
  await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, now, bnrImpl: bnrOf('5.1000', '2026-10-02') }));
  o = await load(id);
  assert.equal(o.profile.proformaNo, 'PRF570');
  assert.deepEqual(
    [o.profile.fxRate.toString(), o.profile.fxBaseRate.toString(), o.profile.fxMarkupPercent.toString(), o.profile.fxSource, o.profile.fxPolicy, o.profile.fxManual],
    ['5.202', '5.1', '2', 'BNR', 'BNR_PLUS_PERCENT', false],
  );
  assert.equal(fgo.calls[0].form['Continut[0][PretUnitar]'], '52.02', '10 EUR × 5,2020');
  assert.match(fgo.calls[0].form.Text, /^Curs de schimb aplicat: 5\.2020 RON\/EUR\. Comanda /);
  assert.ok(!/BNR|%|5\.1000/.test(fgo.calls[0].form.Text), 'belgede BNR, yüzde ya da taban kur geçmez');
  await db.customer.update({ where: { id: firm.id }, data: { fxPolicy: 'BT_UNIT_SELL', fxMarkupPercent: null } });
  await fgoOn(false);
});

dbTest('Muhasebe: FGO belgeleri sipariş tipine göre listelenir, "FGO ile güncelle" ödeneni yeniler (ödenmişler atlanır)', async () => {
  const { listDocuments, refreshDocuments, paymentStatus } = await import('../../server/accounting/receivables.js');
  await fgoOn();
  const docs = await listDocuments(db, 'PROFILE_ORDER');
  assert.ok(docs.length >= 2, 'proforma + fatura');
  assert.equal((await listDocuments(db, 'GLASS_ORDER')).length, 0);
  const seen = [];
  const fetchImpl = async (url, init) => {
    const form = Object.fromEntries(new URLSearchParams(init.body));
    seen.push(`${form.Serie}${form.Numar}`);
    const paid = form.Numar === '552' ? '100.00' : '0';
    return new Response(JSON.stringify({ Success: true, Factura: { Valoare: '100.00', ValoareAchitata: paid } }));
  };
  const r = await refreshDocuments(db, { orderType: 'PROFILE_ORDER', secret: FGO_SECRET, fetchImpl, sleep: async () => {} });
  assert.equal(r.ok, true);
  const prf = await db.fgoDocument.findUnique({ where: { series_number: { series: 'PRF', number: '552' } } });
  assert.equal(paymentStatus(prf.total, prf.paid), 'PAID');
  seen.length = 0;
  await refreshDocuments(db, { orderType: 'PROFILE_ORDER', secret: FGO_SECRET, fetchImpl, sleep: async () => {} });
  assert.ok(!seen.includes('PRF552'), 'ödenmiş belge yeniden sorulmaz');

  const inv = await db.fgoDocument.findUnique({ where: { series_number: { series: 'GKH', number: '684' } } });
  let o = await load(inv.orderId);
  assert.equal(o.profile.stage, 'FATURALANDI');

  // Otomatik eşitleme (işçi, saatte bir — karar 90): yalnızca açık belgeleri sorar; FGO "belge yok" dese bile kaydı
  // silmez, siparişi geri almaz (bunu yalnızca yöneticinin "FGO ile Güncelle"si yapar); saat dolmadan yeniden çalışmaz
  const { syncFgoDocuments, syncStatus } = await import('../../server/accounting/receivables.js');
  const allGone = [];
  const goneAll = async (url, init) => {
    allGone.push(Object.fromEntries(new URLSearchParams(init.body)).Numar);
    return new Response(JSON.stringify({ Success: false, Message: 'Factura nu exista' }));
  };
  const docCount = await db.fgoDocument.count();
  const auto = await syncFgoDocuments(db, { secret: FGO_SECRET, fetchImpl: goneAll, sleep: async () => {} });
  assert.equal(auto.ran, true);
  assert.ok(allGone.includes('684') && !allGone.includes('552'), 'açık fatura soruldu; ödenmiş proforma sorulmadı');
  assert.equal(await db.fgoDocument.count(), docCount, 'otomatik tur kayıt silmez');
  assert.match((await db.fgoDocument.findUnique({ where: { id: inv.id } })).checkError, /nu exista/);
  assert.equal((await load(inv.orderId)).profile.stage, 'FATURALANDI', 'otomatik tur sipariş adımını değiştirmez');
  assert.equal(await db.adminAlert.count({ where: { orderId: inv.orderId, type: 'FGO_FAILED' } }), 0, 'otomatik tur yönetici uyarısı üretmez');
  assert.deepEqual(await syncFgoDocuments(db, { secret: FGO_SECRET, fetchImpl: goneAll, sleep: async () => {} }), { ran: false });
  assert.equal((await syncStatus(db)).leaseUntil, null, 'tur bitince kilit bırakılır');

  // Fatura FGO'da silinmiş (karar 65): elle güncellemede kayıt kalkar, sipariş teslim adımına döner, "FGO'da yeniden dene" çıkar
  const gone = async (url, init) => {
    const form = Object.fromEntries(new URLSearchParams(init.body));
    if (form.Numar === '684') return new Response(JSON.stringify({ Success: false, Message: 'Factura nu exista' }));
    return new Response(JSON.stringify({ Success: true, Factura: { Valoare: '100.00', ValoareAchitata: '0' } }));
  };
  // Kaldırma, yöneticinin belge başına "TAKİP'ten kaldır" işlemiyle (karar 132) — "FGO ile Güncelle" ile aynı temizlik yolu
  // (removeDeletedDocument). Yönetici değilse reddedilir; belge FGO'da duruyorsa ya da FGO doğrulanamıyorsa sipariş aynen kalır.
  const { removeDocumentDeletedInFgo } = await import('../../server/accounting/receivables.js');
  const removeInv = (answer, who = actor(people.admin)) => removeDocumentDeletedInFgo(db, { docId: inv.id, actor: who, secret: FGO_SECRET, fetchImpl: answer });
  const present = async () => new Response(JSON.stringify({ Success: true, Factura: { Valoare: '100.00', ValoareAchitata: '0' } }));
  const down = async () => { throw new Error('ETIMEDOUT'); };
  for (const role of ['SATIS', 'CIZIM', 'DENETIMCI', 'MUSTERI']) assert.deepEqual(await removeInv(gone, { id: people.admin.id, role }), { ok: false, code: 'FORBIDDEN' }, role);
  assert.deepEqual(await removeInv(present), { ok: false, code: 'EXISTS', doc: 'GKH684' });
  assert.deepEqual(await removeInv(down), { ok: false, code: 'UNVERIFIED', doc: 'GKH684' });
  assert.equal((await load(inv.orderId)).profile.stage, 'FATURALANDI', 'kaldırılmayan belgenin siparişi adımında kalır');
  assert.equal(await db.fgoDocument.count({ where: { id: inv.id } }), 1);
  assert.deepEqual(await removeInv(gone), { ok: true, doc: 'GKH684', orderId: inv.orderId });
  assert.equal(await db.fgoDocument.count({ where: { id: inv.id } }), 0, 'silinmiş faturanın kaydı kalktı');
  o = await load(inv.orderId);
  assert.equal(o.profile.stage, 'TESLIM_EDILDI');
  assert.equal(o.status, 'HAZIRLANIYOR', 'arşivden çıktı');
  assert.equal(o.profile.invoiceNo, null);
  assert.equal(o.profile.proformaNo, 'PRF552', 'proforma yerinde');
  assert.ok(await db.orderEvent.findFirst({ where: { orderId: inv.orderId, event: 'FGO_DOC_DELETED', note: 'GKH684' } }));
  assert.ok(await db.auditLog.findFirst({ where: { entityId: inv.orderId, action: 'ORDER_TRANSITION' } }));
  assert.equal(await codeOf(run(inv.orderId, 'retry_fgo', 'admin')), 'OK', 'yeni fatura FGO\'da yeniden dene ile kesilir');
  assert.equal(await db.notificationOutbox.count({ where: { orderId: inv.orderId, type: 'FGO_INVOICE', status: 'PENDING' } }), 1);
  await fgoOn(false);
  assert.deepEqual(await refreshDocuments(db, { orderType: 'PROFILE_ORDER', secret: FGO_SECRET, fetchImpl }), { ok: false, code: 'FGO_DISABLED' });
});

dbTest('Muhasebe: yükleme kârı ve fabrika bakiyesi; ödemeler yüklemeye bağlı değil, para birimleri ayrı', async () => {
  const { supplierData } = await import('../../server/accounting/supplier.js');
  const glass = await db.order.create({
    data: {
      orderNo: 'GLA900', customerOrderNo: '900', orderTypeCode: 'GLASS_ORDER', customerId: firm.id, createdById: people.admin.id, status: 'YUKLENDI',
      estimatedShipDate: new Date('2026-09-15T00:00:00Z'), actualShipDate: new Date('2026-09-15T00:00:00Z'),
      offers: { create: { status: 'GONDERILDI', currency: 'EUR', amount: '600.00', offerAmount: '1000.00', createdById: people.admin.id, lines: { create: [{ sortOrder: 0, description: 'Cam', enMm: 1000, boyMm: 2000, adet: 5, unit: 'm2', unitPrice: '60.00', offerPrice: '100.00', kind: 'CAM' }] } } },
    },
  });
  await db.loadingCost.create({ data: { shipDay: new Date('2026-09-15'), amount: '150.00', currency: 'EUR', note: 'TIR' } });
  await db.loadingCost.create({ data: { shipDay: new Date('2026-09-15'), amount: '200.00', currency: 'RON', note: 'vama' } });
  await db.factoryPayment.create({ data: { paidOn: new Date('2026-09-20'), amount: '450.00', currency: 'EUR' } });
  const d = await supplierData(db, new Date('2026-10-02T00:00:00Z'));
  const day = d.days.find((x) => x.day === '2026-09-15');
  assert.equal(day.m2, 10);
  assert.deepEqual(day.byCur.EUR, { sale: 1000, cost: 600, transport: 150, profit: 250 });
  assert.deepEqual(day.byCur.RON, { sale: 0, cost: 0, transport: 200, profit: -200 }, 'RON nakliye EUR\'ya eklenmez');
  assert.equal(d.summary.EUR.paid, 450);
  assert.equal(d.summary.EUR.balance, 150, '600 maliyet − 450 ödeme');
  await db.offer.deleteMany({ where: { orderId: glass.id } });
  await db.order.delete({ where: { id: glass.id } });
});

dbTest('stok yetersizliği (karar 165): müşterinin siparişi ENGELLENMEZ; yetmeyen kalem varsa siparişle aynı işlemde TEK "Önemli kararlar" kaydı (gereken / mevcut / eksik) + denetim; stok yeterliyse kayıt yok; stok düşmez', async () => {
  const [p1, p2] = await db.profileProduct.findMany({ where: { code: { notIn: ['GK15', 'AD45', 'SPIGOTI'] }, isActive: true }, orderBy: { code: 'asc' }, take: 2 });
  assert.ok(p1 && p2);
  // Mevcut stok: sayım ile kesin değer (p1 = 3, p2 = 10)
  for (const [p, qty] of [[p1, 3], [p2, 10]]) {
    const r = await addStockMovement(db, { productId: p.id, kind: 'SAYIM', qty }, actor(people.admin));
    assert.ok(r.ok || r.code === 'NO_CHANGE');
  }
  const before = await stockLevels(db, [p1.id, p2.id]);
  const short = await newProfileOrder([[p1.code, 5], [p2.code, 2]]);
  const order = await load(short.id);
  assert.deepEqual([short.shortage, order.profile.stage, order.status], [1, 'FIYAT_BEKLIYOR', 'YENI'], 'sipariş açıldı, yönetimde');
  const alerts = await db.adminAlert.findMany({ where: { orderId: short.id, type: 'STOCK_SHORTAGE' } });
  assert.equal(alerts.length, 1);
  assert.deepEqual([alerts[0].resolvedAt, alerts[0].createdById, alerts[0].details.orderNo], [null, people.cust.id, short.orderNo]);
  assert.deepEqual(alerts[0].details.stock.map((l) => [l.code, l.qty, l.stock, l.missing, l.unitCode]), [[p1.code, 5, 3, 2, p1.unitCode]]);
  const audit = await db.auditLog.findMany({ where: { action: 'STOCK_SHORTAGE', entityId: short.id } });
  assert.deepEqual(audit.map((a) => a.details.lines), [[{ code: p1.code, qty: 5, stock: 3, missing: 2 }]]);
  // Sipariş açılırken stok düşmez (yalnızca depoya giderken)
  assert.deepEqual([...(await stockLevels(db, [p1.id, p2.id])).entries()].sort(), [...before.entries()].sort());
  // Stok yeterli: kayıt yok
  const ok = await newProfileOrder([[p1.code, 3], [p2.code, 10]]);
  assert.equal(ok.shortage, 0);
  assert.equal(await db.adminAlert.count({ where: { orderId: ok.id, type: 'STOCK_SHORTAGE' } }), 0);
  // Yönetici kararını verince "Gördüm" ile kapanır (genel uyarı kapatma); işaret kalkar
  const { resolveAlert } = await import('../../server/pricing/alerts.js');
  assert.equal(await resolveAlert(db, alerts[0].id, actor(people.admin)), true);
  assert.equal(await db.adminAlert.count({ where: { orderId: short.id, type: 'STOCK_SHORTAGE', resolvedAt: null } }), 0);
  // Satış ve çizim profil siparişini hiç görmez (uyarı dahil): kapsam dışı
  for (const who of ['sales', 'drawer']) {
    assert.equal(await db.order.count({ where: { id: short.id, ...orderScope({ appRole: people[who].appRole, customerId: people[who].customerId }) } }), 0, who);
  }
});

// ---------- 4.10.2 (karar 349): proforma FGO'da yoksa teslim faturası kesilmez, yöneticiye sorulur ----------
dbTest('FGO: proforma FGO\'da yok (elle faturaya çevrilmiş) → teslim faturası kesilmez, iş bekler; yönetici FGO faturasını kaydeder ya da yine de kestirir', async () => {
  const { resolveUncertainJob, isParked } = await import('../../server/finance/uncertain.js');
  const { UNCERTAIN_RECORDERS } = await import('../../server/finance/recorders.js');
  await fgoOn();
  await db.customer.update({ where: { id: firm.id }, data: { taxId: '998877', regCom: 'J40/1/2020', county: 'Ilfov', city: 'Voluntari', address: 'Str. X 1', fxPolicy: 'BNR', fxMarkupPercent: null } });
  /** Sahte FGO: proforma ve fatura keser; getstatus "yok" listesindeki belgeler için FGO'nun kalıcı "Factura nu exista" yanıtı */
  function fgoWith(numbers, { absent = new Set(), totals = new Map() } = {}) {
    const emits = [];
    const statuses = [];
    const fetchImpl = async (url, init) => {
      const form = Object.fromEntries(new URLSearchParams(init.body));
      if (String(url).endsWith('/factura/getstatus')) {
        const ref = `${form.Serie}${form.Numar}`;
        statuses.push(ref);
        if (absent.has(ref)) return new Response(JSON.stringify({ Success: false, Message: 'Factura nu exista' }));
        return new Response(JSON.stringify({ Success: true, Factura: { Numar: form.Numar, Serie: form.Serie, Valoare: totals.get(ref) ?? '100.00', ValoareAchitata: '0' } }));
      }
      emits.push(form);
      const n = numbers.shift();
      return new Response(JSON.stringify({ Success: true, Factura: { Numar: String(n), Serie: form.Serie, Link: `https://fgo.example/${form.Serie}${n}.pdf` } }));
    };
    return { emits, statuses, fetchImpl };
  }
  const noSleep = async () => {};
  const bnrImpl = bnrOf('4.9765', '2026-10-02');
  // Önceki testlerden kuyrukta kalan FGO işleri bu testin sahte numaralarını tüketmesin
  await db.notificationOutbox.updateMany({ where: { type: { in: ['FGO_PROFORMA', 'FGO_INVOICE'] }, status: 'PENDING' }, data: { status: 'SKIPPED' } });
  async function deliveredOrder(proformaNo) {
    const { id } = await newProfileOrder([['GK15', 2]]);
    let o = await load(id);
    await run(id, 'send_profile_offer', 'admin', { lines: pricesOf(o, '18') });
    o = await load(id);
    await run(id, 'approve_profile_offer', 'cust', { offerId: o.offers[0].id, pickupDate: pickDay(), phone: '0723000000', plate: 'B 9 FGO' });
    const pf = fgoWith([proformaNo]);
    assert.deepEqual(await dispatchFgoJobs(db, fgoCtx({ fetchImpl: pf.fetchImpl, bnrImpl, sleep: noSleep })), { done: 1, failed: 0 });
    await run(id, 'mark_paid', 'admin', { paidDate: today() });
    await run(id, 'mark_delivered', 'admin');
    return id;
  }

  // 1) Proforma FGO'da yok → fatura FGO'ya GİTMEZ; iş bekletilir (sonucu belirsiz yolu), gerekçe ve proforma numarası saklanır
  const id = await deliveredOrder(623);
  const fgo = fgoWith([766], { absent: new Set(['PRF623']) });
  assert.deepEqual(await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, sleep: noSleep })), { done: 0, failed: 1 });
  assert.equal(fgo.emits.length, 0, 'teslim faturası kesilmedi (emitere çağrılmadı)');
  assert.deepEqual(fgo.statuses, ['PRF623'], 'yalnızca proforma soruldu');
  let o = await load(id);
  assert.equal(o.profile.stage, 'TESLIM_EDILDI');
  assert.equal(o.profile.invoiceNo, null);
  const job = await db.notificationOutbox.findFirstOrThrow({ where: { orderId: id, type: 'FGO_INVOICE' } });
  assert.ok(isParked(job), 'iş yöneticinin kararını bekliyor');
  assert.equal(job.payload.uncertain.reason, 'PROFORMA_MISSING');
  assert.equal(job.payload.uncertain.proforma, 'PRF623');
  assert.equal(job.payload.uncertain.series, 'GKH');
  assert.equal(job.payload.uncertain.sentNo, undefined, 'elle numara gönderilmedi');
  const alert = await db.adminAlert.findFirstOrThrow({ where: { orderId: id, type: 'FGO_UNCERTAIN' } });
  assert.deepEqual([alert.details.reason, alert.details.proforma], ['PROFORMA_MISSING', 'PRF623']);
  // Bekleyen iş yeniden çalıştırılmaz (işçi almaz)
  assert.deepEqual(await dispatchFgoJobs(db, fgoCtx({ fetchImpl: fgo.fetchImpl, sleep: noSleep })), { done: 0, failed: 0 });

  // 2) Yönetici FGO'daki (elle kesilmiş) faturayı kaydeder: FGO'dan doğrulanır, yeni fatura kesilmez
  const expected = Number(job.payload.uncertain.expectedGross).toFixed(2);
  const check = fgoWith([], { totals: new Map([['GKH765', expected]]) });
  const admin = { id: people.admin.id, role: people.admin.appRole };
  assert.deepEqual(
    await resolveUncertainJob(db, { jobId: job.id, action: 'RECORD', series: 'GKH', number: '765', actor: admin, secret: FGO_SECRET, appUrl: 'https://takip.test', fetchImpl: check.fetchImpl, recorders: UNCERTAIN_RECORDERS }),
    { ok: true, doc: 'GKH765' },
  );
  assert.equal(check.emits.length, 0);
  o = await load(id);
  assert.deepEqual([o.profile.stage, o.profile.invoiceNo, o.status], ['FATURALANDI', 'GKH765', 'ARSIVLENDI']);
  assert.equal(await db.fgoDocument.count({ where: { orderId: id, kind: 'INVOICE' } }), 1);

  // 3) FGO'da fatura yoksa: yönetici onaylayıp "yeniden gönder" der → fatura kesilir, proforma yeniden SORULMAZ
  const id2 = await deliveredOrder(624);
  const f2 = fgoWith([767], { absent: new Set(['PRF624']) });
  await dispatchFgoJobs(db, fgoCtx({ fetchImpl: f2.fetchImpl, sleep: noSleep }));
  const job2 = await db.notificationOutbox.findFirstOrThrow({ where: { orderId: id2, type: 'FGO_INVOICE' } });
  assert.ok(isParked(job2));
  assert.deepEqual(await resolveUncertainJob(db, { jobId: job2.id, action: 'RETRY', confirm: true, actor: admin, recorders: UNCERTAIN_RECORDERS }), { ok: true });
  f2.statuses.length = 0;
  assert.deepEqual(await dispatchFgoJobs(db, fgoCtx({ fetchImpl: f2.fetchImpl, sleep: noSleep })), { done: 1, failed: 0 });
  assert.ok(!f2.statuses.includes('PRF624'), 'yöneticinin onayından sonra proforma yeniden sorulmaz');
  assert.equal(f2.emits.length, 1);
  assert.equal((await load(id2)).profile.invoiceNo, 'GKH767');

  // 4) Proforma FGO'da duruyorsa ya da FGO'ya ulaşılamıyorsa fatura her zamanki gibi kesilir
  const id3 = await deliveredOrder(625);
  const f3 = fgoWith([768]);
  assert.deepEqual(await dispatchFgoJobs(db, fgoCtx({ fetchImpl: f3.fetchImpl, sleep: noSleep })), { done: 1, failed: 0 });
  assert.equal(f3.statuses[0], 'PRF625');
  assert.equal((await load(id3)).profile.invoiceNo, 'GKH768');
  const id4 = await deliveredOrder(626);
  const f4 = fgoWith([769]);
  const flaky = async (url, init) => (String(url).endsWith('/factura/getstatus') && new URLSearchParams(init.body).get('Serie') === 'PRF'
    ? Promise.reject(new TypeError('fetch failed'))
    : f4.fetchImpl(url, init));
  assert.deepEqual(await dispatchFgoJobs(db, fgoCtx({ fetchImpl: flaky, sleep: noSleep })), { done: 1, failed: 0 });
  assert.equal((await load(id4)).profile.invoiceNo, 'GKH769', 'kontrol yalnızca korumadır; FGO\'ya ulaşılamaması faturayı durdurmaz');
});
