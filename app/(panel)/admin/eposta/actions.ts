'use server';

// Müşterilere genel e-posta (4.10.0, karar 348). Kurallar server/mail/customer-mail.js'te; burada form okuma ve yönlendirme.
// Görsel yükleme hattından geçer (içerik denetimi + antivirüs: storeFiles), veritabanına yazılır, diskteki kopya silinir
// (profil kataloğu görseliyle aynı yol). Görsel en çok 1,5 MiB → varsayılan 2 MB istek kademesine sığar (vekil değişmez).
import fsp from 'node:fs/promises';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { requirePermission } from '@/lib/auth/session';
import { actorOf } from '@/lib/actor';
import { resolveKey } from '@/lib/storage';
import { discardFiles, storeFiles } from '@/lib/uploads';
import { wallToUtc } from '@/server/push/announce.js';
import {
  CUSTOMER_MAIL_IMAGE_MAX, CUSTOMER_MAIL_IMAGE_MIMES, cancelCustomerMail, createCustomerMail, deleteCustomerMailDraft,
  queueCustomerMail, queueCustomerMailTest, rescheduleCustomerMail, setCustomerMailImage, updateCustomerMail,
} from '@/server/mail/customer-mail.js';

const LIST = '/admin/eposta';
const page = (id: string, q: string, hash = '') => `${LIST}/${encodeURIComponent(id)}?${q}${hash}`;
const draftInput = (fd: FormData) => ({
  template: fd.get('template'), lang: fd.get('lang'), subject: fd.get('subject'), heading: fd.get('heading'),
  body: fd.get('body'), ctaLabel: fd.get('ctaLabel'), ctaUrl: fd.get('ctaUrl'),
});
const confirmed = (fd: FormData) => fd.get('confirm') === 'on';
const sendAtOf = (fd: FormData) => wallToUtc(String(fd.get('day') ?? ''), String(fd.get('time') ?? ''));

export async function createMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const r = await createCustomerMail(db, { actor, input: draftInput(fd), ip: actor.ip });
  if (!r.ok) redirect(`${LIST}/yeni?sablon=${encodeURIComponent(String(fd.get('template') ?? ''))}&error=${r.code}`);
  redirect(page(r.id, 'ok=created'));
}

export async function saveMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  const r = await updateCustomerMail(db, { actor, id, input: draftInput(fd), ip: actor.ip });
  redirect(page(id, r.ok ? 'ok=saved' : `error=${r.code}`, '#onizleme'));
}

export async function mailImageAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  if (fd.get('remove') === '1') {
    const r = await setCustomerMailImage(db, { actor, id, image: null, ip: actor.ip });
    redirect(page(id, r.ok ? 'ok=imageRemoved' : `error=${r.code}`, '#gorsel'));
  }
  const file = fd.get('image');
  if (!(file instanceof File) || file.size === 0 || file.size > CUSTOMER_MAIL_IMAGE_MAX || !/\.(jpe?g|png)$/i.test(file.name)) {
    redirect(page(id, 'error=IMAGE', '#gorsel'));
  }
  const stored = await storeFiles([file], { userId: user.id });
  if (!stored.ok) redirect(page(id, `error=${stored.problem.code === 'infected' ? 'IMAGE_INFECTED' : 'IMAGE'}`, '#gorsel'));
  const s = stored.stored[0];
  if (!CUSTOMER_MAIL_IMAGE_MIMES.includes(s.mime)) {
    await discardFiles([s]);
    redirect(page(id, 'error=IMAGE', '#gorsel'));
  }
  // Görsel veritabanında saklanır; diskteki kopya her durumda (okuma hatasında da) silinir (karar 153)
  const full = resolveKey(s.storageKey);
  let data: Buffer | null = null;
  try {
    data = full ? await fsp.readFile(full) : null;
  } finally {
    await discardFiles([s]);
  }
  if (!data) redirect(page(id, 'error=IMAGE', '#gorsel'));
  const r = await setCustomerMailImage(db, { actor, id, image: { data, mime: s.mime, size: s.size, checksum: s.checksum }, ip: actor.ip });
  redirect(page(id, r.ok ? 'ok=image' : `error=${r.code}`, '#gorsel'));
}

export async function testMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  const r = await queueCustomerMailTest(db, { actor, id, ip: actor.ip });
  redirect(page(id, r.ok ? 'ok=test' : `error=${r.code}`, '#deneme'));
}

export async function queueMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  // Satır başına: grp_<ilk firma> = o adresin bütün firmaları; keep_<ilk firma> işaretli değilse hepsi çıkarılır.
  // addr_<ilk firma> = bu e-posta için düzeltilmiş adres (sunucu doğrular, firma kaydı değişmez).
  const overrides: Record<string, string> = {};
  const excluded: string[] = [];
  for (const [k, v] of fd.entries()) {
    if (typeof v !== 'string') continue;
    if (k.startsWith('addr_')) overrides[k.slice(5)] = v;
    if (k.startsWith('grp_') && fd.get(`keep_${k.slice(4)}`) !== 'on') excluded.push(...v.split(',').filter(Boolean));
  }
  const r = await queueCustomerMail(db, { actor, id, confirm: confirmed(fd), sendAt: sendAtOf(fd), overrides, excluded, ip: actor.ip });
  redirect(page(id, r.ok ? `ok=queued&n=${r.queued}` : `error=${r.code}`));
}

export async function rescheduleMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  const r = await rescheduleCustomerMail(db, { actor, id, confirm: confirmed(fd), sendAt: sendAtOf(fd), ip: actor.ip });
  redirect(page(id, r.ok ? `ok=moved&n=${r.moved}` : `error=${r.code}`));
}

export async function cancelMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  const r = await cancelCustomerMail(db, { actor, id, confirm: confirmed(fd), ip: actor.ip });
  redirect(page(id, r.ok ? `ok=cancelled&n=${r.cancelled}` : `error=${r.code}`));
}

export async function deleteMailAction(fd: FormData) {
  const user = await requirePermission('USER_MANAGE');
  const actor = await actorOf(user);
  const id = String(fd.get('id') ?? '');
  if (!confirmed(fd)) redirect(page(id, 'error=CONFIRM'));
  const r = await deleteCustomerMailDraft(db, { actor, id, ip: actor.ip });
  redirect(r.ok ? `${LIST}?ok=deleted` : page(id, `error=${r.code}`));
}
