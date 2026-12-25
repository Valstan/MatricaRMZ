import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  partInstanceLocationLabel,
  partInstanceStatusLabel,
  type PartInstanceEventRecord,
  type PartInstanceRecord,
} from '@matricarmz/shared';

import { erpNomenclature, erpPartInstanceEvents, erpPartInstances } from '../database/schema.js';

/**
 * Чтение реестра экземпляров деталей из локальной реплики (server-write / pull-only).
 *
 * Строки приезжают журналом синка из `erp_part_instances`/`erp_part_instance_events`
 * (миграция 0154); клиент их только читает. Поиск по серийному номеру — глобальный,
 * без указания номенклатуры; имя детали резолвится по локальной номенклатуре.
 */
export async function listPartInstanceRecords(
  db: BetterSQLite3Database,
  args?: { query?: string | null; status?: string | null; nomenclatureId?: string | null; lotId?: string | null },
): Promise<PartInstanceRecord[]> {
  const rows = await db
    .select()
    .from(erpPartInstances)
    .where(isNull(erpPartInstances.deletedAt))
    .orderBy(desc(erpPartInstances.updatedAt));
  const nomIds = [...new Set(rows.map((r) => String(r.nomenclatureId)).filter(Boolean))];
  const nomenclatures = nomIds.length > 0
    ? await db.select({ id: erpNomenclature.id, code: erpNomenclature.code, name: erpNomenclature.name })
        .from(erpNomenclature)
        .where(and(inArray(erpNomenclature.id, nomIds), isNull(erpNomenclature.deletedAt)))
    : [];
  const byId = new Map(nomenclatures.map((n) => [String(n.id), n]));
  const status = String(args?.status ?? '').trim();
  const nomenclatureId = String(args?.nomenclatureId ?? '').trim();
  const lotId = String(args?.lotId ?? '').trim();
  const needle = String(args?.query ?? '').trim().toLowerCase();
  const out: PartInstanceRecord[] = [];
  for (const r of rows) {
    if (status && String(r.status) !== status) continue;
    if (nomenclatureId && String(r.nomenclatureId) !== nomenclatureId) continue;
    if (lotId && String(r.lotId ?? '') !== lotId) continue;
    const nom = byId.get(String(r.nomenclatureId));
    const record: PartInstanceRecord = {
      id: String(r.id),
      nomenclatureId: String(r.nomenclatureId),
      serialNumber: String(r.serialNumber),
      partId: r.partId == null ? null : String(r.partId),
      partLabel: r.partLabel == null ? null : String(r.partLabel),
      sourceVisitId: r.sourceVisitId == null ? null : String(r.sourceVisitId),
      sourceEngineEntityId: r.sourceEngineEntityId == null ? null : String(r.sourceEngineEntityId),
      lotId: r.lotId == null ? null : String(r.lotId),
      classification: r.classification == null ? null : String(r.classification),
      status: String(r.status),
      location: String(r.location),
      createdBy: r.createdBy == null ? null : String(r.createdBy),
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
      nomenclatureName: nom?.name ?? null,
      nomenclatureCode: nom?.code ?? null,
    };
    if (needle) {
      const haystack = [
        record.serialNumber,
        record.partLabel ?? '',
        record.nomenclatureName ?? '',
        record.nomenclatureCode ?? '',
        partInstanceStatusLabel(record.status),
        partInstanceLocationLabel(record.location),
      ].join(' ').toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    out.push(record);
  }
  return out;
}

export async function listPartInstanceEventRecords(
  db: BetterSQLite3Database,
  instanceId: string,
): Promise<PartInstanceEventRecord[]> {
  const id = String(instanceId ?? '').trim();
  if (!id) return [];
  const rows = await db
    .select()
    .from(erpPartInstanceEvents)
    .where(and(eq(erpPartInstanceEvents.instanceId, id), isNull(erpPartInstanceEvents.deletedAt)))
    .orderBy(desc(erpPartInstanceEvents.createdAt));
  return rows.map((r) => ({
    id: String(r.id),
    instanceId: String(r.instanceId),
    eventType: String(r.eventType),
    visitId: r.visitId == null ? null : String(r.visitId),
    engineEntityId: r.engineEntityId == null ? null : String(r.engineEntityId),
    note: r.note == null ? null : String(r.note),
    payloadJson: r.payloadJson == null ? null : String(r.payloadJson),
    createdBy: r.createdBy == null ? null : String(r.createdBy),
    createdAt: Number(r.createdAt),
  }));
}
