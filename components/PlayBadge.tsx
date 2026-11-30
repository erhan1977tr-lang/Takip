import badgeRo from '@/assets/play/google-play-badge-ro.png';
import badgeTr from '@/assets/play/google-play-badge-tr.png';
import { PLAY_STORE_URL, playBadgeLang } from '@/server/android/store.js';

// Google'ın resmî "Get it on Google Play" rozetleri (assets/play): değiştirilmeden, kendi oranıyla gösterilir.
const BADGES = { tr: badgeTr, ro: badgeRo } as const;

/**
 * Google Play rozeti (4.4.3, karar 336): GKH TAKİP'in mağaza sayfasına bağlantı.
 * Rozetin dili arayüz dilini izler. Kurulu uygulamada (Play uygulaması / ana ekran) ve iPhone / iPad'de CSS ile gizlenir (.play-store).
 * Betik yok; sayfa hiçbir veri göndermez — bağlantı yalnızca paket adını taşır.
 */
export function PlayBadge({ locale, alt, legal }: { locale: string; alt: string; legal: string }) {
  const img = BADGES[playBadgeLang(locale) as keyof typeof BADGES];
  return (
    <div className="play-store" data-play-store>
      <a className="play-badge" href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">
        {/* Statik dosya (.next/static): logo ile aynı yol */}
        <img src={img.src} width={img.width} height={img.height} alt={alt} />
      </a>
      <p className="play-legal">{legal}</p>
    </div>
  );
}
