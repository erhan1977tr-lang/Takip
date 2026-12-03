'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { commitBulkShipDateAction, previewBulkShipDateAction } from './bulk-actions';

/**
 * Toplu yükleme tarihi değişikliği (4.6.0, karar 344) — seçim paneli, önizleme ve onay. Seçenekleri ve bütün denetimleri
 * sunucu belirler (server/loading/bulk-ship-date.js): bu bileşen yalnızca seçimi tutar ve sunucunun önizlemesini gösterir.
 * Engelli (seçilemeyen) siparişlerin nedeni sunucudan gelir; ortak sandığın eksik seçimi uyarılır, kalanlar kendiliğinden
 * seçilmez. Firma satırındaki "Tarih değiştir" düğmesi paneli o firmanın siparişleriyle açar (BulkOpenButton).
 */
export type BulkRow = { id: string; orderNo: string; title: string | null; customerId: string; customerName: string; m2: number; guest: boolean; group: string | null; fixed: string | null };
type Plan = {
  day: string; toDay: string; fingerprint: string;
  move: BulkRow[]; blocked: (BulkRow & { reason: string })[]; notSelected: BulkRow[];
  crates: { id: string; customerName: string; from: number; to: number; orderNos: string[] }[];
  guests: string[]; summary: { orders: number; m2: number; customers: number };
};
type Density = { from: { before: D; after: D }; to: { before: D; after: D } };
type D = { orders: number; m2: number };
type Msgs = Record<string, unknown>;

const OPEN_EVENT = 'takip:bulk-open';
const fill = (s: unknown, p: Record<string, string | number> = {}) => String(s ?? '').replace(/\{(\w+)\}/g, (_, k) => (k in p ? String(p[k]) : `{${k}}`));
const dmy = (day: string) => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? day.split('-').reverse().join('.') : day);
const nf = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const m2 = (n: number) => nf.format(Number.isFinite(n) ? n : 0);
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-key`);

/** Firma satırındaki "Tarih değiştir" düğmesi: paneli o firmanın taşınabilir siparişleri seçili olarak açar */
export function BulkOpenButton({ customerId, label }: { customerId: string; label: string }) {
  return (
    <button type="button" className="btn" data-action="bulk-date" data-bulk-firm={customerId}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { customerId } }))}>{label}</button>
  );
}

/** Üç durumlu onay kutusu (hepsi / bir kısmı / hiçbiri) */
function TriCheck({ checked, partial, disabled, onChange, label, attr }: { checked: boolean; partial: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string; attr?: Record<string, string> }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = partial; }, [partial]);
  return (
    <label className="check">
      <input ref={ref} type="checkbox" checked={checked} disabled={disabled} aria-checked={partial ? 'mixed' : checked} onChange={(e) => onChange(e.target.checked)} {...attr} />
      <span>{label}</span>
    </label>
  );
}

export function BulkShipDate({ day, rows, totals, m, historyHref }: {
  day: string; rows: BulkRow[]; totals: { inScope: number; movable: number; blocked: number }; m: Msgs; historyHref: string;
}) {
  const t = (path: string, p?: Record<string, string | number>) => fill(path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Msgs)[k] : undefined), m), p);
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<'select' | 'preview' | 'done'>('select');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [toDay, setToDay] = useState('');
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ plan: Plan; density: Density } | null>(null);
  const [done, setDone] = useState<{ moved: number; duplicate: boolean; toDay: string } | null>(null);
  const [formKey, setFormKey] = useState('');
  const [pending, start] = useTransition();

  const movable = useMemo(() => rows.filter((r) => !r.fixed), [rows]);
  const firms = useMemo(() => {
    const map = new Map<string, { id: string; name: string; rows: BulkRow[] }>();
    for (const r of rows) {
      if (!map.has(r.customerId)) map.set(r.customerId, { id: r.customerId, name: r.customerName, rows: [] });
      map.get(r.customerId)!.rows.push(r);
    }
    return [...map.values()];
  }, [rows]);

  const begin = (ids: string[], firm: string | null) => {
    setSelected(new Set(ids));
    setOpen(new Set(firm ? [firm] : []));
    setStep('select'); setError(null); setPreview(null); setDone(null); setToDay(''); setReason(''); setNotify(true);
    setFormKey(newKey());
    dialog.current?.showModal();
  };
  useEffect(() => {
    const onOpen = (e: Event) => {
      const cid = (e as CustomEvent<{ customerId?: string }>).detail?.customerId ?? null;
      begin(movable.filter((r) => !cid || r.customerId === cid).map((r) => r.id), cid);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [movable]);

  const close = () => {
    dialog.current?.close();
    if (step === 'done') router.refresh();
  };
  const toggle = (ids: string[], on: boolean) => setSelected((s) => {
    const n = new Set(s);
    for (const id of ids) {
      if (on) n.add(id);
      else n.delete(id);
    }
    return n;
  });
  const chosen = movable.filter((r) => selected.has(r.id));
  const sum = { orders: chosen.length, customers: new Set(chosen.map((r) => r.customerId)).size, m2: chosen.reduce((s, r) => s + r.m2, 0) };
  // Ortak sandık: grubun bir kısmı seçiliyse uyarı (kalanlar kendiliğinden seçilmez)
  const partial = useMemo(() => {
    const groups = new Map<string, BulkRow[]>();
    for (const r of movable) if (r.group) groups.set(r.group, [...(groups.get(r.group) ?? []), r]);
    return [...groups.values()].filter((g) => g.some((r) => selected.has(r.id)) && g.some((r) => !selected.has(r.id)));
  }, [movable, selected]);
  const guests = chosen.filter((r) => r.guest).map((r) => r.orderNo);

  const doPreview = () => {
    setError(null);
    start(async () => {
      const r = await previewBulkShipDateAction({ day, toDay, orderIds: chosen.map((x) => x.id), reason });
      if (!r.ok) { setError(r.error); return; }
      setPreview(r.data as { plan: Plan; density: Density });
      setStep('preview');
    });
  };
  const doCommit = () => {
    if (!preview || pending) return;
    setError(null);
    start(async () => {
      const r = await commitBulkShipDateAction({ day, toDay: preview.plan.toDay, orderIds: chosen.map((x) => x.id), reason, notify, fingerprint: preview.plan.fingerprint, formKey });
      if (!r.ok) { setError(r.error); return; }
      setDone({ moved: r.moved ?? 0, duplicate: !!r.duplicate, toDay: preview.plan.toDay });
      setStep('done');
    });
  };
  const allChecked = movable.length > 0 && chosen.length === movable.length;

  return (
    <>
      <div className="row bulk-tools" data-bulk-tools>
        {rows.length > 0 && <button type="button" className="btn" data-action="bulk-day" onClick={() => begin(movable.map((r) => r.id), null)}>{t('moveDay')}</button>}
        <Link className="btn" href={historyHref} data-action="bulk-history">{t('history')}</Link>
      </div>
      <dialog ref={dialog} className="modal modal-wide bulk-modal" aria-label={t('title')} data-bulk-dialog onClose={() => { if (step === 'done') router.refresh(); }}>
        <div className="section-head"><h2>{step === 'preview' ? t('pv.title') : t('title')}</h2></div>
        {error && <div className="alert alert-error" role="alert" data-bulk-error>{error}</div>}

        {step === 'select' && (
          <div data-bulk-step="select">
            <p className="muted small">{t('intro')}</p>
            <div className="stats stats-3">
              <div className="stat"><div className="k">{t('totals.inScope')}</div><div className="v" data-bulk-total="inScope">{totals.inScope}</div></div>
              <div className="stat"><div className="k">{t('totals.movable')}</div><div className="v" data-bulk-total="movable">{totals.movable}</div></div>
              <div className="stat"><div className="k">{t('totals.blocked')}</div><div className="v" data-bulk-total="blocked">{totals.blocked}</div></div>
            </div>
            <TriCheck label={t('selectAll')} checked={allChecked} partial={chosen.length > 0 && !allChecked} disabled={!movable.length}
              onChange={(v) => toggle(movable.map((r) => r.id), v)} attr={{ 'data-bulk-all': '' }} />
            <div className="bulk-groups">
              {firms.map((f) => {
                const mov = f.rows.filter((r) => !r.fixed);
                const sel = mov.filter((r) => selected.has(r.id));
                const isOpen = open.has(f.id);
                return (
                  <div key={f.id} className="bulk-group" data-bulk-firm={f.id}>
                    <div className="bulk-group-head">
                      <TriCheck label={f.name} checked={mov.length > 0 && sel.length === mov.length} partial={sel.length > 0 && sel.length < mov.length} disabled={!mov.length}
                        onChange={(v) => toggle(mov.map((r) => r.id), v)} attr={{ 'data-bulk-firm-check': f.id, 'aria-label': t('selectFirm', { name: f.name }) }} />
                      <span className="muted small" data-bulk-firm-count>{t('selected', { n: sel.length, total: f.rows.length })} · {m2(sel.reduce((s, r) => s + r.m2, 0))} m²</span>
                      <button type="button" className="btn-link" aria-expanded={isOpen} onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n; })}>
                        {isOpen ? t('collapse') : t('expand')}
                      </button>
                    </div>
                    {isOpen && (
                      <ul className="bulk-orders">
                        {f.rows.map((r) => (
                          <li key={r.id} data-bulk-order={r.id} className={r.fixed ? 'muted' : undefined}>
                            <label className="check">
                              <input type="checkbox" checked={!r.fixed && selected.has(r.id)} disabled={!!r.fixed} onChange={(e) => toggle([r.id], e.target.checked)} />
                              <span><b className="mono">{r.orderNo}</b>{r.title ? ` · ${r.title}` : ''} · {m2(r.m2)} m²</span>
                            </label>
                            {r.fixed && <span className="small" data-bulk-reason={r.fixed}> — {t(`reasons.${r.fixed}`)}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
            {partial.map((g) => <div key={g[0].group} className="alert alert-warn" data-bulk-partial>{t('partialWarn', { orders: g.map((r) => r.orderNo).join(', ') })}</div>)}
            {guests.length > 0 && <div className="alert alert-info" data-bulk-guest>{t('guestInfo', { orders: guests.join(', ') })}</div>}
            <div className="grid grid-3 bulk-fields">
              <div className="field"><label>{t('currentDate')}</label><div><b>{dmy(day)}</b></div></div>
              <div className="field"><label htmlFor="bulk-to">{t('newDate')}</label><input id="bulk-to" type="date" value={toDay} onChange={(e) => setToDay(e.target.value)} data-bulk-to /></div>
              <div className="field"><label>{t('orders')}</label><div data-bulk-sum><b>{sum.orders}</b> · {t('customers')}: <b>{sum.customers}</b> · {m2(sum.m2)} m²</div></div>
            </div>
            <div className="field"><label htmlFor="bulk-reason">{t('reason')}</label><textarea id="bulk-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-bulk-reason-input /></div>
            <label className="check"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} data-bulk-notify /><span>{t('notify')}</span></label>
            <p className="hint">{t('notifyHint')}</p>
            <div className="row">
              <button type="button" className="btn btn-primary" disabled={pending || !chosen.length || !toDay} onClick={doPreview} data-bulk-preview>{pending ? t('working') : t('preview')}</button>
              <button type="button" className="btn" onClick={close}>{t('cancel')}</button>
            </div>
          </div>
        )}

        {step === 'preview' && preview && (
          <div data-bulk-step="preview">
            <p><b data-bulk-dates>{t('pv.dates', { from: dmy(preview.plan.day), to: dmy(preview.plan.toDay) })}</b> · {t('pv.ordersM2', { orders: preview.plan.summary.orders, m2: m2(preview.plan.summary.m2) })} · {t('customers')}: {preview.plan.summary.customers}</p>
            <h3>{t('pv.move')}</h3>
            {preview.plan.move.length ? (
              <ul className="bulk-list" data-bulk-move>{preview.plan.move.map((o) => <li key={o.id}><b className="mono">{o.orderNo}</b> · {o.customerName} · {m2(o.m2)} m²</li>)}</ul>
            ) : <p className="empty">{t('pv.nothing')}</p>}
            {preview.plan.notSelected.length > 0 && (<>
              <h3>{t('pv.notSelected')}</h3>
              <ul className="bulk-list muted" data-bulk-not-selected>{preview.plan.notSelected.map((o) => <li key={o.id}><span className="mono">{o.orderNo}</span> · {o.customerName}</li>)}</ul>
            </>)}
            {preview.plan.blocked.length > 0 && (<>
              <h3>{t('pv.blocked')}</h3>
              <ul className="bulk-list" data-bulk-blocked>{preview.plan.blocked.map((o) => <li key={o.id}><span className="mono">{o.orderNo}</span> · {o.customerName} — {t(`reasons.${o.reason}`)}</li>)}</ul>
            </>)}
            {preview.plan.crates.length > 0 && (<>
              <h3>{t('pv.crates')}</h3>
              <ul className="bulk-list" data-bulk-crates>{preview.plan.crates.map((c) => <li key={c.id}>{t('pv.crateLine', { from: c.from, to: c.to })} · {c.customerName} · {c.orderNos.length ? c.orderNos.join(', ') : t('pv.crateEmpty')}</li>)}</ul>
            </>)}
            {preview.plan.guests.length > 0 && <div className="alert alert-info">{t('guestInfo', { orders: preview.plan.guests.join(', ') })}</div>}
            <p data-bulk-pv-notify>{notify ? t('pv.notifyOn', { n: preview.plan.summary.customers }) : t('pv.notifyOff')}</p>
            <p className="muted">{reason.trim() ? t('pv.reason', { reason: reason.trim() }) : t('pv.noReason')}</p>
            <h3>{t('pv.density')}</h3>
            <div className="table-wrap">
              <table data-bulk-density>
                <thead><tr><th>{t('pv.day')}</th><th>{t('pv.before')}</th><th>{t('pv.after')}</th></tr></thead>
                <tbody>
                  <tr><td>{dmy(preview.plan.day)}</td><td>{t('pv.ordersM2', { orders: preview.density.from.before.orders, m2: m2(preview.density.from.before.m2) })}</td><td>{t('pv.ordersM2', { orders: preview.density.from.after.orders, m2: m2(preview.density.from.after.m2) })}</td></tr>
                  <tr><td>{dmy(preview.plan.toDay)}</td><td>{t('pv.ordersM2', { orders: preview.density.to.before.orders, m2: m2(preview.density.to.before.m2) })}</td><td>{t('pv.ordersM2', { orders: preview.density.to.after.orders, m2: m2(preview.density.to.after.m2) })}</td></tr>
                </tbody>
              </table>
            </div>
            <div className="row">
              <button type="button" className="btn" disabled={pending} onClick={() => { setStep('select'); setError(null); }}>{t('back')}</button>
              <button type="button" className="btn" disabled={pending} onClick={close}>{t('cancel')}</button>
              <button type="button" className="btn btn-primary" disabled={pending || !preview.plan.move.length} onClick={doCommit} data-bulk-confirm>{pending ? t('working') : t('confirm')}</button>
            </div>
          </div>
        )}

        {step === 'done' && done && (
          <div data-bulk-step="done">
            <div className="alert alert-ok" data-bulk-done>{done.duplicate ? t('doneDuplicate') : t('done', { n: done.moved, date: dmy(done.toDay) })}</div>
            <div className="row">
              <Link className="btn btn-primary" href={`/yuklemeler?gun=${done.toDay}&ay=${done.toDay.slice(0, 7)}#gun`} onClick={() => dialog.current?.close()}>{t('openDay')}</Link>
              <button type="button" className="btn" onClick={close}>{t('close')}</button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
