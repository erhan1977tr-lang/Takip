// Arka plan işçisi (sunucuda "worker" servisi olarak sürekli çalışır; docker compose).
//   - Taranmamış (PENDING) dosyaları antivirüsten geçirir: tarayıcıya yüklemede ulaşılamadıysa ya da eski dosyalar.
//   - Durumunu yönetici → Entegrasyonlar sayfası için kaydeder.
//   - Profil siparişi (Aşama 6): kuyruktaki depo e-postalarını (Comanda Depozit PDF'i + depo bağlantısı) gönderir; olmazsa yeniden dener.
//   - FGO (Aşama 6b): kuyruktaki proforma ve faturaları keser (BT kuruyla, RON).
//   - Cam FGO belgeleri (proforma / avans / fatura) ve müşteriye belge e-postaları.
//   - Sipariş olaylarının bildirim e-postaları (server/notifications/email.js; NOTIFY_EMAILS).
//   - Aynı olayların uygulama içi bildirimleri (zil): server/notifications/inapp.js — e-postadan bağımsız ayrı kanal.
//   - Muhasebe: açık FGO belgelerinin tutar / ödeme durumu saatte bir FGO'dan yenilenir (server/accounting/receivables.js).
//   - Oturum temizliği: süresi dolmuş / boşta kalmış oturum satırları saatte bir silinir (server/auth/session-policy.js).
//   - "Fatura bekliyor" (karar 126): yüklenmiş ama kapanış faturası kesilmemiş cam, ayardaki gün dolunca muhasebe yetkisine
//     saatte bir denetlenip kapsam başına bir kez bildirilir (server/accounting/uninvoiced.js). FGO'ya istek atılmaz.
//   - Otomatik arşiv (karar 158): fiziksel yüklemesi kanıtlı (kişinin "Yüklendi"si ya da eksiksiz yükleme onayı) cam siparişi
//     yükleme gününden 45 gün sonra mevcut arşiv durumuna geçer; 3.51.0'ın tarihe bakarak verdiği "Yüklendi"ler önce geri
//     alınır. Saatte bir (server/orders/auto-archive.js). Yalnızca veritabanı.
//   - Tedarikçi siparişleri (Paket 6): yöneticinin onaylayıp gönderdiği siparişin Türkçe e-postası (teknik eklerle), en çok
//     bir kez (server/suppliers/dispatch.js); tahmini yükleme tarihinden 2 gün önce yöneticiye hatırlatma (saatte bir).
//   - Günün BT kuru (4.2.30): otomatik okuma açıkken bir okuma saatinin (07:00 / 12:30 / 15:00) penceresi bittiğinde kur
//     gelmediyse ve bugün kur yoksa yöneticiye bildirim (server/fx/bt-auto.js). 4.9.0: aynı saatlerde BT'nin açık dosyası
//     (unit-exchange.xml) sunucudan çekilir (server/fx/bt-pull.js; o saatin kuru gelince bir daha istenmez).
//   node scripts/worker.mjs          → her dakika
//   node scripts/worker.mjs --once   → bir tur (testler)
import { PrismaClient } from '@prisma/client';
import { AV_STATUS_KEY, getAvSettings, scanPending } from '../server/files/antivirus.js';
import { dispatchDeliveredEmails, dispatchWarehouseEmails } from '../server/profile/warehouse.js';
import { dispatchFgoJobs, dispatchProfileAdvanceJobs } from '../server/profile/fgo-jobs.js';
import { financeReviewTick as reviewFinance } from '../server/finance/service.js';
import { AUTO_ADVANCE_EVERY_MS, autoAdvanceTick } from '../server/glass/auto-advance.js';
import { dispatchDocEmails, dispatchGlassJobs } from '../server/glass/billing.js';
import { dispatchBatchJobs } from '../server/glass/batch.js';
import { syncFgoDocuments } from '../server/accounting/receivables.js';
import { readMailConfig } from '../server/mail/config.js';
import { createTransport } from '../server/mail/transport.js';
import { outboxTransport } from '../server/mail/outbox-transport.js';
import { getEnv, startupEnv } from '../server/env.js';
import { dispatchPush, ensureVapidKeys } from '../server/push/service.js';
import { dispatchAnnouncements } from '../server/push/announce.js';
import { dispatchCustomerMails } from '../server/mail/customer-mail.js';
import { createAssistant } from '../server/assistant/bot.js';
import { createPanelServer } from '../server/assistant/panel.js';
import { dispatchNotifications } from '../server/notifications/email.js';
import { dispatchInApp } from '../server/notifications/inapp.js';
import { pruneSessions } from '../server/auth/session-policy.js';
import { pruneLoginEvents } from '../server/auth/login-log.js';
import { REMIND_EVERY_MS, remindUninvoiced } from '../server/accounting/uninvoiced.js';
import { AUTO_ARCHIVE_EVERY_MS, autoArchiveOrders, repairAutoShipped } from '../server/orders/auto-archive.js';
import { dispatchSupplierOrderEmails } from '../server/suppliers/dispatch.js';
import { APPROVAL_REMIND_EVERY_MS, remindApprovalCustomers, remindApprovalOverdue } from '../server/orders/production-approval-service.js';
import { dispatchReceiptEmails } from '../server/suppliers/receipt-mail.js';
import { dispatchReturnEmails } from '../server/profile/returns-mail.js';
import { remindSupplierEta } from '../server/suppliers/service.js';
import { btAutoWatchTick } from '../server/fx/bt-auto.js';
import { btPullTick } from '../server/fx/bt-pull.js';
import { writeAudit } from '../server/orders/journal.js';

const once = process.argv.includes('--once');
const INTERVAL_MS = 60_000;

// Açılış denetimi — uygulamayla AYNI (server/env.js → startupEnv; karar 151, güvenlik denetimi AUD-13): ortam hatalıysa
// işçi BAŞLAMAZ (veritabanına bağlanmadan, hiçbir işe dokunmadan çıkar); uyarılar günlüğe yazılır. Gerçek sunucuda test /
// geliştirme ayarları (MAIL_OUTBOX_DIR, DEMO_MODE, TRANSLATE_FAKE, COOKIE_SECURE=false) burada da yok sayılır. Aşağıdaki
// kod bu ayarları ham ortamdan DEĞİL, yalnızca doğrulanmış değerlerden (getEnv) okur.
const startup = startupEnv(process.env);
if (!startup.ok) {
  console.error(startup.report);
  console.error('İşçi başlatılmadı: ortam değişkenleri hatalı.');
  process.exit(1);
}
if (startup.report) console.warn(startup.report);
const env = getEnv();

const db = new PrismaClient();
let stopping = false;
let wake = () => {};
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    stopping = true;
    wake();
  });
}
const log = (...a) => console.log(new Date().toISOString(), ...a);

// SMTP ayarlı değilse depo e-postaları kuyrukta bekler (yönetici sipariş sayfasında görür).
// MAIL_OUTBOX_DIR (yalnızca geliştirme/test/demo): e-postalar gönderilmez, klasöre yazılır. Değer doğrulanmış ortamdan
// gelir: gerçek sunucuda her zaman boştur (yok sayılır) → e-postalar SMTP ile gider, diske yazılmaz.
let mail = null;
if (env.MAIL_OUTBOX_DIR) {
  mail = {
    transport: outboxTransport(env.MAIL_OUTBOX_DIR),
    from: env.MAIL_FROM || 'Takip <noreply@localhost>',
    appUrl: env.APP_URL || '',
  };
} else {
  try {
    const cfg = readMailConfig(process.env);
    mail = { transport: createTransport(cfg), from: cfg.from, appUrl: cfg.appUrl };
  } catch (e) {
    log('e-posta ayarlı değil; depo e-postaları kuyrukta bekleyecek:', e?.message ?? e);
  }
}

async function profileTick() {
  const now = new Date();
  const f = await dispatchFgoJobs(db, { now, log });
  if (f.done || f.failed) log('FGO:', JSON.stringify(f));
  // Profil avans faturası (Paket 10): yalnızca yöneticinin açık isteğiyle kuyruğa giren işler
  const pa = await dispatchProfileAdvanceJobs(db, { now, log });
  if (pa.done || pa.failed) log('FGO profil avansı:', JSON.stringify(pa));
  const g = await dispatchGlassJobs(db, { now, log });
  if (g.done || g.failed) log('FGO cam:', JSON.stringify(g));
  const b = await dispatchBatchJobs(db, { now, log });
  if (b.done || b.failed) log('FGO müşteri proforması:', JSON.stringify(b));
  // Uygulama içi bildirimler: e-posta ayarlı olmasa da dağıtılır (FGO işlerinden sonra: hata bildirimleri aynı turda)
  const a = await dispatchInApp(db, { now, log });
  if (a.created) log('uygulama içi bildirim:', JSON.stringify(a));
  if (!mail) return;
  const e = await dispatchDocEmails(db, { ...mail, now, log });
  if (e.sent || e.failed) log('belge e-postası:', JSON.stringify(e));
  const r = await dispatchWarehouseEmails(db, { ...mail, now, timeZone: getEnv().APP_TIMEZONE, log });
  if (r.sent || r.failed) log('depo e-postası:', JSON.stringify(r));
  // Depo teslim onayı bildirimi (4.2.15): depo bağlantısından onaylanan teslimle aynı işlemde kuyruğa giren işler
  const d = await dispatchDeliveredEmails(db, { ...mail, now, timeZone: getEnv().APP_TIMEZONE, log });
  if (d.sent || d.failed) log('teslim onayı bildirimi:', JSON.stringify(d));
  // Tedarikçi sipariş e-postaları (Paket 6): yalnızca yöneticinin "Siparişi onayla / gönder"i ile kuyruğa giren işler
  const t = await dispatchSupplierOrderEmails(db, { transport: mail.transport, from: mail.from, now, log });
  if (t.sent || t.failed || t.retried) log('tedarikçi e-postası:', JSON.stringify(t));
  // Mal kabulü depo e-postaları (3.87.0): kabulle aynı işlemde kuyruğa giren işler; alıcı başına en çok bir ileti
  const rc = await dispatchReceiptEmails(db, { transport: mail.transport, from: mail.from, now, log });
  if (rc.sent || rc.failed || rc.retried) log('mal kabulü e-postası:', JSON.stringify(rc));
  // Profil iadesi depo e-postaları (DÜZELTME 10 M8): açılış ve depo teslimi; alıcı başına en çok bir ileti
  const rt = await dispatchReturnEmails(db, { transport: mail.transport, from: mail.from, appUrl: mail.appUrl, now, log });
  if (rt.sent || rt.failed || rt.retried) log('iade e-postası:', JSON.stringify(rt));
  // Müşterilere tek seferlik bilgi e-postası (4.2.33): yalnızca yöneticinin "Gönder"i ile kuyruğa giren işler
  const an = await dispatchAnnouncements(db, { transport: mail.transport, from: mail.from, appUrl: mail.appUrl, now, log });
  if (an.sent || an.failed || an.skipped) log('duyuru e-postası:', JSON.stringify(an));
  // Müşterilere genel e-posta (4.10.0, karar 348): yalnızca yöneticinin "Kuyruğa al" / "Deneme gönder"i ile kuyruğa giren işler
  const cm = await dispatchCustomerMails(db, { transport: mail.transport, from: mail.from, now, log });
  if (cm.sent || cm.failed || cm.skipped) log('genel e-posta:', JSON.stringify(cm));
  // Sipariş olaylarının bildirim e-postaları (işlem tamamlandıktan sonra, kuyruktan)
  if (getEnv().NOTIFY_EMAILS) {
    const n = await dispatchNotifications(db, { ...mail, now, timeZone: getEnv().APP_TIMEZONE, log });
    if (n.sent || n.failed) log('bildirim e-postası:', JSON.stringify(n));
  }
}

// Saatte bir: açık (ödenmemiş / kısmi) FGO belgelerinin durumu. Kendi hata yakalaması var: FGO'ya ulaşılamaması
// belge kesimini, e-postaları ya da taramayı etkilemez; sipariş verisine dokunmaz, yönetici uyarısı üretmez.
async function fgoSyncTick() {
  if (once) return; // --once (testler): dış istek yok
  const env = getEnv();
  const r = await syncFgoDocuments(db, { now: new Date(), secret: env.AUTH_SECRET, appUrl: env.APP_URL ?? '', log });
  if (r.ran) log('FGO durum eşitleme:', JSON.stringify({ checked: r.checked, failed: r.failed }));
}

// On dakikada bir (karar 326): müşteri proformasına FGO'dan gelen tahsilattan otomatik avans faturası partisi. Aynı müşteride
// aynı tutar riski varsa kesilmez, muhasebeye bildirim düşer (onay yöneticinin). Belge sonraki turda parti işçisiyle kesilir.
let autoAdvancedAt = 0;
async function autoAdvanceRun() {
  if (once) return; // --once (testler): kural test/db/auto-advance.test.js'te doğrudan denenir
  if (Date.now() - autoAdvancedAt < AUTO_ADVANCE_EVERY_MS) return;
  autoAdvancedAt = Date.now();
  const r = await autoAdvanceTick(db, { now: new Date(), log });
  if (r.issued || r.held || r.failed) log('otomatik avans:', JSON.stringify(r));
}

// Saatte bir (ve işçi başlarken): geçersiz oturum satırları + eski hatalı giriş kayıtları silinir (SEC-11).
// Kullanıcıyı etkilemez: bu oturumlar zaten kabul edilmiyordu. Aynı turda 365 günden eski giriş logları da silinir (karar 223).
const PRUNE_MS = 3_600_000;
let prunedAt = 0;
async function pruneTick() {
  if (Date.now() - prunedAt < PRUNE_MS) return;
  prunedAt = Date.now();
  const r = { ...(await pruneSessions(db)), loginEvents: await pruneLoginEvents(db) };
  if (r.sessions || r.failures || r.loginEvents) log('oturum temizliği:', JSON.stringify(r));
}

// Saatte bir: uyarı günü gelmiş, kapanış faturası kesilmemiş yüklemeler → muhasebe yetkisine uygulama içi bildirim.
// Yalnızca veritabanı okur (FGO'ya istek yok); bildirim kapsam başına bir kez yazılır (benzersiz anahtar).
let remindedAt = 0;
async function uninvoicedTick() {
  if (once) return; // --once (testler): kural test/db/uninvoiced.test.js'te doğrudan denenir
  if (Date.now() - remindedAt < REMIND_EVERY_MS) return;
  remindedAt = Date.now();
  const r = await remindUninvoiced(db, { now: new Date(), log });
  if (r.created) log('fatura bekliyor:', JSON.stringify(r));
}

// Saatte bir (ve işçi başlarken): tahmini yükleme tarihi 2 gün içinde olan açık tedarikçi siparişleri → yöneticiye uygulama
// içi hatırlatma (sipariş + tarih başına bir kez; tarih değişirse yenisi). Yalnızca veritabanı. Tarih kaydedilirken de
// hemen denetlenir (server/suppliers/service.js → setEta).
const SUPPLIER_REMIND_EVERY_MS = 3_600_000;
let supplierRemindedAt = 0;
async function supplierEtaTick() {
  if (once) return; // --once (testler): kural test/db/suppliers.test.js'te doğrudan denenir
  if (Date.now() - supplierRemindedAt < SUPPLIER_REMIND_EVERY_MS) return;
  supplierRemindedAt = Date.now();
  const r = await remindSupplierEta(db, { now: new Date(), timeZone: getEnv().APP_TIMEZONE, log });
  if (r.created) log('tedarikçi yükleme hatırlatması:', JSON.stringify(r));
}

// Saatte bir (ve işçi başlarken) — karar 158: önce 3.51.0'ın tarihe bakarak verdiği "Yüklendi"ler mevcut üretim durumuna geri
// alınır; sonra fiziksel yüklemesi KANITLI (kişinin "Yüklendi"si ya da eksiksiz yükleme onayı) ve yükleme gününden 45 gün
// geçmiş cam siparişleri mevcut arşiv durumuna geçer. Planlanan tarih kanıt değildir; "Yüklendi" otomatik yazılmaz.
// Yalnızca veritabanı (dış istek yok); her sipariş iş akışı servisinden geçer (geçmiş + denetim kaydı).
let autoArchivedAt = 0;
async function autoArchiveTick() {
  if (once) return; // --once (testler): kural test/db/auto-archive.test.js'te doğrudan denenir
  if (Date.now() - autoArchivedAt < AUTO_ARCHIVE_EVERY_MS) return;
  autoArchivedAt = Date.now();
  const repaired = await repairAutoShipped(db, { log });
  if (repaired.reverted || repaired.skipped) log('otomatik "Yüklendi" geri alındı:', JSON.stringify(repaired));
  const r = await autoArchiveOrders(db, { now: new Date(), log });
  if (r.archived || r.skipped) log('otomatik arşiv:', JSON.stringify(r));
}

// Saatte bir (4.2.1): müşteri üretim onayının süresi doldu, hâlâ onay yok → yöneticiye uygulama içi bildirim, sürüm başına bir
// kez; müşteriye tek hatırlatma (4.2.5). Yalnızca veritabanı; müşterinin onay hakkı, yükleme tarihi ve sipariş durumu değişmez.
let approvalRemindedAt = 0;
async function approvalTick() {
  if (once) return; // --once (testler): kural test/db/production-approval.test.js'te doğrudan denenir
  if (Date.now() - approvalRemindedAt < APPROVAL_REMIND_EVERY_MS) return;
  approvalRemindedAt = Date.now();
  const r = await remindApprovalOverdue(db, { now: new Date(), log });
  if (r.notified) log('üretim onayı gecikmesi:', JSON.stringify(r));
  // 4.2.5: onay bekleyen müşteriye tek hatırlatma (iletimden 1 iş günü sonra; e-posta + zil olağan kuyruktan)
  const c = await remindApprovalCustomers(db, { now: new Date(), log });
  if (c.reminded) log('üretim onayı hatırlatması:', JSON.stringify(c));
}

// Saatte bir (Paket 10, karar 208): elle ödeme kaydı olan zincirlerde FGO ile elle kayıt uyuşmazlığı, fazla ödeme, FGO'nun
// doğrulamadığı elle avans ve iptal edilmiş siparişin proformasına gelen FGO tahsilatı → "Önemli kararlar" (aynı durum için
// bir kez). Yalnızca veritabanı okur; hiçbir belge kesmez, FGO'ya istek yapmaz.
const FINANCE_REVIEW_EVERY_MS = 3_600_000;
let financeReviewedAt = 0;
async function financeTick() {
  if (once) return; // --once (testler): kural test/db/finance.test.js'te doğrudan denenir
  if (Date.now() - financeReviewedAt < FINANCE_REVIEW_EVERY_MS) return;
  financeReviewedAt = Date.now();
  const r = await reviewFinance(db, { now: new Date() });
  if (r.created) log('finans incelemesi:', JSON.stringify(r));
}

// Uygulama içi bildirimler turun BAŞINDA da dağıtılır (Paket 3 — bildirim gecikmesi): virüs taraması ve FGO işleri uzun
// sürse de zil beklemez. Uygulama, iş akışı işleminden hemen sonra kendi olaylarını zaten dağıtır (lib/notifications.ts →
// deliverInAppNow); bu adım o dağıtım yapılamadığında yedektir. Aynı olay aynı kullanıcıya bir kez yazılır (benzersiz anahtar).
async function inAppTick() {
  const a = await dispatchInApp(db, { now: new Date(), log });
  if (a.created) log('uygulama içi bildirim:', JSON.stringify(a));
}

// Her dakika: BT kurunu sunucudan çekme (4.9.0; gerekmiyorsa ağa çıkmaz) ve otomatik BT kuru gözetimi (yalnızca veritabanı;
// aynı saat için bir kez bildirim). Çekme hatası gözetimi durdurmaz.
async function btAutoTick() {
  if (once) return; // --once (testler): kurallar test/bt-auto.test.js ve test/bt-pull.test.js'te doğrudan denenir
  const timeZone = getEnv().APP_TIMEZONE;
  try {
    await btPullTick(db, { now: new Date(), timeZone, writeAudit, log });
  } catch (e) {
    log('BT kuru çekme hatası:', e?.message ?? e);
  }
  await btAutoWatchTick(db, { now: new Date(), timeZone, log });
}

async function tick() {
  const settings = await getAvSettings(db);
  const r = await scanPending(db, settings, { log });
  const value = { lastRun: new Date().toISOString(), enabled: settings.enabled, ...r };
  await db.integrationSetting.upsert({ where: { key: AV_STATUS_KEY }, create: { key: AV_STATUS_KEY, value }, update: { value } });
  if (r.scanned || r.missing || (r.stopped && r.stopped !== 'disabled')) log('tarama:', JSON.stringify(r));
}

log('işçi başladı');

// Telegram asistanı (karar 278): yalnızca okur; kendi uzun sorgulama döngüsünde, işçinin işlerinden bağımsız çalışır.
// Yapılandırma eksik / hatalıysa kapalı kalır (yalnızca neden kodu yazılır; değer yazılmaz). --once ile çalışmaz.
const assistantStop = new AbortController();
let assistantRun = Promise.resolve();
if (!once) {
  const assistant = createAssistant({ db, env, log });
  if (assistant.enabled) {
    assistantRun = assistant.run(assistantStop.signal).catch((e) => log('asistan durdu:', e?.code ?? 'ERR'));
  } else if (assistant.reason !== 'NOT_CONFIGURED') {
    log('asistan kapalı:', assistant.reason);
  }
}

// Panel AI asistanı (karar 290): yalnızca iç ağda, yalnızca uygulamanın imzaladığı istekler. Telegram botundan bağımsız
// açılır (yalnızca OPENAI_API_KEY + AUTH_SECRET gerekir); aynı salt okunur yanıtlayıcı ve araçlar. --once ile çalışmaz.
let panel = null;
if (!once) {
  const p = createPanelServer({ db, env, log });
  if (p.enabled) {
    try {
      await p.listen();
      panel = p;
      log('panel asistanı: açık');
    } catch (e) {
      log('panel asistanı: dinlenemedi', e?.code ?? 'ERR');
    }
  } else if (p.reason !== 'NOT_CONFIGURED') {
    log('panel asistanı kapalı:', p.reason);
  }
}

// Telefon bildirimleri (Web Push, 4.2.33 — karar 331): VAPID anahtarları ilk açılışta oluşturulur (sunucuda ayar gerekmez);
// zildeki yeni bildirimler ayrı, kısa bir döngüyle (10 sn) bildirimi açan cihazlara gönderilir. --once ile dış istek yok.
const PUSH_INTERVAL_MS = 10_000;
let pushRun = Promise.resolve();
if (!once) {
  try {
    const k = await ensureVapidKeys(db, { secret: env.AUTH_SECRET });
    if (k === 'CREATED') log('telefon bildirimi anahtarları oluşturuldu');
  } catch (e) {
    log('telefon bildirimi anahtarları oluşturulamadı:', e?.name ?? 'Error');
  }
  pushRun = (async () => {
    while (!stopping) {
      try {
        const p = await dispatchPush(db, { secret: env.AUTH_SECRET, subject: env.APP_URL || 'mailto:noreply@localhost', log });
        if (p.sent || p.failed || p.gone) log('telefon bildirimi:', JSON.stringify(p));
      } catch (e) {
        log('telefon bildirimi hatası:', e?.name ?? 'Error');
      }
      await new Promise((r) => setTimeout(r, PUSH_INTERVAL_MS).unref());
    }
  })();
}

while (!stopping) {
  try {
    await inAppTick();
  } catch (e) {
    log('bildirim hatası:', e?.message ?? e);
  }
  try {
    await tick();
  } catch (e) {
    log('hata:', e?.message ?? e);
  }
  try {
    await profileTick();
  } catch (e) {
    log('profil hatası:', e?.message ?? e);
  }
  try {
    await fgoSyncTick();
  } catch (e) {
    log('FGO durum eşitleme hatası:', e?.message ?? e);
  }
  try {
    await autoAdvanceRun();
  } catch (e) {
    log('otomatik avans hatası:', e?.message ?? e);
  }
  try {
    await pruneTick();
  } catch (e) {
    log('oturum temizliği hatası:', e?.message ?? e);
  }
  try {
    await uninvoicedTick();
  } catch (e) {
    log('fatura bekliyor hatası:', e?.message ?? e);
  }
  try {
    await autoArchiveTick();
  } catch (e) {
    log('otomatik arşiv hatası:', e?.message ?? e);
  }
  try {
    await supplierEtaTick();
  } catch (e) {
    log('tedarikçi hatırlatması hatası:', e?.message ?? e);
  }
  try {
    await financeTick();
  } catch (e) {
    log('finans incelemesi hatası:', e?.message ?? e);
  }
  try {
    await approvalTick();
  } catch (e) {
    log('üretim onayı denetimi hatası:', e?.message ?? e);
  }
  try {
    await btAutoTick();
  } catch (e) {
    log('BT kuru gözetimi hatası:', e?.message ?? e);
  }
  if (once) break;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, INTERVAL_MS);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}
// Asistan döngüsünün bitmesi en çok 30 sn beklenir; zamanlayıcı süreci açık tutmaz (--once hemen çıkar)
assistantStop.abort();
await Promise.race([pushRun, new Promise((r) => setTimeout(r, 15_000).unref())]);
await Promise.race([assistantRun, new Promise((r) => setTimeout(r, 30_000).unref())]);
if (panel) await Promise.race([panel.close(), new Promise((r) => setTimeout(r, 5_000).unref())]);
await db.$disconnect();
log('işçi durdu');
