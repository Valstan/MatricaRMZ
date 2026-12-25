/**
 * Реестр экземпляров деталей (этап B плана engine-visits-and-part-instances-2026-12).
 *
 * Номерной физический экземпляр (nomenclatureId, serialNumber) + журнал событий.
 * Записи пишет только серверная дверь; строки помечаются `sync_status='pending'`,
 * публикатор зеркала доводит их до журнала синка (клиент читает реплику).
 *
 * Уникальность и идемпотентность — на чистом домене `planPartInstanceCapture` /
 * `planPartInstanceReceipt` (shared/domain/partInstances.ts).
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  buildRepairFundInstanceNote,
  normalizePartInstanceLocation,
  partInstanceKey,
  partInstanceStatusForLocation,
  partInstanceStatusFromClassification,
  planPartInstanceCapture,
  planPartInstanceReceipt,
  toRepairFundInstanceClassification,
  type PartInstanceCaptureInput,
  type PartInstancePrior,
  type RepairFundInstanceClassification,
} from '@matricarmz/shared';

import { db } from '../database/db.js';
import { erpEngineVisits, erpPartInstanceEvents, erpPartInstances, erpPartLots } from '../database/schema.js';

type Actor = { id: string; username: string; role?: string };
type Ok<T> = { ok: true } & T;
type Err = { ok: false; error: string };
type Result<T> = Ok<T> | Err;

function nowMs(): number {
  return Date.now();
}

function eventTypeForClassification(classification: string): 'receipt' | 'scrap' | 'classification' {
  if (classification === 'scrap') return 'scrap';
  if (classification === 'replace') return 'classification';
  return 'receipt';
}

function priorFromRows(rows: Array<typeof erpPartInstances.$inferSelect>): Map<string, PartInstancePrior> {
  const out = new Map<string, PartInstancePrior>();
  for (const r of rows) {
    out.set(partInstanceKey(r.nomenclatureId, r.serialNumber), {
      id: String(r.id),
      status: String(r.status),
      classification: r.classification ?? null,
      location: String(r.location),
      sourceVisitId: r.sourceVisitId ?? null,
      sourceEngineEntityId: r.sourceEngineEntityId ?? null,
    });
  }
  return out;
}

/** Заезд-источник по умолчанию для захвата с дефектовки: основной заезд двигателя. */
async function resolveMainVisitId(engineId: string): Promise<string | null> {
  const rows = await db
    .select({ id: erpEngineVisits.id })
    .from(erpEngineVisits)
    .where(and(eq(erpEngineVisits.engineId, engineId), isNull(erpEngineVisits.deletedAt)))
    .orderBy(asc(erpEngineVisits.seq), asc(erpEngineVisits.createdAt))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function insertEvent(args: {
  instanceId: string;
  eventType: string;
  visitId?: string | null;
  engineEntityId?: string | null;
  note?: string | null;
  payloadJson?: string | null;
  actor: Actor;
  ts: number;
}): Promise<void> {
  await db.insert(erpPartInstanceEvents).values({
    id: randomUUID(),
    instanceId: args.instanceId,
    eventType: args.eventType,
    visitId: args.visitId ?? null,
    engineEntityId: args.engineEntityId ?? null,
    note: args.note ?? null,
    payloadJson: args.payloadJson ?? null,
    createdBy: args.actor.username || 'system',
    createdAt: args.ts,
    updatedAt: args.ts,
    deletedAt: null,
    syncStatus: 'pending',
  });
}

export type CaptureRegistryInstance = {
  nomenclatureId: string;
  partId?: string | null;
  partLabel?: string | null;
  stampedNumber: string;
  classification: string;
};

/**
 * Захват номерных экземпляров с дефектовки в реестр. Идемпотентен: тот же ключ с той
 * же классификацией — no-op; смена классификации — update + событие classification.
 */
export async function registerPartInstancesFromCapture(args: {
  engineId: string;
  visitId?: string | null;
  instances: CaptureRegistryInstance[];
  actor: Actor;
}): Promise<Result<{ created: number; updated: number; unchanged: number }>> {
  try {
    const engineId = String(args.engineId ?? '').trim();
    if (!engineId) return { ok: false, error: 'Не задан двигатель' };
    const incoming: PartInstanceCaptureInput[] = args.instances
      .map((i) => ({
        nomenclatureId: String(i.nomenclatureId ?? '').trim(),
        serialNumber: String(i.stampedNumber ?? '').trim(),
        partId: i.partId ?? null,
        partLabel: i.partLabel ?? null,
        classification: toRepairFundInstanceClassification(i.classification),
        sourceEngineEntityId: engineId,
        sourceVisitId: args.visitId ?? null,
      }))
      .filter((i) => i.nomenclatureId && i.serialNumber);
    if (incoming.length === 0) return { ok: true, created: 0, updated: 0, unchanged: 0 };

    const noms = [...new Set(incoming.map((i) => i.nomenclatureId))];
    const existing = await db
      .select()
      .from(erpPartInstances)
      .where(and(inArray(erpPartInstances.nomenclatureId, noms), isNull(erpPartInstances.deletedAt)));
    const prior = priorFromRows(existing);
    const plan = planPartInstanceCapture(prior, incoming);
    const visitId = args.visitId ?? (await resolveMainVisitId(engineId));
    const ts = nowMs();
    const by = args.actor.username || 'system';

    for (const item of plan.items) {
      if (item.action === 'create') {
        const input = item.input;
        const id = randomUUID();
        const status = partInstanceStatusFromClassification(input.classification);
        await db.insert(erpPartInstances).values({
          id,
          nomenclatureId: input.nomenclatureId,
          serialNumber: input.serialNumber,
          partId: input.partId ?? null,
          partLabel: input.partLabel ?? null,
          sourceVisitId: visitId,
          sourceEngineEntityId: engineId,
          classification: input.classification,
          status,
          location: 'repair_fund',
          createdBy: by,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
          syncStatus: 'pending',
        });
        await insertEvent({
          instanceId: id,
          eventType: eventTypeForClassification(input.classification),
          visitId,
          engineEntityId: engineId,
          note: buildRepairFundInstanceNote({
            partLabel: input.partLabel ?? '',
            stampedNumber: input.serialNumber,
            classification: input.classification as RepairFundInstanceClassification,
          }),
          payloadJson: JSON.stringify(input),
          actor: args.actor,
          ts,
        });
      } else if (item.action === 'update' && item.existing) {
        const input = item.input;
        const status = partInstanceStatusFromClassification(input.classification);
        await db
          .update(erpPartInstances)
          .set({
            classification: input.classification,
            status,
            partLabel: input.partLabel ?? null,
            updatedAt: ts,
            syncStatus: 'pending',
          })
          .where(eq(erpPartInstances.id, item.existing.id));
        await insertEvent({
          instanceId: item.existing.id,
          eventType: 'classification',
          visitId,
          engineEntityId: engineId,
          note: buildRepairFundInstanceNote({
            partLabel: input.partLabel ?? '',
            stampedNumber: input.serialNumber,
            classification: input.classification as RepairFundInstanceClassification,
          }),
          payloadJson: JSON.stringify(input),
          actor: args.actor,
          ts,
        });
      }
    }
    return { ok: true, created: plan.create, updated: plan.update, unchanged: plan.noop };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Приход номерного экземпляра в ремфонд (склад/изготовление/ручное оприходование).
 * Идемпотентен: повторный приход того же номера, уже лежащего в ремфонде, — no-op;
 * попытка принять установленный/утилизированный экземпляр — конфликт.
 */
export async function receivePartInstance(args: {
  nomenclatureId: string;
  serialNumber: string;
  partId?: string | null;
  partLabel?: string | null;
  sourceVisitId?: string | null;
  sourceEngineEntityId?: string | null;
  location?: string | null;
  note?: string | null;
  documentHeaderId?: string | null;
  documentDocNo?: string | null;
  documentDocType?: string | null;
  actor: Actor;
}): Promise<Result<{ id: string; created: boolean; reused: boolean; moved: boolean }>> {
  try {
    const nomenclatureId = String(args.nomenclatureId ?? '').trim();
    const serialNumber = String(args.serialNumber ?? '').trim();
    if (!nomenclatureId) return { ok: false, error: 'Не задана номенклатура' };
    if (!serialNumber) return { ok: false, error: 'Не задан серийный номер' };
    const key = partInstanceKey(nomenclatureId, serialNumber);
    const location = normalizePartInstanceLocation(args.location);
    const rows = await db
      .select()
      .from(erpPartInstances)
      .where(
        and(
          eq(erpPartInstances.nomenclatureId, nomenclatureId),
          isNull(erpPartInstances.deletedAt),
          sql`lower(${erpPartInstances.serialNumber}) = lower(${serialNumber})`,
        ),
      )
      .limit(1);
    const prior = priorFromRows(rows);
    const plan = planPartInstanceReceipt(prior, [
      {
        nomenclatureId,
        serialNumber,
        partId: args.partId ?? null,
        partLabel: args.partLabel ?? null,
        sourceVisitId: args.sourceVisitId ?? null,
        sourceEngineEntityId: args.sourceEngineEntityId ?? null,
        location,
      },
    ]);
    const item = plan.items.find((i) => i.key === key);
    if (!item) return { ok: false, error: 'Некорректный ключ экземпляра' };
    if (item.action === 'conflict') return { ok: false, error: item.reason ?? 'Конфликт экземпляра' };
    if (item.action === 'noop' && item.existing) {
      return { ok: true, id: item.existing.id, created: false, reused: true, moved: false };
    }

    const ts = nowMs();
    const by = args.actor.username || 'system';
    const payloadJson = JSON.stringify({
      nomenclatureId,
      serialNumber,
      partId: args.partId ?? null,
      partLabel: args.partLabel ?? null,
      documentHeaderId: args.documentHeaderId ?? null,
      documentDocNo: args.documentDocNo ?? null,
      documentDocType: args.documentDocType ?? null,
      location,
    });
    if (item.action === 'update' && item.existing) {
      const fromLocation = normalizePartInstanceLocation(item.existing.location);
      await db
        .update(erpPartInstances)
        .set({
          location,
          status: partInstanceStatusForLocation(location),
          updatedAt: ts,
          syncStatus: 'pending',
        })
        .where(eq(erpPartInstances.id, item.existing.id));
      await insertEvent({
        instanceId: item.existing.id,
        eventType: 'transfer',
        visitId: args.sourceVisitId ?? null,
        engineEntityId: args.sourceEngineEntityId ?? null,
        note: args.note ?? `Перемещение: ${fromLocation} → ${location}`,
        payloadJson,
        actor: args.actor,
        ts,
      });
      return { ok: true, id: item.existing.id, created: false, reused: false, moved: true };
    }

    const id = randomUUID();
    await db.insert(erpPartInstances).values({
      id,
      nomenclatureId,
      serialNumber,
      partId: args.partId ?? null,
      partLabel: args.partLabel ?? null,
      sourceVisitId: args.sourceVisitId ?? null,
      sourceEngineEntityId: args.sourceEngineEntityId ?? null,
      classification: null,
      status: partInstanceStatusForLocation(location),
      location,
      createdBy: by,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    });
    await insertEvent({
      instanceId: id,
      eventType: 'receipt',
      visitId: args.sourceVisitId ?? null,
      engineEntityId: args.sourceEngineEntityId ?? null,
      note: args.note ?? null,
      payloadJson,
      actor: args.actor,
      ts,
    });
    return { ok: true, id, created: true, reused: false, moved: false };
  } catch (e) {
    const msg = String(e);
    if (msg.includes('erp_part_instances_nomenclature_serial_uq')) return { ok: false, error: 'Экземпляр с таким номером уже есть' };
    return { ok: false, error: msg };
  }
}

export type DocumentPartInstanceReceiptItem = {
  nomenclatureId: string;
  serialNumber: string;
  partLabel?: string | null;
  location: string;
};

/**
 * Проверка до проводки складского документа: дубли номеров в документе и конфликты
 * с уже существующими экземплярами. Документ с конфликтом не проводится.
 */
export async function previewDocumentPartInstanceReceipts(
  items: readonly DocumentPartInstanceReceiptItem[],
): Promise<Result<{ conflicts: Array<{ serialNumber: string; reason: string }> }>> {
  try {
    const clean = items
      .map((item) => ({
        nomenclatureId: String(item.nomenclatureId ?? '').trim(),
        serialNumber: String(item.serialNumber ?? '').trim(),
        partLabel: item.partLabel ?? null,
        location: normalizePartInstanceLocation(item.location),
      }))
      .filter((item) => item.nomenclatureId && item.serialNumber);
    if (clean.length === 0) return { ok: true, conflicts: [] };
    const conflicts: Array<{ serialNumber: string; reason: string }> = [];
    const seen = new Set<string>();
    const unique: typeof clean = [];
    for (const item of clean) {
      const key = partInstanceKey(item.nomenclatureId, item.serialNumber);
      if (seen.has(key)) {
        conflicts.push({ serialNumber: item.serialNumber, reason: 'указан в документе дважды' });
        continue;
      }
      seen.add(key);
      unique.push(item);
    }
    const noms = [...new Set(unique.map((item) => item.nomenclatureId))];
    const existing = await db
      .select()
      .from(erpPartInstances)
      .where(and(inArray(erpPartInstances.nomenclatureId, noms), isNull(erpPartInstances.deletedAt)));
    const plan = planPartInstanceReceipt(priorFromRows(existing), unique);
    for (const item of plan.items) {
      if (item.action === 'conflict') {
        conflicts.push({ serialNumber: item.input.serialNumber, reason: item.reason ?? 'Конфликт экземпляра' });
      }
    }
    return { ok: true, conflicts };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Приход/перемещение номерных экземпляров по проведённому складскому документу. */
export async function receiveDocumentPartInstances(args: {
  items: readonly DocumentPartInstanceReceiptItem[];
  documentHeaderId: string;
  documentDocNo: string;
  documentDocType: string;
  notePrefix?: string | null;
  actor: Actor;
}): Promise<Result<{ created: number; moved: number; reused: number; errors: string[] }>> {
  let created = 0;
  let moved = 0;
  let reused = 0;
  const errors: string[] = [];
  const notePrefix = String(args.notePrefix ?? 'Приход').trim() || 'Приход';
  for (const item of args.items) {
    const result = await receivePartInstance({
      nomenclatureId: item.nomenclatureId,
      serialNumber: item.serialNumber,
      partLabel: item.partLabel ?? null,
      location: item.location,
      note: `${notePrefix} по документу ${args.documentDocNo}`.trim(),
      documentHeaderId: args.documentHeaderId,
      documentDocNo: args.documentDocNo,
      documentDocType: args.documentDocType,
      actor: args.actor,
    });
    if (!result.ok) {
      errors.push(`${item.serialNumber}: ${result.error}`);
      continue;
    }
    if (result.created) created += 1;
    else if (result.moved) moved += 1;
    else reused += 1;
  }
  return { ok: true, created, moved, reused, errors };
}

/**
 * Автопривязка экземпляров прихода по договору к партиям позиций. Экземпляр —
 * ярлык внутри партии: количество ведёт журнал партии, поэтому здесь меняется
 * только ссылка `lot_id` (и событие журнала экземпляра), балансы партии не трогаем.
 */
export async function linkPartInstancesToLots(args: {
  lotByNomenclature: Record<string, { id: string; lotNo: string }>;
  items: ReadonlyArray<{ nomenclatureId: string; serialNumber: string }>;
  actor: Actor;
}): Promise<Result<{ linked: number; skipped: number }>> {
  let linked = 0;
  let skipped = 0;
  const ts = nowMs();
  try {
    for (const item of args.items) {
      const nomenclatureId = String(item.nomenclatureId ?? '').trim();
      const serialNumber = String(item.serialNumber ?? '').trim();
      const lot = args.lotByNomenclature[nomenclatureId];
      if (!nomenclatureId || !serialNumber || !lot) {
        skipped += 1;
        continue;
      }
      const rows = await db
        .select()
        .from(erpPartInstances)
        .where(
          and(
            eq(erpPartInstances.nomenclatureId, nomenclatureId),
            isNull(erpPartInstances.deletedAt),
            sql`lower(${erpPartInstances.serialNumber}) = lower(${serialNumber})`,
          ),
        )
        .limit(1);
      const instance = rows[0];
      if (!instance) {
        skipped += 1;
        continue;
      }
      if (String(instance.lotId ?? '') === lot.id) {
        skipped += 1;
        continue;
      }
      await db
        .update(erpPartInstances)
        .set({ lotId: lot.id, updatedAt: ts, syncStatus: 'pending' })
        .where(eq(erpPartInstances.id, instance.id));
      await insertEvent({
        instanceId: String(instance.id),
        eventType: 'lot_link',
        note: `Партия ${lot.lotNo}`,
        payloadJson: JSON.stringify({ lotId: lot.id, lotNo: lot.lotNo }),
        actor: args.actor,
        ts,
      });
      linked += 1;
    }
    return { ok: true, linked, skipped };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Ручная привязка экземпляра к партии (или отвязка — `lotId: null`). Партия
 * обязана быть той же номенклатуры. Количество партии не меняется: экземпляр —
 * ярлык внутри неё.
 */
export async function setPartInstanceLot(args: {
  instanceId: string;
  lotId?: string | null;
  actor: Actor;
}): Promise<Result<{ id: string; lotId: string | null }>> {
  const instanceId = String(args.instanceId ?? '').trim();
  if (!instanceId) return { ok: false, error: 'Не задан экземпляр' };
  const lotId = String(args.lotId ?? '').trim() || null;
  try {
    const instanceRows = await db
      .select()
      .from(erpPartInstances)
      .where(and(eq(erpPartInstances.id, instanceId), isNull(erpPartInstances.deletedAt)))
      .limit(1);
    const instance = instanceRows[0];
    if (!instance) return { ok: false, error: 'Экземпляр не найден' };
    let lotNo: string | null = null;
    if (lotId) {
      const lotRows = await db
        .select()
        .from(erpPartLots)
        .where(and(eq(erpPartLots.id, lotId), isNull(erpPartLots.deletedAt)))
        .limit(1);
      const lot = lotRows[0];
      if (!lot) return { ok: false, error: 'Партия не найдена' };
      if (String(lot.nomenclatureId) !== String(instance.nomenclatureId)) {
        return { ok: false, error: 'Партия другой номенклатуры' };
      }
      lotNo = String(lot.lotNo);
    }
    if (String(instance.lotId ?? '') === String(lotId ?? '')) {
      return { ok: true, id: instanceId, lotId };
    }
    const ts = nowMs();
    await db
      .update(erpPartInstances)
      .set({ lotId, updatedAt: ts, syncStatus: 'pending' })
      .where(eq(erpPartInstances.id, instanceId));
    await insertEvent({
      instanceId,
      eventType: lotId ? 'lot_link' : 'lot_unlink',
      note: lotId ? `Партия ${lotNo ?? lotId}` : 'Партия снята',
      payloadJson: JSON.stringify({ lotId, lotNo }),
      actor: args.actor,
      ts,
    });
    return { ok: true, id: instanceId, lotId };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Поиск экземпляров: по серийному номеру (глобально, без указания детали) и фильтрам. */
export async function listPartInstances(args: {
  query?: string | null;
  nomenclatureId?: string | null;
  status?: string | null;
  lotId?: string | null;
  limit?: number;
} = {}): Promise<Result<{ rows: Array<typeof erpPartInstances.$inferSelect> }>> {
  try {
    const conds = [isNull(erpPartInstances.deletedAt)];
    if (args.nomenclatureId) conds.push(eq(erpPartInstances.nomenclatureId, String(args.nomenclatureId).trim()));
    if (args.status) conds.push(eq(erpPartInstances.status, String(args.status).trim()));
    if (args.lotId) conds.push(eq(erpPartInstances.lotId, String(args.lotId).trim() as any));
    const q = String(args.query ?? '').trim();
    if (q) {
      const like = '%' + q + '%';
      conds.push(or(ilike(erpPartInstances.serialNumber, like), ilike(erpPartInstances.partLabel, like)) as any);
    }
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(args.limit ?? 200))));
    const rows = await db
      .select()
      .from(erpPartInstances)
      .where(and(...conds))
      .orderBy(asc(erpPartInstances.serialNumber), desc(erpPartInstances.updatedAt))
      .limit(limit);
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** События экземпляра — история его жизни (для карточек/отчётов этапа C–D). */
export async function listPartInstanceEvents(instanceId: string): Promise<Result<{ rows: Array<typeof erpPartInstanceEvents.$inferSelect> }>> {
  try {
    const id = String(instanceId ?? '').trim();
    if (!id) return { ok: false, error: 'Не задан экземпляр' };
    const rows = await db
      .select()
      .from(erpPartInstanceEvents)
      .where(and(eq(erpPartInstanceEvents.instanceId, id), isNull(erpPartInstanceEvents.deletedAt)))
      .orderBy(desc(erpPartInstanceEvents.createdAt));
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Событие по ключу (номенклатура, номер) — для ручной отметки «отремонтирована» и т.п. */
export async function appendPartInstanceEventByKey(args: {
  nomenclatureId: string;
  serialNumber: string;
  eventType: string;
  visitId?: string | null;
  engineEntityId?: string | null;
  note?: string | null;
  actor: Actor;
}): Promise<void> {
  const rows = await db
    .select({ id: erpPartInstances.id })
    .from(erpPartInstances)
    .where(
      and(
        eq(erpPartInstances.nomenclatureId, String(args.nomenclatureId).trim()),
        isNull(erpPartInstances.deletedAt),
        sql`lower(${erpPartInstances.serialNumber}) = lower(${String(args.serialNumber).trim()})`,
      ),
    )
    .limit(1);
  const id = rows[0]?.id;
  if (!id) return;
  const ts = nowMs();
  await insertEvent({
    instanceId: String(id),
    eventType: args.eventType,
    visitId: args.visitId ?? null,
    engineEntityId: args.engineEntityId ?? null,
    note: args.note ?? null,
    payloadJson: null,
    actor: args.actor,
    ts,
  });
}
