import type { AppRole } from '@prisma/client';
import type { MsgKey } from './i18n';

// Rol adları sözlükte: roles.<ROL> (lib/labels.ts → roleText)

/**
 * Sunucuda sayılan menü sayaçları (panel düzeni hesaplar): profileNew — yöneticinin fiyatını bekleyen yeni profil siparişi;
 * offerRevisions — satışta bekleyen müşteri teklif revizyonları (4.2.10, karar 306 — server/orders/queues.js → offerRevisionCount)
 */
export type NavCount = 'profileNew' | 'offerRevisions';
/**
 * Menü tanımı (metinler sözlük anahtarı; panel düzeni çevirir). Bölüm sayacı (count) yan menüde bölüm adının yanında; telefonda
 * bölüm adı çizilmediği için aynı sayaç bölümün bağlantısında (mobileCount) görünür. Bağlantı sayacı (linkCount) yan menüde ve
 * telefonda bağlantının kendisinde görünür.
 */
export type NavDef = { href: string; key: MsgKey; mobileCount?: NavCount; linkCount?: NavCount } | { section: MsgKey; count?: NavCount };
/** Çevrilmiş menü öğesi (NavLinks bileşenine giden) */
export type NavItem =
  | { href: string; label: string; count?: number; countLabel?: string; mobileCount?: number; linkCount?: number }
  | { section: string; count?: number; countLabel?: string };

// Ana bölüm sırası (karar 269; karar 277 Ticari Teklif'i Çizim Ekibi ile Muhasebe arasına, karar 284 Raporlar'ı Muhasebe ile Satın Alma arasına ekler): Operasyon, Çizim Ekibi, Ticari Teklif, Muhasebe, Satın Alma, Profil Siparişleri, Kişiler, Tanımlar,
// Hesap Ayarları — her bölüm kendi alt menüleriyle, alt menülerin iç sırası değişmeden.
const ADMIN_NAV: NavDef[] = [
  { section: 'nav.operations' },
  { href: '/siparisler', key: 'nav.orders' },
  { href: '/teklifler', key: 'nav.offers' },
  { href: '/admin/kararlar', key: 'nav.alerts' },
  { href: '/yuklemeler', key: 'nav.loadings' },
  // Çizim ekibinin paneli (aynı sayfa, aynı kuyruklar; yönetici tam firma adlarını görür) — siparisler/page.tsx
  { section: 'nav.drawingTeam' },
  { href: '/siparisler?panel=cizim', key: 'nav.drawingPanel' },
  // Müşterinin DWG/DXF çizimleri için çizimci kararı (karar 167) — çizim ekibinin aynı listesi
  { href: '/siparisler?panel=cizim&view=dwg', key: 'nav.dwgDrawings' },
  // Bağımsız ticari teklif (3.83.0, karar 277): sipariş / FGO / stokla bağı yok — yalnızca COMMERCIAL_OFFER_MANAGE
  { section: 'nav.commercialOffers' },
  { href: '/admin/ticari-teklifler/yeni', key: 'nav.commercialOfferNew' },
  { href: '/admin/ticari-teklifler', key: 'nav.commercialOfferList' },
  { section: 'nav.accounting' },
  { href: '/admin/muhasebe/profil', key: 'nav.profileReceivables' },
  { href: '/admin/muhasebe/cam', key: 'nav.glassReceivables' },
  // Müşteri fazla ödemesi ve TAKİP içi mahsup (DÜZELTME 10 Aşama 2C, karar 295) — yalnızca ACCOUNTING_MANAGE
  { href: '/admin/muhasebe/bakiye', key: 'nav.customerCredit' },
  { href: '/admin/muhasebe/tedarikci', key: 'nav.supplier' },
  // Yönetici raporları (3.89.0, karar 284): salt okunur — yalnızca REPORT_VIEW (yönetici ve yardımcısı)
  { section: 'nav.reports' },
  { href: '/admin/raporlar', key: 'nav.reportList' },
  // Satın alma (Paket 6, kararlar 179–184): profil / aksesuar tedarikçi siparişleri ve hesapları — yalnızca SUPPLIER_MANAGE
  { section: 'nav.purchasing' },
  { href: '/siparisler/tedarik', key: 'nav.supplierOrders' },
  { href: '/admin/muhasebe/tedarikciler', key: 'nav.supplierAccounts' },
  // Profil siparişleri (Yönetici Paneli Paketi 1, karar 216): profil tabloları ve profil tanımları tek bölümde. Bölüm adının
  // yanında yeni profil siparişi sayacı (fiyat bekleyen — server/orders/queues.js → newProfileCount; telefonda bağlantıda)
  { section: 'nav.profileOrders', count: 'profileNew' },
  { href: '/siparisler?view=profil', key: 'nav.profileOrderList', mobileCount: 'profileNew' },
  { href: '/admin/profil-katalogu', key: 'nav.profileCatalog' },
  // Profil hesaplayıcısının sistemleri, kalemleri ve cam kalınlıkları (Paket 5, karar 175)
  { href: '/admin/profil-katalogu/hesaplama', key: 'nav.profileCalc' },
  { href: '/admin/profil-fiyatlari', key: 'nav.profilePrices' },
  { href: '/admin/stok', key: 'nav.stock' },
  { section: 'nav.people' },
  { href: '/admin/users', key: 'nav.users' },
  { href: '/admin/firms', key: 'nav.firms' },
  // Müşterilere genel e-posta (4.10.0, karar 348) — yalnızca USER_MANAGE (sayfa kendi yetkisini denetler)
  { href: '/admin/eposta', key: 'nav.customerMail' },
  { section: 'nav.definitions' },
  { href: '/admin/katalog', key: 'nav.catalog' },
  { href: '/admin/fiyatlar', key: 'nav.prices' },
  { href: '/admin/musteri-fiyatlari', key: 'nav.customerPrices' },
  // "Ayarlar" (eski adı "Entegrasyonlar"): Entegrasyonlar ve Tedarikçiler sekmeleri — karar 179
  { href: '/admin/entegrasyonlar', key: 'nav.adminSettings' },
  // Kendi hesap ayarları (dil, ses — Paket 9, karar 198); bütün iç roller
  { section: 'nav.account' },
  { href: '/ayarlar', key: 'nav.mySettings' },
];

export const NAV: Record<AppRole, NavDef[]> = {
  ADMIN: ADMIN_NAV,
  // Yönetici Yardımcısı (Paket A, karar 219): yöneticinin menüsü, Kullanıcılar HARİÇ. "Ayarlar" yalnızca operasyonel
  // bölümlerle açılır (OPS_SETTINGS_MANAGE). Menü yalnızca görünümdür — her sayfa kendi yetkisini denetler.
  YONETICI_YARDIMCISI: ADMIN_NAV.filter((d) => !('href' in d) || (d.href !== '/admin/users' && d.href !== '/admin/eposta')),
  SATIS: [
    { section: 'nav.operations' },
    { href: '/siparisler', key: 'nav.orders' },
    // Müşteri revizyonu bekleyen teklif sayısı (4.2.10, karar 306): "Müşteri Revizyon Bekleyen Teklifler" listesiyle aynı kural
    { href: '/teklifler', key: 'nav.offers', linkCount: 'offerRevisions' },
    { href: '/yuklemeler', key: 'nav.loadings' },
    { section: 'nav.account' },
    { href: '/ayarlar', key: 'nav.mySettings' },
  ],
  CIZIM: [
    { section: 'nav.operations' },
    { href: '/siparisler', key: 'nav.orders' },
    // Müşterinin DWG/DXF olarak gönderdiği çizimler: üç karar (Üretime Hazır / Çizim Hatalı / Çizimi Güncelle) — karar 167
    { href: '/siparisler?view=dwg', key: 'nav.dwgDrawings' },
    { section: 'nav.account' },
    { href: '/ayarlar', key: 'nav.mySettings' },
  ],
  // Denetimci yalnızca görüntüler (karar 8); profil stoğunu salt okunur görür (karar 177 — STOCK_VIEW)
  DENETIMCI: [
    { section: 'nav.operations' },
    { href: '/siparisler', key: 'nav.orders' },
    { href: '/teklifler', key: 'nav.offers' },
    { href: '/yuklemeler', key: 'nav.loadings' },
    { href: '/admin/stok', key: 'nav.stock' },
    { section: 'nav.account' },
    { href: '/ayarlar', key: 'nav.mySettings' },
  ],
  MUSTERI: [
    { section: 'nav.customerPortal' },
    { href: '/siparisler', key: 'nav.myOrders' },
    { href: '/siparisler/yeni', key: 'nav.newOrder' },
    { href: '/teklifler', key: 'nav.myOffers' },
    { href: '/yuklemeler', key: 'nav.myLoadings' },
    { href: '/fiyat-listem', key: 'nav.priceList' },
    { href: '/belgeler', key: 'nav.financeDocs' },
    { href: '/ayarlar', key: 'nav.settings' },
  ],
};

// Tüm roller ortak adresle başlar (karar 6); sayfa role göre içerik gösterir.
export function homeFor(_role: AppRole): string {
  return '/siparisler';
}
