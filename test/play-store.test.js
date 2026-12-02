// Google Play bağlantısı (karar 336): giriş ekranındaki rozet ve davet e-postasındaki bağlantı.
// Kural: bağlantı sabittir (yalnızca paket adı), rozet resmî dosyadır, yalnızca giriş ekranında ve davet e-postasında yer alır.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { ANDROID_PACKAGE } from '../server/android/assetlinks.js';
import { PLAY_STORE_URL, playBadgeLang } from '../server/android/store.js';
import { renderInviteEmail } from '../server/mail/templates/invite.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const bytes = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url));

test('mağaza bağlantısı: yalnızca paket adı, başka parametre yok', () => {
  assert.equal(PLAY_STORE_URL, 'https://play.google.com/store/apps/details?id=ro.gkh.takip');
  const u = new URL(PLAY_STORE_URL);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.hostname, 'play.google.com');
  assert.deepEqual([...u.searchParams.keys()], ['id']);
  assert.equal(u.searchParams.get('id'), ANDROID_PACKAGE);
});

test('rozet dili arayüz dilini izler: tr → TR, diğer her şey → RO', () => {
  assert.equal(playBadgeLang('tr'), 'tr');
  assert.equal(playBadgeLang('ro'), 'ro');
  for (const other of ['en', 'TR', '', undefined, null, 'constructor', '__proto__']) assert.equal(playBadgeLang(other), 'ro', String(other));
});

test('rozet dosyaları: Google\'ın resmî görselleri, değiştirilmemiş (PNG, 646 × 250, özet sabit)', () => {
  const files = fs.readdirSync(new URL('../assets/play/', import.meta.url)).sort();
  assert.deepEqual(files, ['google-play-badge-ro.png', 'google-play-badge-tr.png']);
  const SHA = {
    'google-play-badge-ro.png': '4cace444bbd4a52261c0dcee72117dc42d3a9a83cb4b5db693bb051ec8fe653d',
    'google-play-badge-tr.png': '78156c4b77c5e4b0c5ccb35cb8e542a6184aa7e7770a31ef06ba70415b410550',
  };
  for (const f of files) {
    const b = bytes(`assets/play/${f}`);
    assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', f);
    assert.equal(b.readUInt32BE(16), 646, f);
    assert.equal(b.readUInt32BE(20), 250, f);
    assert.equal(crypto.createHash('sha256').update(b).digest('hex'), SHA[f], `${f} değişmiş: rozet kırpılmaz / yeniden renklendirilmez`);
  }
});

test('rozet bileşeni: sabit bağlantı, yeni sekme, betik yok; yalnızca giriş ekranında', () => {
  const src = read('components/PlayBadge.tsx');
  assert.match(src, /href=\{PLAY_STORE_URL\}/);
  assert.match(src, /target="_blank"/);
  assert.match(src, /rel="noopener noreferrer"/);
  assert.match(src, /alt=\{alt\}/);
  assert.doesNotMatch(src, /'use client'|useEffect|onClick|dangerouslySetInnerHTML|fetch\(/);
  // Kullanan tek sayfa giriş ekranı: panel, ilk giriş ve kurulum sayfalarına eklenmedi
  assert.match(read('app/login/page.tsx'), /<PlayBadge locale=\{locale\} alt=\{t\('auth\.login\.playAlt'\)\} legal=\{t\('auth\.login\.playLegal'\)\} \/>/);
  const users = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(e.name) && /PlayBadge/.test(read(p))) users.push(p);
    }
  };
  walk('app');
  walk('components');
  assert.deepEqual(users.sort(), ['app/login/page.tsx', 'components/PlayBadge.tsx']);
});

test('rozet kurulu uygulamada ve iPhone / iPad\'de gizlenir (yalnızca CSS)', () => {
  const css = read('app/globals.css');
  assert.match(css, /@media \(display-mode: standalone\), \(display-mode: fullscreen\), \(display-mode: minimal-ui\) \{ \.play-store \{ display: none; \} \}/);
  assert.match(css, /@supports \(-webkit-touch-callout: none\) \{ \.play-store \{ display: none; \} \}/);
});

test('rozet metinleri iki dilde; ticari marka satırı var', () => {
  const tr = read('server/i18n/tr/auth.js');
  const ro = read('server/i18n/ro/auth.js');
  assert.match(tr, /playAlt: 'Google Play\\'den indirin'/);
  assert.match(ro, /playAlt: 'Descarcă de pe Google Play'/);
  assert.match(tr, /playLegal: '.*Google LLC.*'/);
  assert.match(ro, /playLegal: '.*Google LLC.*'/);
});

test('davet e-postası: üç dilde Google Play bağlantısı (metin + HTML), kişiye özel değer taşımaz', () => {
  // tr / ro: ortak uygulama bloğu (4.5.9, karar 343) — "… (Android): bağlantı"; en: eski metin satırı
  for (const [lang, label] of [['tr', "Google Play'den indir (Android)"], ['ro', 'Descărcați din Google Play (Android)'], ['en', 'Get it on Google Play']]) {
    const m = renderInviteEmail({ code: '482913', name: 'Ali', firmName: 'Ünsal Cam', language: lang, appUrl: 'https://takip.example', email: 'ali@ornek.ro' });
    assert.ok(m.text.includes(`${label}: ${PLAY_STORE_URL}`), `${lang}: düz metin`);
    assert.ok(m.html.includes(`href="${PLAY_STORE_URL}"`), `${lang}: HTML`);
    assert.match(m.text, /GKH TAKİP/);
    // Bağlantı sabittir: kod, e-posta ya da ad eklenmez
    for (const chunk of [m.text, m.html]) {
      const urls = chunk.match(/https:\/\/play\.google\.com[^\s"<]*/g);
      assert.deepEqual([...new Set(urls)], [PLAY_STORE_URL]);
    }
    // Etkinleştirme düğmesi ve kod yerinde; e-postaya resim eklenmedi
    assert.match(m.html, /https:\/\/takip\.example\/setup\?email=ali%40ornek\.ro/);
    assert.match(m.html, /482 913/);
    assert.equal((m.html.match(/<img\b/g) || []).length, 1, 'e-postada tek resim: kurum logosu');
    assert.match(m.html, /<img src="cid:/);
  }
  // Uygulama adresi verilmese de (düğme yok) mağaza bağlantısı yazılır
  assert.ok(renderInviteEmail({ code: '482913' }).text.includes(PLAY_STORE_URL));
  // Bilinmeyen dil Türkçeye düşer
  assert.ok(renderInviteEmail({ code: '482913', language: 'de' }).text.includes("Google Play'den indir (Android)"));
});

test('e-posta adresi değişikliği iletisi değişmedi: Google Play bağlantısı yok', () => {
  for (const lang of ['tr', 'ro', 'en', 'xx']) {
    const m = renderInviteEmail({ code: '123456', language: lang, purpose: 'emailChange', appUrl: 'https://takip.example', email: 'yeni@ornek.ro' });
    assert.doesNotMatch(m.text + m.html, /play\.google|Google Play/);
  }
});
