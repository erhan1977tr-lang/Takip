import Link from 'next/link';
import { db } from '@/lib/db';
import { requirePermission } from '@/lib/auth/session';
import { actorOf } from '@/lib/actor';
import { getT, type MsgKey } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/format';
import { listCustomerMails } from '@/server/mail/customer-mail.js';
import { CUSTOMER_MAIL_TEMPLATES } from '@/server/mail/templates/customer-mail.js';

export const dynamic = 'force-dynamic';

const STATUS_BADGE: Record<string, string> = { DRAFT: 'badge-muted', QUEUED: 'badge-ok', CANCELLED: 'badge-warn' };

// Müşterilere genel e-posta (4.10.0, karar 348): şablon seçerek yeni e-posta + taslaklar ve gönderilenler. Sayfa yalnızca okur.
export default async function CustomerMailListPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePermission('USER_MANAGE');
  const { t } = await getT();
  const sp = await searchParams;
  const r = await listCustomerMails(db, await actorOf(user));
  if (!r.ok) return null;
  return (
    <>
      <div className="page-head">
        <h1>{t('admin.customerMail.title')}</h1>
        <p className="muted">{t('admin.customerMail.intro')}</p>
      </div>
      {sp.ok === 'deleted' && <div className="alert alert-ok">{t('admin.customerMail.ok.deleted')}</div>}
      <section className="card" data-mail-new>
        <h2>{t('admin.customerMail.newTitle')}</h2>
        <p className="muted small">{t('admin.customerMail.newHint')}</p>
        <div className="grid-2">
          {CUSTOMER_MAIL_TEMPLATES.map((tpl) => (
            <div className="card" key={tpl} data-mail-template={tpl} style={{ margin: 0 }}>
              <h3 className="sub-title">{t(`admin.customerMail.templates.${tpl}` as MsgKey)}</h3>
              <p className="muted small">{t(`admin.customerMail.templateHints.${tpl}` as MsgKey)}</p>
              <Link className="btn btn-primary" href={`/admin/eposta/yeni?sablon=${tpl}`}>{t('admin.customerMail.newTitle')}</Link>
            </div>
          ))}
        </div>
      </section>
      <section className="card card-flush" data-mail-list>
        <div className="card-head"><h2>{t('admin.customerMail.listTitle')}</h2><span className="badge">{r.mails.length}</span></div>
        {r.mails.length === 0
          ? <p className="empty">{t('admin.customerMail.empty')}</p>
          : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr>
                  <th>{t('admin.customerMail.colSubject')}</th><th>{t('admin.customerMail.colTemplate')}</th>
                  <th>{t('admin.customerMail.colStatus')}</th><th>{t('admin.customerMail.colSendAt')}</th>
                  <th>{t('admin.customerMail.colResult')}</th><th />
                </tr></thead>
                <tbody>
                  {r.mails.map((m) => (
                    <tr key={m.id} data-mail-row={m.id}>
                      <td>{m.subject}</td>
                      <td>{t(`admin.customerMail.templates.${m.template}` as MsgKey)}</td>
                      <td><span className={`badge ${STATUS_BADGE[m.status] ?? 'badge-muted'}`}>{t(`admin.customerMail.status.${m.status}` as MsgKey)}</span></td>
                      <td>{m.sendAt ? fmtDateTime(m.sendAt) : '—'}</td>
                      <td className="small">{m.status === 'DRAFT' || !m.jobs ? '—' : t('admin.customerMail.result', { sent: m.jobs.sent, pending: m.jobs.pending, failed: m.jobs.failed, skipped: m.jobs.skipped })}</td>
                      <td className="actions"><Link className="btn" href={`/admin/eposta/${m.id}`}>{t('admin.customerMail.open')}</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>
      <section className="card" data-mail-app-announce>
        <h2>{t('admin.customerMail.appAnnounceTitle')}</h2>
        <p className="muted small">{t('admin.customerMail.appAnnounceText')}</p>
        <Link className="btn" href="/admin/duyuru">{t('admin.customerMail.appAnnounceLink')}</Link>
      </section>
    </>
  );
}
