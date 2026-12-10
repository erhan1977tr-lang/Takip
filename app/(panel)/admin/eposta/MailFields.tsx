import { getT, type MsgKey } from '@/lib/i18n';
import { CUSTOMER_MAIL_LIMITS, CUSTOMER_MAIL_TEMPLATES } from '@/server/mail/templates/customer-mail.js';

export type MailDraft = { template: string; lang: string; subject: string; heading: string; body: string; ctaLabel: string | null; ctaUrl: string | null };

// Taslak alanları (yeni e-posta ve düzenleme aynı alanları kullanır). Yalnızca düz metin; doğrulama sunucuda (parseDraft).
export default async function MailFields({ draft }: { draft: MailDraft }) {
  const { t } = await getT();
  const L = CUSTOMER_MAIL_LIMITS;
  return (
    <>
      <div className="grid-2">
        <label className="field">{t('admin.customerMail.form.template')}
          <select name="template" defaultValue={draft.template} data-mail-field="template">
            {CUSTOMER_MAIL_TEMPLATES.map((tpl) => <option key={tpl} value={tpl}>{t(`admin.customerMail.templates.${tpl}` as MsgKey)}</option>)}
          </select>
        </label>
        <label className="field">{t('admin.customerMail.form.lang')}
          <select name="lang" defaultValue={draft.lang} data-mail-field="lang">
            <option value="ro">{t('admin.customerMail.form.langRo')}</option>
            <option value="tr">{t('admin.customerMail.form.langTr')}</option>
          </select>
        </label>
      </div>
      <label className="field">{t('admin.customerMail.form.subject')}
        <input name="subject" required maxLength={L.subject} defaultValue={draft.subject} data-mail-field="subject" />
      </label>
      <label className="field">{t('admin.customerMail.form.heading')}
        <input name="heading" maxLength={L.heading} defaultValue={draft.heading} data-mail-field="heading" />
      </label>
      <label className="field">{t('admin.customerMail.form.body')}
        <textarea name="body" required maxLength={L.body} rows={10} defaultValue={draft.body} data-mail-field="body" />
      </label>
      <div className="hint">{t('admin.customerMail.form.bodyHint')}</div>
      <h3 className="sub-title">{t('admin.customerMail.form.cta')}</h3>
      <div className="grid-2">
        <label className="field">{t('admin.customerMail.form.ctaLabel')}
          <input name="ctaLabel" maxLength={L.ctaLabel} defaultValue={draft.ctaLabel ?? ''} data-mail-field="ctaLabel" />
        </label>
        <label className="field">{t('admin.customerMail.form.ctaUrl')}
          <input name="ctaUrl" type="url" maxLength={L.ctaUrl} placeholder="https://" defaultValue={draft.ctaUrl ?? ''} data-mail-field="ctaUrl" />
        </label>
      </div>
      <div className="hint">{t('admin.customerMail.form.ctaHint')}</div>
    </>
  );
}
