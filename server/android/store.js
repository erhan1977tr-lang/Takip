// Google Play mağaza bağlantısı (karar 336). Bağımlılıksız, saf modül.
// Bağlantı yalnızca paket adını taşır — kişisel veri, izleme parametresi ya da kampanya kodu eklenmez.

import { ANDROID_PACKAGE } from './assetlinks.js';

export const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;

/** Rozetin dili arayüz dilini izler: Türkçe → 'tr', diğer her şey → 'ro' (arayüz dilleri yalnızca tr / ro — karar 9). */
export function playBadgeLang(locale) {
  return locale === 'tr' ? 'tr' : 'ro';
}
