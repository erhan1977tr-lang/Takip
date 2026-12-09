// Günün BT kurunun OTOMATİK alınması (4.2.30, ürün sahibinin talimatı 26.11.2026).
//
// Kaynak: BT web sayfası https://www.bancatransilvania.ro/curs-valutar — varsayılan sekme "În unitățile BT"dir ve tablo
// sayfada HTML olarak durur (div tablo `.bt-exhange-rate-table`): başlık "… efectuate în unitățile BT.", "Actualizare:
// GG-AA-YYYY", satır EUR | Curs BNR | Cumpărare | Vânzare. Belgeye giren değer EUR satırının VÂNZARE hücresidir. Ekran resmi +
// yazı tanıma yerine sayfanın kendi metni okunur: rakam birebir gelir.
//
// Kim okur: BT (Akamai) sunucumuzun IPv4 ve IPv6 adresini engelliyor (26.11.2026: "Acces blocat", HTTP 403). Bu yüzden sayfayı
// ürün sahibinin bilgisayarındaki zamanlanmış görev (deploy/bt-kur/) 07:00, 12:30, 15:00'te alır ve olduğu gibi
// POST /kur/bt'ye gönderir (gizli anahtarla). Bütün doğrulama burada, sunucuda yapılır; görev hiçbir şeye karar vermez.
// 4.9.0: BT aynı kurları sunucular için açık bir dosyada da yayımlıyor (unit-exchange.xml); sunucu onu aynı saatlerde
// kendisi çeker (server/fx/bt-pull.js — tek ağ isteği orada). İki yol aynı kurala yazar (applyReading); hangisi önce doğru
// kuru getirirse o saat tamamlanır. Bu dosya ağa çıkmaz.
//
// Ne yapar, ne yapmaz:
//   - Kur, yöneticinin elle girdiği "Günün BT kuru" ile AYNI kayda (IntegrationSetting 'fx.daily') yazılır, kaynağı AUTO.
//     Çözücü (server/fx/resolve.js), belge hesabı, kesilmiş belgelerin kur kaydı DEĞİŞMEZ; BNR müşterilerine dokunulmaz.
//   - Yöneticinin o gün elle girdiği kur önceliklidir: otomatik kur onu ezmez.
//   - Her doğrulama tutmalıdır; biri tutmazsa HİÇBİR ŞEY yazılmaz. Başka kaynağa sessizce geçilmez.
//   - Gözetim (işçi): bir okuma saatinin bir saatlik penceresi bitti, o saat için kur gelmedi ve bugün hiç kur yoksa
//     yöneticilere uygulama içi bildirim (gün + saat başına bir kez). Yedek kural (son doğru kur ≤ 3 gün): server/fx/bt.js.
import crypto from 'node:crypto';
import { FX_AUTO_ON_KEY, FX_MAX, FX_MIN, getDailyRate, saveDailyRate } from './bt.js';
import { notifyStaff } from '../notifications/inapp.js';

export const BT_PAGE_URL = 'https://www.bancatransilvania.ro/curs-valutar';
/** Okuma saatleri (Europe/Bucharest) */
export const BT_AUTO_SLOTS = /** @type {const} */ (['07:00', '12:30', '15:00']);
/** Bir saatin penceresi: görev bu sürede yeniden dener; bitince gözetim bakar */
export const BT_AUTO_WINDOW_MS = 60 * 60_000;
/** Sunucunun dosyayı yeniden çekmeden önce beklediği süre (yalnızca o saatin kuru gelmediyse) */
export const BT_PULL_RETRY_MS = 10 * 60_000;
/** Vânzare, BNR kurundan bu orandan fazla sapamaz (yanlış hücreyi okumaya karşı; BT farkı ~%2) */
export const BT_MAX_BNR_GAP = 0.06;
/** Sayfadaki "Actualizare" tarihi en çok bu kadar gün eski olabilir (hafta sonu / tatil) */
export const BT_MAX_PAGE_AGE_DAYS = 4;
export const BT_AUTO_STATE_KEY = 'fx.btAuto';
/** Kaynak işareti ('fx.daily' kaydında) */
export const BT_AUTO_SOURCE = 'AUTO';
/** Gönderilen sayfanın üst sınırı (bugün ~256 KB; vekil sunucunun genel sınırı 2 MB) */
export const BT_PAGE_MAX_BYTES = 1_900_000;

/** Sonucun sabit kodları (ekranda tr / ro metne çevrilir; gönderilen metin saklanmaz) */
export const BT_AUTO_ERRORS = /** @type {const} */ ([
  'NOT_UNITS_TAB', 'NO_TABLE', 'NO_DATE', 'OLD_DATE', 'NO_EUR_ROW', 'BAD_NUMBERS', 'SELL_NOT_ABOVE_BUY', 'FAR_FROM_BNR',
  'OUT_OF_RANGE', 'TOO_LARGE', 'EMPTY',
  // 4.9.0 — sunucunun kendisi çektiği BT dosyası (unit-exchange.xml, server/fx/bt-pull.js)
  'NOT_XML', 'SPREAD_TOO_WIDE', 'HTTP_ERROR', 'FETCH_FAILED',
]);

// 4.9.0 (ürün sahibinin talimatı 09.12.2026): BT, "În unitățile BT" kurlarını sunucular için açık bir dosyada yayımladığını
// yazdı (https://dev.bancatransilvania.ro/unit-exchange.xml; developer-support). 09.12.2026'da sayfayla yan yana karşılaştırıldı:
// EUR Vânzare 5,4450 = dosyadaki EUR <sell> 5.445 (USD / GBP / CHF / CAD da aynı). Canlı sunucu dosyaya erişiyor (HTTP 200).
// exchange.xml ("În cont" kurları) FARKLIDIR ve bu politikada hiçbir zaman kullanılmaz.
export const BT_UNITS_XML_URL = 'https://dev.bancatransilvania.ro/unit-exchange.xml';
/** Dosyanın üst sınırı (bugün ~1 KB) */
export const BT_XML_MAX_BYTES = 64_000;
/** Satış / alış farkı bu orandan büyük olamaz (yanlış alanı okumaya karşı; BT farkı ~%3,6). BNR sütunu dosyada yoktur. */
export const BT_MAX_SPREAD = 0.08;

// ---------- ayrıştırma (saf) ----------

const decode = (s) => String(s)
  .replace(/&nbsp;/g, ' ').replace(/&#259;|&abreve;/g, 'ă').replace(/&#539;|&#355;/g, 'ț').replace(/&#537;|&#351;/g, 'ș')
  .replace(/&amp;/g, '&');
const textOf = (h) => decode(String(h).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** "în unitățile BT" (ț / ţ / t, ă / a, büyük-küçük harf) */
const UNITS_TEXT = /unit[ăa][țţt]ile\s+BT/i;
const NUM = /^\d{1,2}[.,]\d{2,6}$/;
const toNum = (s) => (NUM.test(s) ? Number(s.replace(',', '.')) : NaN);

/** Takvim günü farkı (b − a), YYYY-AA-GG */
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * BT kur sayfasından "În unitățile BT" EUR satırı. Hata fırlatmaz.
 * @param {string} html
 * @param {{ today: string }} o  bugün (YYYY-AA-GG, Bükreş)
 * @returns {{ ok: true, sell: number, buy: number, bnr: number, pageDay: string } | { ok: false, code: typeof BT_AUTO_ERRORS[number] }}
 */
export function parseBtUnitsPage(html, { today }) {
  const s = String(html ?? '');
  if (!s.trim()) return { ok: false, code: 'EMPTY' };
  if (s.length > BT_PAGE_MAX_BYTES) return { ok: false, code: 'TOO_LARGE' };
  // 1) Seçili sekme "În unitățile BT" olmalı (sayfanın varsayılanı; değişirse başka bir tablo okunmaz)
  const opt = /<option\b[^>]*\bvalue="in-unitatile-bt"[^>]*>/i.exec(s);
  if (!opt || !/\sselected\b/i.test(opt[0])) return { ok: false, code: 'NOT_UNITS_TAB' };
  // 2) Tablo: `.bt-exhange-rate-table` (sitedeki yazım: "exhange"), başlığı "în unitățile BT"
  const start = s.search(/class="bt-exhange-rate-table"/);
  if (start < 0) return { ok: false, code: 'NO_TABLE' };
  // Tablo "Vezi toate monedele" düğmesinden (ya da bölüm sonundan) önce biter; çeviricideki EUR buraya girmez
  const ends = [s.indexOf('bt-exhange-rate-table-actions', start), s.indexOf('</section>', start)].filter((i) => i > start);
  const table = s.slice(start, ends.length ? Math.min(...ends) : start + 60_000);
  const header = /class="bt-exhange-rate-table-header"[^>]*>([\s\S]{0,600}?)<\/div>/.exec(table);
  if (!header || !UNITS_TEXT.test(textOf(header[1]))) return { ok: false, code: 'NOT_UNITS_TAB' };
  // 3) Güncelleme tarihi: bugün ya da en çok BT_MAX_PAGE_AGE_DAYS gün önce (gelecek tarih kabul edilmez)
  const dm = /Actualizare:\s*(\d{2})[-.](\d{2})[-.](\d{4})/.exec(textOf(table));
  if (!dm) return { ok: false, code: 'NO_DATE' };
  const pageDay = `${dm[3]}-${dm[2]}-${dm[1]}`;
  const age = dayDiff(pageDay, today);
  if (!Number.isFinite(age) || age < 0 || age > BT_MAX_PAGE_AGE_DAYS) return { ok: false, code: 'OLD_DATE' };
  // 4) Sütun sırası başlık satırından doğrulanır: Valuta | Curs BNR | Cumpărare | Vânzare
  const heading = /bt-exhange-rate-table-body-row-heading">([\s\S]*?)<\/div><\/div>/.exec(table);
  const cols = heading ? [...`${heading[1]}<`.matchAll(/-row-cell">([^<]*)</g)].map((c) => textOf(c[1]).toLowerCase()) : [];
  if (cols.length !== 4 || !/bnr/.test(cols[1]) || !/cump/.test(cols[2]) || !/v[âa]nz/.test(cols[3])) return { ok: false, code: 'NO_TABLE' };
  // 5) EUR satırı: para birimi hücresi tam "EUR"; aynı satırdaki (sonraki satır başlangıcına kadar) sayı hücreleri
  const i = table.search(/table-body-row-cell-currency-text">\s*EUR\s*</);
  if (i < 0) return { ok: false, code: 'NO_EUR_ROW' };
  const next = table.indexOf('class="bt-exhange-rate-table-body-row"', i);
  const rest = table.slice(i, next > i ? next : undefined);
  const cells = [...rest.matchAll(/<div class="bt-exhange-rate-table-body-row-cell">([^<]*)<\/div>/g)].map((c) => textOf(c[1]).replace(/\s/g, ''));
  if (cells.length !== 3) return { ok: false, code: 'BAD_NUMBERS' };
  const [bnr, buy, sell] = cells.map(toNum);
  if (![bnr, buy, sell].every(Number.isFinite)) return { ok: false, code: 'BAD_NUMBERS' };
  if (![bnr, buy, sell].every((n) => n >= FX_MIN && n <= FX_MAX)) return { ok: false, code: 'OUT_OF_RANGE' };
  if (!(sell > buy)) return { ok: false, code: 'SELL_NOT_ABOVE_BUY' };
  if (Math.abs(sell / bnr - 1) > BT_MAX_BNR_GAP) return { ok: false, code: 'FAR_FROM_BNR' };
  const r4 = (n) => Math.round(n * 10_000) / 10_000;
  return { ok: true, sell: r4(sell), buy: r4(buy), bnr: r4(bnr), pageDay };
}

/**
 * BT'nin "În unitățile BT" dosyası (unit-exchange.xml): <xml><updateDate name="YYYY-AA-GG SS:DD:ss"/><exchangeRates>
 * <currency name="EUR"><sell><value>5.445</value></sell><buy><value>5.255</value></buy></currency>…. Hata fırlatmaz.
 * Sayfayla aynı denetimler (tarih ≤ BT_MAX_PAGE_AGE_DAYS gün, makul aralık, satış > alış); BNR sütunu dosyada olmadığı için
 * BNR yakınlığı yerine satış / alış farkı denetlenir. Sonuç parseBtUnitsPage ile aynı biçimdedir (bnr: null).
 * @param {string} xml
 * @param {{ today: string }} o  bugün (YYYY-AA-GG, Bükreş)
 * @returns {{ ok: true, sell: number, buy: number, bnr: null, pageDay: string } | { ok: false, code: typeof BT_AUTO_ERRORS[number] }}
 */
export function parseBtUnitsXml(xml, { today }) {
  const s = String(xml ?? '');
  if (!s.trim()) return { ok: false, code: 'EMPTY' };
  if (s.length > BT_XML_MAX_BYTES) return { ok: false, code: 'TOO_LARGE' };
  const open = s.indexOf('<exchangeRates>');
  const close = s.indexOf('</exchangeRates>');
  if (!/^\s*(<\?xml[^>]*\?>\s*)?<xml>/.test(s) || open < 0 || close < open) return { ok: false, code: 'NOT_XML' };
  const dm = /<updateDate\s+name="(\d{4})-(\d{2})-(\d{2})(?:\s+\d{2}:\d{2}(?::\d{2})?)?"\s*\/>/.exec(s.slice(0, open));
  if (!dm) return { ok: false, code: 'NO_DATE' };
  const pageDay = `${dm[1]}-${dm[2]}-${dm[3]}`;
  const age = dayDiff(pageDay, today);
  if (!Number.isFinite(age) || age < 0 || age > BT_MAX_PAGE_AGE_DAYS) return { ok: false, code: 'OLD_DATE' };
  const body = s.slice(open, close);
  const rows = [...body.matchAll(/<currency\s+name="EUR"\s*>([\s\S]{0,400}?)<\/currency>/g)];
  if (rows.length !== 1) return { ok: false, code: 'NO_EUR_ROW' };
  const val = (tag) => {
    const m = [...rows[0][1].matchAll(new RegExp(`<${tag}>\\s*<value>\\s*([^<\\s]*)\\s*</value>\\s*</${tag}>`, 'g'))];
    return m.length === 1 ? toNum(m[0][1]) : NaN;
  };
  const sell = val('sell');
  const buy = val('buy');
  if (![sell, buy].every(Number.isFinite)) return { ok: false, code: 'BAD_NUMBERS' };
  if (![sell, buy].every((n) => n >= FX_MIN && n <= FX_MAX)) return { ok: false, code: 'OUT_OF_RANGE' };
  if (!(sell > buy)) return { ok: false, code: 'SELL_NOT_ABOVE_BUY' };
  if (sell / buy - 1 > BT_MAX_SPREAD) return { ok: false, code: 'SPREAD_TOO_WIDE' };
  const r4 = (n) => Math.round(n * 10_000) / 10_000;
  return { ok: true, sell: r4(sell), buy: r4(buy), bnr: null, pageDay };
}

// ---------- saat (saf) ----------

/** Yerel gün ve günün dakikası */
export function localClock(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const slotMinutes = (slot) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3));
const WINDOW_MIN = BT_AUTO_WINDOW_MS / 60_000;

/**
 * Gelen bir sayfanın ait olduğu okuma saati: başlamış olan en son saat (07:00'dan önce → null).
 * Bilgisayar geç açılırsa (ör. 08:40) sayfa yine 07:00'a sayılır.
 * @returns {string | null}
 */
export function slotFor(now, timeZone) {
  const { minutes } = localClock(now, timeZone);
  return [...BT_AUTO_SLOTS].reverse().find((s) => minutes >= slotMinutes(s)) ?? null;
}

/**
 * Penceresi biten en son okuma saati (gözetim için; yoksa null).
 * @returns {{ key: string, slot: string, day: string } | null}
 */
export function endedSlot(now, timeZone) {
  const { day, minutes } = localClock(now, timeZone);
  const slot = [...BT_AUTO_SLOTS].reverse().find((s) => minutes >= slotMinutes(s) + WINDOW_MIN);
  return slot ? { key: `${day}@${slot}`, slot, day } : null;
}

// ---------- anahtar ----------

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

/** Yeni gizli anahtar (yalnızca bir kez gösterilir; veritabanında yalnızca özeti durur) */
export const newBtToken = () => `btk_${crypto.randomBytes(32).toString('base64url')}`;

/**
 * Otomatik kur ayarı: açık mı, anahtar var mı. Anahtarın kendisi hiçbir zaman saklanmaz / döndürülmez.
 * @returns {Promise<{ enabled: boolean, hasToken: boolean, tokenSetAt: string | null, tokenHash: string | null }>}
 */
export async function getBtAutoSettings(db) {
  const row = await db.integrationSetting.findUnique({ where: { key: FX_AUTO_ON_KEY } });
  const v = row?.value && typeof row.value === 'object' ? row.value : {};
  const tokenHash = typeof v.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(v.tokenHash) ? v.tokenHash : null;
  return { enabled: v.enabled === true, hasToken: tokenHash != null, tokenSetAt: typeof v.tokenSetAt === 'string' ? v.tokenSetAt : null, tokenHash };
}

/**
 * Açık / kapalı ve (istenirse) yeni anahtar. Yeni anahtar yalnızca dönüş değerinde bir kez verilir.
 * @param {any} db @param {{ enabled: boolean, rotate?: boolean }} o @param {{ id: string }} actor
 * @returns {Promise<{ token: string | null }>}
 */
export async function saveBtAutoSettings(db, { enabled, rotate = false }, actor, writeAudit, now = new Date()) {
  const cur = await getBtAutoSettings(db);
  const token = rotate ? newBtToken() : null;
  const value = {
    enabled: enabled === true,
    tokenHash: token ? sha256(token) : cur.tokenHash,
    tokenSetAt: token ? now.toISOString() : cur.tokenSetAt,
  };
  await db.$transaction(async (tx) => {
    await tx.integrationSetting.upsert({ where: { key: FX_AUTO_ON_KEY }, create: { key: FX_AUTO_ON_KEY, value, updatedById: actor.id }, update: { value, updatedById: actor.id } });
    // Denetim kaydında anahtar ya da özeti yer almaz
    await writeAudit(tx, { action: 'FX_AUTO_SETTING', entityType: 'IntegrationSetting', entityId: FX_AUTO_ON_KEY, userId: actor.id, details: { enabled: value.enabled, tokenRotated: Boolean(token) } }, actor);
  });
  return { token };
}

/** Gelen anahtar kayıtlı olanla aynı mı (sabit süreli karşılaştırma) */
export function tokenMatches(given, tokenHash) {
  if (typeof given !== 'string' || !given.startsWith('btk_') || given.length > 200 || !tokenHash) return false;
  const a = Buffer.from(sha256(given), 'hex');
  const b = Buffer.from(tokenHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- durum ----------

async function readState(db) {
  const row = await db.integrationSetting.findUnique({ where: { key: BT_AUTO_STATE_KEY } });
  const v = row?.value && typeof row.value === 'object' ? row.value : {};
  return { slots: v.slots && typeof v.slots === 'object' ? v.slots : {}, last: v.last ?? null, lastError: v.lastError ?? null };
}
async function writeState(db, state, day) {
  // Yalnızca bugünün ve dünün saatleri tutulur (kayıt büyümez)
  const slots = Object.fromEntries(Object.entries(state.slots).filter(([k]) => dayDiff(k.slice(0, 10), day) <= 1));
  const value = { ...state, slots };
  await db.integrationSetting.upsert({ where: { key: BT_AUTO_STATE_KEY }, create: { key: BT_AUTO_STATE_KEY, value }, update: { value } });
}

/** Ekran için son durum */
export const getBtAutoState = (db) => readState(db);

// ---------- gelen sayfa ----------

/**
 * Ayrıştırılmış (ya da reddedilmiş) okumayı kaydeder — iki yolun ORTAK kuralı: bilgisayardan gelen sayfa (applyBtPage) ve
 * sunucunun çektiği dosya (applyBtXml, 4.9.0). Yöneticinin bugün elle girdiği kur önceliklidir; aynı kur yeniden yazılmaz.
 * @param {any} db
 * @param {{ r: ReturnType<typeof parseBtUnitsPage> | ReturnType<typeof parseBtUnitsXml> | { ok: false, code: string }, via: 'PAGE' | 'XML', now: Date, timeZone: string, writeAudit: Function }} o
 * @returns {Promise<{ ok: true, rate: number, applied: boolean, reason?: 'MANUAL' | 'SAME' } | { ok: false, code: string }>}
 */
async function applyReading(db, { r, via, now, timeZone, writeAudit }) {
  const { day } = localClock(now, timeZone);
  const slot = slotFor(now, timeZone);
  const key = slot ? `${day}@${slot}` : null;
  const state = await readState(db);
  if (!r.ok) {
    state.lastError = { code: r.code, day, slot, at: now.toISOString(), via };
    if (key) state.slots[key] = { ...(state.slots[key] ?? {}), lastAt: now.toISOString(), code: r.code };
    await writeState(db, state, day);
    return { ok: false, code: r.code };
  }
  const current = await getDailyRate(db);
  let applied = false;
  let reason;
  if (current && current.day === day && current.source !== BT_AUTO_SOURCE) {
    reason = 'MANUAL'; // yöneticinin bugün elle girdiği kur önceliklidir
  } else if (current && current.day === day && current.rate === r.sell) {
    reason = 'SAME';
  } else {
    await saveDailyRate(db, { day, rate: r.sell, source: BT_AUTO_SOURCE, at: now.toISOString(), slot: slot ?? 'erken', pageDay: r.pageDay }, null, writeAudit);
    applied = true;
  }
  state.last = { rate: r.sell, buy: r.buy, bnr: r.bnr, pageDay: r.pageDay, day, slot, at: now.toISOString(), applied, reason: reason ?? null, via };
  state.lastError = null;
  if (key) state.slots[key] = { ...(state.slots[key] ?? {}), lastAt: now.toISOString(), ok: true, rate: r.sell, code: null };
  await writeState(db, state, day);
  return { ok: true, rate: r.sell, applied, ...(reason ? { reason } : {}) };
}

/**
 * Bilgisayardaki görevin gönderdiği BT sayfasını işler (anahtar ve "açık" çağıranda doğrulanmıştır).
 * @param {any} db
 * @param {{ html: string, now?: Date, timeZone: string, writeAudit: Function }} o
 */
export async function applyBtPage(db, { html, now = new Date(), timeZone, writeAudit }) {
  const r = parseBtUnitsPage(html, { today: localClock(now, timeZone).day });
  return applyReading(db, { r, via: 'PAGE', now, timeZone, writeAudit });
}

/**
 * Sunucunun çektiği BT dosyasını (unit-exchange.xml) işler — ya da çekme hatasını (fetchCode) kaydeder. Ağ isteği burada
 * değil, server/fx/bt-pull.js'tedir.
 * @param {any} db
 * @param {{ xml?: string, fetchCode?: 'HTTP_ERROR' | 'FETCH_FAILED' | 'TOO_LARGE', now?: Date, timeZone: string, writeAudit: Function }} o
 */
export async function applyBtXml(db, { xml, fetchCode, now = new Date(), timeZone, writeAudit }) {
  const r = fetchCode ? { ok: false, code: fetchCode } : parseBtUnitsXml(xml ?? '', { today: localClock(now, timeZone).day });
  return applyReading(db, { r, via: 'XML', now, timeZone, writeAudit });
}

/**
 * Sunucu bu okuma saati için dosyayı şimdi çekmeli mi (saf karar; server/fx/bt-pull.js çağırır).
 * Otomatik okuma açık + bir okuma saati başlamış + o saat için doğru kur henüz gelmemiş (sayfa ya da dosya) + son
 * denemeden bu yana en az BT_PULL_RETRY_MS geçmiş + (saatin penceresi sürüyor YA DA bugün hiç kur yok). Böylece başarılı
 * okumadan sonra istek atılmaz; hata durumunda saatte en çok 6 istek.
 * @returns {Promise<{ pull: false } | { pull: true, key: string, day: string, slot: string }>}
 */
export async function btPullDue(db, { now, timeZone }) {
  const settings = await getBtAutoSettings(db);
  if (!settings.enabled) return { pull: false };
  const { day, minutes } = localClock(now, timeZone);
  const slot = slotFor(now, timeZone);
  if (!slot) return { pull: false };
  const key = `${day}@${slot}`;
  const state = await readState(db);
  const s = state.slots[key] ?? {};
  if (s.ok) return { pull: false };
  const last = Date.parse(s.pullAt ?? '');
  if (Number.isFinite(last) && now.getTime() - last < BT_PULL_RETRY_MS && now.getTime() >= last) return { pull: false };
  const inWindow = minutes < slotMinutes(slot) + WINDOW_MIN;
  if (!inWindow) {
    const current = await getDailyRate(db);
    if (current && current.day === day) return { pull: false };
  }
  return { pull: true, key, day, slot };
}

/** Çekme denemesinin zamanını kaydeder (yeniden deneme aralığı için; istekten ÖNCE yazılır) */
export async function markBtPull(db, { key, day, now }) {
  const state = await readState(db);
  state.slots[key] = { ...(state.slots[key] ?? {}), pullAt: now.toISOString() };
  await writeState(db, state, day);
}

// ---------- gözetim (işçi) ----------

/**
 * İşçi her turda çağırır; yalnızca veritabanı (dış istek yok). Otomatik kur açıkken penceresi biten en son okuma saati için
 * kur gelmediyse ve bugün hiç kur yoksa yöneticilere bir kez bildirim gider.
 * @param {any} db @param {{ now?: Date, timeZone: string, log?: (...a: unknown[]) => void }} o
 * @returns {Promise<{ alerted: boolean, slot?: string }>}
 */
export async function btAutoWatchTick(db, { now = new Date(), timeZone, log = () => {} }) {
  const settings = await getBtAutoSettings(db);
  if (!settings.enabled) return { alerted: false };
  const ended = endedSlot(now, timeZone);
  if (!ended) return { alerted: false };
  const state = await readState(db);
  const s = state.slots[ended.key] ?? {};
  if (s.ok || s.alerted) return { alerted: false };
  const current = await getDailyRate(db);
  if (current && current.day === ended.day) return { alerted: false };
  state.slots[ended.key] = { ...s, alerted: true };
  await writeState(db, state, ended.day);
  await notifyStaff(db, {
    audience: 'admin', key: `fx-auto:${ended.key}`, type: 'FX_AUTO_FAILED', params: { day: ended.day, ref: ended.slot },
    link: '/admin/entegrasyonlar#kur',
  }).catch(() => 0);
  log(`BT kuru ${ended.slot} okumasında gelmedi; yöneticilere bildirildi`);
  return { alerted: true, slot: ended.slot };
}
