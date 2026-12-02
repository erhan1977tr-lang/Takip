import badgeRo from '@/assets/appstore/app-store-badge-ro.svg';
import badgeTr from '@/assets/appstore/app-store-badge-tr.svg';
import { APP_STORE_URL, appStoreBadgeLang } from '@/server/ios/store.js';

// Apple'ın resmî "Download on the App Store" rozetleri (assets/appstore): değiştirilmeden, kendi oranıyla gösterilir.
const BADGES = { tr: badgeTr, ro: badgeRo } as const;

/**
 * App Store rozeti (4.5.5, karar 340): GKH TAKİP'in App Store sayfasına bağlantı, Google Play rozetinin altında.
 * Rozetin dili arayüz dilini izler. Kurulu uygulamada (mağaza uygulaması / ana ekran) CSS ile gizlenir (.app-store).
 * Betik yok; sayfa hiçbir veri göndermez — bağlantı yalnızca uygulama numarasını taşır.
 */
export function AppStoreBadge({ locale, alt, legal }: { locale: string; alt: string; legal: string }) {
  const img = BADGES[appStoreBadgeLang(locale) as keyof typeof BADGES];
  return (
    <div className="app-store" data-app-store>
      <a className="app-store-badge" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
        <img src={img.src} width={img.width} height={img.height} alt={alt} />
      </a>
      <p className="app-store-legal">{legal}</p>
    </div>
  );
}
