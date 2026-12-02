// Mobil uygulama duyurusu + davet e-postasında aynı blok (4.5.9, karar 343).
// Kural: iki mağaza bağlantısı sabit; "indirdikten sonra bildirimleri açın" uyarısı her iki e-postada; duyuru Romence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APP_BLOCK, appBlock, renderAnnouncementApp } from '../server/mail/templates/mobile-app.js';
import { renderInviteEmail } from '../server/mail/templates/invite.js';
import { ANNOUNCEMENT_KEY, PREVIOUS_ANNOUNCEMENT_KEY, renderAnnouncement } from '../server/push/announce.js';
import { PLAY_STORE_URL } from '../server/android/store.js';
import { APP_STORE_URL } from '../server/ios/store.js';

const urls = (s) => [...new Set(s.match(/https:\/\/[^\s"<)]+/g) ?? [])].sort();

test('ortak blok: iki sabit mağaza bağlantısı ve bildirim uyarısı (tr / ro, metin + HTML)', () => {
  for (const lang of ['tr', 'ro']) {
    const b = appBlock(lang);
    const x = APP_BLOCK[lang];
    assert.deepEqual(urls(b.html), [APP_STORE_URL, PLAY_STORE_URL].sort(), lang);
    assert.deepEqual(urls(b.text.join('\n')), [APP_STORE_URL, PLAY_STORE_URL].sort(), lang);
    for (const s of [x.warnTitle, ...x.steps]) {
      assert.ok(b.text.join('\n').includes(s), `${lang}: metin ${s}`);
      assert.ok(b.html.includes(s.replace(/"/g, '&quot;')), `${lang}: HTML ${s}`);
    }
    assert.doesNotMatch(b.html, /<img\b|<script|javascript:/i);
  }
  assert.match(APP_BLOCK.tr.warnTitle, /bildirimleri açın/);
  assert.match(APP_BLOCK.ro.warnTitle, /activați notificările/);
  assert.equal(appBlock('xx').text[0], appBlock('ro').text[0], 'bilinmeyen dil → Romence');
});

test('duyuru: Romence, blok içinde, tek resim (logo), kişiye özel değer yok', () => {
  const m = renderAnnouncementApp({ lang: 'ro' });
  assert.match(m.subject, /Google Play.*App Store/);
  assert.match(m.subject, /notificările/);
  assert.ok(m.html.includes(appBlock('ro').html));
  assert.equal((m.html.match(/<img\b/g) || []).length, 1);
  assert.match(m.html, /<img src="cid:/);
  assert.deepEqual(urls(m.text), [APP_STORE_URL, PLAY_STORE_URL].sort());
});

test('işçi metni anahtara göre seçer: yeni anahtar → uygulama duyurusu, eski anahtar → eski metin', () => {
  assert.equal(ANNOUNCEMENT_KEY, 'app-2026-12');
  assert.equal(renderAnnouncement(ANNOUNCEMENT_KEY, { appUrl: 'https://x' }).subject, renderAnnouncementApp({ lang: 'ro' }).subject);
  assert.match(renderAnnouncement(PREVIOUS_ANNOUNCEMENT_KEY, { appUrl: 'https://x' }).subject, /ecranul principal/);
});

test('davet (tr / ro) aynı bloğu taşır; e-posta değişikliği iletisinde blok yok; kod ve düğme yerinde', () => {
  for (const lang of ['tr', 'ro']) {
    const m = renderInviteEmail({ code: '482913', language: lang, appUrl: 'https://takip.example', email: 'a@b.ro' });
    assert.ok(m.html.includes(appBlock(lang).html), lang);
    assert.ok(m.text.includes(appBlock(lang).text.join('\n')), lang);
    assert.ok(m.html.indexOf('/setup?email=') < m.html.indexOf(PLAY_STORE_URL), `${lang}: blok etkinleştirme düğmesinin altında`);
    assert.match(m.html, /482 913/);
    const c = renderInviteEmail({ code: '482913', language: lang, purpose: 'emailChange' });
    assert.ok(!c.html.includes(APP_BLOCK[lang].warnTitle), `${lang}: e-posta değişikliği`);
  }
});
