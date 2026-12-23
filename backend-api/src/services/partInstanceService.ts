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
  partInstanceKey,
  partInstanceStatusFromClassification,
  planPartInstanceCapture,
  planPartInstanceReceipt,
  toRepairFundInstanceClassification,
  type PartInstanceCaptureInput,
  type PartInstancePrior,
  type RepairFundInstanceClassification,
} from '@matricarmz/shared';

import { db } from '../database/db.js';
import { erpEngineVisits, erpPartInstanceEvents, erpPartInstances } from '../database/schema.js';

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
  actor: Actor;
}): Promise<Result<{ id: string; created: boolean; reused: boolean }>> {
  try {
    const nomenclatureId = String(args.nomenclatureId ?? '').trim();
    const serialNumber = String(args.serialNumber ?? '').trim();
    if (!nomenclatureId) return { ok: false, error: 'Не задана номенклатура' };
    if (!serialNumber) return { ok: false, error: 'Не задан серийный номер' };
    const key = partInstanceKey(nomenclatureId, serialNumber);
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
        location: args.location ?? null,
      },
    ]);
    const item = plan.items.find((i) => i.key === key);
    if (!item) return { ok: false, error: 'Некорректный ключ экземпляра' };
    if (item.action === 'conflict') return { ok: false, error: item.reason ?? 'Конфликт экземпляра' };
    if (item.action === 'noop' && item.existing) return { ok: true, id: item.existing.id, created: false, reused: true };

    const id = randomUUID();
    const ts = nowMs();
    const by = args.actor.username || 'system';
    await db.insert(erpPartInstances).values({
      id,
      nomenclatureId,
      serialNumber,
      partId: args.partId ?? null,
      partLabel: args.partLabel ?? null,
      sourceVisitId: args.sourceVisitId ?? null,
      sourceEngineEntityId: args.sourceEngineEntityId ?? null,
      classification: null,
      status: 'in_fund',
      location: args.location ?? 'repair_fund',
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
      payloadJson: JSON.stringify({ nomenclatureId, serialNumber, partId: args.partId ?? null, partLabel: args.partLabel ?? null }),
      actor: args.actor,
      ts,
    });
    return { ok: true, id, created: true, reused: false };
  } catch (e) {
    const msg = String(e);
    if (msg.includes('erp_part_instances_nomenclature_serial_uq')) return { ok: false, error: 'Экземпляр с таким номером уже есть' };
    return { ok: false, error: msg };
  }
}

/** Поиск экземпляров: по серийному номеру (глобально, без указания детали) и фильтрам. */
export async function listPartInstances(args: {
  query?: string | null;
  nomenclatureId?: string | null;
  status?: string | null;
  limit?: number;
} = {}): Promise<Result<{ rows: Array<typeof erpPartInstances.$inferSelect> }>> {
  try {
    const conds = [isNull(erpPartInstances.deletedAt)];
    if (args.nomenclatureId) conds.push(eq(erpPartInstances.nomenclatureId, String(args.nomenclatureId).trim()));
    if (args.status) conds.push(eq(erpPartInstances.status, String(args.status).trim()));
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