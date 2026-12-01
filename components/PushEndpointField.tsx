'use client';

import { useEffect, useState } from 'react';
import { TOKEN_EVENT, readApnsToken } from '@/components/apns-bridge';

// Çıkış formunda bu cihazın telefon bildirimi adresi (4.2.33, karar 331): çıkışta sunucu bu cihazın aboneliğini siler →
// bu telefona artık bildirim gitmez. Servis çalışanı / abonelik yoksa alan boş gider. İstek yapmaz (yalnızca tarayıcı içi).
export function PushEndpointField() {
  const [endpoint, setEndpoint] = useState('');
  const [apns, setApns] = useState('');
  useEffect(() => {
    let alive = true;
    // iPhone uygulaması (4.5.0): bu cihazın Apple bildirim belirteci (yalnızca bu cihazda saklanır) — çıkışta kaydı silinir
    const onToken = () => setApns(readApnsToken());
    onToken();
    window.addEventListener(TOKEN_EVENT, onToken);
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration('/')
        .then((reg) => reg?.pushManager?.getSubscription())
        .then((sub) => { if (alive && sub) setEndpoint(sub.endpoint); })
        .catch(() => {});
    }
    return () => { alive = false; window.removeEventListener(TOKEN_EVENT, onToken); };
  }, []);
  return <><input type="hidden" name="pushEndpoint" value={endpoint} /><input type="hidden" name="apnsToken" value={apns} /></>;
}

/** Servis çalışanını kaydeder ("ana ekrana ekle" ve telefon bildirimi için). Sayfa / dosya önbelleğe almaz. */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw', { scope: '/' }).catch(() => {});
  }, []);
  return null;
}
