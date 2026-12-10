// Müşterilere genel e-posta (4.10.0, karar 348 — Erhan, 10.12.2026). Eski tek seferlik "bilgi e-postası" düğmesinin genel
// hali: Yönetici istediği zaman yeni bir e-posta yazar (şablon, konu, başlık, metin, isteğe bağlı düğme ve görsel), önce
// kendine deneme gönderir, sonra alıcıları ve gönderim zamanını seçip kuyruğa alır.
//   - Yalnızca Yönetici (USER_MANAGE) — duyuru sayfasıyla aynı yetki. Sayfalar yalnızca okur; her yazma burada, denetim kaydıyla.
//   - Alıcı kuralı duyuruyla AYNI (server/push/announce.js → announcementRecipients): panele girebilen müşteri kullanıcısı
//     olan her firmanın mali belge adresi (fatura e-postası, yoksa firma e-postası); aynı adres bir kez. Yönetici bu e-posta
//     için bir firmanın adresini düzeltebilir (firma kaydı değişmez) ya da firmayı listeden çıkarabilir.
//   - Taslak (DRAFT) düzenlenir; kuyruğa alınınca (QUEUED) metin ve görsel değişmez. Bir e-posta BİR kez kuyruğa girer
//     (koşullu güncelleme + kilit; çift tıklama ikinci kuyruk üretmez). Alıcı başına bir kuyruk satırı (CUSTOMER_MAIL).
//   - Gönderim işçide (dispatchCustomerMails), duyurudaki güvencelerle: alıcı gönderim anında yeniden denetlenir, gönderimden
//     ÖNCE işaret (sendingAt) — işaretli bulunan satır yeniden gönderilmez; yalnızca SMTP'ye hiç bağlanılamadıysa yeniden denenir.
//   - Deneme gönderimi yalnızca Yöneticinin KENDİ adresine gider (oturumdaki kullanıcının kayıtlı e-postası), müşteriye gitmez.
import { can } from '../auth/permissions.js';
import { writeAudit } from '../orders/journal.js';
import { isEmail } from '../documents/delivery.js';
import { sendBrandedMail } from './send.js';
import { FIRM_SELECT, announcementRecipients, firmRecipient } from '../push/announce.js';
import {
  CUSTOMER_MAIL_IMAGE_CID, CUSTOMER_MAIL_LIMITS, CUSTOMER_MAIL_TEMPLATES, bodyOptional, ctaHref, imageRequired, pickLang, renderCustomerMail,
} from './templates/customer-mail.js';

export const CUSTOMER_MAIL = 'CUSTOMER_MAIL';
/** Görsel en çok 1,5 MiB (varsayılan 2 MB istek kademesine sığar — vekil değişmez) */
export const CUSTOMER_MAIL_IMAGE_MAX = 1.5 * 1024 * 1024;
export const CUSTOMER_MAIL_IMAGE_MIMES = Object.freeze(['image/jpeg', 'image/png']);
const MAX_AHEAD_MS = 30 * 24 * 3600_000;
const MAX_ATTEMPTS = 3;
const FORBIDDEN = /** @type {{ ok: false, code: 'FORBIDDEN' }} */ ({ ok: false, code: 'FORBIDDEN' });
const NOT_FOUND = /** @type {{ ok: false, code: 'NOT_FOUND' }} */ ({ ok: false, code: 'NOT_FOUND' });
const allowed = (actor) => !!actor?.id && can(actor.role, 'USER_MANAGE');
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** @typedef {{ actor: any, id?: any, input?: any, confirm?: boolean, sendAt?: Date | null, ip?: string | null, now?: Date }} MailArgs */
const lock = (tx, id) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`customer-mail:${id}`}, 0))`;

/** Sayfaya / listeye giden alanlar (görsel baytları hariç) */
const VIEW = {
  id: true, template: true, lang: true, subject: true, heading: true, body: true, ctaLabel: true, ctaUrl: true,
  imageMime: true, imageSize: true, status: true, sendAt: true, queuedAt: true, recipientCount: true,
  createdById: true, createdAt: true, updatedAt: true,
};

const line = (v) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/\n+/g, ' ').trim();
const block = (v) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();

/**
 * Formdan gelen taslak alanlarını doğrular.
 * @param {any} input
 * @returns {{ ok: true, value: { template: string, lang: string, subject: string, heading: string, body: string, ctaLabel: string | null, ctaUrl: string | null } }
 *   | { ok: false, code: 'TEMPLATE' | 'SUBJECT' | 'HEADING' | 'BODY' | 'CTA' }}
 */
export function parseDraft(input) {
  const L = CUSTOMER_MAIL_LIMITS;
  const template = String(input?.template ?? '');
  if (!CUSTOMER_MAIL_TEMPLATES.includes(/** @type {any} */ (template))) return { ok: false, code: 'TEMPLATE' };
  const subject = line(input?.subject);
  const heading = line(input?.heading);
  const body = block(input?.body);
  const ctaLabel = line(input?.ctaLabel);
  const ctaRaw = String(input?.ctaUrl ?? '').trim();
  if (!subject || subject.length > L.subject) return { ok: false, code: 'SUBJECT' };
  if (heading.length > L.heading) return { ok: false, code: 'HEADING' };
  if ((!body && !bodyOptional(template)) || body.length > L.body) return { ok: false, code: 'BODY' };
  // Düğme: ikisi birlikte (metin + https adres) ya da hiçbiri
  if (!!ctaLabel !== !!ctaRaw || ctaLabel.length > L.ctaLabel) return { ok: false, code: 'CTA' };
  const ctaUrl = ctaRaw ? ctaHref(ctaRaw) : null;
  if (ctaRaw && !ctaUrl) return { ok: false, code: 'CTA' };
  return { ok: true, value: { template, lang: pickLang(input?.lang), subject, heading, body, ctaLabel: ctaLabel || null, ctaUrl } };
}

/** Yeni taslak. @returns {Promise<{ ok: true, id: string } | { ok: false, code: string }>} */
/** @param {any} db @param {MailArgs} args */
export async function createCustomerMail(db, { actor, input, ip = null }) {
  if (!allowed(actor)) return FORBIDDEN;
  const p = parseDraft(input);
  if (!p.ok) return p;
  return db.$transaction(async (tx) => {
    const m = await tx.customerMail.create({ data: { ...p.value, createdById: actor.id, updatedById: actor.id }, select: { id: true } });
    await writeAudit(tx, { action: 'CUSTOMER_MAIL_CREATED', entityType: 'CustomerMail', entityId: m.id, userId: actor.id, details: { template: p.value.template, lang: p.value.lang } }, { role: actor.role, ip });
    return { ok: true, id: m.id };
  });
}

/** Taslağı günceller (yalnızca DRAFT). */
/** @param {any} db @param {MailArgs} args */
export async function updateCustomerMail(db, { actor, id, input, ip = null }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  const p = parseDraft(input);
  if (!p.ok) return p;
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const r = await tx.customerMail.updateMany({ where: { id, status: 'DRAFT' }, data: { ...p.value, updatedById: actor.id } });
    if (r.count === 0) return (await tx.customerMail.count({ where: { id } })) ? { ok: false, code: 'NOT_DRAFT' } : NOT_FOUND;
    await writeAudit(tx, { action: 'CUSTOMER_MAIL_UPDATED', entityType: 'CustomerMail', entityId: id, userId: actor.id, details: { template: p.value.template, lang: p.value.lang } }, { role: actor.role, ip });
    return { ok: true, id };
  });
}

/**
 * Taslağın görselini koyar / kaldırır (yalnızca DRAFT). image: null → kaldır. Görsel önce yükleme hattından geçmiş olmalı
 * (içerik denetimi + antivirüs: lib/uploads.ts → storeFiles); burada tür ve boyut yeniden denetlenir.
 * @param {any} db
 * @param {{ actor: any, id: string, image: { data: Buffer, mime: string, size: number, checksum: string | null } | null, ip?: string | null }} p
 */
export async function setCustomerMailImage(db, { actor, id, image, ip = null }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  if (image && (!Buffer.isBuffer(image.data) || !CUSTOMER_MAIL_IMAGE_MIMES.includes(image.mime) || image.data.length === 0 || image.data.length > CUSTOMER_MAIL_IMAGE_MAX)) {
    return { ok: false, code: 'IMAGE' };
  }
  const data = image
    ? { imageData: image.data, imageMime: image.mime, imageSize: image.data.length, imageChecksum: image.checksum ?? null }
    : { imageData: null, imageMime: null, imageSize: null, imageChecksum: null };
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const r = await tx.customerMail.updateMany({ where: { id, status: 'DRAFT' }, data: { ...data, updatedById: actor.id } });
    if (r.count === 0) return (await tx.customerMail.count({ where: { id } })) ? { ok: false, code: 'NOT_DRAFT' } : NOT_FOUND;
    await writeAudit(tx, { action: image ? 'CUSTOMER_MAIL_IMAGE_SET' : 'CUSTOMER_MAIL_IMAGE_REMOVED', entityType: 'CustomerMail', entityId: id, userId: actor.id, details: image ? { mime: image.mime, size: image.data.length } : undefined }, { role: actor.role, ip });
    return { ok: true, id };
  });
}

/** Taslağı siler (yalnızca DRAFT; kuyruğa girmiş e-postanın kaydı kalır). */
/** @param {any} db @param {MailArgs} args */
export async function deleteCustomerMailDraft(db, { actor, id, ip = null }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const m = await tx.customerMail.findUnique({ where: { id }, select: { status: true } });
    if (!m) return NOT_FOUND;
    if (m.status !== 'DRAFT') return { ok: false, code: 'NOT_DRAFT' };
    const pendingTest = await tx.notificationOutbox.count({ where: { type: CUSTOMER_MAIL, status: 'PENDING', payload: { path: ['mailId'], equals: id } } });
    if (pendingTest) return { ok: false, code: 'TEST_PENDING' };
    await tx.customerMail.delete({ where: { id } });
    await writeAudit(tx, { action: 'CUSTOMER_MAIL_DELETED', entityType: 'CustomerMail', entityId: id, userId: actor.id }, { role: actor.role, ip });
    return { ok: true };
  });
}

/** Kuyruk satırlarının duruma göre sayıları (deneme gönderimleri ayrı) */
async function jobCounts(db, ids) {
  if (!ids.length) return new Map();
  const rows = await db.notificationOutbox.findMany({
    where: { type: CUSTOMER_MAIL, OR: ids.map((id) => ({ payload: { path: ['mailId'], equals: id } })) },
    select: { status: true, payload: true },
  });
  const out = new Map(ids.map((id) => [id, { pending: 0, sent: 0, failed: 0, skipped: 0, tests: 0, testPending: 0 }]));
  for (const r of rows) {
    const c = out.get(r.payload?.mailId);
    if (!c) continue;
    if (r.payload?.test === true) { c.tests++; if (r.status === 'PENDING') c.testPending++; continue; }
    if (r.status === 'PENDING') c.pending++;
    else if (r.status === 'SENT') c.sent++;
    else if (r.status === 'FAILED') c.failed++;
    else c.skipped++;
  }
  return out;
}

/**
 * @typedef {{ pending: number, sent: number, failed: number, skipped: number, tests: number, testPending: number }} MailJobs
 * @typedef {{ id: string, template: string, lang: string, subject: string, heading: string, body: string, ctaLabel: string | null,
 *   ctaUrl: string | null, imageMime: string | null, imageSize: number | null, status: string, sendAt: Date | null, queuedAt: Date | null,
 *   recipientCount: number, createdById: string, createdAt: Date, updatedAt: Date, hasImage: boolean, jobs: MailJobs | undefined }} MailRow
 */

/** Liste sayfası: en yeni 100 e-posta + gönderim sayıları. Hiçbir şey yazmaz.
 * @returns {Promise<{ ok: true, mails: MailRow[] } | { ok: false, code: 'FORBIDDEN' }>} */
export async function listCustomerMails(db, actor) {
  if (!allowed(actor)) return FORBIDDEN;
  const mails = await db.customerMail.findMany({ orderBy: { createdAt: 'desc' }, take: 100, select: VIEW });
  const counts = await jobCounts(db, mails.map((m) => m.id));
  return { ok: /** @type {true} */ (true), mails: mails.map((m) => ({ ...m, hasImage: !!m.imageMime, jobs: counts.get(m.id) })) };
}

/** Tek e-posta (görsel baytları hariç) + gönderim sayıları. Hiçbir şey yazmaz.
 * @returns {Promise<{ ok: true, mail: MailRow } | { ok: false, code: 'FORBIDDEN' | 'NOT_FOUND' }>} */
export async function loadCustomerMail(db, actor, id) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  const m = await db.customerMail.findUnique({ where: { id }, select: VIEW });
  if (!m) return NOT_FOUND;
  const counts = await jobCounts(db, [id]);
  return { ok: /** @type {true} */ (true), mail: { ...m, hasImage: !!m.imageMime, jobs: counts.get(id) } };
}

/** Önizleme için görsel (yalnızca Yönetici). */
export async function customerMailImage(db, actor, id) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  const m = await db.customerMail.findUnique({ where: { id }, select: { imageData: true, imageMime: true } });
  if (!m?.imageData || !CUSTOMER_MAIL_IMAGE_MIMES.includes(String(m.imageMime))) return NOT_FOUND;
  return { ok: /** @type {true} */ (true), data: Buffer.from(m.imageData), mime: /** @type {string} */ (m.imageMime) };
}

/**
 * Alıcılar: duyuru kuralı (firma başına mali belge adresi, aynı adres bir kez) + bu e-posta için düzeltilen adresler,
 * listeden çıkarılan firmalar hariç. Bir adresin bütün firmaları çıkarılırsa adres de düşer.
 * @param {any} db
 * @param {{ overrides?: Record<string, string>, excluded?: string[] }} [o]
 */
export async function customerMailRecipients(db, { overrides = {}, excluded = [] } = {}) {
  const { recipients, missing } = await announcementRecipients(db, overrides);
  const out = new Set(excluded);
  /** @type {typeof recipients} */
  const kept = [];
  /** @type {{ customerId: string, firm: string, to: string }[]} */
  const removed = [];
  for (const r of recipients) {
    const ids = [], firms = [];
    r.customerIds.forEach((cid, i) => {
      if (out.has(cid)) removed.push({ customerId: cid, firm: r.firms[i], to: r.to });
      else { ids.push(cid); firms.push(r.firms[i]); }
    });
    if (ids.length) kept.push({ ...r, customerIds: ids, firms });
  }
  return { recipients: kept, removed, missing };
}

/** Formdaki düzeltilmiş adresler / çıkarılan firmalar → doğrulanmış değerler ya da ADDRESS */
function cleanSelection(overrides, excluded) {
  /** @type {Record<string, string>} */
  const fixed = {};
  for (const [id, raw] of Object.entries(overrides ?? {})) {
    const v = String(raw ?? '').trim();
    if (!v) continue;
    if (!ID.test(id) || !isEmail(v)) return null;
    fixed[id] = v;
  }
  const out = [...new Set((excluded ?? []).map(String))];
  if (out.some((id) => !ID.test(id))) return null;
  return { fixed, out };
}

/**
 * Deneme: e-postayı yalnızca Yöneticinin kendi kayıtlı adresine kuyruğa yazar (hemen; işçi bir dakika içinde gönderir).
 * Aynı e-postanın bekleyen bir denemesi varken ikincisi yazılmaz.
 */
/** @param {any} db @param {MailArgs} args */
export async function queueCustomerMailTest(db, { actor, id, ip = null, now = new Date() }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const mail = await tx.customerMail.findUnique({ where: { id }, select: { template: true, imageMime: true } });
    if (!mail) return NOT_FOUND;
    if (imageRequired(mail.template) && !mail.imageMime) return { ok: false, code: 'IMAGE_REQUIRED' };
    const me = await tx.user.findUnique({ where: { id: actor.id }, select: { email: true, isActive: true, deletedAt: true } });
    if (!me?.isActive || me.deletedAt || !isEmail(String(me.email ?? ''))) return { ok: false, code: 'NO_EMAIL' };
    const pending = await tx.notificationOutbox.count({ where: { type: CUSTOMER_MAIL, status: 'PENDING', AND: [{ payload: { path: ['mailId'], equals: id } }, { payload: { path: ['test'], equals: true } }] } });
    if (pending) return { ok: false, code: 'TEST_PENDING' };
    await tx.notificationOutbox.create({ data: { type: CUSTOMER_MAIL, availableAt: now, inAppAt: now, payload: { mailId: id, test: true, userId: actor.id } } });
    await writeAudit(tx, { action: 'CUSTOMER_MAIL_TEST', entityType: 'CustomerMail', entityId: id, userId: actor.id }, { role: actor.role, ip });
    return { ok: true, to: String(me.email) };
  });
}

const badSendAt = (sendAt, now) => !(sendAt instanceof Date) || Number.isNaN(sendAt.getTime()) || sendAt <= now || sendAt.getTime() - now.getTime() > MAX_AHEAD_MS;

/**
 * E-postayı kuyruğa alır (bir kez). Açık onay (confirm) ve gönderim zamanı zorunlu.
 * @param {any} db
 * @param {{ actor: any, id: string, confirm: boolean, sendAt: Date | null, overrides?: Record<string, string>, excluded?: string[], ip?: string | null, now?: Date }} p
 * @returns {Promise<{ ok: true, queued: number, sendAt: string } | { ok: false, code: 'FORBIDDEN' | 'NOT_FOUND' | 'CONFIRM' | 'SEND_AT' | 'ADDRESS' | 'NOT_DRAFT' | 'IMAGE_REQUIRED' | 'NO_RECIPIENTS' }>}
 */
export async function queueCustomerMail(db, { actor, id, confirm, sendAt, overrides = {}, excluded = [], ip = null, now = new Date() }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  if (confirm !== true) return { ok: false, code: 'CONFIRM' };
  const sel = cleanSelection(overrides, excluded);
  if (!sel) return { ok: false, code: 'ADDRESS' };
  if (badSendAt(sendAt, now)) return { ok: false, code: 'SEND_AT' };
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const m = await tx.customerMail.findUnique({ where: { id }, select: { status: true, template: true, imageMime: true } });
    if (!m) return NOT_FOUND;
    if (m.status !== 'DRAFT') return { ok: false, code: 'NOT_DRAFT' };
    if (imageRequired(m.template) && !m.imageMime) return { ok: false, code: 'IMAGE_REQUIRED' };
    const { recipients } = await customerMailRecipients(tx, { overrides: sel.fixed, excluded: sel.out });
    if (!recipients.length) return { ok: false, code: 'NO_RECIPIENTS' };
    const at = new Date();
    const done = await tx.customerMail.updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'QUEUED', queuedAt: at, queuedById: actor.id, sendAt, recipientCount: recipients.length },
    });
    if (done.count === 0) return { ok: false, code: 'NOT_DRAFT' };
    await tx.notificationOutbox.createMany({
      data: recipients.map((r) => ({
        type: CUSTOMER_MAIL, availableAt: sendAt, inAppAt: at,
        payload: { mailId: id, to: r.to, customerIds: r.customerIds, ...(r.source === 'OVERRIDE' ? { override: true } : {}) },
      })),
    });
    await writeAudit(tx, {
      action: 'CUSTOMER_MAIL_QUEUED', entityType: 'CustomerMail', entityId: id, userId: actor.id,
      details: { count: recipients.length, sendAt: sendAt.toISOString(), excluded: sel.out.length, overrides: recipients.filter((r) => r.source === 'OVERRIDE').length },
    }, { role: actor.role, ip });
    return { ok: true, queued: recipients.length, sendAt: sendAt.toISOString() };
  });
}

/** Henüz hiç denenmemiş (işaretsiz, attempts 0) müşteri satırları */
async function untried(tx, id) {
  const rows = await tx.notificationOutbox.findMany({
    where: { type: CUSTOMER_MAIL, status: 'PENDING', attempts: 0, payload: { path: ['mailId'], equals: id } },
    select: { id: true, payload: true },
  });
  return rows.filter((r) => r.payload?.test !== true && !r.payload?.sendingAt).map((r) => r.id);
}

/** Kuyruktaki e-postanın gönderim zamanını değiştirir (yalnızca henüz denenmemiş satırlar). */
/** @param {any} db @param {MailArgs} args */
export async function rescheduleCustomerMail(db, { actor, id, confirm, sendAt, ip = null, now = new Date() }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  if (confirm !== true) return { ok: false, code: 'CONFIRM' };
  if (badSendAt(sendAt, now)) return { ok: false, code: 'SEND_AT' };
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const m = await tx.customerMail.findUnique({ where: { id }, select: { status: true, sendAt: true } });
    if (!m) return NOT_FOUND;
    if (m.status !== 'QUEUED') return { ok: false, code: 'NOT_QUEUED' };
    const ids = await untried(tx, id);
    if (!ids.length) return { ok: false, code: 'NOTHING_PENDING' };
    const moved = await tx.notificationOutbox.updateMany({ where: { id: { in: ids }, status: 'PENDING', attempts: 0 }, data: { availableAt: sendAt } });
    await tx.customerMail.update({ where: { id }, data: { sendAt } });
    await writeAudit(tx, { action: 'CUSTOMER_MAIL_RESCHEDULED', entityType: 'CustomerMail', entityId: id, userId: actor.id, details: { moved: moved.count, from: m.sendAt?.toISOString() ?? null, to: sendAt.toISOString() } }, { role: actor.role, ip });
    return { ok: true, moved: moved.count, sendAt: sendAt.toISOString() };
  });
}

/** Bekleyen (henüz denenmemiş) gönderimleri iptal eder; gönderilmiş olanlara dokunulmaz. E-posta CANCELLED olur. */
/** @param {any} db @param {MailArgs} args */
export async function cancelCustomerMail(db, { actor, id, confirm, ip = null }) {
  if (!allowed(actor)) return FORBIDDEN;
  if (!ID.test(String(id))) return NOT_FOUND;
  if (confirm !== true) return { ok: false, code: 'CONFIRM' };
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const m = await tx.customerMail.findUnique({ where: { id }, select: { status: true } });
    if (!m) return NOT_FOUND;
    if (m.status !== 'QUEUED') return { ok: false, code: 'NOT_QUEUED' };
    const ids = await untried(tx, id);
    if (!ids.length) return { ok: false, code: 'NOTHING_PENDING' };
    const r = await tx.notificationOutbox.updateMany({ where: { id: { in: ids }, status: 'PENDING', attempts: 0 }, data: { status: 'SKIPPED', lastError: 'CANCELLED' } });
    await tx.customerMail.update({ where: { id }, data: { status: 'CANCELLED' } });
    await writeAudit(tx, { action: 'CUSTOMER_MAIL_CANCELLED', entityType: 'CustomerMail', entityId: id, userId: actor.id, details: { cancelled: r.count } }, { role: actor.role, ip });
    return { ok: true, cancelled: r.count };
  });
}

/** Kayıttan gönderilecek ileti (konu, HTML, düz metin, görsel eki) */
export function customerMailMessage(m) {
  const mail = renderCustomerMail({ ...m, image: !!m.imageData });
  const attachments = m.imageData && CUSTOMER_MAIL_IMAGE_MIMES.includes(m.imageMime)
    ? [{ filename: m.imageMime === 'image/png' ? 'gorsel.png' : 'gorsel.jpg', content: Buffer.from(m.imageData), contentType: m.imageMime, cid: CUSTOMER_MAIL_IMAGE_CID, contentDisposition: 'inline' }]
    : [];
  return { ...mail, attachments, lang: pickLang(m.lang) };
}

const notSent = (e) => e?.command === 'CONN';

/**
 * İşçi: kuyruktaki genel e-postaları gönderir (alıcı başına en çok bir ileti).
 * @param {any} db
 * @param {{ transport: any, from: string, now?: Date, limit?: number, log?: Function }} o
 */
export async function dispatchCustomerMails(db, { transport, from, now = new Date(), limit = 20, log = () => {} }) {
  if (!transport) return { sent: 0, failed: 0, skipped: 0 };
  const rows = await db.notificationOutbox.findMany({
    where: { type: CUSTOMER_MAIL, status: 'PENDING', availableAt: { lte: now } }, orderBy: { createdAt: 'asc' }, take: limit,
  });
  let sent = 0, failed = 0, skipped = 0;
  const cache = new Map();
  const mailOf = async (id) => {
    if (!cache.has(id)) cache.set(id, typeof id === 'string' ? await db.customerMail.findUnique({ where: { id } }) : null);
    return cache.get(id);
  };
  const skip = async (row, code) => {
    await db.notificationOutbox.update({ where: { id: row.id }, data: { status: 'SKIPPED', lastError: code } });
    skipped++;
  };
  for (const row of rows) {
    const claimed = await db.notificationOutbox.updateMany({ where: { id: row.id, status: 'PENDING', attempts: row.attempts }, data: { attempts: { increment: 1 } } });
    if (claimed.count === 0) continue;
    const p = row.payload && typeof row.payload === 'object' ? row.payload : {};
    if (p.sendingAt) { // önceki deneme gönderim sırasında yarıda kaldı: gitmiş olabilir → yeniden gönderilmez
      await db.notificationOutbox.update({ where: { id: row.id }, data: { status: 'FAILED', lastError: 'UNKNOWN' } });
      failed++;
      continue;
    }
    const m = await mailOf(p.mailId);
    if (!m) { await skip(row, 'NO_MAIL'); continue; }
    if (imageRequired(m.template) && !m.imageData) { await skip(row, 'NO_IMAGE'); continue; }
    let to = null;
    if (p.test === true) {
      // Deneme: yalnızca isteyen Yöneticinin şimdiki kayıtlı adresi
      const u = typeof p.userId === 'string' ? await db.user.findUnique({ where: { id: p.userId }, select: { email: true, isActive: true, deletedAt: true, appRole: true } }) : null;
      to = u?.isActive && !u.deletedAt && can(u.appRole, 'USER_MANAGE') && isEmail(String(u.email ?? '')) ? String(u.email) : null;
    } else {
      if (m.status !== 'QUEUED') { await skip(row, 'CANCELLED'); continue; }
      // Alıcı gönderim anında yeniden okunur (duyuru kuralı): adres değiştiyse / firma kaldırıldıysa başka adrese gitmez
      const ids = Array.isArray(p.customerIds) ? p.customerIds.filter((x) => typeof x === 'string') : [];
      const firms = ids.length && typeof p.to === 'string'
        ? await db.customer.findMany({ where: { id: { in: ids }, type: 'CUSTOMER' }, select: FIRM_SELECT })
        : [];
      const still = p.override === true
        ? firms.some((c) => c.users?.length > 0) && isEmail(String(p.to))
        : firms.some((c) => firmRecipient(c)?.to.toLowerCase() === String(p.to).toLowerCase());
      to = still ? String(p.to) : null;
    }
    if (!to) { await skip(row, 'NO_RECIPIENT'); continue; }
    await db.notificationOutbox.update({ where: { id: row.id }, data: { payload: { ...p, sendingAt: now.toISOString() } } });
    const msg = customerMailMessage(m);
    try {
      await sendBrandedMail(transport, { from, to, subject: msg.subject, text: msg.text, html: msg.html, lang: msg.lang, attachments: msg.attachments });
      await db.notificationOutbox.update({ where: { id: row.id }, data: { status: 'SENT', sentAt: new Date(), lastError: null } });
      sent++;
    } catch (e) {
      const attempt = row.attempts + 1;
      const retry = notSent(e) && attempt < MAX_ATTEMPTS;
      await db.notificationOutbox.update({
        where: { id: row.id },
        data: retry
          ? { payload: p, lastError: 'CONN', availableAt: new Date(now.getTime() + attempt * 10 * 60_000) }
          : { status: 'FAILED', lastError: notSent(e) ? 'CONN' : 'SMTP' },
      });
      failed++;
      log('genel e-posta gönderilemedi', notSent(e) ? 'CONN' : 'SMTP');
    }
  }
  return { sent, failed, skipped };
}
