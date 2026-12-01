// iPhone uygulaması (App Store kabuğu) ile sayfa arasındaki köprü (4.5.0, karar 337). Sözleşme:
//   - Kabuk, User-Agent'ın sonuna " GKHTakipIOS/<sürüm>" ekler.
//   - Sayfa: window.webkit.messageHandlers.takipPush.postMessage({ action: 'enable' }) → kabuk izin ister, Apple'a kaydolur.
//   - Kabuk: window üzerinde "takip:apns" olayı; detail = { state: 'granted' | 'denied' | 'error', token? (onaltılık) }.
//   - Belirteci sunucuya SAYFA gönderir (kullanıcının oturumu ve sunucu işlemi korumasıyla). Kabuk çerez okumaz, istek atmaz.
const TOKEN_KEY = 'takip:apns-token';
const HEX = /^[0-9a-fA-F]{64,200}$/;
/** Belirteç değişince sayfa içinde yayılan olay (yalnızca tarayıcı içi; istek yapmaz) */
export const TOKEN_EVENT = 'takip:apns-token';
// Bu sayfa oturumunda verilen belirteç (localStorage yazılamadıysa da kapatma / çıkış çalışsın)
let held = '';

type Bridge = { postMessage: (m: { action: 'enable' }) => void };
const bridge = (): Bridge | null => {
  if (typeof window === 'undefined') return null;
  const b = (window as unknown as { webkit?: { messageHandlers?: { takipPush?: Bridge } } }).webkit?.messageHandlers?.takipPush;
  return b && typeof b.postMessage === 'function' ? b : null;
};

/** Sayfa iPhone uygulamasının içinde mi açık (kabuğun User-Agent işareti + köprü) */
export const inIosApp = () => typeof navigator !== 'undefined' && / GKHTakipIOS\//.test(navigator.userAgent) && !!bridge();

export function readApnsToken(): string {
  try {
    const t = window.localStorage.getItem(TOKEN_KEY) ?? '';
    return HEX.test(t) ? t.toLowerCase() : held;
  } catch {
    return held;
  }
}

export function storeApnsToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch { /* saklanamazsa belirteç bu sayfa oturumu boyunca bellekte tutulur (aşağıda) */ }
  held = token ? token.toLowerCase() : '';
  // Çıkış formundaki gizli alan (PushEndpointField) sayfa yenilenmeden güncellensin
  try { window.dispatchEvent(new Event(TOKEN_EVENT)); } catch { /* yok sayılır */ }
}

export type ApnsResult = { state: 'granted', token: string } | { state: 'denied' } | { state: 'error' };

/** Kabuktan izin + belirteç ister; yanıt gelmezse (60 sn) hata sayılır. Yalnızca kullanıcının düğmeye basmasıyla çağrılır. */
export function requestApnsToken(timeoutMs = 60_000): Promise<ApnsResult> {
  return new Promise((resolve) => {
    const b = bridge();
    if (!b) return resolve({ state: 'error' });
    let done = false;
    const finish = (r: ApnsResult) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      window.removeEventListener('takip:apns', onEvent);
      resolve(r);
    };
    const onEvent = (e: Event) => {
      const d = (e as CustomEvent).detail as { state?: unknown, token?: unknown } | null;
      if (d?.state === 'granted' && typeof d.token === 'string' && HEX.test(d.token)) finish({ state: 'granted', token: d.token.toLowerCase() });
      else if (d?.state === 'denied') finish({ state: 'denied' });
      else finish({ state: 'error' });
    };
    const timer = window.setTimeout(() => finish({ state: 'error' }), timeoutMs);
    window.addEventListener('takip:apns', onEvent);
    try { b.postMessage({ action: 'enable' }); } catch { finish({ state: 'error' }); }
  });
}
