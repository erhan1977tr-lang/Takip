// Android uygulaması (TWA) ↔ takip.gkh.ro bağı: Digital Asset Links (karar 335).
// Android, uygulamayı adres çubuğu olmadan tam ekran açmak için https://takip.gkh.ro/.well-known/assetlinks.json
// dosyasında bu paket adını ve uygulamayı imzalayan anahtarın SHA-256 parmak izini arar. Bağımlılıksız, saf modül.
//
// Parmak izleri GİZLİ DEĞİLDİR (herkese açık sertifika özetidir). Anahtarın kendisi depoda yoktur.
//   1) Yükleme anahtarı (GitHub Actions imzalar; Play'e yüklenen AAB ve doğrudan kurulan test APK'sı)
//   2) Play uygulama imzalama anahtarı (Play Console → Test ve yayınla → Uygulama bütünlüğü → Uygulama imzalama):
//      Play'den indirilen uygulama bununla imzalıdır.

export const ANDROID_PACKAGE = 'ro.gkh.takip';

export const ANDROID_CERT_FINGERPRINTS = Object.freeze([
  // Yükleme anahtarı — takip-upload (30.11.2026)
  '90:A9:45:79:F6:DB:1F:80:4E:25:9C:40:8E:94:C1:4A:45:0F:EB:56:7B:41:EA:0D:77:70:48:F7:38:EB:87:1E',
  // Play uygulama imzalama anahtarı — Play Console "GKH TAKİP" (30.11.2026)
  'E9:A5:1B:36:61:18:BE:9B:1E:C5:E5:2D:D9:BB:41:3B:1C:DD:FD:C0:75:D3:44:43:13:F1:5E:95:55:F9:BE:FC',
]);

const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** SHA-256 sertifika parmak izi biçimi: 32 bayt, büyük harf onaltılık, iki nokta ile ayrılmış. */
export function isFingerprint(value) {
  return typeof value === 'string' && FINGERPRINT.test(value);
}

/** assetlinks.json içeriği. Geçersiz bir parmak izi sessizce atlanmaz: hata fırlatır (yanlış yapıştırma yakalanır). */
export function assetLinks(fingerprints = ANDROID_CERT_FINGERPRINTS, packageName = ANDROID_PACKAGE) {
  const list = [...new Set(fingerprints)];
  for (const fp of list) if (!isFingerprint(fp)) throw new Error('ANDROID_FINGERPRINT_INVALID');
  if (!list.length) return [];
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: list },
  }];
}
