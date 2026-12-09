// Günün BT kurunu sunucunun kendisi çekmesi (4.9.0): unit-exchange.xml ayrıştırma, ne zaman istenir, ortak kayıt kuralı
// (elle girilen kur önceliklidir), hata kodları ve yapı. Ağa çıkılmaz: istek sahte fetch'e gider.
// Dosya test/fixtures/bt-unit-exchange.xml — 09.12.2026'daki gerçek dosyanın kopyası (sayfadaki "În unitățile BT" EUR
// Vânzare 5,4450 ile aynı).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BT_AUTO_ERRORS, BT_UNITS_XML_URL, applyBtPage, applyBtXml, btAutoWatchTick, btPullDue, parseBtUnitsXml } from '../server/fx/bt-auto.js';
import { btPullTick, fetchBtUnitsXml } from '../server/fx/bt-pull.js';
import { btRateFor, getDailyRate, saveDailyRate } from '../server/fx/bt.js';
import tr from '../server/i18n/tr/admin.js';
import ro from '../server/i18n/ro/admin.js';

const XML = fs.readFileSync(new URL('./fixtures/bt-unit-exchange.xml', import.meta.url), 'utf8');
const PAGE = fs.readFileSync(new URL('./fixtures/bt-curs-valutar.html', import.meta.url), 'utf8');
const TODAY = '2026-12-09';
const TZ = 'Europe/Bucharest';
const at = (day, hm) => new Date(`${day}T${hm}:00+02:00`);

function fakeDb(rows = {}) {
  const settings = new Map(Object.entries(rows));
  const audits = [];
  const notes = [];
  const db = {
    settings, audits, notes,
    integrationSetting: {
      findUnique: async ({ where }) => (settings.has(where.key) ? { key: where.key, value: structuredClone(settings.get(where.key)) } : null),
      upsert: async ({ where, create, update }) => {
        settings.set(where.key, structuredClone(settings.has(where.key) ? update.value : create.value));
        return {};
      },
    },
    notificationOutbox: { updateMany: async () => ({ count: 0 }) },
    user: { findMany: async () => [{ id: 'u-admin', appRole: 'ADMIN', type: 'STAFF', customerId: null }] },
    notification: { createMany: async ({ data }) => { notes.push(...data); return { count: data.length }; } },
    order: { findUnique: async () => null },
    $transaction: async (fn) => fn(db),
  };
  return db;
}
const writeAudit = (tx, entry) => { tx.audits.push(entry); return Promise.resolve(); };
const ON = { 'fx.btAutoOn': { enabled: true } };

/** Sahte fetch: çağrıları sayar, verilen gövdeyi döndürür */
function fakeFetch(body = XML, { status = 200, headers = {}, throws = false } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (throws) throw new Error('ECONNREFUSED 1.2.3.4:443 gizli ayrıntı');
    return new Response(body, { status, headers });
  };
  fn.calls = calls;
  return fn;
}

// ---------- ayrıştırma ----------

test('gerçek dosya: EUR <sell> = "În unitățile BT" Vânzare (alış, dosya günü ile)', () => {
  assert.deepEqual(parseBtUnitsXml(XML, { today: TODAY }), { ok: true, sell: 5.445, buy: 5.255, bnr: null, pageDay: TODAY });
  // Hafta sonu / tatil: dosya en çok 4 gün eski olabilir
  assert.equal(parseBtUnitsXml(XML, { today: '2026-12-13' }).ok, true);
});

test('ayrıştırma: denetim tutmazsa kur YOK (sabit kod); USD / başka alan EUR yerine okunmaz', () => {
  const eur = '<currency name="EUR"><sell><value>5.445</value></sell><buy><value>5.255</value></buy></currency>';
  const cases = [
    ['boş', '', 'EMPTY'],
    ['HTML engel sayfası', '<html><body>Access Denied</body></html>', 'NOT_XML'],
    ['exchangeRates yok', '<?xml version="1.0"?><xml><updateDate name="2026-12-09 10:55:10"/></xml>', 'NOT_XML'],
    ['tarih yok', XML.replace(/<updateDate[^>]*\/>/, ''), 'NO_DATE'],
    ['tarih 5 gün eski', XML.replace('2026-12-09 10:55:10', '2026-12-04 10:55:10'), 'OLD_DATE'],
    ['tarih gelecekte', XML.replace('2026-12-09 10:55:10', '2026-12-10 07:00:00'), 'OLD_DATE'],
    ['EUR yok', XML.replace(eur, ''), 'NO_EUR_ROW'],
    ['EUR iki kez', XML.replace(eur, eur + eur), 'NO_EUR_ROW'],
    ['satış okunamaz', XML.replace('<value>5.445</value>', '<value>5,4x</value>'), 'BAD_NUMBERS'],
    ['satış 0 (yayımlanmamış)', XML.replace(eur, eur.replace('5.445', '0').replace('5.255', '0')), 'BAD_NUMBERS'],
    ['aralık dışı', XML.replace(eur, eur.replace('5.445', '9.445').replace('5.255', '9.255')), 'OUT_OF_RANGE'],
    ['satış ≤ alış', XML.replace(eur, eur.replace('5.445', '5.255').replace('<buy><value>5.255', '<buy><value>5.445')), 'SELL_NOT_ABOVE_BUY'],
    ['fark çok büyük', XML.replace(eur, eur.replace('5.255', '4.555')), 'SPREAD_TOO_WIDE'],
    ['çok büyük', XML + ' '.repeat(70_000), 'TOO_LARGE'],
  ];
  for (const [name, body, code] of cases) assert.deepEqual(parseBtUnitsXml(body, { today: TODAY }), { ok: false, code }, name);
  // USD satırı EUR'dan önce: değeri gelmez
  assert.equal(parseBtUnitsXml(XML, { today: TODAY }).sell, 5.445);
});

test('hata kodlarının hepsinin tr / ro metni var', () => {
  for (const code of BT_AUTO_ERRORS) {
    assert.ok(tr.integrations.fgo.auto.reason[code], `tr ${code}`);
    assert.ok(ro.integrations.fgo.auto.reason[code], `ro ${code}`);
  }
});

// ---------- istek ----------

test('istek: yalnızca sabit adres, yönlendirme yok; hata / büyük gövde sabit koda döner (ham metin yok)', async () => {
  const f = fakeFetch();
  assert.deepEqual(await fetchBtUnitsXml({ fetchImpl: f }), { ok: true, xml: XML });
  assert.equal(f.calls[0].url, BT_UNITS_XML_URL);
  assert.equal(BT_UNITS_XML_URL, 'https://dev.bancatransilvania.ro/unit-exchange.xml');
  assert.equal(f.calls[0].init.redirect, 'error');
  assert.ok(f.calls[0].init.signal, 'zaman aşımı var');
  assert.deepEqual(await fetchBtUnitsXml({ fetchImpl: fakeFetch('Forbidden', { status: 403 }) }), { ok: false, code: 'HTTP_ERROR' });
  assert.deepEqual(await fetchBtUnitsXml({ fetchImpl: fakeFetch('', { throws: true }) }), { ok: false, code: 'FETCH_FAILED' });
  assert.deepEqual(await fetchBtUnitsXml({ fetchImpl: fakeFetch('x'.repeat(70_000)) }), { ok: false, code: 'TOO_LARGE' });
  assert.deepEqual(await fetchBtUnitsXml({ fetchImpl: fakeFetch('x', { headers: { 'content-length': '999999' } }) }), { ok: false, code: 'TOO_LARGE' });
});

// ---------- ne zaman ----------

test('zamanlama: kapalıyken / 07:00\'dan önce istek yok; saat başlayınca bir istek, doğru kur gelince o saat için bir daha yok', async () => {
  const off = fakeDb();
  const f0 = fakeFetch();
  assert.deepEqual(await btPullTick(off, { now: at(TODAY, '07:00'), timeZone: TZ, writeAudit, fetchImpl: f0 }), { pulled: false });
  assert.equal(f0.calls.length, 0, 'otomatik okuma kapalı');

  const db = fakeDb(ON);
  const f = fakeFetch();
  assert.deepEqual(await btPullTick(db, { now: at(TODAY, '06:59'), timeZone: TZ, writeAudit, fetchImpl: f }), { pulled: false });
  const r = await btPullTick(db, { now: at(TODAY, '07:00'), timeZone: TZ, writeAudit, fetchImpl: f });
  assert.deepEqual(r, { pulled: true, slot: '07:00', ok: true, rate: 5.445, applied: true });
  for (const hm of ['07:01', '07:30', '08:30', '12:29']) await btPullTick(db, { now: at(TODAY, hm), timeZone: TZ, writeAudit, fetchImpl: f });
  assert.equal(f.calls.length, 1, '07:00 tamamlandı');
  // 12:30 ve 15:00: birer istek daha
  await btPullTick(db, { now: at(TODAY, '12:30'), timeZone: TZ, writeAudit, fetchImpl: f });
  await btPullTick(db, { now: at(TODAY, '13:00'), timeZone: TZ, writeAudit, fetchImpl: f });
  await btPullTick(db, { now: at(TODAY, '15:00'), timeZone: TZ, writeAudit, fetchImpl: f });
  assert.equal(f.calls.length, 3);

  // Yazılan kayıt: elle girilenle aynı kayıt, kaynak AUTO → çözücü BT_AUTO
  const d = await getDailyRate(db);
  assert.equal(d.rate, 5.445);
  assert.equal(d.source, 'AUTO');
  assert.deepEqual(await btRateFor(db, TODAY), { rate: 5.445, source: 'BT_AUTO', sourceDay: TODAY });
  assert.equal(db.audits.filter((a) => a.action === 'FX_DAILY_RATE_AUTO').length, 1, 'aynı kur yeniden yazılmaz');
  assert.equal(db.settings.get('fx.btAuto').last.via, 'XML');
});

test('zamanlama: hata olunca en sık 10 dakikada bir yeniden dener; pencere bitince bugün kur varsa durur', async () => {
  const db = fakeDb(ON);
  const bad = fakeFetch('Forbidden', { status: 403 });
  assert.deepEqual(await btPullTick(db, { now: at(TODAY, '07:00'), timeZone: TZ, writeAudit, fetchImpl: bad }), { pulled: true, slot: '07:00', ok: false, code: 'HTTP_ERROR' });
  for (const hm of ['07:01', '07:05', '07:09']) await btPullTick(db, { now: at(TODAY, hm), timeZone: TZ, writeAudit, fetchImpl: bad });
  assert.equal(bad.calls.length, 1);
  await btPullTick(db, { now: at(TODAY, '07:10'), timeZone: TZ, writeAudit, fetchImpl: bad });
  assert.equal(bad.calls.length, 2);
  // Hata kaydı: sabit kod, ham metin yok
  const st = db.settings.get('fx.btAuto');
  assert.equal(st.lastError.code, 'HTTP_ERROR');
  assert.equal(st.lastError.via, 'XML');
  assert.ok(!JSON.stringify(st).includes('Forbidden'));
  // Pencere bitti, bugün kur yok → denemeye devam (10 dakikada bir)
  assert.deepEqual(await btPullDue(db, { now: at(TODAY, '08:30'), timeZone: TZ }), { pull: true, key: `${TODAY}@07:00`, day: TODAY, slot: '07:00' });
  // Pencere bitti, bugün elle kur girildi → istek yok
  await saveDailyRate(db, { day: TODAY, rate: 5.44 }, { id: 'u-admin' }, writeAudit);
  assert.deepEqual(await btPullDue(db, { now: at(TODAY, '08:30'), timeZone: TZ }), { pull: false });
});

test('bilgisayardan gelen sayfa o saati tamamladıysa sunucu istemez (iki yol birlikte çalışır)', async () => {
  const day = '2026-11-26'; // sayfa kopyasının günü
  const db = fakeDb(ON);
  await applyBtPage(db, { html: PAGE, now: at(day, '07:02'), timeZone: TZ, writeAudit });
  const f = fakeFetch();
  assert.deepEqual(await btPullTick(db, { now: at(day, '07:03'), timeZone: TZ, writeAudit, fetchImpl: f }), { pulled: false });
  assert.equal(f.calls.length, 0);
});

// ---------- ortak kurallar ----------

test('elle girilen kur önceliklidir: dosya okunur ama kur değişmez', async () => {
  const db = fakeDb(ON);
  await saveDailyRate(db, { day: TODAY, rate: 5.44 }, { id: 'u-admin' }, writeAudit);
  const r = await btPullTick(db, { now: at(TODAY, '07:00'), timeZone: TZ, writeAudit, fetchImpl: fakeFetch() });
  assert.deepEqual(r, { pulled: true, slot: '07:00', ok: true, rate: 5.445, applied: false });
  assert.deepEqual(await getDailyRate(db), { day: TODAY, rate: 5.44 });
});

test('kabul edilmeyen dosya hiçbir şey yazmaz; gözetim yine bildirir', async () => {
  const db = fakeDb(ON);
  const f = fakeFetch('<html>Access Denied</html>');
  assert.deepEqual(await btPullTick(db, { now: at(TODAY, '07:00'), timeZone: TZ, writeAudit, fetchImpl: f }), { pulled: true, slot: '07:00', ok: false, code: 'NOT_XML' });
  assert.equal(await getDailyRate(db), null);
  assert.equal(db.audits.length, 0);
  assert.deepEqual(await btAutoWatchTick(db, { now: at(TODAY, '08:01'), timeZone: TZ }), { alerted: true, slot: '07:00' });
  assert.equal(db.notes[0].type, 'FX_AUTO_FAILED');
});

test('applyBtXml: çekme hata kodu da sabit kod olarak kaydedilir', async () => {
  const db = fakeDb(ON);
  assert.deepEqual(await applyBtXml(db, { fetchCode: 'FETCH_FAILED', now: at(TODAY, '12:31'), timeZone: TZ, writeAudit }), { ok: false, code: 'FETCH_FAILED' });
  assert.equal(db.settings.get('fx.btAuto').slots[`${TODAY}@12:30`].code, 'FETCH_FAILED');
});

// ---------- yapı ----------

test('yapı: BT\'ye yalnızca bt-pull.js istek atar, sabit adrese; işçi çeker; exchange.xml belge kuru olmaz', () => {
  const strip = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  const pull = strip('../server/fx/bt-pull.js');
  assert.equal((pull.match(/\bfetchImpl\(/g) ?? []).length, 1, 'tek istek');
  assert.ok(pull.includes('fetchImpl(BT_UNITS_XML_URL,'), 'yalnızca sabit adres');
  assert.ok(!/exchange\.xml/.test(pull.replace('unit-exchange.xml', '')), 'exchange.xml istenmez');
  assert.ok(!/\bfetch\(/.test(strip('../server/fx/bt-auto.js')), 'bt-auto.js ağa çıkmaz');
  const worker = strip('../scripts/worker.mjs');
  assert.ok(worker.includes('await btPullTick(db, { now: new Date(), timeZone, writeAudit, log })'));
  assert.ok(worker.includes('await btAutoWatchTick(db,'));
  // Belge kuru yalnızca çözücüden (btRateFor); çözücü BT'ye istek atmaz
  const resolve = strip('../server/fx/resolve.js');
  assert.ok(!/bt-pull|fetchBtUnitsXml|fetchBtEurSell/.test(resolve));
});
