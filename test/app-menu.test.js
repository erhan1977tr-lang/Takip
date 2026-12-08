// Menü düğmeleri: uygulama tanıma (4.5.2, karar 338) ve ☰ / ✕ düzeni — 4.8.0'dan beri sitede de (karar 346)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../components/Sidebar.tsx', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const layout = fs.readFileSync(new URL('../app/(panel)/layout.tsx', import.meta.url), 'utf8');
// APP_INIT şablon dizgesini kaynaktan çıkar (TS derlemeden): ${APP_KEY} yerine anahtar
const raw = src.match(/export const APP_INIT = `([^`]*)`;/)[1];
const APP_INIT = raw.replaceAll("${APP_KEY}", 'gkh.app').replace(/\\\\/g, '\\');

function run({ ua = 'Mozilla/5.0 (iPhone)', referrer = '', stored = null } = {}) {
  const attrs = {};
  const store = new Map(stored ? [['gkh.app', stored]] : []);
  vm.runInNewContext(APP_INIT, {
    navigator: { userAgent: ua },
    document: { referrer, documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  });
  return { app: attrs['data-app'] === '1', stored: store.get('gkh.app') ?? null };
}

test('iPhone uygulaması User-Agent işaretiyle tanınır', () => {
  assert.equal(run({ ua: 'Mozilla/5.0 (iPhone) Mobile/15E148 GKHTakipIOS/1.0' }).app, true);
  assert.equal(run({ ua: 'Mozilla/5.0 (iPhone) Mobile/15E148 Safari/604.1' }).app, false);
  assert.equal(run({ ua: 'Mozilla/5.0 GKHTakipIOSX' }).app, false);
});

test('Android uygulaması açılış referrer ile tanınır ve sekme boyunca hatırlanır', () => {
  const first = run({ referrer: 'android-app://ro.gkh.takip/' });
  assert.deepEqual(first, { app: true, stored: '1' });
  assert.equal(run({ referrer: 'https://takip.gkh.ro/login', stored: '1' }).app, true);
  assert.equal(run({ referrer: 'android-app://com.other.app/' }).app, false);
  assert.equal(run({ referrer: 'https://google.com/' }).app, false);
});

test('☰ / ✕ menü düzeni sitede de aynı (4.8.0, karar 346); data-app yalnızca mağaza rozeti için', () => {
  // ☰: geniş ekranda yalnızca menü kapalıyken, dar ekranda her zaman (tarayıcı + uygulama)
  assert.match(css, /html\[data-sidebar=collapsed\] \.app-menu-btn \{ display: flex; \}/);
  assert.match(css, /@media \(max-width: 800px\) \{[^}]*\{[\s\S]*?\.app-menu-btn \{ display: flex; \}/);
  // ✕ menüdeki kapatma düğmesi; eski "‹" / "›" sekmesi ve yatay sekme şeridi yok
  assert.match(src, /className="sidebar-hide".*\{'\\u2715'\}<\/button>/);
  assert.doesNotMatch(src, /sidebar-edge|sidebar-zone/);
  assert.doesNotMatch(css, /sidebar-edge|sidebar-zone/);
  assert.doesNotMatch(layout, /variant="mobile"/);
  // menü kuralları data-app'e bağlı değil; data-app yalnızca rozeti gizler
  assert.deepEqual(css.match(/html\[data-app\][^{]*/g).map((x) => x.trim()), ['html[data-app] .app-store']);
  assert.doesNotMatch(src, /app-menu-count|data-menu-count/);
});
