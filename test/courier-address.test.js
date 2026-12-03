// 4.6.4 — "Kurye ile gönderim" seçiliyse zorunlu kurye teslim adresi: saf kural, depo e-postası ve Comanda Depozit PDF'i.
// Veritabanı / ağ yok.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { cleanCourierAddress } from '../server/profile/rules.js';
import { renderWarehouseEmail } from '../server/mail/templates/warehouse.js';
import { depotFormPdf } from '../server/pdf/depot-form.js';
import { FONTS } from '../server/pdf/fonts.js';

const D = (key) => new Date(`${key}T12:00:00.000Z`);

test('kurye adresi: boşluklar toparlanır, satırlar korunur; 5–500 karakter', () => {
  assert.equal(cleanCourierAddress('  Str. Exemplu   10 \r\n\r\n  București  '), 'Str. Exemplu 10\nBucurești');
  for (const v of [null, undefined, '', '   ', 'abcd', '\n\n a \n', 'x'.repeat(501)]) assert.equal(cleanCourierAddress(v), null, String(v));
  assert.equal(cleanCourierAddress('abcde'), 'abcde');
  assert.equal(cleanCourierAddress('x'.repeat(500)), 'x'.repeat(500));
});

const items = [{ code: 'GK15', name: 'Garnitura', unit: 'cutii', qty: 4 }];

test('depo e-postası: kuryede adres satırı (metin + HTML, kaçışlı); kurye değilse adres yok', () => {
  const base = { orderNo: 'GLAP12', firmName: 'Firma', pickupDate: D('2026-11-20'), phone: '+40 723', link: 'https://x/depo/a', validDays: 60, items };
  const c = renderWarehouseEmail({ ...base, plate: null, courier: true, courierAddress: 'Str. <A> 10\nBucurești' });
  assert.ok(c.text.includes('Adresă livrare: Str. <A> 10, București'), c.text);
  assert.ok(c.html.includes('Str. &lt;A&gt; 10<br>București') && !c.html.includes('<A>'));
  const n = renderWarehouseEmail({ ...base, plate: 'B 1 ABC', courierAddress: 'Str. X 10' });
  assert.ok(!n.text.includes('Adresă livrare') && !n.html.includes('Adresă livrare'));
});

const REVERSE = Object.fromEntries(['Regular', 'Bold'].map((k) => [k, new Map(FONTS[k].map.map(([cp, gid]) => [gid, cp]))]));
function textOf(pdf) {
  const out = [];
  const s = pdf.toString('latin1');
  const re = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g;
  for (let m; (m = re.exec(s));) {
    const start = m.index + m[0].length;
    let ops;
    try { ops = zlib.inflateSync(pdf.subarray(start, start + Number(m[1]))).toString('latin1'); } catch { continue; }
    for (const t of ops.matchAll(/\/(F1|F2) [\d.]+ Tf [\d.-]+ [\d.-]+ Td <([0-9a-f]*)> Tj/g)) {
      out.push((t[2].match(/.{4}/g) ?? []).map((h) => String.fromCodePoint(REVERSE[t[1] === 'F2' ? 'Bold' : 'Regular'].get(parseInt(h, 16)) ?? 63)).join(''));
    }
  }
  return out.join('\n');
}

test('Comanda Depozit PDF: kuryede ADRESA : satırı; kurye değilse yok', () => {
  const p = {
    orderNo: 'GLAP12', firmName: 'Firma', phone: '+40', pickupDate: D('2026-11-20'), date: D('2026-11-18'),
    categories: [{ code: 'GARNITURI', name: 'Garnituri', unit: 'CUTII' }],
    products: [{ id: '1', code: 'GK15', categoryCode: 'GARNITURI', name: 'GARNITURA EPDM - GK15', image: null }],
    qty: new Map([['GK15', 4]]), note: null,
  };
  const c = textOf(depotFormPdf({ ...p, plate: null, courier: true, courierAddress: 'Str. Exemplu 10\nBucurești' }));
  assert.ok(c.includes('ADRESA :') && c.includes('Str. Exemplu 10, București'), c);
  const n = textOf(depotFormPdf({ ...p, plate: 'B 1 ABC', courierAddress: 'Str. Exemplu 10' }));
  assert.ok(!n.includes('ADRESA :') && !n.includes('Exemplu'));
});
