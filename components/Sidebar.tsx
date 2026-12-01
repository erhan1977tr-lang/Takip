'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';

// Sol menü davranışı (eski GKH TAKIP düzeni), tüm roller için ortak düzende (app/(panel)/layout.tsx):
//   - Masaüstü: "‹" menüyü tamamen gizler, içerik genişler; soldaki küçük "›" sekmesi geri açar.
//     Tercih tarayıcıda saklanır (gkh.sidebar.collapsed = "1" | "0"), sayfa değişse de korunur.
//   - Dar ekran: menü içeriğin üstüne açılan çekmece olur; sayfa değişince kapanır.
// Durum <html data-sidebar="collapsed"> ve data-sidebar-mobile="open" öznitelikleriyle CSS'e verilir;
// ilk boyamadan önce SIDEBAR_INIT betiği uygular (menü bir an açılıp kapanmasın).

export const SIDEBAR_KEY = 'gkh.sidebar.collapsed';
export const SIDEBAR_INIT = `try{if(localStorage.getItem('${SIDEBAR_KEY}')==='1')document.documentElement.setAttribute('data-sidebar','collapsed')}catch(e){}`;
export const SIDEBAR_SLOT = 'sidebar-activity';

// Mağaza uygulamaları (4.5.2): ☰ menü düğmesi YALNIZCA uygulamanın içinde görünür, tarayıcıdaki sitede görünmez.
//   - iPhone kabuğu: User-Agent sonunda " GKHTakipIOS/<sürüm>" (components/apns-bridge.ts ile aynı işaret)
//   - Android (TWA): açılışta document.referrer = "android-app://ro.gkh.takip"; giriş sayfasından panele geçince
//     referrer kaybolduğu için işaret bu sekme boyunca sessionStorage'da tutulur.
// Sonuç <html data-app="1"> olarak CSS'e verilir; ilk boyamadan önce uygulanır (app/layout.tsx).
export const APP_KEY = 'gkh.app';
export const APP_INIT = `try{var a=/ GKHTakipIOS\\//.test(navigator.userAgent)||document.referrer.indexOf('android-app://ro.gkh.takip')===0;try{if(a)sessionStorage.setItem('${APP_KEY}','1');else a=sessionStorage.getItem('${APP_KEY}')==='1'}catch(e){}if(a)document.documentElement.setAttribute('data-app','1')}catch(e){}`;

const narrow = () => window.matchMedia('(max-width: 800px)').matches;

function toggle(open: boolean) {
  const root = document.documentElement;
  if (narrow()) {
    if (open) root.setAttribute('data-sidebar-mobile', 'open');
    else root.removeAttribute('data-sidebar-mobile');
    return;
  }
  if (open) root.removeAttribute('data-sidebar');
  else root.setAttribute('data-sidebar', 'collapsed');
  try {
    localStorage.setItem(SIDEBAR_KEY, open ? '0' : '1');
  } catch {
    // tarayıcı depolaması kapalıysa yalnızca bu sayfada geçerli olur
  }
}

/** Menüdeki "‹" düğmesi ve menü kapalıyken soldaki "›" sekmesi */
export function SidebarToggle({ hide, show }: { hide: string; show: string }) {
  const path = usePathname();
  const [y, setY] = useState<number | null>(null);
  useEffect(() => {
    document.documentElement.removeAttribute('data-sidebar-mobile');
  }, [path]);
  return (
    <>
      <button type="button" className="sidebar-hide" onClick={() => toggle(false)} aria-label={hide} title={hide}>‹</button>
      {/* Menü kapalıyken sol kenar boyunca görünmez alan: ok, farenin bulunduğu yükseklikte belirir */}
      <div className="sidebar-zone" onMouseMove={(e) => setY(e.clientY)}>
        <button
          type="button" className="sidebar-edge" onClick={() => toggle(true)} aria-label={show} title={show}
          style={y == null ? undefined : { top: Math.min(Math.max(y - 22, 8), window.innerHeight - 52) }}
        >›</button>
      </div>
    </>
  );
}

/** Uygulamada GKH logosunun solundaki ☰ düğmesi: menü çekmecesini açar (yalnızca data-app="1" iken görünür, CSS) */
export function AppMenuButton({ label, count = 0 }: { label: string; count?: number }) {
  return (
    <button type="button" className="app-menu-btn" onClick={() => toggle(true)} aria-label={label} title={label}>
      <span className="bar" aria-hidden="true" /><span className="bar" aria-hidden="true" /><span className="bar" aria-hidden="true" />
      {/* Menüdeki sayaçların toplamı (okunmamış mesaj, yeni profil siparişi, revizyon): menü kapalıyken de görünsün */}
      {count > 0 ? <span className="msg-count app-menu-count" data-menu-count={count} aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
    </button>
  );
}

/** Çocuklarını sol menünün altındaki alana taşır (ör. siparişin Hareketler listesi); veri sayfanın kendisinden gelir. */
export function SidebarPortal({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setSlot(document.getElementById(SIDEBAR_SLOT));
  }, []);
  return slot ? createPortal(children, slot) : null;
}
