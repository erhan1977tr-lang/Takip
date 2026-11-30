import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const VERSION = JSON.parse(fs.readFileSync('package.json', 'utf8')).version as string;

test('giriş ekranında logo, sürüm numarası ve sekme simgesi', async ({ page }) => {
  await page.goto('/login');
  const logo = page.getByAltText('GKH Digital');
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(page.getByText(`v${VERSION}`, { exact: true })).toBeVisible();
  const icon = await page.request.get('/icon.png');
  expect(icon.status()).toBe(200);
  expect(icon.headers()['content-type']).toContain('image/png');
});

test('sürüm adresi (/surum) yayındaki sürümü verir', async ({ request }) => {
  const res = await request.get('/surum');
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toContain('no-store');
  const body = await res.json();
  expect(body.version).toBe(VERSION);
  expect(typeof body.build).toBe('string');
});

test('arama motorları siteyi taramaz (robots.txt)', async ({ request }) => {
  const res = await request.get('/robots.txt');
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).toContain('User-Agent: *');
  expect(body).toContain('Disallow: /');
});

test('Android uygulaması doğrulaması: /.well-known/assetlinks.json yönlendirmesiz, JSON ve oturumsuz', async ({ request }) => {
  const res = await request.get('/.well-known/assetlinks.json', { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/json');
  const body = await res.json();
  expect(body[0].relation).toEqual(['delegate_permission/common.handle_all_urls']);
  expect(body[0].target.package_name).toBe('ro.gkh.takip');
  expect(body[0].target.sha256_cert_fingerprints).toContain(
    '90:A9:45:79:F6:DB:1F:80:4E:25:9C:40:8E:94:C1:4A:45:0F:EB:56:7B:41:EA:0D:77:70:48:F7:38:EB:87:1E',
  );
});
