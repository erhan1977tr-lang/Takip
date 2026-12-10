import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { requirePermission } from '@/lib/auth/session';
import { actorOf } from '@/lib/actor';
import { getT, type MsgKey } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/format';
import { ANNOUNCEMENT_TZ, defaultSendAt } from '@/server/push/announce.js';
import { customerMailRecipients, loadCustomerMail } from '@/server/mail/customer-mail.js';
import { imageRequired, renderCustomerMail } from '@/server/mail/templates/customer-mail.js';
import { MAIL_LOGO_CID } from '@/server/mail/layout.js';
import { BRAND, brandLogoBytes } from '@/server/branding/index.js';
import MailFields from '../MailFields';
import {
  cancelMailAction, deleteMailAction, mailImageAction, queueMailAction, rescheduleMailAction, saveMailAction, testMailAction,
} from '../actions';

export const dynamic = 'force-dynamic';

const OK = ['created', 'saved', 'image', 'imageRemoved', 'test', 'queued', 'moved', 'cancelled'];
const STATUS_BADGE: Record<string, string> = { DRAFT: 'badge-muted', QUEUED: 'badge-ok', CANCELLED: 'badge-warn' };

// Genel e-posta (4.10.0, karar 348): taslakta içerik / görsel / önizleme / kendine deneme / alıcılar / gönderim;
// kuyruğa alındıktan sonra yalnızca önizleme, sonuçlar, zaman değiştirme ve bekleyenleri iptal. Sayfa yalnızca okur.
export default async function CustomerMailPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requirePermission('USER_MANAGE');
  const { t } = await getT();
  const { id } = await params;
  const sp = await searchParams;
  const r = await loadCustomerMail(db, await actorOf(user), id);
  if (!r.ok) notFound();
  const m = r.mail;
  const draft = m.status === 'DRAFT';
  const jobs = m.jobs ?? { pending: 0, sent: 0, failed: 0, skipped: 0, tests: 0, testPending: 0 };
  const imgUrl = m.hasImage ? `/admin/eposta/${m.id}/gorsel?v=${new Date(m.updatedAt).getTime()}` : null;
  const preview = renderCustomerMail({ ...m, image: imgUrl });
  // Önizlemede logo da görünsün: e-postada gömülü (cid) olan logo burada veri adresiyle gösterilir (yalnızca sayfada)
  const previewHtml = preview.html.replaceAll(`cid:${MAIL_LOGO_CID}`, `data:${BRAND.logo.mime};base64,${brandLogoBytes().toString('base64')}`);
  const list = draft ? await customerMailRecipients(db) : null;
  const def = defaultSendAt();
  const n = (sp.n ?? '').replace(/\D/g, '');
  const okKey = sp.ok && OK.includes(sp.ok) ? (`admin.customerMail.ok.${sp.ok}` as MsgKey) : null;
  const errKey = sp.error && /^[A-Z_]{1,32}$/.test(sp.error) ? (`admin.customerMail.errors.${sp.error}` as MsgKey) : null;
  // Gönderim zamanı her zaman Romanya saatiyle gösterilir (ayardan bağımsız)
  const roTime = (d: Date | string | null) => (d ? new Intl.DateTimeFormat('tr-TR', { timeZone: ANNOUNCEMENT_TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(d)) : '—');
  const when = (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label className="field">{t('admin.customerMail.send.sendAtLabel')}
        <input type="date" name="day" defaultValue={def.day} required data-mail-day />
      </label>
      <label className="field">&nbsp;
        <input type="time" name="time" defaultValue={def.time} required data-mail-time />
      </label>
    </div>
  );
  return (
    <>
      <p><Link href="/admin/eposta">{t('admin.customerMail.back')}</Link></p>
      <div className="page-head">
        <h1>{m.subject}</h1>
        <p>
          <span className={`badge ${STATUS_BADGE[m.status] ?? 'badge-muted'}`} data-mail-status={m.status}>{t(`admin.customerMail.status.${m.status}` as MsgKey)}</span>{' '}
          <span className="muted small">{t(`admin.customerMail.templates.${m.template}` as MsgKey)} · {m.lang === 'tr' ? t('admin.customerMail.form.langTr') : t('admin.customerMail.form.langRo')}</span>
        </p>
      </div>
      {okKey && <div className="alert alert-ok" data-mail-ok={sp.ok}>{t(okKey, { n })}</div>}
      {errKey && <div className="alert alert-error" data-mail-error={sp.error}>{t(errKey)}</div>}

      {!draft && (
        <section className="card" data-mail-queued>
          <p>{t('admin.customerMail.queuedInfo', { at: fmtDateTime(m.queuedAt), n: m.recipientCount, sendAt: roTime(m.sendAt) })}</p>
          <p className="muted small" data-mail-jobs>{t('admin.customerMail.result', { sent: jobs.sent, pending: jobs.pending, failed: jobs.failed, skipped: jobs.skipped })}</p>
          {m.status === 'QUEUED' && jobs.pending > 0 && (
            <div className="grid-2">
              <form action={rescheduleMailAction} className="stack" data-mail-reschedule>
                <input type="hidden" name="id" value={m.id} />
                <h3 className="sub-title">{t('admin.customerMail.reschedule.title')}</h3>
                {when}
                <label className="check"><input type="checkbox" name="confirm" required /> {t('admin.customerMail.reschedule.confirm')}</label>
                <div><button className="btn btn-primary">{t('admin.customerMail.reschedule.button')}</button></div>
              </form>
              <form action={cancelMailAction} className="stack" data-mail-cancel>
                <input type="hidden" name="id" value={m.id} />
                <h3 className="sub-title">{t('admin.customerMail.cancel.title')}</h3>
                <label className="check"><input type="checkbox" name="confirm" required /> {t('admin.customerMail.cancel.confirm')}</label>
                <div><button className="btn btn-danger">{t('admin.customerMail.cancel.button')}</button></div>
              </form>
            </div>
          )}
        </section>
      )}

      {draft && (
        <form action={saveMailAction} className="card stack" data-mail-edit>
          <h2>{t('admin.customerMail.form.title')}</h2>
          <input type="hidden" name="id" value={m.id} />
          <MailFields draft={m} />
          <div><button className="btn btn-primary" data-mail-save>{t('admin.customerMail.form.save')}</button></div>
        </form>
      )}

      {draft && (
        <section className="card" id="gorsel" data-mail-image={m.hasImage ? 'yes' : 'no'}>
          <h2>{t(imageRequired(m.template) ? 'admin.customerMail.image.titleRequired' : 'admin.customerMail.image.title')}</h2>
          <p className="muted small">{t(imageRequired(m.template) ? 'admin.customerMail.image.hintImageOnly' : 'admin.customerMail.image.hint')}</p>
          {imageRequired(m.template) && !m.hasImage && <div className="alert alert-warn" data-mail-image-required>{t('admin.customerMail.image.required')}</div>}
          <p>{m.hasImage ? t('admin.customerMail.image.current', { size: Math.ceil((m.imageSize ?? 0) / 1024) }) : t('admin.customerMail.image.none')}</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <form action={mailImageAction} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input type="hidden" name="id" value={m.id} />
              <input type="file" name="image" accept="image/jpeg,image/png" required data-mail-image-input />
              <button className="btn btn-primary" data-mail-image-upload>{t('admin.customerMail.image.upload')}</button>
            </form>
            {m.hasImage && (
              <form action={mailImageAction}>
                <input type="hidden" name="id" value={m.id} />
                <input type="hidden" name="remove" value="1" />
                <button className="btn btn-danger" data-mail-image-remove>{t('admin.customerMail.image.remove')}</button>
              </form>
            )}
          </div>
        </section>
      )}

      <section className="card" id="onizleme" data-mail-preview>
        <h2>{t('admin.customerMail.preview.title')}</h2>
        {draft && <p className="muted small">{t('admin.customerMail.preview.note')}</p>}
        <p><strong>{t('admin.customerMail.preview.subject')}:</strong> <span data-mail-preview-subject>{preview.subject}</span></p>
        {/* Önizleme betik çalıştırmaz (sandbox); metin sunucuda kaçışlanmıştır. Görsel yalnızca Yöneticiye açık adresten. */}
        <iframe className="mail-preview" title={t('admin.customerMail.preview.title')} sandbox="allow-same-origin" srcDoc={previewHtml} data-mail-preview-frame />
      </section>

      <section className="card" id="deneme" data-mail-test>
        <h2>{t('admin.customerMail.test.title')}</h2>
        <p className="muted small">{t('admin.customerMail.test.hint', { email: user.email })}</p>
        <form action={testMailAction} className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="hidden" name="id" value={m.id} />
          <button className="btn" data-mail-test-btn>{t('admin.customerMail.test.button')}</button>
          {jobs.tests > 0 && <span className="muted small">{t('admin.customerMail.test.sent', { n: jobs.tests })}</span>}
        </form>
      </section>

      {draft && list && (
        <section className="card" data-mail-recipients>
          <h2>{t('admin.customerMail.recipients.title')}</h2>
          <p className="muted small">{t('admin.customerMail.recipients.rule')}</p>
          <p data-mail-count={list.recipients.length}>{t('admin.customerMail.recipients.count', { n: list.recipients.length })}</p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr>
                <th>{t('admin.customerMail.recipients.colSend')}</th><th>{t('admin.customerMail.recipients.colFirm')}</th>
                <th>{t('admin.customerMail.recipients.colEmail')}</th><th>{t('admin.customerMail.recipients.colSource')}</th>
              </tr></thead>
              <tbody>
                {list.recipients.map((x) => {
                  const k = x.customerIds[0];
                  return (
                    <tr key={x.to} data-mail-to={x.to}>
                      <td>
                        <input type="hidden" form="gonder-form" name={`grp_${k}`} value={x.customerIds.join(',')} />
                        <input type="checkbox" form="gonder-form" name={`keep_${k}`} defaultChecked aria-label={t('admin.customerMail.recipients.colSend')} data-mail-keep={k} />
                      </td>
                      <td>{x.firms.join(', ')}</td>
                      <td className="mono">
                        <input type="email" form="gonder-form" name={`addr_${k}`} defaultValue={x.to} aria-label={t('admin.customerMail.recipients.colEmail')} data-mail-addr={k} />
                      </td>
                      <td>{t(x.source === 'BILLING' ? 'admin.customerMail.recipients.sourceBILLING' : 'admin.customerMail.recipients.sourceFIRM')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.missing.length > 0 && (
            <div className="alert alert-warn" data-mail-missing>
              <strong>{t('admin.customerMail.recipients.missingTitle', { n: list.missing.length })}</strong> {list.missing.join(', ')}
              <div className="small">{t('admin.customerMail.recipients.missingHint')}</div>
            </div>
          )}
        </section>
      )}

      {draft && list && (
        <form action={queueMailAction} className="card stack" id="gonder-form" data-mail-send>
          <h2>{t('admin.customerMail.send.title')}</h2>
          <input type="hidden" name="id" value={m.id} />
          {when}
          <p className="muted small">{t('admin.customerMail.send.sendAtHint')}</p>
          <label className="check"><input type="checkbox" name="confirm" required data-mail-confirm /> {t('admin.customerMail.send.confirm')}</label>
          <div><button className="btn btn-primary" disabled={list.recipients.length === 0} data-mail-send-btn>{t('admin.customerMail.send.button')}</button></div>
        </form>
      )}

      {draft && (
        <form action={deleteMailAction} className="card stack" data-mail-delete>
          <input type="hidden" name="id" value={m.id} />
          <label className="check"><input type="checkbox" name="confirm" required /> {t('admin.customerMail.del.confirm')}</label>
          <div><button className="btn btn-danger-solid">{t('admin.customerMail.del.button')}</button></div>
        </form>
      )}
    </>
  );
}
