// Müşterilere genel e-posta (4.10.0, karar 348): şablonlar, metin kaçışlama, taslak doğrulama, telefon bildirimleri her zaman açık.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CUSTOMER_MAIL_IMAGE_CID, CUSTOMER_MAIL_TEMPLATES, TEMPLATE_TEXT, ctaHref, imageRequired, renderCustomerMail,
} from '../server/mail/templates/customer-mail.js';
import { customerMailMessage, parseDraft } from '../server/mail/customer-mail.js';
import { isBranded } from '../server/mail/layout.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('her şablon iki dilde hazır metinle açılır ve GKH düzeninde (logo) çıkar', () => {
  for (const template of CUSTOMER_MAIL_TEMPLATES.filter((x) => x !== 'IMAGE_ONLY')) {
    for (const lang of ['ro', 'tr']) {
      const x = TEMPLATE_TEXT[template][lang];
      assert.ok(x.band && x.subject && x.heading && x.body, `${template}/${lang}`);
      const m = renderCustomerMail({ template, lang, ...x });
      assert.ok(isBranded(m.html), 'logo başlığı');
      assert.match(m.html, new RegExp(`data-template="${template}"`));
      assert.match(m.html, new RegExp(`<html lang="${lang}"`));
      assert.ok(m.text.startsWith(x.band));
      assert.equal(m.subject, x.subject);
    }
  }
  // Yılbaşı şablonu: süs ve "La mulți ani"
  const ny = renderCustomerMail({ template: 'NEW_YEAR', lang: 'ro', ...TEMPLATE_TEXT.NEW_YEAR.ro });
  assert.match(ny.html, /🎆/);
  assert.match(ny.html, /La mulți ani!/);
});

test('sadece resim: bant ve başlık yok, logo + gömülü resim + isteğe bağlı satır; metin boş olabilir, resim zorunlu', () => {
  assert.ok(CUSTOMER_MAIL_TEMPLATES.includes('IMAGE_ONLY'));
  for (const lang of ['ro', 'tr']) {
    const x = TEMPLATE_TEXT.IMAGE_ONLY[lang];
    assert.ok(x.subject && x.body && !x.band && !x.heading, lang);
    const m = renderCustomerMail({ template: 'IMAGE_ONLY', lang, ...x, image: true });
    assert.ok(isBranded(m.html));
    assert.match(m.html, /data-template="IMAGE_ONLY"/);
    assert.match(m.html, new RegExp(`src="cid:${CUSTOMER_MAIL_IMAGE_CID}"`));
    assert.doesNotMatch(m.html, /<h1|<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius:10px;"/);
    assert.match(m.html, /text-align:center;">/);
    assert.equal(m.text, x.body);
  }
  // Metinsiz: düz metin bölümü boş kalmaz (konu)
  const bare = renderCustomerMail({ template: 'IMAGE_ONLY', lang: 'ro', subject: 'La mulți ani!', body: '', image: true });
  assert.doesNotMatch(bare.html, /<p style=/);
  assert.equal(bare.text, 'La mulți ani!');
  assert.ok(imageRequired('IMAGE_ONLY') && !imageRequired('GENERAL'));
  const base = { template: 'IMAGE_ONLY', lang: 'ro', subject: 'S', heading: '', body: '', ctaLabel: '', ctaUrl: '' };
  assert.ok(parseDraft(base).ok);
  assert.equal(parseDraft({ ...base, template: 'GENERAL' }).code, 'BODY');
  assert.equal(parseDraft({ ...base, subject: '' }).code, 'SUBJECT');
  assert.equal(parseDraft({ ...base, body: 'a'.repeat(5001) }).code, 'BODY');
});

test('metin kaçışlanır: HTML yazılamaz; boş satır = paragraf, satır sonu = <br>', () => {
  const m = renderCustomerMail({ template: 'GENERAL', lang: 'ro', subject: 'S <b>', heading: '<script>alert(1)</script>', body: 'Bir <img src=x onerror=1>\nİki\n\nÜç & "dört"' });
  assert.doesNotMatch(m.html, /<script>|<img src=x|<b>/);
  assert.match(m.html, /&lt;script&gt;/);
  assert.match(m.html, /Bir &lt;img src=x onerror=1&gt;<br>İki<\/p>/);
  assert.match(m.html, /Üç &amp; &quot;dört&quot;<\/p>/);
  assert.equal((m.html.match(/<p style=/g) ?? []).length, 2);
});

test('görsel: e-postada gömülü (cid), önizlemede verilen adres; düğme yalnızca https', () => {
  const base = { template: 'IMPORTANT', lang: 'tr', subject: 'S', heading: 'H', body: 'B' };
  assert.match(renderCustomerMail({ ...base, image: true }).html, new RegExp(`src="cid:${CUSTOMER_MAIL_IMAGE_CID}"`));
  assert.match(renderCustomerMail({ ...base, image: '/admin/eposta/x/gorsel?v=1' }).html, /src="\/admin\/eposta\/x\/gorsel\?v=1"/);
  assert.doesNotMatch(renderCustomerMail(base).html, /<img src="(?!cid:gkh-logo)/);
  const withCta = renderCustomerMail({ ...base, ctaLabel: 'TAKİP\'e git', ctaUrl: 'https://takip.gkh.ro' });
  assert.match(withCta.html, /href="https:\/\/takip\.gkh\.ro\/"/);
  assert.match(withCta.text, /TAKİP'e git: https:\/\/takip\.gkh\.ro\//);
  assert.doesNotMatch(renderCustomerMail({ ...base, ctaLabel: 'x', ctaUrl: 'javascript:alert(1)' }).html, /javascript:/);
  for (const bad of ['http://a.ro', 'javascript:alert(1)', 'https://u:p@a.ro', 'https://a.ro/x y', 'https://localhost', '', 'data:text/html,x']) assert.equal(ctaHref(bad), null, bad);
  assert.equal(ctaHref(' https://gkh.ro/kampanya?a=1 '), 'https://gkh.ro/kampanya?a=1');
});

test('taslak doğrulama: şablon, konu, metin zorunlu; sınırlar; düğme ya ikisi birden ya hiçbiri', () => {
  const ok = { template: 'GENERAL', lang: 'tr', subject: '  Konu\n', heading: 'H', body: 'Metin\r\n\r\nİki  ', ctaLabel: '', ctaUrl: '' };
  const r = parseDraft(ok);
  assert.ok(r.ok);
  assert.deepEqual(r.ok && r.value, { template: 'GENERAL', lang: 'tr', subject: 'Konu', heading: 'H', body: 'Metin\n\nİki', ctaLabel: null, ctaUrl: null });
  assert.equal(parseDraft({ ...ok, lang: 'xx' }).ok && parseDraft({ ...ok, lang: 'xx' }).value.lang, 'ro');
  assert.equal(parseDraft({ ...ok, template: 'X' }).code, 'TEMPLATE');
  assert.equal(parseDraft({ ...ok, subject: ' ' }).code, 'SUBJECT');
  assert.equal(parseDraft({ ...ok, subject: 'a'.repeat(151) }).code, 'SUBJECT');
  assert.equal(parseDraft({ ...ok, heading: 'a'.repeat(121) }).code, 'HEADING');
  assert.equal(parseDraft({ ...ok, body: '' }).code, 'BODY');
  assert.equal(parseDraft({ ...ok, body: 'a'.repeat(5001) }).code, 'BODY');
  assert.equal(parseDraft({ ...ok, ctaLabel: 'Git' }).code, 'CTA');
  assert.equal(parseDraft({ ...ok, ctaUrl: 'https://gkh.ro' }).code, 'CTA');
  assert.equal(parseDraft({ ...ok, ctaLabel: 'Git', ctaUrl: 'http://gkh.ro' }).code, 'CTA');
  const c = parseDraft({ ...ok, ctaLabel: 'Git', ctaUrl: 'https://gkh.ro' });
  assert.ok(c.ok && c.value.ctaUrl === 'https://gkh.ro/');
});

test('gönderilecek ileti: görsel satır içi ek (cid), görsel yoksa ek yok', () => {
  const m = { template: 'CHRISTMAS', lang: 'ro', subject: 'S', heading: 'H', body: 'B', ctaLabel: null, ctaUrl: null };
  assert.deepEqual(customerMailMessage({ ...m, imageData: null, imageMime: null }).attachments, []);
  const png = Buffer.from('89504e47', 'hex');
  const a = customerMailMessage({ ...m, imageData: png, imageMime: 'image/png' }).attachments;
  assert.equal(a.length, 1);
  assert.equal(a[0].cid, CUSTOMER_MAIL_IMAGE_CID);
  assert.equal(a[0].contentDisposition, 'inline');
  assert.equal(a[0].contentType, 'image/png');
  // Bilinmeyen tür eklenmez
  assert.deepEqual(customerMailMessage({ ...m, imageData: png, imageMime: 'image/svg+xml' }).attachments, []);
});

test('yapı: telefon bildirimleri her zaman açık — kapatma düğmesi ve işlemi yok; e-posta bölümü ayrı sayfada', () => {
  const svc = read('server/push/service.js');
  assert.match(svc, /enabled: true, \/\/ her zaman açık/);
  assert.doesNotMatch(svc, /export async function savePushSettings/);
  assert.doesNotMatch(read('app/(panel)/admin/entegrasyonlar/actions.ts'), /savePushSettings/);
  const page = read('app/(panel)/admin/entegrasyonlar/page.tsx');
  const card = page.slice(page.indexOf('id="push"'), page.indexOf('{/* iPhone uygulaması bildirimleri'));
  assert.doesNotMatch(card, /type="checkbox"|<button|\/admin\/duyuru/);
  assert.match(card, /admin\.integrations\.push\.alwaysOn/);
  // Yeni bölüm: yalnızca USER_MANAGE (sayfalar, işlemler, görsel adresi); işçi gönderir
  for (const f of ['app/(panel)/admin/eposta/page.tsx', 'app/(panel)/admin/eposta/yeni/page.tsx', 'app/(panel)/admin/eposta/[id]/page.tsx']) assert.match(read(f), /requirePermission\('USER_MANAGE'\)/, f);
  const actions = read('app/(panel)/admin/eposta/actions.ts');
  assert.equal((actions.match(/export async function \w+Action/g) ?? []).length, (actions.match(/await requirePermission\('USER_MANAGE'\)/g) ?? []).length);
  assert.match(read('app/(panel)/admin/eposta/[id]/gorsel/route.ts'), /userCan\(user, 'USER_MANAGE'\)/);
  assert.match(read('scripts/worker.mjs'), /dispatchCustomerMails\(db,/);
  // Önizleme çerçevesinde betik çalışmaz
  assert.match(read('app/(panel)/admin/eposta/[id]/page.tsx'), /<iframe className="mail-preview"[^>]*sandbox="allow-same-origin"/);
});
