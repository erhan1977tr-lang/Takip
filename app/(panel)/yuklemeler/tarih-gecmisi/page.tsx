import Link from 'next/link';
import { requirePermission } from '@/lib/auth/session';
import { getT, type MsgKey } from '@/lib/i18n';
import { db } from '@/lib/db';
import { actorOf } from '@/lib/actor';
import { fmtDate, fmtDateTime, fmtM2 } from '@/lib/format';
import { listBulkBatches } from '@/server/loading/bulk-ship-date.js';
import { UndoBatch } from './UndoBatch';

export const dynamic = 'force-dynamic';

const dmy = (day: string) => fmtDate(`${day}T12:00:00Z`);

/**
 * Toplu yükleme tarihi değişikliği — işlem geçmişi (4.6.0, karar 344). Yükleme tarihi yetkisi (ORDER_REVIEW: yönetici,
 * yönetici yardımcısı, satış). Firma adları sunucuda okuyanın rolüne göre maskeli; gerekçe yalnızca burada (iç kayıt).
 * Geri alma: satış yalnızca kendi işlemini, yönetici her işlemi — son denetim sunucuda (undoBulkMove).
 */
export default async function BulkHistoryPage() {
  const user = await requirePermission('ORDER_REVIEW');
  const { t, m } = await getT();
  const rows = await listBulkBatches(db, { actor: await actorOf(user) });
  const undoneOf = new Map(rows.filter((r) => r.undoOfId).map((r) => [r.undoOfId as string, r]));
  return (
    <>
      <div className="page-head">
        <h1>{t('loading.bulk.hist.title')}</h1>
        <p className="muted">{t('loading.bulk.hist.intro')}</p>
        <p><Link href="/yuklemeler">{t('loading.bulk.hist.back')}</Link></p>
      </div>
      <div className="card card-flush">
        {rows.length === 0 ? <p className="empty">{t('loading.bulk.hist.empty')}</p> : (
          <div className="table-wrap">
            <table data-bulk-history>
              <thead>
                <tr>
                  <th>{t('loading.bulk.hist.when')}</th>
                  <th>{t('loading.bulk.hist.dates')}</th>
                  <th>{t('loading.bulk.hist.scope')}</th>
                  <th>{t('loading.bulk.orders')}</th>
                  <th>{t('loading.bulk.hist.by')}</th>
                  <th className="actions"><span className="sr-only">{t('loading.bulk.hist.undo')}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id} data-batch={b.id} data-scope={b.scope}>
                    <td>{fmtDateTime(b.createdAt)}</td>
                    <td><b>{dmy(b.fromDay)} → {dmy(b.toDay)}</b></td>
                    <td>
                      {t(`loading.bulk.hist.scopes.${b.scope}` as MsgKey)}
                      {b.undoneAt && <div><span className="badge badge-muted" data-undone>{t('loading.bulk.hist.undone', { date: fmtDateTime(b.undoneAt) })}</span></div>}
                    </td>
                    <td>
                      {t('loading.bulk.hist.count', { orders: b.orderCount, customers: b.customerCount })}
                      <div className="muted small">{b.notify ? t('loading.bulk.hist.notifyYes') : t('loading.bulk.hist.notifyNo')}</div>
                      {b.reason && <div className="small">{t('loading.bulk.pv.reason', { reason: b.reason })}</div>}
                      <details data-batch-details>
                        <summary>{t('loading.bulk.hist.details')}</summary>
                        <ul className="bulk-list">
                          {b.orders.map((o) => <li key={o.orderId}><Link className="order-no" href={`/siparisler/${o.orderId}`}>{o.orderNo}</Link> · {o.customerName} · {fmtM2(o.m2)} m²</li>)}
                        </ul>
                      </details>
                    </td>
                    <td>{b.createdBy}</td>
                    <td className="actions">
                      {b.canUndo && !undoneOf.has(b.id) && (
                        <UndoBatch batchId={b.id} m={{
                          undo: t('loading.bulk.hist.undo'), confirm: t('loading.bulk.hist.undoConfirm', { date: dmy(b.fromDay) }), notify: t('loading.bulk.hist.undoNotify'),
                          cancel: t('loading.bulk.cancel'), working: t('loading.bulk.working'), ok: m.loading.bulk.hist.undoneOk,
                        }} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
