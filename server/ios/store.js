// App Store bağlantısı (karar 339). Bağımlılıksız, saf modül.
// Bağlantı yalnızca uygulama numarasını taşır — kişisel veri, izleme parametresi ya da kampanya kodu eklenmez.

export const IOS_APP_ID = '6841394854';
export const APP_STORE_URL = `https://apps.apple.com/app/id${IOS_APP_ID}`;

/** Rozetin dili arayüz dilini izler: Türkçe → 'tr', diğer her şey → 'ro' (arayüz dilleri yalnızca tr / ro — karar 9). */
export function appStoreBadgeLang(locale) {
  return locale === 'tr' ? 'tr' : 'ro';
}
