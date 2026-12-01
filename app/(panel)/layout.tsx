import { Suspense } from 'react';
import { requireUser, sessionRemainingMs } from '@/lib/auth/session';
import { userCan } from '@/lib/permissions';
import { NAV, type NavCount, type NavDef, type NavItem } from '@/lib/roles';
import { getT, type MsgKey } from '@/lib/i18n';
import { roleText } from '@/lib/labels';
import { NavLinks } from './NavLinks';
import { BrandLogo, VersionTag } from '@/components/BrandLogo';
import { LanguageSelect } from '@/components/LanguageSelect';
import { AppMenuButton, SIDEBAR_INIT, SIDEBAR_SLOT, SidebarToggle } from '@/components/Sidebar';
import { isDemo } from '@/server/demo/accounts.js';
import { logoutAction } from './actions';
import { AutoRefresh } from '@/components/AutoRefresh';
import { SessionActivity } from '@/components/SessionActivity';
import { NotificationCenter } from '@/components/NotificationCenter';
import { PreviewProvider } from '@/components/FilePreview';
import { AssistantChat } from '@/components/AssistantChat';
import { PushEndpointField, ServiceWorkerRegister } from '@/components/PushEndpointField';
import { loadFeed } from '@/lib/notifications';
import { db } from '@/lib/db';
import { unreadTotal } from '@/server/notes/unread.js';
import { newProfileCount, offerRevisionCount } from '@/server/orders/queues.js';

export const dynamic = 'force-dynamic';

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const { t, locale, m, intl } = await getT();
  const demo = isDemo();
  // Bildirim akışı (zil): yalnızca bu kullanıcının bildirimleri; ortak otomatik yenilemeyle birlikte tazelenir
  const feed = await loadFeed(user.id, locale);
  const n = m.notifications;
  const defs: NavDef[] = demo && userCan(user, 'SETTINGS_MANAGE')
    ? [...NAV.ADMIN, { section: 'nav.demo' }, { href: '/demo/posta', key: 'nav.demoMail' }]
    : NAV[user.appRole];
  // Okunmamış sipariş mesajlarının toplamı (karar 199): yalnızca kullanıcının kapsamındaki siparişler; "Siparişler" bağlantısında
  const messages = await unreadTotal(db, user);
  const ordersHref = '/siparisler';
  // Bölüm sayaçları (karar 216): yalnızca menüsünde o sayaç olan rolde, kullanıcının kapsamında sunucuda sayılır
  const wants = (c: NavCount) => defs.some((d) => ('section' in d ? d.count === c : d.mobileCount === c || d.linkCount === c));
  const counts: Record<NavCount, number> = {
    profileNew: wants('profileNew') ? await newProfileCount(db, user) : 0,
    // Satış (4.2.10, karar 306): müşteri revizyonu bekleyen teklifler — "Teklifler" bağlantısında
    offerRevisions: wants('offerRevisions') ? await offerRevisionCount(db, user) : 0,
  };
  const COUNT_LABEL: Record<NavCount, MsgKey> = { profileNew: 'nav.profileNew', offerRevisions: 'nav.offerRevisions' };
  const countLabel = (c: NavCount, n: number) => t(COUNT_LABEL[c], { n });
  const nav: NavItem[] = defs.map((d): NavItem => {
    if ('section' in d) {
      const n = d.count ? counts[d.count] : 0;
      return d.count && n > 0 ? { section: t(d.section), count: n, countLabel: countLabel(d.count, n) } : { section: t(d.section) };
    }
    const item: Extract<NavItem, { href: string }> = d.href === ordersHref && messages.total > 0
      ? { href: d.href, label: t(d.key), count: messages.total, countLabel: t('order.notes.unread', { n: messages.total }) }
      : { href: d.href, label: t(d.key) };
    const link = d.linkCount ? counts[d.linkCount] : 0;
    if (d.linkCount && link > 0) return { ...item, linkCount: link, countLabel: countLabel(d.linkCount, link) };
    const mobile = d.mobileCount ? counts[d.mobileCount] : 0;
    return d.mobileCount && mobile > 0 ? { ...item, mobileCount: mobile, countLabel: countLabel(d.mobileCount, mobile) } : item;
  });
  // Uygulamadaki ☰ düğmesinin kırmızı sayacı (4.5.2): menüdeki sayaçların toplamı (telefon bölüm sayacı = bölüm sayacının aynısı, bir kez sayılır)
  const menuCount = nav.reduce((sum, it) => sum + ('section' in it ? it.count ?? 0 : (it.count ?? 0) + (it.linkCount ?? 0)), 0);
  const firm = user.customer?.name;
  const role = roleText(t, user.appRole);
  const customerFirm = user.appRole === 'MUSTERI' && firm ? firm : '';

  return (
    <div className="shell">
      <script dangerouslySetInnerHTML={{ __html: SIDEBAR_INIT }} />
      <aside className="sidebar">
        {/* Başlık satırı (eski TAKİP düzeni): ürün adı + sürüm; sağında menüyü gizleme düğmesi (SidebarToggle) */}
        <div className="side-head"><span className="side-product">{t('common.brand')}</span><VersionTag /></div>
        <BrandLogo version={false} />
        <div className="tag">{t('common.taglineUpper')}</div>
        {/* Suspense: NavLinks adres sorgusunu okur (useSearchParams) */}
        <Suspense fallback={null}><NavLinks items={nav} variant="side" /></Suspense>
        <div className="side-foot">
          Developed by <a href="https://gkhdigital.ro" target="_blank" rel="noopener noreferrer">gkhdigital.ro</a> and <a href="https://gkhdigital.com" target="_blank" rel="noopener noreferrer">gkhdigital.com</a>
        </div>
        {/* Sipariş sayfasında Hareketler buraya gelir (components/Sidebar.tsx → SidebarPortal) */}
        <div id={SIDEBAR_SLOT} className="sidebar-activity" />
      </aside>
      <SidebarToggle hide={t('common.sidebarHide')} show={t('common.sidebarShow')} />
      <div className="main">
        <header className="topbar">
          <div className="topbar-brand"><AppMenuButton label={t('common.sidebarShow')} count={menuCount} /><BrandLogo compact /></div>
          <div className="who">
            <div className="avatar">{(user.name || user.email).charAt(0).toUpperCase()}</div>
            <div style={{ minWidth: 0 }}>
              <div className="name">{user.name || user.email}</div>
              {/* Rol: geniş ekranda sağdaki rozette, dar ekranda adın altında (aynı anda yalnızca biri görünür) */}
              <div className="sub"><span className="sub-role">{role}{customerFirm ? ' · ' : ''}</span>{customerFirm}</div>
            </div>
          </div>
          <div className="row topbar-right">
            <span className="role-pill" title={role}>{role}</span>
            {demo && <span className="badge badge-warn" title={t('common.demoTitle')}>{t('common.demoBadge')}</span>}
            <NotificationCenter
              feed={feed} sound={user.notificationSound} intl={intl}
              m={{
                title: n.title, bell: n.bell, bellUnread: n.bellUnread, empty: n.empty, unread: n.unread, markRead: n.markRead, markAll: n.markAll, close: n.close,
                newOne: n.newOne, newMany: n.newMany, more: n.more, showAll: n.showAll, sound: n.sound, soundOn: n.soundOn, soundOff: n.soundOff,
              }}
            />
            <LanguageSelect locale={locale} names={m.lang} title={t('lang.label')} />
            <form action={logoutAction}>
              <PushEndpointField />
              <button type="submit" className="btn btn-link">{t('common.logout')}</button>
            </form>
          </div>
        </header>
        <Suspense fallback={null}><NavLinks items={nav} variant="mobile" /></Suspense>
        <main className="content"><PreviewProvider text={{ ...m.files.preview, download: m.common.download }}>{children}</PreviewProvider></main>
        <AutoRefresh />
        <ServiceWorkerRegister />
        {/* 30 dakika etkinlik olmayan oturum kapanır (karar 135): gerçek etkinliği bildirir; yenilemeler uzatmaz */}
        <SessionActivity remainingMs={await sessionRemainingMs()} />
        {/* Panel AI asistanı (karar 290): yalnızca ASSISTANT_PANEL (ilk aşamada yalnızca yönetici). Sayfa açılışında istek yapmaz. */}
        {userCan(user, 'ASSISTANT_PANEL') && <AssistantChat storageKey={`takip-asistan:${user.id}`} texts={m.assistant} />}
      </div>
    </div>
  );
}
