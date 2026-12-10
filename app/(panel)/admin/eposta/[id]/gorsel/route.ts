import { db } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth/session';
import { userCan } from '@/lib/permissions';
import { getT } from '@/lib/i18n';
import { actorOf } from '@/lib/actor';
import { customerMailImage } from '@/server/mail/customer-mail.js';

export const dynamic = 'force-dynamic';

// Genel e-postanın görseli — yalnızca sayfadaki önizleme için (4.10.0, karar 348). Yalnızca USER_MANAGE; diğer herkese 404.
// Salt okunur: hiçbir şey yazmaz. Müşteriye giden e-postada görsel gömülüdür (bu adres e-postada kullanılmaz).
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  const { t } = await getT();
  if (!user) return new Response(t('common.fileLoginRequired'), { status: 401 });
  if (!userCan(user, 'USER_MANAGE')) return new Response(t('common.fileNotFound'), { status: 404 });
  const { id } = await ctx.params;
  const r = await customerMailImage(db, await actorOf(user), id);
  if (!r.ok) return new Response(t('common.fileNotFound'), { status: 404 });
  return new Response(new Uint8Array(r.data), {
    headers: { 'Content-Type': r.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
