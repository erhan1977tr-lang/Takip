import Link from 'next/link';
import { db } from '@/lib/db';
import { requireAnyPermission } from '@/lib/auth/session';
import { userCan } from '@/lib/permissions';
import { getT, type MsgKey } from '@/lib/i18n';
import { fmtDateTime } from '@/lib/format';
import { AV_STATUS_KEY, avHealth, getAvSettings } from '@/server/files/antivirus.js';
import { AV_ERRORS, safeSignature } from '@/server/files/clamav.js';
import {
  saveAccountingAction, saveAntivirusAction, saveProductionApprovalAction, saveLoadingDateAction, saveDailyRateAction, saveFgoAction, saveTranslateAction, saveWarehouseAction, scanNowAction,
  savePushSettingsAction, saveApnsSettingsAction, testAntivirusAction, testFgoAction, testTranslateAction,
} from './actions';
import { getFgoSettings, manualInvoiceNumber } from '@/server/integrations/fgo.js';
import { btRateFor, getDailyRate } from '@/server/fx/bt.js';
import { BT_AUTO_ERRORS, getBtAutoSettings, getBtAutoState } from '@/server/fx/bt-auto.js';
import { BtAutoForm } from './BtAutoForm';
import { localDay } from '@/server/profile/dates.js';
import { getEnv } from '@/lib/env';
import { SERVER_IGNORED, ignoredOnServer } from '@/server/env.js';
import { getWarehouseSettings } from '@/server/profile/warehouse.js';
import { UNINVOICED_MAX_DAYS, getAccountingSettings } from '@/server/accounting/uninvoiced.js';
import { getApprovalSetting } from '@/server/orders/production-approval-service.js';
import { FIXED_MAX_DAYS, activeFixedDay, getLoadingDateSetting, localDayKey } from '@/server/orders/loading-date-setting.js';
import { failedTranslations, getTranslateSettings } from '@/server/notes/translation.js';
import { TRANSLATE_ERRORS, fakeTranslateOn } from '@/server/notes/provider.js';
import { SettingsTabs } from './SettingsTabs';
import { verifyResult } from '@/server/security/signed-param.js';
import { getPushSettings, pushStats } from '@/server/push/service.js';
import { apnsStats, getApnsSettings } from '@/server/push/apns-settings.js';

export const dynamic = 'force-dynamic';

const OK: Record<string, MsgKey> = {
  saved: 'admin.integrations.av.ok.saved',
  testOk: 'admin.integrations.av.ok.testOk',
  scanned: 'admin.integrations.av.ok.scanned',
};
const ERR: Record<string, MsgKey> = {
  testFailed: 'admin.integrations.av.errors.testFailed',
  testNotDetected: 'admin.integrations.av.errors.testNotDetected',
  scanStopped: 'admin.integrations.av.errors.scanStopped',
};

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  // Kritik / güvenlik ayarları (FGO bağlantısı, not çevirisi anahtarı, antivirüs, ortam uyarıları) yalnızca SETTINGS_MANAGE
  // (gerçek yönetici); operasyonel ayarlar (günün BT kuru, fatura hatırlatma günü, depo alıcıları) OPS_SETTINGS_MANAGE —
  // Yönetici Yardımcısı yalnızca bunları görür (karar 219). Her işlem kendi yetkisini ayrıca ister (actions.ts).
  const user = await requireAnyPermission(['SETTINGS_MANAGE', 'OPS_SETTINGS_MANAGE']);
  const full = userCan(user, 'SETTINGS_MANAGE');
  const ops = userCan(user, 'OPS_SETTINGS_MANAGE');
  const { t } = await getT();
  const sp = await searchParams;
  // Adresteki serbest metin yalnızca işlemin imzaladığı haliyle gösterilir (karar 288 — D14): imzasız / değiştirilmiş metin
  // ("sahte uyarı") ekrana yazılmaz, yerine sabit metin
  const resultScope = sp.ok ? `ok:${sp.ok}` : `error:${sp.error ?? ''}`;
  // İmza bu kullanıcıya ve kısa süreye bağlıdır (karar 289)
  const trusted = verifyResult({ secret: getEnv().AUTH_SECRET, scope: resultScope, userId: user.id, values: [sp.detail ?? '', sp.types ?? ''], sig: sp.sig, exp: sp.exp });
  const detail = trusted ? (sp.detail ?? '') : '';
  const types = trusted ? (sp.types ?? '') : '';
  // Gerçek sunucuda yok sayılan ayarların ADLARI — yalnızca bilinen sabit adlar (değer bu sayfaya hiç gelmez)
  const ignoredNames: string[] = full ? ignoredOnServer() : [];
  const envIgnored = SERVER_IGNORED.filter((name: string) => ignoredNames.includes(name));
  const s = await getAvSettings(db);
  const [health, pendingFiles, pendingDrawings, infectedFiles, infectedDrawings, statusRow, blocked, pendingDrawingFiles, infectedDrawingFiles] = await Promise.all([
    full && s.enabled ? avHealth(s) : Promise.resolve(null),
    db.orderFile.count({ where: { scanStatus: 'PENDING' } }),
    db.drawing.count({ where: { scanStatus: 'PENDING' } }),
    db.orderFile.findMany({ where: { scanStatus: 'INFECTED' }, orderBy: { scannedAt: 'desc' }, take: 20, include: { order: { select: { id: true, orderNo: true } } } }),
    db.drawing.findMany({ where: { scanStatus: 'INFECTED' }, orderBy: { scannedAt: 'desc' }, take: 20, include: { order: { select: { id: true, orderNo: true } } } }),
    db.integrationSetting.findUnique({ where: { key: AV_STATUS_KEY } }),
    db.auditLog.findMany({
      where: { action: 'FILE_INFECTED', entityType: 'Upload' }, orderBy: { createdAt: 'desc' }, take: 10,
      include: { user: { select: { name: true, email: true } } },
    }),
    db.drawingFile.count({ where: { scanStatus: 'PENDING' } }),
    db.drawingFile.findMany({ where: { scanStatus: 'INFECTED' }, orderBy: { scannedAt: 'desc' }, take: 20, include: { drawing: { select: { version: true, order: { select: { id: true, orderNo: true } } } } } }),
  ]);
  const quarantine = [
    ...infectedFiles.map((f) => ({ id: f.id, name: f.name, order: f.order, signature: f.scanSignature, at: f.scannedAt })),
    ...infectedDrawings.map((d) => ({ id: d.id, name: d.fileName ?? `v${d.version}`, order: d.order, signature: d.scanSignature, at: d.scannedAt })),
    ...infectedDrawingFiles.map((f) => ({ id: f.id, name: `v${f.drawing.version} · ${f.name}`, order: f.drawing.order, signature: f.scanSignature, at: f.scannedAt })),
  ].sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
  const worker = (statusRow?.value ?? null) as { lastRun?: string } | null;
  const fxToday = localDay(new Date(), getEnv().APP_TIMEZONE);
  const [fgo, fgoPending, fgoFailed, daily] = await Promise.all([
    getFgoSettings(db),
    db.notificationOutbox.count({ where: { type: { in: ['FGO_PROFORMA', 'FGO_INVOICE'] }, status: 'PENDING' } }),
    db.notificationOutbox.count({ where: { type: { in: ['FGO_PROFORMA', 'FGO_INVOICE'] }, status: 'FAILED' } }),
    getDailyRate(db),
  ]);
  // Otomatik BT kuru (4.2.30): anahtarın kendisi buraya hiç gelmez — yalnızca var olup olmadığı
  const [btAuto, btState, btToday] = await Promise.all([getBtAutoSettings(db), getBtAutoState(db), btRateFor(db, fxToday)]);
  const btReason = (code: unknown) => (BT_AUTO_ERRORS.includes(code as never) ? t(`admin.integrations.fgo.auto.reason.${code}` as MsgKey) : '—');
  const btAt = (iso: unknown) => (typeof iso === 'string' ? fmtDateTime(new Date(iso)) : '—');
  // Fatura numarasını FGO verir; burada yalnızca yöneticinin (varsa) tek seferlik elle numarası gösterilir
  const nextInvoice = manualInvoiceNumber(fgo);
  const accounting = await getAccountingSettings(db);
  // Müşteri üretim onayı (4.2.1): yalnızca bundan sonra oluşturulan müşteri cam siparişlerini kapsar
  const approval = full ? await getApprovalSetting(db) : null;
  // Sabit tahmini yükleme tarihi (4.2.35): cam / profil ayrı; varsayılan otomatik hesap
  const loadingDate = full ? await getLoadingDateSetting(db) : null;
  const ldToday = localDayKey(new Date(), getEnv().APP_TIMEZONE);
  // Not çevirisi (karar 127): anahtarın kendisi buraya hiç gelmez — yalnızca kayıtlı olup olmadığı
  const [noteTr, trFailed] = await Promise.all([getTranslateSettings(db), failedTranslations(db)]);
  const [pushCfg, pushNums] = full ? await Promise.all([getPushSettings(db), pushStats(db)]) : [null, null];
  const [apnsCfg, apnsNums] = full ? await Promise.all([getApnsSettings(db), apnsStats(db)]) : [null, null];
  const apnsBad = ['KEY_ID', 'TEAM_ID', 'BUNDLE_ID', 'KEY', 'KEY_REQUIRED'].includes(String(sp.detail)) ? String(sp.detail) : 'OTHER';
  const trBad = ['KEY', 'KEY_FORMAT', 'FORBIDDEN'].includes(sp.detail ?? '') ? sp.detail : 'KEY_FORMAT';
  const trReason = TRANSLATE_ERRORS.includes(sp.code ?? '') ? sp.code : 'ERROR';
  const [wh, whPending, whFailed] = await Promise.all([
    getWarehouseSettings(db),
    db.notificationOutbox.count({ where: { type: 'WAREHOUSE_EMAIL', status: 'PENDING' } }),
    db.notificationOutbox.count({ where: { type: 'WAREHOUSE_EMAIL', status: 'FAILED' } }),
  ]);

  // Adresteki değerler serbest metin olarak gösterilmez (karar 150): imza adı güvenli karakterlere indirilir, sayılar
  // yalnızca rakamdır, hata ayrıntısı yalnızca bilinen sabit kodlardan biridir ve sabit metne çevrilir
  const count = (v: string | undefined) => (/^\d{1,6}$/.test(v ?? '') ? String(v) : '0');
  const okMsg = sp.ok && OK[sp.ok] ? t(OK[sp.ok], { signature: safeSignature(sp.signature), scanned: count(sp.scanned), clean: count(sp.clean), infected: count(sp.infected) }) : null;
  const avReason = (AV_ERRORS as readonly string[]).find((code) => code === sp.detail) ?? 'unknown';
  const errMsg = sp.error && ERR[sp.error] ? t(ERR[sp.error], { error: t(`admin.integrations.av.reason.${avReason}` as MsgKey) }) : null;
  const status = !s.enabled
    ? { cls: 'alert-warn', text: t('admin.integrations.av.statusOff') }
    : health?.reachable
      ? { cls: 'alert-ok', text: t('admin.integrations.av.statusOk', { engine: health.engine ?? 'ClamAV', date: health.signaturesDate ?? '—' }) }
      : { cls: 'alert-error', text: t('admin.integrations.av.statusDown', { host: s.host, port: s.port }) };

  return (
    <>
      {/* Menüde "Ayarlar" (eski adı "Entegrasyonlar"): bu sayfa Entegrasyonlar sekmesidir; Tedarikçiler ayrı sekme (karar 179) */}
      <div className="page-head">
        <h1>{t('supplier.settingsTabs.title')}</h1>
        <p className="muted">{t('admin.integrations.intro')}</p>
      </div>
      <SettingsTabs user={user} active="integrations" />
      {/* Ortam uyarıları (karar 151): gerçek sunucuda YOK SAYILAN test / demo ayarları. Yalnızca ayarın ADI ve sabit bir
          açıklama gösterilir — değer, yol, sır gösterilmez. Uyarı yoksa kart hiç çizilmez. */}
      {envIgnored.length > 0 && (
        <div className="card" id="ortam-uyarilari">
          <h2>{t('admin.integrations.env.title')}</h2>
          <div className="alert alert-warn" style={{ marginTop: 8 }}>{t('admin.integrations.env.intro')}</div>
          <ul className="small" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
            {envIgnored.map((name) => (
              <li key={name} data-env-ignored={name}><span className="mono">{name}</span> — {t(`admin.integrations.env.ignored.${name}` as MsgKey)}</li>
            ))}
          </ul>
          <p className="muted small" style={{ marginTop: 8 }}>{t('admin.integrations.env.hint')}</p>
        </div>
      )}
      {okMsg && <div className="alert alert-ok">{okMsg}</div>}
      {errMsg && <div className="alert alert-error">{errMsg}</div>}
      {sp.ok === 'warehouse' && <div className="alert alert-ok">{t('profile.settings.saved')}</div>}
      {sp.error === 'warehouse' && <div className="alert alert-error">{t('profile.settings.bad', { list: detail || '—' })}</div>}

      {/* FGO (fatura sistemi; Aşama 6b) — bağlantı ayarları kritik: yalnızca SETTINGS_MANAGE */}
      {full && (<>
      {sp.ok === 'fgo' && <div className="alert alert-ok">{t('admin.integrations.fgo.saved')}</div>}
      {sp.error === 'fgo' && <div className="alert alert-error">{t('admin.integrations.fgo.bad', { what: detail || '—' })}</div>}
      {sp.ok === 'fgoTest' && <div className="alert alert-ok">{t('admin.integrations.fgo.testOk', { message: detail || '—' })}{types ? <> · {t('admin.integrations.fgo.types', { list: types })}</> : null}</div>}
      {sp.error === 'fgoTest' && <div className="alert alert-error">{t('admin.integrations.fgo.testFailed', { message: detail || '—' })}{types ? <> · {t('admin.integrations.fgo.types', { list: types })}</> : null}</div>}
      <form action={saveFgoAction} className="card" id="fgo">
        <h2>{t('admin.integrations.fgo.title')}</h2>
        <p className="muted small">{t('admin.integrations.fgo.intro')}</p>
        <label className="check"><input type="checkbox" name="enabled" defaultChecked={fgo.enabled} /> {t('admin.integrations.fgo.enabled')}</label>
        <div className="grid" style={{ marginTop: 10 }}>
          <div>
            <label htmlFor="fgo-env">{t('admin.integrations.fgo.env')}</label>
            <select id="fgo-env" name="env" defaultValue={fgo.env}>
              <option value="test">{t('admin.integrations.fgo.envTest')}</option>
              <option value="prod">{t('admin.integrations.fgo.envProd')}</option>
            </select>
          </div>
          <div><label htmlFor="fgo-cui">{t('admin.integrations.fgo.cui')}</label><input id="fgo-cui" name="cui" defaultValue={fgo.cui} maxLength={12} /></div>
          <div>
            <label htmlFor="fgo-key">{t('admin.integrations.fgo.key')}</label>
            <input id="fgo-key" name="privateKey" type="password" autoComplete="new-password" placeholder={fgo.hasKey ? t('admin.integrations.fgo.keySaved') : ''} />
            <div className="hint">{fgo.hasKey ? t('admin.integrations.fgo.keyHintSaved') : t('admin.integrations.fgo.keyHint')}</div>
            {fgo.hasKey && <label className="check small"><input type="checkbox" name="clearKey" /> {t('admin.integrations.fgo.clearKey')}</label>}
          </div>
          <div><label htmlFor="fgo-ps">{t('admin.integrations.fgo.proformaSeries')}</label><input id="fgo-ps" name="proformaSeries" defaultValue={fgo.proformaSeries} maxLength={10} style={{ textTransform: 'uppercase' }} /></div>
          <div><label htmlFor="fgo-is">{t('admin.integrations.fgo.invoiceSeries')}</label><input id="fgo-is" name="invoiceSeries" defaultValue={fgo.invoiceSeries} maxLength={10} style={{ textTransform: 'uppercase' }} /></div>
          <div><label htmlFor="fgo-vat">{t('admin.integrations.fgo.vat')}</label><input id="fgo-vat" name="vatRate" inputMode="decimal" defaultValue={String(fgo.vatRate)} maxLength={5} /></div>
          <div><label htmlFor="fgo-pt">{t('admin.integrations.fgo.proformaType')}</label><input id="fgo-pt" name="proformaType" defaultValue={fgo.proformaType} maxLength={50} /><div className="hint">{t('admin.integrations.fgo.typeHint')}</div></div>
          <div><label htmlFor="fgo-it">{t('admin.integrations.fgo.invoiceType')}</label><input id="fgo-it" name="invoiceType" defaultValue={fgo.invoiceType} maxLength={50} /></div>
          <div>
            <label htmlFor="fgo-limit">{t('admin.integrations.fgo.dailyLimit')}</label>
            <input id="fgo-limit" name="dailyLimit" type="number" min={0} max={1000} defaultValue={fgo.dailyLimit} />
            <div className="hint">{t('admin.integrations.fgo.dailyLimitHint')}</div>
          </div>
          <div>
            <label htmlFor="fgo-next">{t('admin.integrations.fgo.invoiceNext')}</label>
            <input id="fgo-next" name="invoiceNext" type="number" min={1} max={99999999} defaultValue={fgo.invoiceNext ?? ''} />
            <div className="hint">
              {t('admin.integrations.fgo.invoiceNextHint')}{' '}
              {nextInvoice ? t('admin.integrations.fgo.invoiceNextWill', { no: `${fgo.invoiceSeries}${nextInvoice}` }) : t('admin.integrations.fgo.invoiceNextAuto')}
            </div>
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
          <span className={`small ${fgoFailed ? 'danger' : 'muted'}`}>{t('admin.integrations.fgo.queue', { pending: fgoPending, failed: fgoFailed })}</span>
          <button className="btn btn-primary">{t('admin.integrations.fgo.save')}</button>
        </div>
      </form>
      <div className="row" style={{ marginTop: -8, marginBottom: 16 }}>
        <form action={testFgoAction}><button className="btn">{t('admin.integrations.fgo.test')}</button></form>
      </div>
      </>)}
      {/* Operasyonel ayarlar (OPS_SETTINGS_MANAGE — yönetici ve Yönetici Yardımcısı): günün BT kuru, fatura uyarısı, depo alıcıları */}
      {ops && (<>
      {sp.ok === 'fxDaily' && <div className="alert alert-ok">{t('admin.integrations.fgo.dailySaved', { rate: sp.rate ?? '' })}</div>}
      {sp.error === 'fxDaily' && <div className="alert alert-error">{t('admin.integrations.fgo.dailyBad')}</div>}
      <form action={saveDailyRateAction} className="card" id="kur">
        <h2>{t('admin.integrations.fgo.dailyTitle')}</h2>
        <p className="muted small">{t('admin.integrations.fgo.dailyIntro')}</p>
        <div className="row">
          <label htmlFor="fx-daily" style={{ margin: 0 }}>{t('admin.integrations.fgo.dailyRate')}</label>
          <input id="fx-daily" name="rate" inputMode="decimal" maxLength={10} style={{ width: 120 }} defaultValue={daily?.day === fxToday ? daily.rate.toFixed(4) : ''} />
          <button className="btn btn-primary">{t('admin.integrations.fgo.dailySave')}</button>
          <span className="muted small">
            {daily?.day === fxToday ? t('admin.integrations.fgo.dailyToday', { rate: daily.rate.toFixed(4) })
              : daily ? t('admin.integrations.fgo.dailyOld', { rate: daily.rate.toFixed(4), day: daily.day.split('-').reverse().join('.') }) : t('admin.integrations.fgo.dailyNone')}
          </span>
        </div>
        {/* Otomatik okuma durumu (4.2.30) — herkes için yalnızca okunur bilgi; ayar yalnızca yöneticide */}
        {daily?.day === fxToday && daily.source === 'AUTO' && <p className="small">{t('admin.integrations.fgo.auto.statusAuto', { rate: daily.rate.toFixed(4), slot: daily.slot ?? '—', at: btAt(daily.at) })}</p>}
        {btAuto.enabled && daily?.day === fxToday && daily.source !== 'AUTO' && <p className="small">{t('admin.integrations.fgo.auto.statusManual')}</p>}
        {btAuto.enabled && btToday && btToday.sourceDay !== fxToday && <p className="small danger">{t('admin.integrations.fgo.auto.statusCarry', { rate: btToday.rate.toFixed(4), day: btToday.sourceDay.split('-').reverse().join('.') })}</p>}
      </form>
      <div className="card" id="kur-otomatik-kart">
        <h2>{t('admin.integrations.fgo.auto.title')}</h2>
        <p className="muted small">{t('admin.integrations.fgo.auto.intro')}</p>
        {btState.last && <p className="small">{t('admin.integrations.fgo.auto.lastRead', { rate: Number(btState.last.rate).toFixed(4), at: btAt(btState.last.at) })}</p>}
        {btState.lastError && <p className="small danger">{t('admin.integrations.fgo.auto.lastError', { at: btAt(btState.lastError.at), reason: btReason(btState.lastError.code) })}</p>}
        {full && (
          <BtAutoForm
            enabled={btAuto.enabled} hasToken={btAuto.hasToken} tokenSetAt={btAuto.tokenSetAt ? fmtDateTime(new Date(btAuto.tokenSetAt)) : null}
            m={{
              enabled: t('admin.integrations.fgo.auto.enabled'), save: t('admin.integrations.fgo.auto.save'), rotate: t('admin.integrations.fgo.auto.rotate'),
              rotateConfirm: t('admin.integrations.fgo.auto.rotateConfirm'), saved: t('admin.integrations.fgo.auto.saved'),
              tokenTitle: t('admin.integrations.fgo.auto.tokenTitle'), tokenHint: t('admin.integrations.fgo.auto.tokenHint'),
              tokenNone: t('admin.integrations.fgo.auto.tokenNone'), tokenSet: t('admin.integrations.fgo.auto.tokenSet', { at: '{at}' }),
            }}
          />
        )}
      </div>

      {/* Muhasebe uyarısı (karar 126): yüklenmiş ama kapanış faturası kesilmemiş cam kaç gün sonra uyarılır */}
      {sp.ok === 'accounting' && <div className="alert alert-ok">{t('admin.integrations.accounting.saved')}</div>}
      {sp.error === 'accounting' && <div className="alert alert-error">{t('admin.integrations.accounting.bad', { max: UNINVOICED_MAX_DAYS })}</div>}
      <form action={saveAccountingAction} className="card" id="muhasebe">
        <h2>{t('admin.integrations.accounting.title')}</h2>
        <div className="row">
          <label htmlFor="acc-uninvoiced" style={{ margin: 0 }}>{t('admin.integrations.accounting.days')}</label>
          <input id="acc-uninvoiced" name="uninvoicedDays" type="number" min={0} max={UNINVOICED_MAX_DAYS} step={1} required style={{ width: 90 }} defaultValue={accounting.uninvoicedDays} />
          <button className="btn btn-primary">{t('common.save')}</button>
        </div>
        <div className="hint">{t('admin.integrations.accounting.hint', { max: UNINVOICED_MAX_DAYS })}</div>
      </form>
      </>)}

      {/* Sabit tahmini yükleme tarihi (4.2.35): otomatik hesabın yanında cam ve profil için ayrı "sonraki tahmini yükleme
          tarihi". Yalnızca YENİ siparişleri / müşterinin yeni gün seçimini etkiler; geçmişte kalan gün kendiliğinden yok sayılır. */}
      {full && loadingDate && (<>
      {sp.ok === 'loadingDate' && <div className="alert alert-ok">{t('admin.integrations.loadingDate.saved')}</div>}
      {sp.error === 'loadingDate' && (
        <div className="alert alert-error">
          {t(`admin.integrations.loadingDate.kind.${sp.kind === 'profile' ? 'profile' : 'glass'}` as MsgKey)}: {t(`admin.integrations.loadingDate.bad.${['BAD_DATE', 'PAST_DATE', 'TOO_FAR'].includes(sp.code ?? '') ? sp.code : 'BAD_DATE'}` as MsgKey, { max: FIXED_MAX_DAYS })}
        </div>
      )}
      <form action={saveLoadingDateAction} className="card" id="yukleme-tarihi">
        <h2>{t('admin.integrations.loadingDate.title')}</h2>
        <p className="muted small">{t('admin.integrations.loadingDate.intro')}</p>
        {(['glass', 'profile'] as const).map((kind) => {
          const cur = loadingDate[kind];
          const active = activeFixedDay(loadingDate, kind, ldToday);
          const expired = cur.mode === 'FIXED' && !active;
          return (
            <fieldset key={kind} className="loading-date-kind" data-loading-date={kind} style={{ border: '1px solid var(--border, #e5e7eb)', borderRadius: 8, padding: '10px 12px', marginTop: 10 }}>
              <legend style={{ fontWeight: 600, padding: '0 6px' }}>{t(`admin.integrations.loadingDate.kind.${kind}` as MsgKey)}</legend>
              <label className="check"><input type="radio" name={`${kind}Mode`} value="AUTO" defaultChecked={cur.mode !== 'FIXED'} /> {t(`admin.integrations.loadingDate.auto.${kind}` as MsgKey)}</label>
              <label className="check"><input type="radio" name={`${kind}Mode`} value="FIXED" defaultChecked={cur.mode === 'FIXED'} /> {t('admin.integrations.loadingDate.fixed')}</label>
              <div className="row" style={{ marginTop: 6 }}>
                <label htmlFor={`ld-${kind}`} style={{ margin: 0 }}>{t('admin.integrations.loadingDate.date')}</label>
                <input id={`ld-${kind}`} name={`${kind}Date`} type="date" min={ldToday} defaultValue={cur.date ?? ''} style={{ width: 170 }} />
              </div>
              <div className="muted small" style={{ marginTop: 6 }} data-loading-date-state={active ? 'fixed' : 'auto'}>
                {active
                  ? t(`admin.integrations.loadingDate.stateFixed.${kind}` as MsgKey, { date: active.split('-').reverse().join('.') })
                  : expired
                    ? t('admin.integrations.loadingDate.stateExpired', { date: (cur.date ?? '').split('-').reverse().join('.') })
                    : t('admin.integrations.loadingDate.stateAuto')}
              </div>
            </fieldset>
          );
        })}
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn btn-primary">{t('common.save')}</button>
        </div>
        <div className="hint">{t('admin.integrations.loadingDate.hint')}</div>
      </form>
      </>)}

      {/* Müşteri üretim onayı (4.2.1): iş akışı anahtarı — yalnızca SETTINGS_MANAGE. Açık / kapalı yalnızca YENİ siparişleri
          belirler; mevcut siparişler değişmez (geriye dönük hiçbir şey yazılmaz). */}
      {full && approval && (<>
      {sp.ok === 'productionApproval' && <div className="alert alert-ok">{t('admin.integrations.productionApproval.saved')}</div>}
      {sp.error === 'productionApproval' && <div className="alert alert-error">{t('admin.integrations.productionApproval.badCutoff')}</div>}
      <form action={saveProductionApprovalAction} className="card" id="uretim-onayi">
        <h2>{t('admin.integrations.productionApproval.title')}</h2>
        <p className="muted small">{t('admin.integrations.productionApproval.intro')}</p>
        <label className="check"><input type="checkbox" name="enabled" defaultChecked={approval.enabled} data-production-approval-enabled /> {t('admin.integrations.productionApproval.enabled')}</label>
        <div className="row" style={{ marginTop: 10 }}>
          <label htmlFor="uretim-onayi-kesim" style={{ margin: 0 }}>{t('admin.integrations.productionApproval.cutoff')}</label>
          <input id="uretim-onayi-kesim" name="cutoff" type="date" required defaultValue={approval.cutoff} style={{ width: 170 }} />
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn btn-primary">{t('common.save')}</button>
          <span className="muted small" data-production-approval-state={approval.enabled ? 'on' : 'off'}>{approval.enabled ? t('admin.integrations.productionApproval.on') : t('admin.integrations.productionApproval.off')}</span>
        </div>
        <div className="hint">{t('admin.integrations.productionApproval.hint')}</div>
      </form>
      </>)}

      {/* Telefon bildirimleri (4.2.33, karar 331): tümünü açma / kapama (acil durdurma) — yalnızca SETTINGS_MANAGE */}
      {full && pushCfg && pushNums && (
      <form action={savePushSettingsAction} className="card" id="push">
        <h2>{t('admin.integrations.push.title')}</h2>
        <p className="muted small">{t('admin.integrations.push.intro')}</p>
        {sp.ok === 'push' && <div className="alert alert-ok">{t('admin.integrations.push.saved')}</div>}
        <label className="check"><input type="checkbox" name="enabled" defaultChecked={pushCfg.enabled} /> {t('admin.integrations.push.enabled')}</label>
        <p className="muted small" data-push-stats>
          {pushCfg.publicKey ? t('admin.integrations.push.stats', { devices: pushNums.subscriptions, users: pushNums.users }) : t('admin.integrations.push.noKeys')}
        </p>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <button className="btn btn-primary">{t('admin.integrations.push.save')}</button>
          <Link className="btn" href="/admin/duyuru">{t('admin.integrations.push.announce')}</Link>
        </div>
      </form>
      )}

      {/* iPhone uygulaması bildirimleri (4.5.0, karar 337): Apple anahtarı yalnızca burada girilir, gösterilmez — SETTINGS_MANAGE */}
      {full && apnsCfg && apnsNums && (
      <form action={saveApnsSettingsAction} className="card" id="apns">
        <h2>{t('admin.integrations.apns.title')}</h2>
        <p className="muted small">{t('admin.integrations.apns.intro')}</p>
        {sp.ok === 'apns' && <div className="alert alert-ok">{t('admin.integrations.apns.saved')}</div>}
        {sp.error === 'apns' && <div className="alert alert-error">{t(`admin.integrations.apns.bad.${apnsBad}` as MsgKey)}</div>}
        <p data-apns-state>
          <span className={`badge ${apnsCfg.ready ? 'badge-ok' : ''}`}>{apnsCfg.ready ? t('admin.integrations.apns.ready') : t('admin.integrations.apns.notReady')}</span>
          {' '}<span className="muted small">{t('admin.integrations.push.stats', { devices: apnsNums.devices, users: apnsNums.users })}</span>
        </p>
        {apnsCfg.ready && pushCfg && !pushCfg.enabled && <div className="alert alert-warn">{t('admin.integrations.apns.pushOff')}</div>}
        {apnsNums.state && apnsNums.state !== 'OK' && (
          <div className="alert alert-error" data-apns-status={apnsNums.state}>
            {t(`admin.integrations.apns.state.${apnsNums.state}` as MsgKey)}{apnsNums.at ? ` (${fmtDateTime(apnsNums.at)})` : ''}
          </div>
        )}
        {apnsNums.state === 'OK' && apnsNums.at && <p className="muted small" data-apns-status="OK">{t('admin.integrations.apns.state.OK')} ({fmtDateTime(apnsNums.at)})</p>}
        <div className="grid" style={{ marginTop: 10 }}>
          <div>
            <label htmlFor="apns-key-id">{t('admin.integrations.apns.keyId')}</label>
            <input id="apns-key-id" name="keyId" defaultValue={apnsCfg.keyId} maxLength={10} autoComplete="off" spellCheck={false} />
          </div>
          <div>
            <label htmlFor="apns-team-id">{t('admin.integrations.apns.teamId')}</label>
            <input id="apns-team-id" name="teamId" defaultValue={apnsCfg.teamId} maxLength={10} autoComplete="off" spellCheck={false} />
          </div>
          <div>
            <label htmlFor="apns-bundle">{t('admin.integrations.apns.bundleId')}</label>
            <input id="apns-bundle" name="bundleId" defaultValue={apnsCfg.bundleId || 'ro.gkh.takip'} maxLength={155} autoComplete="off" spellCheck={false} />
          </div>
        </div>
        <div style={{ marginTop: 10 }}>
          <label htmlFor="apns-pem">{t('admin.integrations.apns.key')} {apnsCfg.hasKey && <span className="badge badge-ok">{t('admin.integrations.apns.keySaved')}</span>}</label>
          <textarea id="apns-pem" name="pem" rows={6} autoComplete="off" spellCheck={false} placeholder={apnsCfg.hasKey ? t('admin.integrations.apns.keyKeep') : '-----BEGIN PRIVATE KEY-----'} />
          <div className="hint">{t('admin.integrations.apns.keyHint')}</div>
        </div>
        {apnsCfg.hasKey && <label className="check"><input type="checkbox" name="clear" /> {t('admin.integrations.apns.clear')}</label>}
        <div className="row" style={{ marginTop: 12 }}><button className="btn btn-primary">{t('admin.integrations.apns.save')}</button></div>
      </form>
      )}

      {/* Not çevirisi (karar 127): sipariş notları yazılırken bir kez çevrilir; anahtar yalnızca burada girilir, gösterilmez */}
      {full && (<>
      {sp.ok === 'translate' && <div className="alert alert-ok">{t('admin.integrations.translate.saved')}</div>}
      {sp.error === 'translate' && <div className="alert alert-error">{t(`admin.integrations.translate.bad.${trBad}` as MsgKey)}</div>}
      {sp.ok === 'translateTest' && <div className="alert alert-ok">{t('admin.integrations.translate.testOk', { sample: detail || '—' })}</div>}
      {sp.error === 'translateTest' && (
        <div className="alert alert-error">
          {t('admin.integrations.translate.testFailed', { reason: t(`order.notes.translation.reason.${trReason}` as MsgKey) })}
          {detail ? <> {t('admin.integrations.translate.testDetail', { detail: detail.slice(0, 200) })}</> : null}
        </div>
      )}
      <form action={saveTranslateAction} className="card" id="ceviri">
        <h2>{t('admin.integrations.translate.title')}</h2>
        <p className="muted small">{t('admin.integrations.translate.intro')}</p>
        {fakeTranslateOn() && <div className="alert alert-warn">{t('admin.integrations.translate.fake')}</div>}
        <label className="check"><input type="checkbox" name="enabled" defaultChecked={noteTr.enabled} /> {t('admin.integrations.translate.enabled')}</label>
        <div className="grid" style={{ marginTop: 10 }}>
          <div>
            <label htmlFor="tr-key">{t('admin.integrations.translate.key')}</label>
            <input id="tr-key" name="apiKey" type="password" autoComplete="new-password" maxLength={200} placeholder={noteTr.hasKey ? t('admin.integrations.translate.keySaved') : ''} />
            <div className="hint">{noteTr.hasKey ? t('admin.integrations.translate.keyHintSaved') : t('admin.integrations.translate.keyHint')}</div>
            {noteTr.hasKey && <label className="check small"><input type="checkbox" name="clearKey" /> {t('admin.integrations.translate.clearKey')}</label>}
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
          <span className="small">
            <span className="muted">{noteTr.enabled && noteTr.hasKey ? t('admin.integrations.translate.statusOn') : t('admin.integrations.translate.statusOff')}</span>
            {trFailed > 0 && <> <span className="text-danger" id="ceviri-hatali">{t('admin.integrations.translate.failed', { n: trFailed })}</span></>}
          </span>
          <button className="btn btn-primary">{t('admin.integrations.translate.save')}</button>
        </div>
      </form>
      <div className="row" style={{ marginTop: -8, marginBottom: 16 }}>
        <form action={testTranslateAction} id="ceviri-dene"><button className="btn" disabled={!noteTr.hasKey}>{t('admin.integrations.translate.test')}</button></form>
        <span className="muted small">{t('admin.integrations.translate.testHint')}</span>
      </div>
      </>)}

      {ops && (
      <form action={saveWarehouseAction} className="card" id="depo">
        <h2>{t('profile.settings.title')}</h2>
        <p className="muted small">{t('profile.settings.intro')}</p>
        <label htmlFor="wh-rcpt">{t('profile.settings.recipients')}</label>
        <input id="wh-rcpt" name="recipients" required defaultValue={wh.recipients.join(', ')} />
        <div className="hint">{t('profile.settings.recipientsHint')}</div>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
          <span className={`small ${whFailed ? 'danger' : 'muted'}`}>{t('profile.settings.queue', { pending: whPending, failed: whFailed })}</span>
          <button className="btn btn-primary">{t('profile.settings.save')}</button>
        </div>
      </form>
      )}

      {full && (<>

      <div className="card" id="antivirus">
        <h2>{t('admin.integrations.av.title')}</h2>
        <p className="muted small">{t('admin.integrations.av.intro')}</p>
        <div className={`alert ${status.cls}`} style={{ marginTop: 8 }}>{status.text}</div>
        <p className="small">
          {t('admin.integrations.av.pending', { n: pendingFiles + pendingDrawings + pendingDrawingFiles })} ·{' '}
          {t('admin.integrations.av.infected', { n: quarantine.length })} ·{' '}
          {worker?.lastRun ? t('admin.integrations.av.lastRun', { when: fmtDateTime(worker.lastRun) }) : t('admin.integrations.av.lastRunNever')}
        </p>

        <form action={saveAntivirusAction} style={{ marginTop: 12 }}>
          <label className="check"><input type="checkbox" name="enabled" defaultChecked={s.enabled} /> {t('admin.integrations.av.enabled')}</label>
          {/* Tarayıcının adresi salt-okunurdur (karar 150): yalnızca sunucu ayarından gelir, bu ekrandan / istekle değiştirilemez */}
          <table className="kv" id="av-target" style={{ marginTop: 10 }}>
            <tbody>
              <tr><td>{t('admin.integrations.av.host')}</td><td className="mono" data-av-host>{s.host}</td></tr>
              <tr><td>{t('admin.integrations.av.port')}</td><td className="mono" data-av-port>{s.port}</td></tr>
            </tbody>
          </table>
          <div className="hint">{t('admin.integrations.av.targetNote')}</div>
          <fieldset style={{ marginTop: 10, border: 0, padding: 0 }}>
            <legend className="small"><b>{t('admin.integrations.av.onUnavailable')}</b></legend>
            <label className="check"><input type="radio" name="onUnavailable" value="accept" defaultChecked={s.onUnavailable === 'accept'} /> {t('admin.integrations.av.accept')}</label>
            <label className="check"><input type="radio" name="onUnavailable" value="reject" defaultChecked={s.onUnavailable === 'reject'} /> {t('admin.integrations.av.reject')}</label>
          </fieldset>
          <div className="row" style={{ marginTop: 12 }}><button className="btn btn-primary">{t('admin.integrations.av.save')}</button></div>
        </form>
        <div className="row" style={{ marginTop: 12 }}>
          <form action={testAntivirusAction}><button className="btn">{t('admin.integrations.av.test')}</button></form>
          <form action={scanNowAction}><button className="btn">{t('admin.integrations.av.scanNow')}</button></form>
        </div>
      </div>

      <div className="card card-flush">
        <div className="card-head"><h2 style={{ margin: 0 }}>{t('admin.integrations.av.quarantineTitle')}</h2></div>
        {quarantine.length === 0 ? <div className="empty">{t('admin.integrations.av.quarantineEmpty')}</div> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('admin.integrations.av.cols.file')}</th><th>{t('admin.integrations.av.cols.order')}</th><th>{t('admin.integrations.av.cols.signature')}</th><th>{t('admin.integrations.av.cols.date')}</th></tr></thead>
              <tbody>
                {quarantine.map((q) => (
                  <tr key={q.id}>
                    <td>{q.name}</td>
                    <td><Link className="order-no" href={`/siparisler/${q.order.id}`}>{q.order.orderNo}</Link></td>
                    <td className="mono small">{q.signature ? safeSignature(q.signature) : ''}</td>
                    <td>{fmtDateTime(q.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card card-flush">
        <div className="card-head"><h2 style={{ margin: 0 }}>{t('admin.integrations.av.blockedTitle')}</h2></div>
        {blocked.length === 0 ? <div className="empty">{t('admin.integrations.av.blockedEmpty')}</div> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('admin.integrations.av.cols.file')}</th><th>{t('admin.integrations.av.cols.user')}</th><th>{t('admin.integrations.av.cols.signature')}</th><th>{t('admin.integrations.av.cols.date')}</th></tr></thead>
              <tbody>
                {blocked.map((b) => {
                  const d = (b.details ?? {}) as { name?: string; signature?: string };
                  return (
                    <tr key={b.id}>
                      <td>{d.name ?? '—'}</td>
                      <td>{b.user?.name || b.user?.email || '—'}</td>
                      <td className="mono small">{d.signature ? safeSignature(d.signature) : '—'}</td>
                      <td>{fmtDateTime(b.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>)}
    </>
  );
}
