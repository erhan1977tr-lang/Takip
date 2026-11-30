// Android uygulaması (TWA) ↔ site bağı (karar 335): assetlinks.json içeriği, uygulama projesiyle tutarlılık ve
// imza anahtarının depoya girmemesi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ANDROID_PACKAGE, ANDROID_CERT_FINGERPRINTS, assetLinks, isFingerprint } from '../server/android/assetlinks.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const UPLOAD = '90:A9:45:79:F6:DB:1F:80:4E:25:9C:40:8E:94:C1:4A:45:0F:EB:56:7B:41:EA:0D:77:70:48:F7:38:EB:87:1E';
const PLAY_SIGNING = 'E9:A5:1B:36:61:18:BE:9B:1E:C5:E5:2D:D9:BB:41:3B:1C:DD:FD:C0:75:D3:44:43:13:F1:5E:95:55:F9:BE:FC';

test('assetlinks.json: paket adı + parmak izleri, Android\'in beklediği biçimde', () => {
  const doc = assetLinks();
  assert.equal(doc.length, 1);
  assert.deepEqual(doc[0].relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(doc[0].target.namespace, 'android_app');
  assert.equal(doc[0].target.package_name, 'ro.gkh.takip');
  assert.ok(doc[0].target.sha256_cert_fingerprints.includes(UPLOAD), 'yükleme anahtarı listede');
  assert.ok(doc[0].target.sha256_cert_fingerprints.includes(PLAY_SIGNING), 'Play uygulama imzalama anahtarı listede');
  for (const fp of ANDROID_CERT_FINGERPRINTS) assert.ok(isFingerprint(fp), fp);
});

test('parmak izi biçimi sıkıdır; yanlış yapıştırma hata verir, sessizce atlanmaz', () => {
  assert.equal(isFingerprint(UPLOAD), true);
  for (const bad of [UPLOAD.toLowerCase(), UPLOAD.replace(/:/g, ''), UPLOAD.slice(3), `${UPLOAD}:00`, ` ${UPLOAD}`, '', null, 42]) {
    assert.equal(isFingerprint(bad), false, String(bad));
  }
  assert.throws(() => assetLinks([UPLOAD, 'AA:BB']), /ANDROID_FINGERPRINT_INVALID/);
  assert.deepEqual(assetLinks([]), []);
  assert.equal(assetLinks([UPLOAD, UPLOAD])[0].target.sha256_cert_fingerprints.length, 1, 'tekrar eden izler birleşir');
});

test('site adresi /.well-known/assetlinks.json → yalnızca okuyan, oturumsuz GET', () => {
  const cfg = read('next.config.mjs');
  assert.match(cfg, /source: '\/\.well-known\/assetlinks\.json', destination: '\/android\/assetlinks'/);
  const route = read('app/android/assetlinks/route.ts');
  assert.match(route, /export function GET\(\)/);
  assert.doesNotMatch(route, /POST|prisma|getCurrentUser|requireUser|cookies\(|headers\(/);
});

test('uygulama projesi aynı paketi ve aynı siteyi kullanır; kabuk yalnızca canlı siteyi açar', () => {
  const gradle = read('android/app/build.gradle');
  assert.match(gradle, new RegExp(`applicationId '${ANDROID_PACKAGE.replace(/\./g, '\\.')}'`));
  assert.match(gradle, /def host = 'takip\.gkh\.ro'/);
  assert.match(gradle, /launchUrl\s*: "https:\/\/\$\{host\}\/"/);
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /com\.google\.androidbrowserhelper\.trusted\.LauncherActivity/);
  assert.match(manifest, /android:autoVerify="true"/);
  // Kendi Java / Kotlin kodu yok: kabuk değişmedikçe Play'e yükleme gerekmez
  const sources = fs.readdirSync(new URL('../android/app/src/main', import.meta.url), { recursive: true })
    .filter((f) => /\.(java|kt)$/.test(String(f)));
  assert.deepEqual(sources, []);
});

test('imza anahtarı depoda değildir; iş akışı onu yalnızca sırlardan geçici dosyaya yazar', () => {
  const ignore = read('.gitignore');
  for (const line of ['*.jks', '*.keystore', 'android/local.properties']) assert.ok(ignore.split('\n').includes(line), line);
  const files = fs.readdirSync(new URL('../android', import.meta.url), { recursive: true }).map(String);
  assert.deepEqual(files.filter((f) => /\.(jks|keystore|p12|pfx)$/i.test(f) || /local\.properties$/.test(f)), []);
  const wf = read('.github/workflows/android.yml');
  assert.match(wf, /secrets\.ANDROID_KEYSTORE_BASE64/);
  assert.match(wf, /\$RUNNER_TEMP\/takip-upload\.jks/);
  assert.match(wf, /if: always\(\)\n\s+run: rm -f "\$RUNNER_TEMP\/takip-upload\.jks"/);
  assert.doesNotMatch(wf, /echo "\$\{?(KS_B64|ANDROID_KEYSTORE_PASSWORD|ANDROID_KEY_PASSWORD)/);
});
