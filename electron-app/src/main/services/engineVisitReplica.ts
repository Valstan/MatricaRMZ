import { and, asc, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { EngineVisitKind, EngineVisitRecord, EngineVisitSource } from '@matricarmz/shared';

import { erpEngineVisits } from '../database/schema.js';

/**
 * Чтение реестра заездов двигателя из локальной реплики (server-write / pull-only).
 *
 * Один заезд — одна карточка списка: обычный, повторный или по рекламации. Строки
 * приезжают журналом синка из `erp_engine_visits` (миграция 0152); клиент их только
 * читает. Без `engineId` отдаём все живые заезды — для списка заездов.
 */
export async function listEngineVisitRecords(
  db: BetterSQLite3Database,
  engineId?: string | null,
): Promise<EngineVisitRecord[]> {
  const id = String(engineId ?? '').trim();
  const rows = id
    ? await db
        .select()
        .from(erpEngineVisits)
        .where(and(eq(erpEngineVisits.engineId, id), isNull(erpEngineVisits.deletedAt)))
        .orderBy(asc(erpEngineVisits.seq))
    : await db
        .select()
        .from(erpEngineVisits)
        .where(isNull(erpEngineVisits.deletedAt))
        .orderBy(asc(erpEngineVisits.seq));
  return rows.map((r) => ({
    id: String(r.id),
    engineId: String(r.engineId),
    kind: String(r.kind) as EngineVisitKind,
    seq: Number(r.seq ?? 1),
    engineNumber: r.engineNumber == null ? null : String(r.engineNumber),
    engineBrand: r.engineBrand == null ? null : String(r.engineBrand),
    arrivalDate: r.arrivalDate == null ? null : Number(r.arrivalDate),
    shippingDate: r.shippingDate == null ? null : Number(r.shippingDate),
    contractId: r.contractId == null ? null : String(r.contractId),
    customerId: r.customerId == null ? null : String(r.customerId),
    arrivalInvoice: r.arrivalInvoice == null ? null : String(r.arrivalInvoice),
    shipmentInvoice: r.shipmentInvoice == null ? null : String(r.shipmentInvoice),
    source: String(r.source ?? 'engine_card') as EngineVisitSource,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
  }));
}
