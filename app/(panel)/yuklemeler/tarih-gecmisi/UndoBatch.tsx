'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { undoBulkShipDateAction } from '../bulk-actions';

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-key`);

/** Toplu tarih değişikliğini geri al (onay penceresi + bildirim seçeneği). Bütün denetimler sunucuda (undoBulkMove). */
export function UndoBatch({ batchId, m }: { batchId: string; m: { undo: string; confirm: string; notify: string; cancel: string; working: string; ok: string } }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [notify, setNotify] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [key, setKey] = useState('');
  const [pending, start] = useTransition();
  const run = () => start(async () => {
    const r = await undoBulkShipDateAction({ batchId, notify, formKey: key });
    if (!r.ok) { setMsg({ ok: false, text: r.error }); return; }
    setMsg({ ok: true, text: m.ok.replace('{n}', String(r.moved ?? 0)) });
    dialog.current?.close();
    router.refresh();
  });
  return (
    <>
      {msg && <div className={`alert ${msg.ok ? 'alert-ok' : 'alert-error'}`} role="alert" data-undo-msg>{msg.text}</div>}
      <button type="button" className="btn btn-danger" data-action="undo" onClick={() => { setKey(newKey()); setMsg(null); setNotify(true); dialog.current?.showModal(); }}>{m.undo}</button>
      <dialog ref={dialog} className="modal" aria-label={m.undo} data-undo-dialog>
        <p>{m.confirm}</p>
        <label className="check"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} data-undo-notify /><span>{m.notify}</span></label>
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-danger" disabled={pending} onClick={run} data-undo-confirm>{pending ? m.working : m.undo}</button>
          <button type="button" className="btn" disabled={pending} onClick={() => dialog.current?.close()}>{m.cancel}</button>
        </div>
      </dialog>
    </>
  );
}
