'use client';

import { useActionState, useRef, useState } from 'react';
import type { Dict } from '@/lib/i18n';
import { rich } from '@/lib/rich';
import { interpolate } from '@/server/i18n/interpolate.js';
import { parseCustomerOrderNo } from '@/server/orders/order-number.js';
import { createProfileOrderAction, type ProfileOrderState } from './actions';
import { checkProfileStockAction, type StockCheckLine } from './profile-calc-actions';
import { ProfileCalculator, type CalcOptions } from './ProfileCalculator';
import { CourierPlateField } from '@/components/CourierPlateField';

/** Katalog ürünü, kullanıcının dilinde */
export type ProfileOption = { id: string; code: string; name: string; unit: string; imageId: string | null; categoryCode: string };
export type ProfileCategoryOption = { code: string; name: string };
export type ProfileDraft = { id: string; title: string; no: string | null; note: string; qty: Record<string, string> };

const picked = (q: string | undefined) => /^\d+$/.test(q ?? '') && Number(q) > 0;
/** Fiyat listesiyle doğrudan sipariş (Paket B — karar 229): firmaya bağlı listenin adı, en erken alış günü, ürün fiyatları */
export type ProfileDirect = {
  table: string; minPickup: string; prices: Record<string, number | null>; fingerprint: string;
  /** Firmanın katalogları (4.2.17): ≥ 2 ise form üstünde "Fiyat Kataloğu" seçimi; seçim anında fiyat / toplam yenilenmeden değişir */
  tables: { id: string; name: string; isDefault: boolean; prices: Record<string, number | null>; fingerprint: string }[];
};
const money = (v: number) => new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
/** Satır tutarı kuruş olarak (yalnızca gösterim; asıl tutar sunucuda — profileTotals) */
const cents = (price: number, qty: number) => Math.round(price * 100) * qty;

/**
 * Profil siparişi formu: kategori kategori ürünler (görsel, ad/kod, birim, adet). Yalnızca adedi > 0 olan ürünler siparişe girer.
 * Üstte metraj hesaplayıcısı (Paket 5 — karar 175; yönetici en az bir sistem tanımladıysa): sonucu buradaki adetlere aktarılır,
 * müşteri sonra değiştirebilir ("hesaplandı" / "değiştirildi" işareti). "Siparişi gönder"den önce stok uyarısı (karar 177):
 * stoğu yetmeyen ürünler gösterilir, sipariş engellenmez ("Yine de gönder").
 * m: sözlüğün profile.form parçası · mc: profile.calc parçası
 */
export function ProfileOrderForm({ categories, products, suggestedNo, prefix, draft, m, mc, calc, notes, direct = null, requestKey }: {
  categories: ProfileCategoryOption[]; products: ProfileOption[]; suggestedNo: string; prefix: string; draft?: ProfileDraft;
  m: Dict['profile']['form']; mc: Dict['profile']['calc']; calc: CalcOptions | null; notes: string[];
  direct?: ProfileDirect | null; requestKey: string;
}) {
  const [state, action, pending] = useActionState<ProfileOrderState, FormData>(createProfileOrderAction, {});
  const v = state.values;
  const [qty, setQtyState] = useState<Record<string, string>>(v?.qty ?? draft?.qty ?? {});
  const [no, setNo] = useState(v?.no ?? draft?.no ?? String(suggestedNo));
  // Hesaplayıcının yazdığı adetler (ürün id → adet): satırda "hesaplandı" ya da müşteri değiştirdiyse "değiştirildi"
  const [calcSet, setCalcSet] = useState<Record<string, string>>({});
  // Gönderim öncesi stok uyarısı
  const [shortage, setShortage] = useState<StockCheckLine[] | null>(null);
  const [checking, setChecking] = useState(false);
  // Fiyat kataloğu seçimi (4.2.17): başlangıç = hata sonrası korunan seçim, yoksa varsayılan katalog
  const tables = direct?.tables ?? [];
  const [tableId, setTableId] = useState<string>(() => (v?.priceTableId && tables.some((t) => t.id === v.priceTableId) ? v.priceTableId : tables.find((t) => t.isDefault)?.id ?? tables[0]?.id ?? ''));
  const catalog = tables.find((t) => t.id === tableId) ?? null;
  const formRef = useRef<HTMLFormElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const skipCheck = useRef(false);
  const busy = useRef(false);
  const selected = Object.values(qty).filter(picked).length;
  // Doğrudan sipariş: seçili her ürünün fiyatı listede varsa (yoksa sipariş olağan akışa gider — sunucu da aynı kuralla karar verir)
  const pickedIds = Object.keys(qty).filter((id) => picked(qty[id]));
  const priceOf = (id: string) => (catalog ? catalog.prices[id] : direct?.prices[id]) ?? null;
  const unpriced = !!direct && pickedIds.some((id) => priceOf(id) == null);
  const directNow = !!direct && !unpriced;
  const totalCents = direct ? pickedIds.reduce((sum, id) => sum + (priceOf(id) != null ? cents(priceOf(id)!, Number(qty[id])) : 0), 0) : 0;
  const code = `${prefix}P${parseCustomerOrderNo(no, prefix) ?? (no || '…')}`;
  const names = Object.fromEntries(products.map((p) => [p.id, `${p.code} — ${p.name}`]));

  const setQty = (next: Record<string, string>) => {
    setQtyState(next);
    setShortage(null); // adet değişti: eski stok uyarısı geçersiz
  };
  const send = () => {
    skipCheck.current = true;
    formRef.current?.requestSubmit(sendRef.current ?? undefined);
  };
  // "Siparişi gönder": önce stok uyarısı (okur, yazmaz). Uyarı yoksa ya da denetim yapılamadıysa doğrudan gönderilir —
  // sipariş hiçbir durumda engellenmez; yetersizlik kaydı siparişle birlikte sunucuda yazılır.
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.value !== 'submit') return;
    if (skipCheck.current) { skipCheck.current = false; return; }
    e.preventDefault();
    if (busy.current) return; // denetim sürüyor (çift tıklama)
    busy.current = true;
    setChecking(true);
    checkProfileStockAction(Object.entries(qty).map(([id, q]) => ({ id, qty: q })))
      .then((r) => (r.ok && r.lines.length ? r.lines : null), () => null)
      .then((lines) => {
        busy.current = false;
        setChecking(false);
        if (lines) setShortage(lines);
        else send();
      });
  };

  return (
    <form action={action} ref={formRef} onSubmit={onSubmit}>
      {draft && <input type="hidden" name="draftId" value={draft.id} />}
      <input type="hidden" name="requestKey" value={requestKey} />
      {/* Fiyat listesiyle doğrudan sipariş (karar 229): sayfanın üstünde fiyat listesi bilgisi, alış günü, telefon ve plaka
          (hepsi zorunlu — 4.2.24, karar 324; kurye seçilirse plaka yok) — "Teklifi onaylayın" adımı yok; sipariş doğrudan iletilir */}
      {direct && (
        <div className="card turn" id="dogrudan" data-direct-order>
          <h2>{m.direct.title}</h2>
          <p className="muted small">{m.direct.intro}</p>
          {tables.length >= 2 ? (
            <div className="field" data-price-catalog>
              <label htmlFor="dg-catalog">{m.direct.catalog}</label>
              <select id="dg-catalog" name="priceTableId" value={tableId} onChange={(e) => setTableId(e.target.value)}>
                {tables.map((tb) => <option key={tb.id} value={tb.id}>{tb.name}{tb.isDefault ? ` — ${m.direct.catalogDefault}` : ''}</option>)}
              </select>
              <div className="hint">{m.direct.catalogHint}</div>
            </div>
          ) : (
            <>
              {catalog && <input type="hidden" name="priceTableId" value={catalog.id} />}
              {direct.table && <p className="small"><b>{interpolate(m.direct.table, { name: catalog?.name ?? direct.table })}</b></p>}
            </>
          )}
          {/* Gösterilen fiyatların parmak izi: sunucu güncel fiyatlarla karşılaştırır, uyuşmazsa sipariş açılmaz (PRICES_CHANGED) */}
          <input type="hidden" name="priceFingerprint" value={catalog?.fingerprint ?? direct.fingerprint} />
          <div className="grid-3">
            <div>
              <label htmlFor="dg-date">{m.direct.date}{directNow ? ' *' : ''}</label>
              <input id="dg-date" name="pickupDate" type="date" required={directNow && selected > 0} min={direct.minPickup || undefined} defaultValue={v?.pickupDate || direct.minPickup} />
              {direct.minPickup && <div className="hint">{interpolate(m.direct.dateHint, { date: direct.minPickup.split('-').reverse().join('.') })}</div>}
            </div>
            <div>
              {/* 4.2.24 (karar 324): telefon ve plaka (ya da kurye) zorunlu — sunucu da denetler */}
              <label htmlFor="dg-phone">{m.direct.phone}{directNow ? ' *' : ''}</label>
              <input id="dg-phone" name="phone" type="tel" maxLength={40} autoComplete="tel" required={directNow && selected > 0} defaultValue={v?.phone ?? ''} />
            </div>
            <div>
              {/* Kurye ile gönderim (4.2.24, karar 324): seçilirse plaka istenmez */}
              <CourierPlateField id="dg-plate" label={`${m.direct.plate}${directNow ? ' *' : ''}`} courierLabel={m.direct.courier} courierHint={m.direct.courierHint}
                placeholder="B 123 ABC" defaultPlate={v?.plate ?? ''} defaultCourier={!!v?.courier} defaultAddress={v?.courierAddress ?? ''}
                address={{ label: m.direct.courierAddress, hint: m.direct.courierAddressHint, placeholder: m.direct.courierAddressPlaceholder }} required={directNow && selected > 0} />
            </div>
          </div>
          <p className="hint">{m.direct.later}</p>
          <p className="direct-total" data-direct-total={(totalCents / 100).toFixed(2)}>{m.direct.total}: <b>{money(totalCents / 100)} EUR</b></p>
          {unpriced && <div className="alert alert-warn" data-direct-unpriced>{m.direct.unpriced}</div>}
        </div>
      )}
      <div className="card">
        <h2>{m.info.title}</h2>
        <div className="grid-2">
          <div>
            <label htmlFor="title">{m.info.name}</label>
            <input id="title" name="title" type="text" maxLength={160} placeholder={m.info.namePlaceholder} defaultValue={v?.title ?? draft?.title ?? ''} />
          </div>
          <div>
            <label htmlFor="no">{m.info.number}</label>
            <input id="no" name="customerOrderNo" type="text" autoCapitalize="characters" spellCheck={false} maxLength={30} pattern="[A-Za-z]{0,3}[0-9]+(-[0-9]+)*" required value={no} onChange={(e) => setNo(e.target.value.replace(/[^0-9A-Za-z-]/g, '').toUpperCase())} />
            <input type="hidden" name="suggestedNo" value={suggestedNo} />
            <div className="hint">{rich(m.info.numberHint, { code: <b>{code}</b> })}</div>
          </div>
        </div>
      </div>

      {calc && products.length > 0 && (
        <ProfileCalculator
          options={calc} m={mc} qty={qty} names={names}
          onTransfer={(next, lines) => {
            setQty(next);
            setCalcSet((cur) => ({ ...cur, ...Object.fromEntries(lines.map((l) => [l.productId, String(l.qty)])) }));
          }}
        />
      )}

      {products.length === 0 && <div className="alert alert-warn">{m.catalogEmpty}</div>}
      {categories.map((c) => {
        const list = products.filter((p) => p.categoryCode === c.code);
        if (!list.length) return null;
        const count = list.filter((p) => picked(qty[p.id])).length;
        return (
          <div className="card card-flush" key={c.code}>
            <div className="card-head">
              <h2>{c.name} <span className="badge">{list.length}</span></h2>
              {count > 0 && <span className="badge badge-info">{interpolate(m.selected, { n: count })}</span>}
            </div>
            <div className="table-wrap">
              {/* Sütun genişlikleri sabit: birim ve adet sütunları her kategoride aynı hizada */}
              <table className="profile-table profile-pick profile-lines">
                <thead><tr><th className="c-thumb" /><th>{m.colProduct}</th><th className="c-unit">{m.colUnit}</th>{direct && <><th className="c-price num">{m.direct.colPrice}</th><th className="c-price num">{m.direct.colAmount}</th></>}<th className="c-qty num">{m.colQty}</th></tr></thead>
                <tbody>
                  {list.map((p) => {
                    const q = qty[p.id] ?? '';
                    const calcQ = calcSet[p.id];
                    return (
                      <tr key={p.id} className={picked(q) ? 'picked' : undefined}>
                        <td className="thumb">{p.imageId ? <img src={`/dosya/urun/${p.imageId}`} alt="" loading="lazy" /> : null}</td>
                        <td className="pl-name">
                          <label htmlFor={`q-${p.id}`}><b>{p.name}</b></label>
                          <div className="muted small mono">
                            {p.code}
                            {calcQ != null && (q === calcQ
                              ? <> <span className="badge badge-info" data-calc-mark="calc">{mc.markCalc}</span></>
                              : <> <span className="badge badge-warn" data-calc-mark="edited">{mc.markEdited}</span></>)}
                          </div>
                        </td>
                        <td className="muted" data-label={m.colUnit}>{p.unit}</td>
                        {direct && (
                          <>
                            <td className="num" data-label={m.direct.colPrice} data-price={priceOf(p.id) ?? ''}>{priceOf(p.id) != null ? money(priceOf(p.id)!) : <span className="muted small">{m.direct.noPrice}</span>}</td>
                            <td className="num" data-label={m.direct.colAmount}>{picked(q) && priceOf(p.id) != null ? money(cents(priceOf(p.id)!, Number(q)) / 100) : ''}</td>
                          </>
                        )}
                        <td className="num" data-label={m.colQty}>
                          <input type="hidden" name="p_id" value={p.id} />
                          <input id={`q-${p.id}`} name="p_qty" type="number" inputMode="numeric" min={0} max={100000} step={1} value={q} placeholder="0"
                            className="qty-input" aria-label={`${p.name} — ${m.colQty}`}
                            onChange={(e) => setQty({ ...qty, [p.id]: e.target.value.replace(/[^\d]/g, '') })} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}

      <div className="card">
        <h2 id="note-title">{m.note.title}</h2>
        <p className="muted small" id="note-intro">{m.note.intro}</p>
        <textarea id="note" name="note" rows={4} maxLength={2000} defaultValue={v?.note ?? draft?.note ?? ''} placeholder={m.note.placeholder} aria-labelledby="note-title" aria-describedby="note-intro" />
        <div className="offer-notes">{notes.map((n) => <p key={n}>{n}</p>)}</div>
      </div>

      {state.error && <div className="alert alert-error" role="alert">{state.error}</div>}
      {/* Stok uyarısı (karar 177): yalnızca bu formdaki, stoğu yetmeyen ürünler — sipariş engellenmez */}
      {shortage && (
        <div className="alert alert-warn" id="stok-uyari" role="alert" data-stock-check>
          <b>{m.stockCheck.title}</b>
          <p className="small">{m.stockCheck.intro}</p>
          <div className="table-wrap">
            <table className="profile-table stock-check-table">
              <thead>
                <tr>
                  <th>{m.stockCheck.colProduct}</th><th className="num">{m.stockCheck.colNeeded}</th>
                  <th>{m.stockCheck.colStatus}</th>
                </tr>
              </thead>
              <tbody>
                {shortage.map((l) => (
                  <tr key={l.productId} data-stock-check-row={l.code}>
                    <td><b>{l.name}</b> <span className="muted small mono">{l.code}</span></td>
                    <td className="num nowrap">{l.needed} <span className="muted small">{l.unit}</span></td>
                    <td className="text-danger"><b>{m.stockCheck.short}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => { setShortage(null); send(); }} disabled={pending}>{m.stockCheck.send}</button>
            <button type="button" className="btn" onClick={() => setShortage(null)}>{m.stockCheck.back}</button>
          </div>
        </div>
      )}
      <div className="card submit-bar sticky-submit">
        <ul className="submit-check">
          <li className={selected ? 'done' : undefined}>{selected ? interpolate(m.selected, { n: selected }) : m.submit.needItem}</li>
          {direct && selected > 0 && <li className="done">{m.direct.total}: <b>{money(totalCents / 100)} EUR</b></li>}
        </ul>
        <div className="row">
          <button type="submit" name="intent" value="draft" className="btn" formNoValidate disabled={pending}>{m.submit.draft}</button>
          <button ref={sendRef} type="submit" name="intent" value="submit" className="btn btn-primary" disabled={pending || selected === 0}>
            {pending ? m.submit.sending : checking ? m.stockCheck.checking : m.submit.send}
          </button>
        </div>
      </div>
    </form>
  );
}
