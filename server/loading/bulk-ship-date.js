// Toplu yükleme tarihi değişikliği (4.6.0, karar 344). Yükleme Takvimi'nden seçilen günün bütün cam siparişleri, bir
// müşterinin o günkü siparişleri ya da tek tek seçilen siparişler tek işlemde yeni bir güne taşınır.
//
//   Yalnızca YÜKLENMEMİŞ CAM siparişleri (GLASS_ORDER). Profil siparişi hiçbir yoldan (doğrudan istek dahil) giremez.
//   Yüklenmiş sipariş (Yüklendi / Arşiv / İptal ya da herhangi bir yükleme onayı kalemi — ship-date.js → shipDateLocked)
//   hiçbir listede, toplamda, seçimde ya da geri almada yer almaz.
//   Her sipariş MEVCUT tek sipariş işlemiyle taşınır (transitions.js → set_ship_date: yetki, durum, kilit, geçmiş, denetim,
//   sandıklar — davranışı değişmez). Bütün siparişler TEK veritabanı işlemindedir: biri hata verirse hiçbiri taşınmaz.
//   Ortak sandık: aynı sandıktaki siparişler birlikte taşınır. Sandığın siparişlerinin yalnızca bir kısmı seçildiyse o
//   siparişler taşınmaz (kısa uyarı) — kalanlar kendiliğinden seçilmez. Sandık silinmez, içeriği / bağları korunur;
//   numarası yeni günde doluysa mevcut kuralla (ilk boş numara) değişir.
//   Misafir yük ("Özel durum", 4.6.4): misafir sipariş, onu taşıyan sandığın bütün siparişleri ve (sandığında ev sahibinin
//   kendi siparişi yoksa ya da sandık henüz seçilmediyse) ev sahibi firmanın o günkü siparişleri bir gruptur: hepsi seçilirse
//   ("Tüm günü taşı" dahil) birlikte taşınır, sandık ve misafir bağı yeni günde aynen kalır, sandık bildirimi yazılmaz.
//   Grup bölünürse (yalnızca misafir ya da yalnızca ev sahibi) hiçbiri taşınmaz (GUEST_PARTIAL).
//   Bildirim: siparişlerin tek tek "tarih değişti" olayı bildirime dönüşmez; müşteri başına TEK toplu olay yazılır
//   (BULK_EVENT — "Yükleme gününüz değişti. Yeni yükleme günü: …"; gerekçe ve sipariş yok). Bildirim kapalıysa yazılmaz.
//   Önizleme hiçbir şey yazmaz; onay, önizlemenin parmak izi değiştiyse reddedilir (STALE → yeni önizleme).
//   Tekrar engeli: formKey (benzersiz) — çift tıklama / eşzamanlı istek ikinci işlem yazmaz.
//   Geri alma: yalnızca tarih geri alınır; işlemden sonra yüklenen, tarihi yeniden değişen ya da kullanıcının kapsamından
//   çıkan bir sipariş varsa geri alma yapılmaz. Satış yalnızca kendi işlemini, yönetici her işlemi geri alır.
import crypto from 'node:crypto';
import { can } from '../auth/permissions.js';
import { WorkflowError } from '../domain/workflow.js';
import { orderScope } from '../orders/scope.js';
import { CLOSED, maskName } from '../orders/rules.js';
import { dayKey, loadedOffer, orderLoad } from '../orders/loading.js';
import { enqueueOutbox, writeAudit } from '../orders/journal.js';
import { runOrderAction } from '../orders/transitions.js';
import { dayDate } from './crates.js';

export const BULK_PERMISSION = 'ORDER_REVIEW';
export const BULK_EVENT = 'ORDER_SHIP_DATE_BULK';
/** Tek işlemde en çok taşınan sipariş (işlem süresi sınırı) */
export const BULK_MAX = 150;
export const REASON_MAX = 500;
/** Taşınamama nedenleri (geçici engeller — yüklenmiş sipariş burada hiç yoktur) */
export const BLOCK_REASONS = ['ACTUAL_DATE', 'GUEST_PARTIAL', 'GUEST_LOCKED', 'SHARED_CRATE_PARTIAL', 'SHARED_CRATE_LOCKED'];

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isId = (v) => typeof v === 'string' && /^[a-z0-9]{8,40}$/i.test(v);
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);
const round3 = (n) => Math.round(n * 1000) / 1000;
const ORDER_SELECT = {
  id: true, orderNo: true, title: true, version: true, status: true, customerId: true, orderTypeCode: true,
  actualShipDate: true, estimatedShipDate: true, guestHostId: true, onHold: true, removedAt: true,
  customer: { select: { id: true, name: true } },
  items: { select: { camAdedi: true } },
  offers: {
    orderBy: { createdAt: 'desc' },
    select: { status: true, lines: { orderBy: { sortOrder: 'asc' }, select: { description: true, enMm: true, boyMm: true, adet: true, unit: true, kind: true, weightKgM2: true, pieceBase: true, pieceM2: true } } },
  },
  _count: { select: { loadedItems: true } },
};

/** Siparişin metrajı (m²): yükleme ekranının kuralı (loadedOffer + orderLoad — iç ekip görünümü). Fiyat içermez. */
function m2Of(o) {
  const offer = loadedOffer(o.offers, false);
  const lines = (offer?.lines ?? []).map((l) => ({ ...l, weightKgM2: l.weightKgM2 != null ? Number(l.weightKgM2) : null }));
  return orderLoad({ lines, items: o.items }).metraj;
}

/** Firma adı: görme yetkisi olmayan role (satış, çizim) sunucuda maskeli */
const nameFor = (actor, name) => (can(actor.role, 'CUSTOMER_NAME_VIEW') ? String(name ?? '') : maskName(name));
const hidden = (o) => CLOSED.includes(o.status) || o._count.loadedItems > 0;

/** Günün takvimdeki cam siparişleri (kullanıcının kapsamında; beklemede / iptal hariç — takvimin kuralı) */
async function dayOrders(db, actor, day) {
  const d = dayDate(day);
  const window = { gte: new Date(d.getTime() - 86_400_000), lt: new Date(d.getTime() + 2 * 86_400_000) };
  const rows = await db.order.findMany({
    where: {
      ...orderScope({ appRole: actor.role, customerId: actor.customerId ?? null }),
      orderTypeCode: 'GLASS_ORDER', onHold: false, status: { not: 'IPTAL' },
      OR: [{ actualShipDate: window }, { actualShipDate: null, estimatedShipDate: window }],
    },
    select: ORDER_SELECT,
  });
  return rows.filter((o) => dayKey(o.actualShipDate ?? o.estimatedShipDate) === day);
}

/** Sipariş no sırası (aynı firma içinde doğal sıra) */
const byNo = (a, b) => a.customerName.localeCompare(b.customerName) || a.orderNo.localeCompare(b.orderNo, undefined, { numeric: true });

/**
 * Planı hesaplar (önizleme ve onay AYNI hesabı kullanır). Hiçbir şey yazmaz.
 * @param {any} db
 * @param {{ actor: { id: string, role: string, customerId?: string | null }, day: string, toDay?: string | null, orderIds?: string[] | null }} p
 *   orderIds null → günün bütün taşınabilir siparişleri (ekranın ilk görünümü)
 */
export async function planBulkMove(db, { actor, day, toDay = null, orderIds = null }) {
  const all = await dayOrders(db, actor, day);
  const visible = all.filter((o) => !hidden(o));
  const byId = new Map(visible.map((o) => [o.id, o]));
  const customerIds = [...new Set(visible.map((o) => o.customerId))];
  const ids = visible.map((o) => o.id);
  // Günün sandıkları: listedeki firmaların sandıkları + listedeki bir siparişi (misafir yük) taşıyan başka firma sandıkları
  const crates = customerIds.length ? await db.crate.findMany({
    where: { shipDay: dayDate(day), OR: [{ customerId: { in: customerIds } }, { orders: { some: { orderId: { in: ids } } } }] },
    select: { id: true, crateNo: true, customerId: true, orders: { select: { orderId: true, order: { select: { customerId: true } } } } },
    orderBy: { crateNo: 'asc' },
  }) : [];
  /** Seçimden bağımsız engel */
  const staticBlock = (o) => (o.actualShipDate ? 'ACTUAL_DATE' : null);
  // Birlikte taşınması gereken gruplar (birleşim-bulma): aynı sandıktaki bütün siparişler (kendi + misafir yük) ve misafir
  // siparişle ev sahibi firmanın o günkü siparişleri. Grup bütün olarak seçilirse taşınır (sandıklar ve misafir bağı yeni
  // günde aynen kalır); bölünürse grubun hiçbiri taşınmaz (karar 344 — Erhan, 03.12.2026: misafir yük yalnızca parçalı
  // taşımayı engeller).
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) x = parent.get(x);
    return x;
  };
  const union = (a, b) => {
    for (const x of [a, b]) if (!parent.has(x)) parent.set(x, x);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const guestIds = new Set();
  const shared = [];
  for (const c of crates) {
    const linked = c.orders.map((x) => x.orderId);
    const guests = c.customerId ? c.orders.filter((x) => x.order.customerId !== c.customerId).map((x) => x.orderId) : [];
    for (const g of guests) guestIds.add(g);
    if (linked.length >= 2 || guests.length) shared.push({ crate: c, linked, guest: guests.length > 0 });
    for (let i = 1; i < linked.length; i++) union(linked[0], linked[i]);
    // Sandıkta ev sahibinin kendi siparişi yoksa misafir yük ev sahibi firmanın o günkü siparişleriyle birlikte taşınır
    if (guests.length && guests.length === linked.length) {
      const hostOrders = all.filter((o) => o.customerId === c.customerId).map((o) => o.id);
      if (hostOrders.length) for (const h of hostOrders) union(guests[0], h);
      else union(guests[0], `nohost:${c.id}`);
    }
  }
  // Ev sahibi firması seçilmiş (sandığı henüz seçilmemiş) misafir sipariş: ev sahibi firmanın o günkü siparişleriyle birlikte
  for (const o of visible) {
    if (!o.guestHostId) continue;
    guestIds.add(o.id);
    const hostOrders = all.filter((x) => x.customerId === o.guestHostId).map((x) => x.id);
    if (hostOrders.length) for (const h of hostOrders) union(o.id, h);
    else union(o.id, `nohost:${o.id}`);
  }
  const groups = new Map();
  for (const x of parent.keys()) {
    const r = find(x);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(x);
  }
  const guestGroup = (members) => members.some((id) => guestIds.has(id) || id.startsWith('nohost:'));
  // Grubun bir siparişi taşınamıyorsa (yüklenmiş, beklemede, listede yok, ev sahibi firma bu gün yüklenmiyor) hiçbiri
  // taşınamaz (seçimden bağımsız)
  const locked = new Map();
  for (const members of groups.values()) {
    if (members.some((id) => !byId.has(id) || staticBlock(byId.get(id)))) {
      const why = guestGroup(members) ? 'GUEST_LOCKED' : 'SHARED_CRATE_LOCKED';
      for (const id of members) locked.set(id, why);
    }
  }
  /** Seçimden bağımsız engel (ekranda seçilemez) */
  const fixedBlock = (o) => staticBlock(o) ?? locked.get(o.id) ?? null;
  const selected = new Set(orderIds ?? visible.filter((o) => !fixedBlock(o)).map((o) => o.id));
  const groupBlock = new Map();
  for (const members of groups.values()) {
    if (!members.some((id) => selected.has(id)) || members.some((id) => locked.has(id))) continue;
    if (members.some((id) => !selected.has(id))) for (const id of members) groupBlock.set(id, guestGroup(members) ? 'GUEST_PARTIAL' : 'SHARED_CRATE_PARTIAL');
  }
  const row = (o) => ({
    id: o.id, orderNo: o.orderNo, title: o.title ?? null, customerId: o.customerId, customerName: nameFor(actor, o.customer?.name),
    version: o.version, m2: m2Of(o), group: parent.has(o.id) ? find(o.id) : null, fixed: fixedBlock(o),
  });
  const move = [], blocked = [], notSelected = [];
  for (const o of visible) {
    const r = row(o);
    const reason = fixedBlock(o) ?? (selected.has(o.id) ? groupBlock.get(o.id) ?? null : null);
    if (!selected.has(o.id)) (reason ? blocked : notSelected).push({ ...r, ...(reason ? { reason } : {}) });
    else if (reason) blocked.push({ ...r, reason });
    else move.push(r);
  }
  move.sort(byNo); blocked.sort(byNo); notSelected.sort(byNo);
  const moving = new Set(move.map((o) => o.id));
  // Taşınacak sandıklar: ortak sandıklar (bütün siparişleri taşınıyor) + tek siparişin sandığı + siparişi kalmayan firmanın
  // boş sandıkları (mevcut kural — moveOrderCrates). Yeni numara mevcut kuralla (ilk boş numara) öngörülür.
  const used = new Set(toDay && isDay(toDay) ? (await db.crate.findMany({ where: { shipDay: dayDate(toDay) }, select: { crateNo: true } })).map((c) => c.crateNo) : []);
  const remainingOf = new Map();
  for (const cid of customerIds) {
    if (!move.some((o) => o.customerId === cid)) continue;
    const rest = await db.order.findMany({ where: { customerId: cid, status: { not: 'IPTAL' }, id: { notIn: [...moving] }, ...dayWhere(day) }, select: { actualShipDate: true, estimatedShipDate: true } });
    remainingOf.set(cid, rest.filter((o) => dayKey(o.actualShipDate ?? o.estimatedShipDate) === day).length + (await replanCount(db, cid, day, moving)));
  }
  const crateMoves = [];
  const taken = new Set();
  const plan = (c, orderNos, first = false) => {
    let no = c.crateNo;
    while (used.has(no)) no++;
    used.add(no);
    taken.add(c.id);
    crateMoves.push({ id: c.id, customerId: c.customerId, customerName: nameFor(actor, visible.find((o) => o.customerId === c.customerId)?.customer?.name), from: c.crateNo, to: no, orderNos, shared: first || orderNos.length > 1 });
  };
  const noOf = (id) => byId.get(id)?.orderNo ?? '';
  // Önce taşınan sandıklar: bütün siparişleri (kendi + misafir yük) taşınan ortak / misafirli sandıklar — bağlar korunur
  for (const sc of shared) if (sc.linked.every((id) => moving.has(id))) plan(sc.crate, sc.linked.map(noOf), true);
  for (const c of crates) {
    if (taken.has(c.id)) continue;
    const linked = c.orders.map((x) => x.orderId);
    if (linked.length === 1 && moving.has(linked[0]) && byId.get(linked[0])?.customerId === c.customerId) plan(c, [noOf(linked[0])]);
  }
  for (const c of crates) {
    if (taken.has(c.id) || c.orders.length > 0) continue;
    if (move.some((o) => o.customerId === c.customerId) && remainingOf.get(c.customerId) === 0) plan(c, []);
  }
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    day, toDay, sel: [...selected].sort(),
    orders: all.map((o) => [o.id, o.version, o.status, o.estimatedShipDate ? isoDay(o.estimatedShipDate) : null, o.actualShipDate ? isoDay(o.actualShipDate) : null, o.guestHostId, o._count.loadedItems]).sort(),
    crates: crates.map((c) => [c.id, c.crateNo, c.orders.map((x) => x.orderId).sort()]),
  })).digest('hex').slice(0, 32);
  const sum = (list) => ({ orders: list.length, m2: round3(list.reduce((s, o) => s + o.m2, 0)), customers: new Set(list.map((o) => o.customerId)).size });
  return {
    day, toDay, fingerprint, move, blocked, notSelected, crates: crateMoves,
    // Misafir siparişler en son taşınır (ev sahibi firma yeni günde yüklüyor olmalı — set_ship_date'in misafir bağı kuralı)
    lastIds: move.filter((o) => guestIds.has(o.id)).map((o) => o.id),
    totals: { inScope: visible.length, movable: visible.filter((o) => !fixedBlock(o)).length, blocked: visible.filter((o) => fixedBlock(o)).length },
    summary: sum(move),
    scope: scopeOf(move, visible, fixedBlock),
    unknown: orderIds ? orderIds.filter((id) => !byId.has(id)) : [],
  };
}

/** İşlemin kapsam etiketi (geçmişte gösterilir): günün bütün taşınabilirleri / bir müşterinin bütün taşınabilirleri / seçim */
function scopeOf(move, visible, staticBlock) {
  const movable = visible.filter((o) => !staticBlock(o));
  if (move.length && move.length === movable.length) return 'DAY';
  const firms = new Set(move.map((o) => o.customerId));
  if (firms.size === 1) {
    const [cid] = firms;
    if (movable.filter((o) => o.customerId === cid).length === move.length) return 'CUSTOMER';
  }
  return 'ORDERS';
}

function dayWhere(day) {
  const d = dayDate(day);
  const window = { gte: new Date(d.getTime() - 86_400_000), lt: new Date(d.getTime() + 2 * 86_400_000) };
  return { OR: [{ actualShipDate: window }, { actualShipDate: null, estimatedShipDate: window }] };
}
async function replanCount(db, customerId, day, moving) {
  return db.order.count({ where: { customerId, status: { not: 'IPTAL' }, id: { notIn: [...moving] }, replans: { some: { shipDay: dayDate(day), status: { not: 'CANCELLED' } } } } });
}

/** Günün yoğunluğu (takvimdeki yüklenmemiş cam siparişleri): sipariş sayısı + m² */
async function density(db, actor, day) {
  const list = (await dayOrders(db, actor, day)).filter((o) => !hidden(o));
  return { orders: list.length, m2: round3(list.reduce((s, o) => s + m2Of(o), 0)) };
}

/** Girdi denetimi (önizleme ve onay ortak) */
function checkInput({ actor, day, toDay, orderIds, reason }) {
  if (!can(actor?.role, BULK_PERMISSION)) return 'FORBIDDEN';
  if (!isDay(day) || !isDay(toDay)) return 'INVALID_DATE';
  if (day === toDay) return 'SAME_DAY';
  if (!Array.isArray(orderIds) || orderIds.length === 0) return 'NOTHING_SELECTED';
  if (orderIds.length > BULK_MAX || orderIds.some((id) => !isId(id))) return 'TOO_MANY';
  if (reason != null && String(reason).length > REASON_MAX) return 'REASON_TOO_LONG';
  return null;
}

/** Seçimde günün listesinde olmayan sipariş: profil siparişi ayrı kodla reddedilir; yüklenmiş / başka gün → BAD_ORDER */
async function unknownCode(db, unknown) {
  if (!unknown.length) return null;
  const rows = await db.order.findMany({ where: { id: { in: unknown } }, select: { orderTypeCode: true } });
  return rows.some((r) => r.orderTypeCode !== 'GLASS_ORDER') ? 'PROFILE_ORDER' : 'BAD_ORDER';
}

const targetConfirmed = async (db, toDay) => (await db.loadingConfirmation.count({ where: { shipDay: dayDate(toDay) } })) > 0;

/**
 * Önizleme ("Değişiklikleri önizle"): hiçbir şey yazmaz.
 * @param {any} db
 * @param {{ actor: any, day: string, toDay: string, orderIds: string[], reason?: string | null }} p
 * @returns {Promise<{ ok: true, plan: any, density: any } | { ok: false, code: string }>}
 */
export async function previewBulkMove(db, { actor, day, toDay, orderIds, reason = null }) {
  const bad = checkInput({ actor, day, toDay, orderIds, reason });
  if (bad) return { ok: false, code: bad };
  if (await targetConfirmed(db, toDay)) return { ok: false, code: 'TARGET_CONFIRMED' };
  const plan = await planBulkMove(db, { actor, day, toDay, orderIds });
  const unk = await unknownCode(db, plan.unknown);
  if (unk) return { ok: false, code: unk };
  const [fromNow, toNow] = await Promise.all([density(db, actor, day), density(db, actor, toDay)]);
  const moved = plan.summary;
  return {
    ok: true, plan,
    density: {
      from: { before: fromNow, after: { orders: fromNow.orders - moved.orders, m2: round3(fromNow.m2 - moved.m2) } },
      to: { before: toNow, after: { orders: toNow.orders + moved.orders, m2: round3(toNow.m2 + moved.m2) } },
    },
  };
}

/**
 * Taşıma çekirdeği (onay ve geri alma): kilitler → plan yeniden hesaplanır → ortak sandıklar → her sipariş set_ship_date →
 * tek tek bildirimler bastırılır → müşteri başına toplu bildirim → işlem kaydı + denetim. Çağıranın işlemi (tx) içinde.
 */
async function moveInTx(tx, { actor, day, toDay, orderIds, fingerprint, reason, notify, formKey, undoOf = null, eventIds = null }) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'loading-confirmation'}, 0))`;
  for (const d of [day, toDay].sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`crates:${d}`}, 0))`;
  if (await tx.loadingDateBatch.findUnique({ where: { formKey }, select: { id: true } })) throw new WorkflowError('DUPLICATE');
  if (await targetConfirmed(tx, toDay)) throw new WorkflowError('TARGET_CONFIRMED');
  const plan = await planBulkMove(tx, { actor, day, toDay, orderIds });
  const unk = await unknownCode(tx, plan.unknown);
  if (unk) throw new WorkflowError(unk);
  if (fingerprint != null && plan.fingerprint !== fingerprint) throw new WorkflowError('STALE');
  if (undoOf) {
    // Geri alma: yalnız işlemdeki siparişler (ve onları etkileyen sandık bağları — ortak sandık engeli o siparişin
    // kendi engelidir) değerlendirilir; aynı gündeki ilgisiz engelli sipariş geri almayı durdurmaz.
    const own = new Set(orderIds);
    const stuck = plan.blocked.filter((o) => own.has(o.id));
    if (stuck.length || plan.move.length !== orderIds.length) throw new WorkflowError('UNDO_BLOCKED', { orders: stuck.map((o) => o.orderNo) });
  }
  if (plan.move.length === 0) throw new WorkflowError('NOTHING_TO_MOVE');
  if (eventIds) {
    // Geri alma: siparişin son tarih değişikliği bu işlemin yazdığı olay olmalı (sonradan yeniden değiştiyse geri alınmaz)
    for (const o of plan.move) {
      const last = await tx.orderEvent.findFirst({ where: { orderId: o.id, event: 'SHIP_DATE' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
      if (!last || last.id !== eventIds.get(o.id)) throw new WorkflowError('UNDO_BLOCKED', { orders: [o.orderNo] });
    }
  }
  // Ortak sandıklar (bütün siparişleri taşınanlar) önce taşınır: tek sipariş işlemi ortak sandığı bağ koparak bırakırdı
  const byNo = new Map(plan.crates.map((c) => [c.id, c]));
  const usedNow = new Set((await tx.crate.findMany({ where: { shipDay: dayDate(toDay) }, select: { crateNo: true } })).map((c) => c.crateNo));
  const movedShared = [];
  for (const c of plan.crates.filter((x) => x.shared)) {
    let no = c.from;
    while (usedNow.has(no)) no++;
    usedNow.add(no);
    await tx.crate.update({ where: { id: c.id }, data: { shipDay: dayDate(toDay), crateNo: no, updatedById: actor.id } });
    movedShared.push({ id: c.id, from: c.from, to: no, orderNos: c.orderNos });
  }
  for (const c of movedShared) {
    const owners = plan.move.filter((o) => c.orderNos.includes(o.orderNo) && o.customerId === byNo.get(c.id).customerId);
    for (const o of owners) {
      await writeAudit(tx, { action: 'CRATES_MOVE', entityType: 'Order', entityId: o.id, userId: actor.id, details: { from: day, to: toDay, moved: [{ from: c.from, to: c.to }], unlinked: [], bulk: true } }, actor);
    }
  }
  // Her sipariş mevcut tek sipariş işlemiyle (aynı veritabanı işleminde): yetki, durum ve kilit denetimi, geçmiş, denetim, sandıklar
  const inTx = { $transaction: (fn) => fn(tx) };
  const date = new Date(`${toDay}T12:00:00Z`);
  const outboxIds = [];
  const records = [];
  const last = new Set(plan.lastIds);
  const ordered = [...plan.move.filter((o) => !last.has(o.id)), ...plan.move.filter((o) => last.has(o.id))];
  for (const o of ordered) {
    const r = await runOrderAction(inTx, { orderId: o.id, action: 'set_ship_date', actor, payload: { date, expectedVersion: o.version } });
    outboxIds.push(...r.outboxIds);
    const ev = await tx.orderEvent.findFirst({ where: { orderId: o.id, event: 'SHIP_DATE' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    records.push({ orderId: o.id, orderNo: o.orderNo, customerId: o.customerId, m2: o.m2, eventId: ev?.id ?? null });
  }
  // Tek tek "tarih değişti" bildirimleri yazılmaz (ne e-posta ne zil): yerine müşteri başına bir toplu bildirim
  if (outboxIds.length) {
    await tx.notificationOutbox.updateMany({ where: { id: { in: outboxIds }, type: 'ORDER_SHIP_DATE' }, data: { status: 'SKIPPED', lastError: 'toplu tarih değişikliği', inAppAt: new Date() } });
  }
  const customers = [...new Set(records.map((r) => r.customerId))];
  const batch = await tx.loadingDateBatch.create({
    data: {
      formKey, fromDay: dayDate(day), toDay: dayDate(toDay), scope: undoOf ? 'UNDO' : plan.scope, reason: reason ? String(reason).trim().slice(0, REASON_MAX) || null : null,
      notify: !!notify, createdById: actor.id, orders: records, orderCount: records.length, customerCount: customers.length, undoOfId: undoOf,
    },
  });
  const bulkOutbox = [];
  if (notify) {
    for (const cid of customers) {
      const mine = records.filter((r) => r.customerId === cid);
      const row = await enqueueOutbox(tx, { type: BULK_EVENT, orderId: mine[0].orderId, payload: { newDay: toDay, orderIds: mine.map((r) => r.orderId), orderNos: mine.map((r) => r.orderNo), batchId: batch.id, actorId: actor.id } });
      bulkOutbox.push(row.id);
    }
  }
  await writeAudit(tx, {
    action: undoOf ? 'LOADING_DATE_BULK_UNDONE' : 'LOADING_DATE_BULK_MOVED', entityType: 'LoadingDateBatch', entityId: batch.id, userId: actor.id,
    details: { from: day, to: toDay, scope: batch.scope, orders: records.map((r) => r.orderNo), customers: customers.length, notify: !!notify, reason: batch.reason, crates: plan.crates.map((c) => ({ from: c.from, to: c.to })), ...(undoOf ? { undoOf } : {}) },
  }, actor);
  return { batch, plan, outboxIds: bulkOutbox };
}

const TX = { timeout: 60_000, maxWait: 15_000 };
const workflowCode = (e) => (e instanceof WorkflowError ? e.code : null);

/**
 * "Onayla ve taşı". Önizlemenin parmak izi değiştiyse STALE (yeni önizleme). Aynı formKey ikinci kez işlenmez.
 * @param {any} db  PrismaClient
 * @param {{ actor: any, day: string, toDay: string, orderIds: string[], fingerprint: string, reason?: string | null, notify?: boolean, formKey: string }} p
 * @returns {Promise<{ ok: true, batchId: string, moved: number, customers: number, outboxIds: string[], duplicate?: boolean } | { ok: false, code: string, orders?: string[] }>}
 */
export async function commitBulkMove(db, { actor, day, toDay, orderIds, fingerprint, reason = null, notify = true, formKey }) {
  const bad = checkInput({ actor, day, toDay, orderIds, reason });
  if (bad) return { ok: false, code: bad };
  if (typeof formKey !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(formKey)) return { ok: false, code: 'BAD_FORM' };
  if (typeof fingerprint !== 'string' || !fingerprint) return { ok: false, code: 'STALE' };
  const dup = await duplicateOf(db, formKey, actor);
  if (dup) return dup;
  try {
    const r = await db.$transaction((tx) => moveInTx(tx, { actor, day, toDay, orderIds, fingerprint, reason, notify, formKey }), TX);
    return { ok: true, batchId: r.batch.id, moved: r.batch.orderCount, customers: r.batch.customerCount, outboxIds: r.outboxIds };
  } catch (e) {
    if (e?.code === 'P2002' || workflowCode(e) === 'DUPLICATE') return (await duplicateOf(db, formKey, actor)) ?? { ok: false, code: 'DUPLICATE' };
    const code = workflowCode(e);
    if (code) return { ok: false, code: code === 'CONFLICT' ? 'STALE' : code, ...(e.details?.orders ? { orders: e.details.orders } : {}) };
    throw e;
  }
}

async function duplicateOf(db, formKey, actor) {
  const b = await db.loadingDateBatch.findUnique({ where: { formKey }, select: { id: true, createdById: true, orderCount: true, customerCount: true } });
  if (!b) return null;
  if (b.createdById !== actor.id) return { ok: false, code: 'DUPLICATE' };
  return { ok: true, batchId: b.id, moved: b.orderCount, customers: b.customerCount, outboxIds: [], duplicate: true };
}

/** Kaydın sipariş listesi (geçersiz satırlar atılır) */
function recordsOf(batch) {
  const list = Array.isArray(batch.orders) ? batch.orders : [];
  return list.filter((r) => r && isId(r.orderId)).map((r) => ({ orderId: r.orderId, orderNo: String(r.orderNo ?? ''), customerId: String(r.customerId ?? ''), m2: Number(r.m2) || 0, eventId: typeof r.eventId === 'string' ? r.eventId : null }));
}

const undoRight = (actor, batch) => can(actor.role, 'OFFER_SEND') || batch.createdById === actor.id;

/**
 * İşlemi geri alır: siparişler eski güne (yalnızca tarih). Satış yalnızca kendi işlemini, yönetici her işlemi geri alır.
 * Bir işlem bir kez geri alınır; geri alma işlemi geri alınmaz. Siparişlerden biri geri alınamıyorsa hiçbiri alınmaz.
 * @returns {Promise<{ ok: true, batchId: string, moved: number, customers: number, outboxIds: string[], duplicate?: boolean } | { ok: false, code: string, orders?: string[] }>}
 */
export async function undoBulkMove(db, { actor, batchId, notify = true, formKey }) {
  if (!can(actor?.role, BULK_PERMISSION)) return { ok: false, code: 'FORBIDDEN' };
  if (!isId(batchId)) return { ok: false, code: 'NOT_FOUND' };
  if (typeof formKey !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(formKey)) return { ok: false, code: 'BAD_FORM' };
  const dup = await duplicateOf(db, formKey, actor);
  if (dup) return dup;
  const batch = await db.loadingDateBatch.findUnique({ where: { id: batchId }, include: { undoneBy: { select: { id: true } } } });
  if (!batch) return { ok: false, code: 'NOT_FOUND' };
  if (!undoRight(actor, batch)) return { ok: false, code: 'NOT_OWNER' };
  if (batch.scope === 'UNDO') return { ok: false, code: 'NOT_UNDOABLE' };
  if (batch.undoneBy) return { ok: false, code: 'ALREADY_UNDONE' };
  const records = recordsOf(batch);
  const day = isoDay(batch.toDay), toDay = isoDay(batch.fromDay);
  const eventIds = new Map(records.map((r) => [r.orderId, r.eventId]));
  try {
    const r = await db.$transaction(async (tx) => {
      // Aynı işlemin iki geri alması aynı anda: benzersiz undoOfId + bu kilit
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`loading-date-undo:${batch.id}`}, 0))`;
      if (await tx.loadingDateBatch.findFirst({ where: { undoOfId: batch.id }, select: { id: true } })) throw new WorkflowError('ALREADY_UNDONE');
      // Kapsam: siparişler kullanıcının hâlâ görebildiği, yüklenmemiş cam siparişleri olmalı
      const visible = await tx.order.count({ where: { id: { in: records.map((x) => x.orderId) }, orderTypeCode: 'GLASS_ORDER', ...orderScope({ appRole: actor.role, customerId: actor.customerId ?? null }) } });
      if (visible !== records.length) throw new WorkflowError('UNDO_BLOCKED', { orders: [] });
      return moveInTx(tx, { actor, day, toDay, orderIds: records.map((x) => x.orderId), fingerprint: null, reason: null, notify, formKey, undoOf: batch.id, eventIds });
    }, TX);
    return { ok: true, batchId: r.batch.id, moved: r.batch.orderCount, customers: r.batch.customerCount, outboxIds: r.outboxIds };
  } catch (e) {
    if (e?.code === 'P2002') return (await duplicateOf(db, formKey, actor)) ?? { ok: false, code: 'ALREADY_UNDONE' };
    const code = workflowCode(e);
    if (code) {
      const known = ['ALREADY_UNDONE', 'TARGET_CONFIRMED', 'DUPLICATE'].includes(code) ? code : 'UNDO_BLOCKED';
      return { ok: false, code: known, ...(e.details?.orders?.length ? { orders: e.details.orders } : {}) };
    }
    throw e;
  }
}

/**
 * İşlem geçmişi (yeniden eskiye). Firma adları okurken, okuyanın rolüne göre (satışa maskeli). Gerekçe yalnızca iç ekibe
 * (bu sayfa ORDER_REVIEW ister). canUndo: kullanıcı bu işlemi geri alabilir mi (son durum geri almada yeniden denetlenir).
 * @returns {Promise<{ id: string, fromDay: string, toDay: string, scope: string, reason: string | null, notify: boolean, createdAt: string,
 *   createdBy: string, orderCount: number, customerCount: number, undoOfId: string | null, undoneAt: string | null, canUndo: boolean,
 *   orders: { orderId: string, orderNo: string, customerName: string, m2: number }[] }[]>}
 */
export async function listBulkBatches(db, { actor, take = 50 }) {
  if (!can(actor?.role, BULK_PERMISSION)) return [];
  const rows = await db.loadingDateBatch.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: Math.min(Math.max(1, take), 200), include: { undoneBy: { select: { id: true, createdAt: true } } } });
  const users = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } });
  const nameOfUser = new Map(users.map((u) => [u.id, u.name]));
  const customerIds = [...new Set(rows.flatMap((r) => recordsOf(r).map((x) => x.customerId)))];
  const firms = await db.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, name: true } });
  const firm = new Map(firms.map((c) => [c.id, nameFor(actor, c.name)]));
  return rows.map((b) => ({
    id: b.id, fromDay: isoDay(b.fromDay), toDay: isoDay(b.toDay), scope: b.scope, reason: b.reason, notify: b.notify,
    createdAt: b.createdAt.toISOString(), createdBy: nameOfUser.get(b.createdById) ?? '—', orderCount: b.orderCount, customerCount: b.customerCount,
    undoOfId: b.undoOfId, undoneAt: b.undoneBy?.createdAt.toISOString() ?? null,
    canUndo: b.scope !== 'UNDO' && !b.undoneBy && undoRight(actor, b),
    orders: recordsOf(b).map((x) => ({ orderId: x.orderId, orderNo: x.orderNo, customerName: firm.get(x.customerId) ?? '—', m2: x.m2 })),
  }));
}
