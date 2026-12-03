'use server';

// Toplu yükleme tarihi değişikliği (4.6.0, karar 344): önizleme, onay ve geri alma. Bütün kurallar sunucuda —
// server/loading/bulk-ship-date.js (yetki, cam / yüklenmemiş denetimi, parmak izi, tek veritabanı işlemi). Burada yalnızca
// girdiler biçimlenir ve sonuç koduna metin eşlenir. Bildirimler işlem tamamlandıktan SONRA dağıtılır.
import { revalidatePath } from 'next/cache';
import { db } from '@/lib/db';
import { requirePermission } from '@/lib/auth/session';
import { actorOf } from '@/lib/actor';
import { getT, type MsgKey } from '@/lib/i18n';
import { deliverInAppNow } from '@/lib/notifications';
import { BULK_MAX, commitBulkMove, previewBulkMove, undoBulkMove } from '@/server/loading/bulk-ship-date.js';

type Input = { day: unknown; toDay: unknown; orderIds: unknown; reason?: unknown; notify?: unknown; fingerprint?: unknown; formKey?: unknown };
export type BulkResult = { ok: true; data?: unknown; moved?: number; duplicate?: boolean } | { ok: false; error: string };

const str = (v: unknown, max = 100) => (typeof v === 'string' ? v.slice(0, max) : '');
const ids = (v: unknown) => (Array.isArray(v) ? v.slice(0, BULK_MAX + 1).map((x) => str(x, 40)) : []);
const reasonOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.slice(0, 600) : null);

async function errorText(code: string, orders?: string[]) {
  const { t } = await getT();
  if (code === 'UNDO_BLOCKED' && orders?.length) return t('loading.bulk.errors.UNDO_BLOCKED_LIST', { orders: orders.slice(0, 20).join(', ') });
  const key = `loading.bulk.errors.${code}`;
  const text = t(key as MsgKey);
  return text === key ? t('loading.bulk.errors.ERROR') : text;
}

export async function previewBulkShipDateAction(input: Input): Promise<BulkResult> {
  const user = await requirePermission('ORDER_REVIEW');
  const r = await previewBulkMove(db, { actor: await actorOf(user), day: str(input.day), toDay: str(input.toDay), orderIds: ids(input.orderIds), reason: reasonOf(input.reason) });
  if (!r.ok) return { ok: false, error: await errorText(r.code) };
  return { ok: true, data: { plan: r.plan, density: r.density } };
}

export async function commitBulkShipDateAction(input: Input): Promise<BulkResult> {
  const user = await requirePermission('ORDER_REVIEW');
  let r;
  try {
    r = await commitBulkMove(db, {
      actor: await actorOf(user), day: str(input.day), toDay: str(input.toDay), orderIds: ids(input.orderIds),
      fingerprint: str(input.fingerprint), reason: reasonOf(input.reason), notify: input.notify !== false, formKey: str(input.formKey),
    });
  } catch (e) {
    console.warn('[toplu-tarih] işlem yapılamadı', String((e as { code?: unknown })?.code ?? 'ERROR'));
    return { ok: false, error: await errorText('ERROR') };
  }
  if (!r.ok) return { ok: false, error: await errorText(r.code, r.orders) };
  await deliverInAppNow(r.outboxIds);
  revalidatePath('/yuklemeler');
  return { ok: true, moved: r.moved, duplicate: !!r.duplicate };
}

export async function undoBulkShipDateAction(input: { batchId: unknown; notify?: unknown; formKey?: unknown }): Promise<BulkResult> {
  const user = await requirePermission('ORDER_REVIEW');
  let r;
  try {
    r = await undoBulkMove(db, { actor: await actorOf(user), batchId: str(input.batchId, 40), notify: input.notify !== false, formKey: str(input.formKey) });
  } catch (e) {
    console.warn('[toplu-tarih] geri alınamadı', String((e as { code?: unknown })?.code ?? 'ERROR'));
    return { ok: false, error: await errorText('ERROR') };
  }
  if (!r.ok) return { ok: false, error: await errorText(r.code, r.orders) };
  await deliverInAppNow(r.outboxIds);
  revalidatePath('/yuklemeler');
  return { ok: true, moved: r.moved, duplicate: !!r.duplicate };
}
