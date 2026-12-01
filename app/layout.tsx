import type { Metadata, Viewport } from 'next';
import { getLocale, getT } from '@/lib/i18n';
import { APP_INIT } from '@/components/Sidebar';
// Inter (eski TAKİP'in yazı tipi): paketten, kendi sunucumuzdan sunulur — dış adrese istek yok. Yoksa sistem yazı tipi.
import '@fontsource-variable/inter';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT();
  return {
    title: t('common.appTitle'),
    description: t('common.appDescription'),
    robots: { index: false, follow: false },
    // "Ana ekrana ekle" (4.2.33): iPhone'da tam ekran açılış ve simge adı; manifest app/manifest.ts
    appleWebApp: { capable: true, title: 'TAKİP', statusBarStyle: 'default' },
  };
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Sayfa dili: tarayıcının otomatik çeviri önermemesi ve ekran okuyucular için doğru dil
  const locale = await getLocale();
  return (
    <html lang={locale} suppressHydrationWarning>
      <body>
        {/* Mağaza uygulaması içinde mi (4.5.2): <html data-app="1"> — yalnızca ☰ menü düğmesini gösterir */}
        <script dangerouslySetInnerHTML={{ __html: APP_INIT }} />
        {children}
      </body>
    </html>
  );
}
