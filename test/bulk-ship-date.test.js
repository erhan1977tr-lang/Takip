// Toplu yükleme tarihi değişikliği (4.6.0, karar 344) — yapı denetimleri. Davranış: test/db/bulk-ship-date.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('sunucu işlemleri önce yükleme tarihi yetkisini ister; bildirim işlem SONRASI dağıtılır', () => {
  const src = read('app/(panel)/yuklemeler/bulk-actions.ts');
  for (const fn of ['previewBulkShipDateAction', 'commitBulkShipDateAction', 'undoBulkShipDateAction']) {
    const body = src.slice(src.indexOf(`export async function ${fn}`));
    const first = body.split('\n')[1].trim();
    assert.equal(first, "const user = await requirePermission('ORDER_REVIEW');", fn);
  }
  assert.ok(src.indexOf('deliverInAppNow(r.outboxIds)') > src.indexOf('await commitBulkMove('));
});

test('taşıma mevcut tek sipariş işlemiyle yapılır; profil / depo koduna dokunulmaz', () => {
  const src = read('server/loading/bulk-ship-date.js');
  assert.ok(src.includes("action: 'set_ship_date'"));
  assert.ok(!/data:\s*\{[^}]*(estimatedShipDate|actualShipDate)/.test(src), 'tarih yalnızca set_ship_date ile yazılır');
  assert.ok(!/from '\.\.\/profile\//.test(src));
  assert.ok(src.includes("orderTypeCode: 'GLASS_ORDER'"));
  assert.ok(!/\.(delete|deleteMany)\(/.test(src), 'kayıt silinmez');
});

test('müşteri bildirimi yeni günü taşır; gerekçe, eski gün ve sipariş bağlantısı taşımaz', () => {
  const src = read('server/loading/bulk-ship-date.js');
  const call = src.slice(src.indexOf('enqueueOutbox(tx, { type: BULK_EVENT'));
  const payload = call.slice(0, call.indexOf('\n'));
  assert.ok(payload.includes('newDay: toDay'), payload);
  assert.ok(!/reason|fromDay|\bday\b|link/.test(payload.replace('BULK_EVENT', '')), payload);
  for (const lang of ['tr', 'ro']) {
    const notify = read(`server/i18n/${lang}/notify.js`);
    assert.ok(notify.includes(lang === 'tr' ? "'Yükleme gününüz değişti. Yeni yükleme günü: {date}.'" : "'Data încărcării dumneavoastră a fost modificată. Noua dată de încărcare: {date}.'"));
  }
});

test('sayfa render sırasında yazmaz: panel yalnızca planı okur', () => {
  const page = read('app/(panel)/yuklemeler/page.tsx');
  assert.ok(page.includes('planBulkMove('));
  assert.ok(!page.includes('commitBulkMove') && !page.includes('undoBulkMove'));
  const set = read('server/orders/transitions.js');
  assert.ok(set.includes("set_ship_date"), 'tek sipariş işlemi yerinde');
});
