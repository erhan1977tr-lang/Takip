// 4.5.3 — ürün sahibinin kuralı: müşteri fiyatı 0 olan (bedelsiz / 0 fiyatlı) ürün PROFORMADA görünür, NİHAİ FATURADA görünmez.
// Cam: invoiceLines (sipariş faturası + yüklemeden müşteri faturası) skipZero ile gruplar; proforma (glassDocLines) değişmez.
// Profil: invoiceDocumentLines 0 fiyatlı satırı çıkarır; documentLines (proforma) değişmez.
import test from 'node:test';
import assert from 'node:assert/strict';
import { glassDocLines, glassLines, glassTotals, invoiceLines, INVOICE_GROUPS, PROFORMA_GROUPS } from '../server/glass/billing.js';
import { planOrder } from '../server/glass/batch.js';
import { documentLines, invoiceDocumentLines } from '../server/profile/fgo-jobs.js';

const cam = (ro, en, boy, adet, price, extra = {}) => ({ kind: 'CAM', unit: 'm2', description: `TR ${ro}`, descriptionRo: ro, enMm: en, boyMm: boy, adet, offerPrice: price, unitPrice: '1', ...extra });
const cnc = (adet, price) => ({ kind: 'CNC', unit: 'adet', description: 'CNC', adet, offerPrice: price, unitPrice: '1' });
const S8 = 'Sticlă securizată 8 mm';
const L44 = 'Sticlă laminată 44.2';

test('1. cam: 0 fiyatlı cam proformada var, nihai faturada yok', () => {
  const offer = { lines: [cam(S8, 1000, 1000, 2, '50'), cam(L44, 1000, 500, 1, '0')] };
  assert.deepEqual(glassDocLines(offer, 5, 21).map((l) => [l.name, l.qty, l.eurTotal]), [[S8, 2, 100], [L44, 0.5, 0]]);
  assert.deepEqual(invoiceLines(offer, 5, 21).map((l) => [l.name, l.qty]), [['Sticla 8 mm', 2]]);
});

test('2. cam: fabrikanın bedelsiz verdiği, yöneticinin 0 bıraktığı cam (factoryFree) faturada yok', () => {
  const offer = { lines: [cam(S8, 1000, 1000, 1, '40'), cam(L44, 1000, 1000, 3, '0', { factoryFree: true, unitPrice: '0' })] };
  assert.equal(glassDocLines(offer, 5, 21).length, 2);
  assert.deepEqual(invoiceLines(offer, 5, 21).map((l) => l.qty), [1]);
});

test('3. cam: aynı camın 0 fiyatlı parçası faturadaki m²’ye ve birim fiyata girmez', () => {
  const offer = { lines: [cam(S8, 1000, 1000, 2, '50'), cam(S8, 1000, 1000, 1, '0')] };
  assert.deepEqual(glassDocLines(offer, 5, 21).map((l) => [l.qty, l.eurTotal]), [[3, 100]]);
  const inv = invoiceLines(offer, 5, 21);
  assert.deepEqual(inv.map((l) => [l.qty, l.ron, l.net]), [[2, 250, 500]]);
});

test('4. cam: fiyatlı satırlarda fatura eskisiyle birebir aynı', () => {
  const offer = { lines: [cam(S8, 1000, 1000, 2, '50'), cnc(2, '10'), cnc(1, '0'), cam(L44, 1000, 500, 1, '80')] };
  const plain = glassDocLines(offer, 5, 21);
  const inv = invoiceLines(offer, 5, 21);
  assert.deepEqual(inv.map((l) => [l.qty, l.ron, l.net, l.gross]), plain.map((l) => [l.qty, l.ron, l.net, l.gross]));
});

test('5. cam: yalnızca 0 fiyatlı satırları olan siparişin faturalanacak satırı yok; satır dizinleri hizalı', () => {
  const zero = { lines: [cam(S8, 1000, 1000, 2, '0'), cam(L44, 1000, 500, 1, 0)] };
  assert.equal(invoiceLines(zero, 5, 21).length, 0);
  assert.equal(glassLines(zero, INVOICE_GROUPS).length, 0);
  assert.equal(glassLines(zero).length, 2); // proforma / döküm kuralı değişmedi
  const mixed = { lines: [cam(L44, 1000, 500, 1, '0'), cam(S8, 1000, 1000, 2, '50')] };
  assert.deepEqual(glassTotals(mixed, INVOICE_GROUPS).map((g) => [g.name, g.adet]), [[S8, 2]]);
  assert.deepEqual(glassLines(mixed, INVOICE_GROUPS).map((g) => g.eurTotal), [100]);
  assert.equal(invoiceLines(mixed, 5, 21).length, 1);
});

test('6. profil: 0 fiyatlı ürün proformada var, nihai faturada yok', () => {
  const offer = { lines: [
    { poz: 'A1', description: 'Profil', adet: 2, unit: 'bara', offerPrice: '12.5' },
    { poz: 'B2', description: 'Garnitură', adet: 5, unit: 'buc', offerPrice: '0' },
  ] };
  assert.deepEqual(documentLines(offer, 'GLAP1').map((l) => l.code), ['A1', 'B2']);
  assert.deepEqual(invoiceDocumentLines(offer, 'GLAP1').map((l) => [l.code, l.eur]), [['A1', 12.5]]);
});

test('7. proforma: "bedelsiz" cam 0 tutarlı kendi satırında görünür; faturada yok; proforma toplamı aynı', () => {
  const offer = { lines: [cam(S8, 1000, 1000, 2, '50'), cam(S8, 1000, 1000, 1, null, { free: true }), cnc(1, null), cam(L44, 1000, 500, 1, '80', { free: true })] };
  offer.lines[2].free = true;
  const pro = glassDocLines(offer, 5, 21, PROFORMA_GROUPS);
  assert.deepEqual(pro.map((l) => [l.name, l.qty, l.eurTotal, l.ron]), [[S8, 2, 100, 250], [S8, 1, 0, 0], [L44, 0.5, 0, 0]]);
  assert.equal(pro.reduce((s, l) => s + l.net, 0), 500);
  assert.deepEqual(invoiceLines(offer, 5, 21).map((l) => [l.name, l.qty]), [['Sticla 8 mm', 2]]);
  // seçeneksiz (döküm / kârlılık) kural değişmedi
  assert.deepEqual(glassDocLines(offer, 5, 21).map((l) => l.qty), [2]);
});

test('8. proforma: 0 fiyatlı cam aynı adlı fiyatlı camla birleşmez, ayrı 0 satırında görünür', () => {
  const offer = { lines: [cam(S8, 1000, 1000, 2, '50'), cam(S8, 1000, 1000, 1, '0')] };
  assert.deepEqual(glassDocLines(offer, 5, 21, PROFORMA_GROUPS).map((l) => [l.qty, l.eurTotal, l.ron]), [[2, 100, 250], [1, 0, 0]]);
});

test('9. müşteri proforması partisi: bedelsiz cam 0 tutarlı satırla girer', () => {
  const order = { id: 'x', orderNo: 'ABC1', title: 'P', status: 'URETIMDE', onHold: false, fgoDocuments: [], billingBatchOrders: [],
    offers: [{ id: 'f', status: 'GONDERILDI', currency: 'EUR', lines: [cam(S8, 1000, 1000, 2, '50'), cam(L44, 1000, 500, 1, null, { free: true })] }] };
  const r = planOrder(order, { day: '2026-11-20' });
  assert.equal(r.reason, null);
  assert.deepEqual(r.lines.map((l) => [l.qty, l.amount]), [[2, 100], [0.5, 0]]);
  assert.equal(r.subtotal, 100);
});
