// App Store bağlantısı (karar 340): giriş ekranındaki rozet ve davet e-postasındaki bağlantı.
// Kural: bağlantı sabittir (yalnızca uygulama numarası), rozet resmî dosyadır, yalnızca giriş ekranında ve davet e-postasında yer alır.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { APP_STORE_URL, IOS_APP_ID, appStoreBadgeLang } from '../server/ios/store.js';
import { PLAY_STORE_URL } from '../server/android/store.js';
import { renderInviteEmail } from '../server/mail/templates/invite.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('App Store bağlantısı: yalnızca uygulama numarası, parametre yok', () => {
  assert.equal(APP_STORE_URL, 'https://apps.apple.com/app/id6841394854');
  const u = new URL(APP_STORE_URL);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.hostname, 'apps.apple.com');
  assert.equal(u.search, '');
  assert.equal(u.pathname, `/app/id${IOS_APP_ID}`);
});

test('rozet dili arayüz dilini izler: tr → TR, diğer her şey → RO', () => {
  assert.equal(appStoreBadgeLang('tr'), 'tr');
  assert.equal(appStoreBadgeLang('ro'), 'ro');
  for (const other of ['en', 'TR', '', undefined, null, 'constructor', '__proto__']) assert.equal(appStoreBadgeLang(other), 'ro', String(other));
});

test('rozet dosyaları: Apple\'ın resmî SVG\'leri, değiştirilmemiş (özet sabit)', () => {
  const files = fs.readdirSync(new URL('../assets/appstore/', import.meta.url)).sort();
  assert.deepEqual(files, ['app-store-badge-ro.svg', 'app-store-badge-tr.svg']);
  const SHA = {
    'app-store-badge-ro.svg': '18b0e4aa1e8678befe4e7db06e054447b9f96684d817b6424a6b8824042a45fb',
    'app-store-badge-tr.svg': 'b85100fb20198a13c50a056f49ba2889d0510ac4a40e54cd3e19a578299e0170',
  };
  for (const f of files) {
    const b = fs.readFileSync(new URL(`../assets/appstore/${f}`, import.meta.url));
    assert.equal(crypto.createHash('sha256').update(b).digest('hex'), SHA[f], `${f} değişmiş: rozet değiştirilmez`);
    const svg = b.toString('utf8');
    assert.match(svg, /^<svg[^>]*height="40"/);
    assert.doesNotMatch(svg, /<script|<foreignObject|xlink:href="http|href="http/i, `${f}: dış kaynak / betik yok`);
  }
});

test('rozet bileşeni: sabit bağlantı, yeni sekme, betik yok; yalnızca giriş ekranında, Play rozetinin altında', () => {
  const src = read('components/AppStoreBadge.tsx');
  assert.match(src, /href=\{APP_STORE_URL\}/);
  assert.match(src, /target="_blank"/);
  assert.match(src, /rel="noopener noreferrer"/);
  assert.match(src, /alt=\{alt\}/);
  assert.doesNotMatch(src, /'use client'|useEffect|onClick|dangerouslySetInnerHTML|fetch\(/);
  const login = read('app/login/page.tsx');
  const play = login.indexOf('<PlayBadge ');
  const apple = login.indexOf("<AppStoreBadge locale={locale} alt={t('auth.login.appStoreAlt')} legal={t('auth.login.appStoreLegal')} />");
  assert.ok(play > 0 && apple > play, 'App Store rozeti Play rozetinin altında');
  const users = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(e.name) && /AppStoreBadge/.test(read(p))) users.push(p);
    }
  };
  walk('app');
  walk('components');
  assert.deepEqual(users.sort(), ['app/login/page.tsx', 'components/AppStoreBadge.tsx']);
});

test('rozet kurulu uygulamada gizlenir, iPhone tarayıcısında gizlenmez (yalnızca CSS)', () => {
  const css = read('app/globals.css');
  assert.match(css, /@media \(display-mode: standalone\), \(display-mode: fullscreen\), \(display-mode: minimal-ui\) \{ \.app-store \{ display: none; \} \}/);
  assert.match(css, /html\[data-app\] \.app-store \{ display: none; \}/);
  assert.doesNotMatch(css, /@supports \(-webkit-touch-callout: none\) \{[^}]*\.app-store/);
});

test('rozet metinleri iki dilde; Apple ticari marka satırı var', () => {
  const tr = read('server/i18n/tr/auth.js');
  const ro = read('server/i18n/ro/auth.js');
  assert.match(tr, /appStoreAlt: 'App Store\\'dan indirin'/);
  assert.match(ro, /appStoreAlt: 'Descarcă din App Store'/);
  assert.match(tr, /appStoreLegal: '.*Apple Inc.*'/);
  assert.match(ro, /appStoreLegal: '.*Apple Inc.*'/);
});

test('davet e-postası: üç dilde App Store bağlantısı Play bağlantısının altında, resim yok', () => {
  // tr / ro: ortak uygulama bloğu (4.5.9, karar 343) — "… (iPhone): bağlantı"; en: eski metin satırı
  for (const [lang, label] of [['tr', "App Store'dan indir (iPhone)"], ['ro', 'Descărcați din App Store (iPhone)'], ['en', 'Download on the App Store']]) {
    const m = renderInviteEmail({ code: '482913', name: 'Ali', language: lang, appUrl: 'https://takip.example', email: 'ali@ornek.ro' });
    assert.ok(m.text.includes(`${label}: ${APP_STORE_URL}`), `${lang}: düz metin`);
    assert.ok(m.html.includes(`href="${APP_STORE_URL}"`), `${lang}: HTML`);
    assert.ok(m.text.indexOf(APP_STORE_URL) > m.text.indexOf(PLAY_STORE_URL), `${lang}: Play'in altında`);
    for (const chunk of [m.text, m.html]) {
      const urls = chunk.match(/https:\/\/apps\.apple\.com[^\s"<]*/g);
      assert.deepEqual([...new Set(urls)], [APP_STORE_URL]);
    }
    assert.equal((m.html.match(/<img\b/g) || []).length, 1, 'e-postada tek resim: kurum logosu');
  }
});

test('e-posta adresi değişikliği iletisinde App Store bağlantısı yok', () => {
  for (const lang of ['tr', 'ro', 'en', 'xx']) {
    const m = renderInviteEmail({ code: '123456', language: lang, purpose: 'emailChange', appUrl: 'https://takip.example', email: 'yeni@ornek.ro' });
    assert.doesNotMatch(m.text + m.html, /apps\.apple|App Store/);
  }
});

test('rozetler yan yana (karar 342): ortak kutu, marka notları altta, gizleme kuralları display: contents\'ten sonra', () => {
  const login = read('app/login/page.tsx');
  const box = login.indexOf('<div className="store-badges" data-store-badges>');
  const play = login.indexOf('<PlayBadge ');
  const apple = login.indexOf('<AppStoreBadge ');
  const end = login.indexOf('</div>', apple);
  assert.ok(box > 0 && box < play && play < apple && apple < end, 'iki rozet aynı kutuda, Play önce');
  const css = read('app/globals.css');
  assert.match(css, /\.store-badges \{ display: flex; flex-wrap: wrap; justify-content: center;/);
  for (const k of ['play', 'app-store']) {
    const box = k === 'play' ? 'play-store' : 'app-store';
    const contents = css.indexOf(`.${box} { display: contents; }`);
    const hide = css.indexOf(`{ .${box} { display: none; } }`);
    assert.ok(contents > 0 && hide > contents, `${box}: gizleme kuralı sonra gelir`);
    assert.match(css, new RegExp(`\\.${k === 'play' ? 'play-legal' : 'app-store-legal'} \\{ order: 1; flex-basis: 100%;`));
  }
});
