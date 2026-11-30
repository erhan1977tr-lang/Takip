// Fabrikadan bedelsiz camda yöneticinin müşteri fiyatı (4.3.1, karar 334) — veritabanıyla, gerçek iş akışıyla:
//   - satış camı bedelsiz işaretler; yönetici teklifinde müşteri fiyatı 0 gelir, yönetici fiyat girebilir (müşteriye ücretli,
//     maliyet 0 — "maliyet eksik" sayılmaz) ya da 0 bırakıp bedelsiz gönderir;
//   - yönetici olağan (ücretli) satırda da müşteri fiyatını 0 girip müşteriye gönderebilir (eskiden OFFER_PRICE_MISSING);
//   - boş müşteri fiyatı hâlâ eksik sayılır.
// Ağ çağrısı yapılmaz (offline).
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, dbTest, getDb, offline, resetDb } from './helpers.js';
import { createGlassOrder, suggestNextNo } from '../../server/orders/create.js';
import { runOrderAction } from '../../server/orders/transitions.js';
import { supplierData } from '../../server/accounting/supplier.js';
import { previewLoading, summarize } from '../../server/loading/confirmation.js';

let db;
let firm;
const people = {};
const actor = (u) => ({ id: u.id, role: u.appRole, canApprove: u.canApprove, customerId: u.customerId, ip: '127.0.0.1' });
const run = (orderId, action, who, payload = {}) => runOrderAction(db, { orderId, action, actor: actor(people[who]), payload });
const dayOf = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
let fileNo = 0;
const newOrder = async (title) => {
  const next = await suggestNextNo(db, firm.id);
  fileNo += 1;
  return createGlassOrder(db, {
    actor: actor(people.cust), firm, title, requestedNo: next, suggestedNo: next,
    items: [{ glassName: '8mm Temperli', camAdedi: 2 }],
    files: [{ storageKey: `2026/11/bdz-${fileNo}.pdf`, name: `bdz-${fileNo}.pdf`, size: 10, mime: 'application/pdf', checksum: 'x', scanStatus: 'CLEAN' }],
  });
};
// 1000 × 500 mm × 2 = 1 m²
const glass = (extra = {}) => ({ description: 'Cam', poz: null, enMm: 1000, boyMm: 500, adet: 2, unit: 'm2', unitPrice: '40.00', kind: 'CAM', free: false, ...extra });
const latest = async (orderId) => (await db.offer.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' }, include: { lines: { orderBy: { sortOrder: 'asc' } } } })).at(-1);
// Yönetici formu: ekranın gönderdiği gibi — bedelsiz satır (fabrikadan bedelsiz işaretli olan da) l_free = 1 ile gelir
const adminForm = (lines, price) => lines.map((l) => ({
  id: l.id, description: l.description, poz: l.poz, enMm: l.enMm, boyMm: l.boyMm, adet: l.adet, unit: l.unit, kind: l.kind,
  free: l.free || l.factoryFree, crateFee: l.crateFee, unitPrice: Number(l.unitPrice).toFixed(2), offerPrice: price(l),
}));
const row = (l) => [l.free, l.factoryFree, String(l.unitPrice), l.offerPrice == null ? null : String(l.offerPrice)];

before(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  db = await getDb();
  await resetDb(db);
  const factory = await db.customer.create({ data: { name: 'GKH', type: 'FACTORY' } });
  firm = await db.customer.create({ data: { name: 'Bedel Glass SRL', prefix: 'BDZ', email: 'office@bdz.test' } });
  const mk = (key, appRole, customerId, extra = {}) =>
    db.user.create({ data: { email: `${key}@bdz.test`, name: key, type: appRole === 'MUSTERI' ? 'CUSTOMER' : 'INTERNAL', appRole, customerId, ...extra } })
      .then((u) => { people[key] = u; });
  await mk('admin', 'ADMIN', factory.id);
  await mk('sales', 'SATIS', factory.id);
  await mk('cust', 'MUSTERI', firm.id, { canApprove: true });
});
after(closeDb);

dbTest('fabrikadan bedelsiz cam: yönetici fiyat girer → müşteriye ücretli, maliyet 0 ve "maliyet eksik" yok; 0 bırakırsa bedelsiz', offline(async () => {
  const o = await newOrder('Bedelsiz cam');
  await run(o.id, 'no_drawing', 'sales');
  // Satış: 1. cam ücretli, 2. cam fabrikadan bedelsiz (form bedelsiz satırın satış fiyatını 0 gönderir)
  await run(o.id, 'submit_offer', 'sales', { lines: [glass(), glass({ description: 'Cam B', free: true, unitPrice: '0' })] });
  let offer = await latest(o.id);
  assert.deepEqual(offer.lines.map(row)[1], [true, false, '0', null]);

  // Yönetici: bedelsiz satırı 0 bırakır, ücretli satıra fiyat girer → gönderilebilir, bedelsiz satır müşteriye 0
  await run(o.id, 'save_offer', 'admin', { lines: adminForm(offer.lines, (l) => (l.free ? '0' : '50')) });
  offer = await latest(o.id);
  assert.deepEqual(offer.lines.map(row), [[false, false, '40', '50'], [true, false, '0', '0']]);

  // Yönetici bedelsiz cama kendi müşteri fiyatını yazar (45): müşteriye ücretli, fabrika maliyeti 0 kalır
  await run(o.id, 'approve_offer', 'admin', { lines: adminForm(offer.lines, (l) => (l.free ? '45' : '50')) });
  const sent = await latest(o.id);
  assert.deepEqual(sent.lines.map(row), [[false, false, '40', '50'], [false, true, '0', '45']]);
  assert.deepEqual([sent.status, String(sent.offerAmount), String(sent.amount)], ['GONDERILDI', '95', '40']);

  // "Maliyet eksik" uyarısı yok: tedarikçi sayfası ve yükleme onayı önizlemesi
  const day = dayOf(-2);
  await db.order.update({ where: { id: o.id }, data: { estimatedShipDate: new Date(`${day}T12:00:00Z`) } });
  const sd = await supplierData(db, new Date(`${dayOf(1)}T00:00:00Z`));
  assert.ok(!sd.missing.some((m) => m.orderId === o.id), 'eksik maliyet listesinde yok');
  const preview = await previewLoading(db, day);
  const items = preview.orders.find((x) => x.orderId === o.id)?.items ?? [];
  assert.deepEqual(items.map((i) => [i.factoryFree, i.costAmount, i.saleAmount]), [[false, 40, 50], [true, 0, 45]]);
  assert.equal(summarize(preview.orders).totals.noCost, 0);

  // Teklifin yeni sürümü: yönetici yeniden 0 yazarsa satır bedelsize döner (işaret kalkar)
  await run(o.id, 'update_offer', 'admin', { lines: adminForm(sent.lines, (l) => (l.factoryFree ? '0' : '50')) });
  const v2 = await latest(o.id);
  assert.deepEqual(v2.lines.map(row), [[false, false, '40', '50'], [true, false, '0', '0']]);
  assert.equal(String(v2.offerAmount), '50');
}));

dbTest('yönetici olağan satırda müşteri fiyatını 0 girip gönderebilir; boş fiyat yine eksik', offline(async () => {
  const o = await newOrder('Sıfır fiyat');
  await run(o.id, 'no_drawing', 'sales');
  await run(o.id, 'submit_offer', 'sales', { lines: [glass()] });
  const offer = await latest(o.id);
  // Boş müşteri fiyatı → gönderilemez (mevcut kural)
  await assert.rejects(run(o.id, 'approve_offer', 'admin', { lines: adminForm(offer.lines, () => '') }), (e) => e.code === 'OFFER_PRICE_MISSING');
  // 0 → gönderilir, müşteri tutarı 0, satır bedelsiz değil, maliyet korunur
  await run(o.id, 'approve_offer', 'admin', { lines: adminForm(offer.lines, () => '0') });
  const sent = await latest(o.id);
  assert.deepEqual(sent.lines.map(row), [[false, false, '40', '0']]);
  assert.deepEqual([sent.status, String(sent.offerAmount)], ['GONDERILDI', '0']);
}));
