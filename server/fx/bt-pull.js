// Günün BT kurunu sunucunun KENDİSİ çeker (4.9.0, ürün sahibinin talimatı 09.12.2026).
//
// BT, "În unitățile BT" kurlarını sunucular için açık bir dosyada yayımlıyor: https://dev.bancatransilvania.ro/unit-exchange.xml
// (bancatransilvania.ro → Developer Support; BT'nin 09.12.2026 tarihli yanıtı: "fără restricții"). Web sayfası sunucumuzu
// engelliyor, bu dosya engellemiyor (canlı sunucuda HTTP 200 ve `takip kur` ile 5.445 doğrulandı).
//
// Bu dosya BT'ye istek atan TEK yerdir ve yalnızca sabit BT_UNITS_XML_URL adresine gider (adres ayar / istek ile değişmez).
// Ne zaman: işçi her dakika btPullTick'i çağırır; karar btPullDue'dadır (server/fx/bt-auto.js) — otomatik okuma açıkken
// 07:00 / 12:30 / 15:00 saatleri başlayınca, o saatin kuru gelmediyse, en sık 10 dakikada bir. Doğru kur gelince o saat için
// bir daha istenmez (BT gereksiz trafik istemiyor). Bilgisayardaki görevin sayfa gönderme yolu (POST /kur/bt) aynen çalışır;
// hangisi önce doğru kuru getirirse o saat tamamlanır. Kayıt, denetimler, "elle girilen kur önceliklidir" ve yedek kural
// (son doğru kur ≤ 3 gün) ortaktır: server/fx/bt-auto.js → applyBtXml.
import { BT_UNITS_XML_URL, BT_XML_MAX_BYTES, applyBtXml, btPullDue, markBtPull } from './bt-auto.js';

// `takip kur` ile canlı sunucuda denenen başlıklar (server/fx/bt.js ile aynı)
const HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5',
  'accept-language': 'ro-RO,ro;q=0.9,en;q=0.8',
  'cache-control': 'no-cache',
};
export const BT_PULL_TIMEOUT_MS = 15_000;

/**
 * Dosyayı ister. Hata fırlatmaz; ham hata metni döndürmez (yalnızca sabit kod).
 * @returns {Promise<{ ok: true, xml: string } | { ok: false, code: 'HTTP_ERROR' | 'FETCH_FAILED' | 'TOO_LARGE' }>}
 */
export async function fetchBtUnitsXml({ fetchImpl = fetch, timeoutMs = BT_PULL_TIMEOUT_MS } = {}) {
  try {
    const res = await fetchImpl(BT_UNITS_XML_URL, { signal: AbortSignal.timeout(timeoutMs), headers: HEADERS, redirect: 'error' });
    if (!res.ok) return { ok: false, code: 'HTTP_ERROR' };
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > BT_XML_MAX_BYTES) return { ok: false, code: 'TOO_LARGE' };
    // Gövde akış olarak, sınırı geçince kesilerek okunur
    const reader = res.body?.getReader?.();
    if (!reader) {
      const text = await res.text();
      return text.length > BT_XML_MAX_BYTES ? { ok: false, code: 'TOO_LARGE' } : { ok: true, xml: text };
    }
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BT_XML_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, code: 'TOO_LARGE' };
      }
      chunks.push(value);
    }
    return { ok: true, xml: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8') };
  } catch {
    return { ok: false, code: 'FETCH_FAILED' };
  }
}

/**
 * İşçi her turda çağırır. Gerekmiyorsa ağa çıkmaz.
 * @param {any} db
 * @param {{ now?: Date, timeZone: string, writeAudit: Function, fetchImpl?: typeof fetch, log?: (...a: unknown[]) => void }} o
 * @returns {Promise<{ pulled: false } | { pulled: true, slot: string, ok: boolean, rate?: number, applied?: boolean, code?: string }>}
 */
export async function btPullTick(db, { now = new Date(), timeZone, writeAudit, fetchImpl = fetch, log = () => {} }) {
  const due = await btPullDue(db, { now, timeZone });
  if (!due.pull) return { pulled: false };
  await markBtPull(db, { key: due.key, day: due.day, now });
  const f = await fetchBtUnitsXml({ fetchImpl });
  const r = f.ok
    ? await applyBtXml(db, { xml: f.xml, now, timeZone, writeAudit })
    : await applyBtXml(db, { fetchCode: f.code, now, timeZone, writeAudit });
  if (r.ok) log(`BT kuru (${due.slot}) sunucudan okundu: ${r.rate.toFixed(4)}${r.applied ? '' : ` (yazılmadı: ${r.reason})`}`);
  else log(`BT kuru (${due.slot}) sunucudan okunamadı: ${r.code}`);
  return r.ok ? { pulled: true, slot: due.slot, ok: true, rate: r.rate, applied: r.applied } : { pulled: true, slot: due.slot, ok: false, code: r.code };
}
