import { assetLinks } from '@/server/android/assetlinks.js';

// /.well-known/assetlinks.json (next.config.mjs → rewrites) — herkese açık, veri okumaz, oturum istemez.
// Android doğrulayıcısı yönlendirme izlemez: adres doğrudan 200 + application/json dönmelidir.
export const dynamic = 'force-static';

export function GET() {
  return Response.json(assetLinks(), {
    headers: { 'Cache-Control': 'public, max-age=3600' },
  });
}
