// Fabrikadan bedelsiz camda yöneticinin müşteri fiyatı (4.3.1, karar 334). Ürün sahibi (30.11.2026): "fabrikadan bedelsiz
// gelen camlarda yöneticide fiyat otomatik 0 olarak doldurulsun ama yönetici gerekirse kendi müşteriye satış fiyatını
// güncelleyebilsin … yöneticinin gerekli görürse müşteri satış fiyatını 0 veya bedelsiz yapma hakkı olmalıdır."
//   - müşteri fiyatında 0 GEÇERLİ fiyattır (yalnızca boş fiyat eksik); satış fiyatında 0 kabul edilmez (mevcut kural);
//   - satışın bedelsiz satırında müşteri fiyatı kendiliğinden 0; yönetici fiyat girerse satır müşteriye ücretlidir
//     (free = false, factoryFree = true, maliyet 0 — "maliyet eksik" sayılmaz); satış satırı bedelsiz görmeye devam eder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { atOfferPrice, missingCost, offerProblems, priceEntered } from '../server/orders/rules.js';
import { mergePrices } from '../server/orders/transitions.js';
import { prefillOfferPrices } from '../server/pricing/tables.js';
import { itemAsLine, snapshotLine, snapshotOfItem } from '../server/loading/confirmation.js';

const glass = (extra = {}) => ({ kind: 'CAM', unit: 'm2', description: 'Temper 10', enMm: 1000, boyMm: 1000, adet: 1, free: false, unitPrice: '30', offerPrice: '60', ...extra });
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('priceEntered: 0 girilmiş fiyattır; boş, sayı olmayan ve eksi değer değildir', () => {
  for (const v of ['0', '0.00', '0,00', 0, '12,5', 45]) assert.equal(priceEntered(v), true, String(v));
  for (const v of [null, undefined, '', '  ', 'abc', '-1']) assert.equal(priceEntered(v), false, String(v));
});

test('müşteri fiyatı 0 kabul edilir (zeroPriceOk); boş fiyat yine eksik; satış fiyatında 0 eksik kalır', () => {
  const lines = [glass({ offerPrice: '0' }), glass({ offerPrice: null })];
  const admin = offerProblems(atOfferPrice(lines), { zeroPriceOk: true });
  assert.deepEqual(admin.find((p) => p.code === 'missing_prices')?.rows.map((r) => r.n), [2], 'yalnızca boş fiyatlı 2. satır eksik');
  // Eski davranış (seçenek yok) değişmedi: 0 fiyat eksik sayılır — satış fiyatı kuralı
  const sales = offerProblems([glass({ unitPrice: '0' }), glass()]);
  assert.deepEqual(sales.find((p) => p.code === 'missing_prices')?.rows.map((r) => r.n), [1]);
  // Bedelsiz satır her iki kuralda fiyatsız olabilir
  assert.deepEqual(offerProblems(atOfferPrice([glass({ free: true, offerPrice: null })]), { zeroPriceOk: true }), []);
});

test('mergePrices (yönetici): bedelsiz satıra fiyat girilince müşteriye ücretli, maliyet 0 (factoryFree); 0 bırakılınca bedelsiz', () => {
  const old = { id: 'a', ...glass({ free: true, unitPrice: '0', offerPrice: null }) };
  const [paid] = mergePrices([{ ...old, free: true, offerPrice: '45', unitPrice: '99' }], [old], true);
  assert.deepEqual([paid.free, paid.factoryFree, Number(paid.unitPrice), paid.offerPrice], [false, true, 0, 45]);
  // 0 bırakılır → bedelsiz kalır, müşteri fiyatı 0 yazılır
  const [zero] = mergePrices([{ ...old, free: true, offerPrice: '0' }], [old], true);
  assert.deepEqual([zero.free, zero.factoryFree, zero.offerPrice], [true, false, 0]);
  // Kutusu boşaltılmış bedelsiz satır da bedelsizdir (fiyat 0)
  const [empty] = mergePrices([{ ...old, free: true, offerPrice: '' }], [old], true);
  assert.deepEqual([empty.free, empty.factoryFree, empty.offerPrice], [true, false, 0]);
  // Kayıtlı factoryFree satır yeniden kaydedilir (ekranda bedelsiz görünür, fiyat 50) → işaret durur
  const saved = { id: 'a', ...glass({ free: false, factoryFree: true, unitPrice: '0', offerPrice: '45' }) };
  const [again] = mergePrices([{ ...saved, free: true, offerPrice: '50' }], [saved], true);
  assert.deepEqual([again.free, again.factoryFree, Number(again.unitPrice), again.offerPrice], [false, true, 0, 50]);
  // Yönetici fabrikanın bedelsiz kararını değiştiremez: "ücretli yap" → maliyet 0 kalır, işaret durur
  const [unmarked] = mergePrices([{ ...saved, free: false, offerPrice: '50' }], [saved], true);
  assert.deepEqual([unmarked.free, unmarked.factoryFree, Number(unmarked.unitPrice)], [false, true, 0]);
});

test('mergePrices (yönetici): maliyeti olan bedelsiz satır ve yeni satır fiyat girilince olağan ücretli satırdır (maliyet korunur)', () => {
  // Bedelsiz telafi (karar 108): maliyet durur
  const comp = { id: 'c', ...glass({ free: true, unitPrice: '30', offerPrice: '0', compensationId: 'k1' }) };
  const [c] = mergePrices([{ ...comp, offerPrice: '20' }], [comp], true);
  assert.deepEqual([c.free, c.factoryFree, String(c.unitPrice), c.offerPrice], [false, false, '30', 20]);
  // Yöneticinin yeni satırı: maliyet liste fiyatından (karar 89)
  const [n] = mergePrices([{ ...glass({ free: true, offerPrice: '20', listPrice: '35' }), id: undefined }], [], true);
  assert.deepEqual([n.free, n.factoryFree, n.unitPrice, n.offerPrice], [false, false, '35', 20]);
  // Olağan ücretli satırda müşteri fiyatı 0 yazılabilir (yöneticinin hakkı)
  const paid = { id: 'p', ...glass() };
  const [z] = mergePrices([{ ...paid, offerPrice: '0' }], [paid], true);
  assert.deepEqual([z.free, z.factoryFree, String(z.unitPrice), z.offerPrice], [false, false, '30', 0]);
});

test('mergePrices (satış): yöneticinin müşteriye ücretli kararı satışın kaydında korunur; satış ücretli yaparsa işaret kalkar', () => {
  const saved = { id: 'a', ...glass({ free: false, factoryFree: true, unitPrice: '0', offerPrice: '45' }) };
  // Satış ekranında satır bedelsiz görünür ve öyle gönderilir
  const [kept] = mergePrices([{ id: 'a', ...glass({ free: true, unitPrice: '0', offerPrice: undefined }) }], [saved], false);
  assert.deepEqual([kept.free, kept.factoryFree, Number(kept.unitPrice), kept.offerPrice], [false, true, 0, 45]);
  // Satış "ücretli yap" + kendi fiyatı → olağan ücretli satır (müşteri fiyatı yöneticinin kayıtlı fiyatı)
  const [paid] = mergePrices([{ id: 'a', ...glass({ free: false, unitPrice: '28', offerPrice: undefined }) }], [saved], false);
  assert.deepEqual([paid.free, paid.factoryFree, paid.unitPrice, paid.offerPrice], [false, false, '28', 45]);
  // Olağan bedelsiz satır (işaret yok) satışın kaydında değişmez
  const plain = { id: 'b', ...glass({ free: true, unitPrice: '0', offerPrice: '0' }) };
  const [f] = mergePrices([{ ...plain, offerPrice: undefined }], [plain], false);
  assert.deepEqual([f.free, f.factoryFree], [true, false]);
});

test('müşteri fiyat tablosundan doldurma: bedelsiz satırın müşteri fiyatı kendiliğinden 0', () => {
  const pricing = { currency: 'EUR', glass: { g1: 70 }, ops: {} };
  const out = prefillOfferPrices([glass({ free: true, offerPrice: null, glassProductId: 'g1' })], pricing);
  assert.equal(out[0].offerPrice, 0);
});

test('maliyet eksik değil: fabrikadan bedelsiz, müşteriye ücretli satır — teklif satırında ve yükleme onayı kaleminde', () => {
  const line = { id: 'a', sortOrder: 0, ...glass({ free: false, factoryFree: true, unitPrice: '0', offerPrice: '45' }) };
  assert.equal(missingCost(line), false);
  assert.equal(missingCost({ ...line, factoryFree: false }), true, 'işaretsiz aynı satır eskisi gibi maliyet eksik');
  const item = snapshotLine({ id: 'o', customerId: 'c' }, { currency: 'EUR' }, line);
  assert.deepEqual([item.factoryFree, item.free, item.costAmount, item.saleAmount], [true, false, 0, 45]);
  assert.equal(missingCost(itemAsLine({ ...item, unitCost: 0, unitSale: 45 })), false);
  // Kısmi yükleme / aktarım kopyası işareti taşır
  const copy = snapshotOfItem({ ...item, unitCost: 0, unitSale: 45, orderId: 'o' }, { quantity: 1 });
  assert.equal(copy.factoryFree, true);
});

test('yapı: satış işareti görmez (bedelsiz görür), müşteri ve denetimci işareti hiç almaz; yönetici ekranında kutu açık', () => {
  const orders = src('lib/orders.ts');
  assert.match(orders, /l\.factoryFree \? \{ free: true, factoryFree: false \}/, 'satış görünümü');
  assert.match(orders, /'factoryFree' in l \? \{ factoryFree: false \}/, 'müşteri / denetimci görünümü');
  const editor = src('app/(panel)/siparisler/[id]/OfferEditor.tsx');
  assert.doesNotMatch(editor, /name="l_oprice"[^>]*disabled=\{l\.free\}/, 'bedelsiz satırda müşteri fiyatı kutusu kilitli olmamalı');
  assert.match(editor, /zeroPriceOk: true/);
  const tr = src('server/i18n/tr/offer.js'), ro = src('server/i18n/ro/offer.js');
  assert.match(tr, /factoryFree: 'fabrikadan bedelsiz'/);
  assert.match(ro, /factoryFree: 'gratuit de la fabrică'/);
});

// 4.5.6: formun ön denetimi (saveOfferAction → finalProblem) yönetici onayı / güncellemede müşteri fiyatı 0'ı kabul eder
test('saveOfferAction ön denetimi: yönetici müşteri fiyatı 0 geçerli, satış fiyatı 0 eksik', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../app/(panel)/siparisler/[id]/actions.ts', import.meta.url), 'utf8');
  assert.match(src, /offerProblems\(lines, \{ zeroPriceOk \}\)/);
  assert.match(src, /intent === 'submit' \? finalProblem\(lines, m\)\s/);
  assert.match(src, /finalProblem\(atOfferPrice\(lines\) as LineInput\[\], m, true\)/);
  const { offerProblems, atOfferPrice } = await import('../server/orders/rules.js');
  const lines = [{ kind: 'CAM', description: 'Cam', enMm: 1000, boyMm: 1000, adet: 1, unit: 'm2', unitPrice: '50.00', offerPrice: '0.00', free: false }];
  assert.deepEqual(offerProblems(atOfferPrice(lines), { zeroPriceOk: true }), []);
  assert.equal(offerProblems(atOfferPrice(lines))[0].code, 'missing_prices');
});
