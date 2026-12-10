import Link from 'next/link';
import { requirePermission } from '@/lib/auth/session';
import { getT, type MsgKey } from '@/lib/i18n';
import { TEMPLATE_TEXT, pickLang, pickTemplate } from '@/server/mail/templates/customer-mail.js';
import MailFields from '../MailFields';
import { createMailAction } from '../actions';

export const dynamic = 'force-dynamic';

// Yeni e-posta (4.10.0, karar 348): seçilen şablonun hazır metniyle açılır; "Taslağı oluştur" taslak kaydeder.
export default async function NewCustomerMailPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePermission('USER_MANAGE');
  const { t } = await getT();
  const sp = await searchParams;
  const template = pickTemplate(sp.sablon);
  const lang = pickLang(sp.dil);
  const txt = TEMPLATE_TEXT[template][lang];
  const err = sp.error && /^[A-Z_]{1,32}$/.test(sp.error) ? (`admin.customerMail.errors.${sp.error}` as MsgKey) : null;
  return (
    <>
      <p><Link href="/admin/eposta">{t('admin.customerMail.back')}</Link></p>
      <div className="page-head">
        <h1>{t('admin.customerMail.newTitle')} — {t(`admin.customerMail.templates.${template}` as MsgKey)}</h1>
        <p className="muted">{t('admin.customerMail.newHint')}</p>
      </div>
      {err && <div className="alert alert-error">{t(err)}</div>}
      <form action={createMailAction} className="card stack" data-mail-create>
        <MailFields draft={{ template, lang, subject: txt.subject, heading: txt.heading, body: txt.body, ctaLabel: null, ctaUrl: null }} />
        <div><button className="btn btn-primary" data-mail-create-btn>{t('admin.customerMail.form.create')}</button></div>
      </form>
    </>
  );
}
