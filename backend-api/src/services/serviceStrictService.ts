import { z } from 'zod';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { SyncTableName } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { directoryEngineBrands, directoryServices, entities, entityTypes } from '../database/schema.js';
import { recordSyncChanges } from './sync/syncChangeService.js';

/**
 * Серверная дверь записи услуг в строгую `directory_services` (трек B, B5a-2 подшаг 2b-1).
 * Образец — `contractStrictService`: полевой патч, запись напрямую в строгую таблицу со
 * `sync_status='pending'` (развозит публикатор словарей, ≤60 с), `entities`-строка публикуется
 * сразу. Ключ двери — id карточки услуги (`directory_services.id` = `entities.id`), а не id
 * номенклатуры: на проде строки номенклатуры услуг со ссылкой на карточку не связаны.
 *
 * Вне скоупа (остаётся в EAV): `attachments`, `photos`, `part_ids` — колонок под них в строгой
 * таблице нет. EAV-зеркало (`0166`) на этом шаге живо: клиентские писатели переводятся в 2b-2.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
type PublishActor = { id: string; username: string; role?: string };

const uuid = z.string().uuid();
const textOrNull = z.string().nullable().optional();

const servicePatchSchema = z.object({
  name: z.string().min(1).optional(),
  description: textOrNull,
  unit: textOrNull,
  price: z.number().nonnegative().nullable().optional(),
  engine_brand_ids: z.array(uuid).nullable().optional(),
});

const serviceCreateSchema = servicePatchSchema.extend({ id: uuid.optional(), name: z.string().min(1) });

const SERVICE_PATCH_KEYS = new Set(Object.keys(servicePatchSchema.shape));
const SERVICE_CREATE_KEYS = new Set(Object.keys(serviceCreateSchema.shape));

function rejectUnknown(input: Record<string, unknown>, known: Set<string>, what: string): string | null {
  const bad = Object.keys(input).filter((k) => !known.has(k));
  return bad.length > 0 ? `неизвестные поля ${what}: ${bad.join(', ')}` : null;
}

function nowMs(): number {
  return Date.now();
}

async function typeIdOf(code: string): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, code), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

/**
 * Канонический текст JSON — тот же, что кладёт зеркало (`::jsonb #>> '{}'`): иначе триггер
 * `mirror_directory_service_attr` увидит «изменение» на каждой правке и перепишет строку штормом.
 */
async function jsonbCanonicalText(value: unknown): Promise<string> {
  const res = await db.execute(sql`select ${JSON.stringify(value)}::jsonb #>> '{}' as t`);
  const rows = res.rows as Array<{ t: string }>;
  if (!rows[0]) throw new Error('jsonb normalize returned no rows');
  return String(rows[0].t);
}

function parseBrandIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

function toServiceRow(r: typeof directoryServices.$inferSelect): Record<string, unknown> {
  return {
    id: String(r.id),
    name: String(r.name),
    description: r.description ?? null,
    unit: r.unit ?? null,
    price: r.price == null ? null : Number(r.price),
    engine_brand_ids: parseBrandIds(r.engineBrandIdsJson),
    is_active: Boolean(r.isActive),
    created_at: Number(r.createdAt),
    updated_at: Number(r.updatedAt),
    deleted_at: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

async function findMissingBrandIds(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: directoryEngineBrands.id })
    .from(directoryEngineBrands)
    .where(and(inArray(directoryEngineBrands.id, ids as any), isNull(directoryEngineBrands.deletedAt)));
  const found = new Set(rows.map((r) => String(r.id)));
  return ids.filter((id) => !found.has(id));
}

/**
 * Дубль карточки — как на EAV-пути (`findDuplicateEntityId`): совпадают все поля карточки,
 * а не только имя. Пустое имя дублем не считается.
 */
async function findDuplicateServiceId(args: {
  id: string;
  name: string;
  description: string | null;
  unit: string | null;
  price: number | null;
  engineBrandIdsJson: string | null;
}): Promise<string | null> {
  const rows = await db
    .select({ id: directoryServices.id })
    .from(directoryServices)
    .where(
      and(
        eq(directoryServices.name, args.name),
        args.description == null ? isNull(directoryServices.description) : eq(directoryServices.description, args.description),
        args.unit == null ? isNull(directoryServices.unit) : eq(directoryServices.unit, args.unit),
        args.price == null ? isNull(directoryServices.price) : eq(directoryServices.price, args.price),
        args.engineBrandIdsJson == null
          ? isNull(directoryServices.engineBrandIdsJson)
          : eq(directoryServices.engineBrandIdsJson, args.engineBrandIdsJson),
        isNull(directoryServices.deletedAt),
        ne(directoryServices.id, args.id as any),
      ),
    )
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

async function publish(
  actor: PublishActor,
  table: SyncTableName,
  rowId: string,
  payload: Record<string, unknown>,
  ts: number,
): Promise<void> {
  await recordSyncChanges(
    { id: actor.id, username: actor.username, role: actor.role ?? 'admin' },
    [{ tableName: table, rowId, op: (payload as { deleted_at?: number | null }).deleted_at ? 'delete' : 'upsert', payload, ts }],
  );
}

/** Создать услугу: строгая строка + entities-строка (списки читают entities). */
export async function createServiceStrict(raw: unknown, actor: PublishActor): Promise<Result<{ row: Record<string, unknown> }>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей услуги' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, SERVICE_CREATE_KEYS, 'услуги');
  if (rejected) return { ok: false, error: rejected };
  const parsed = serviceCreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля услуги: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const patch = parsed.data;
  const id = patch.id ?? randomUUID();
  const brandIds = patch.engine_brand_ids ?? null;
  if (brandIds && brandIds.length > 0) {
    const missing = await findMissingBrandIds(brandIds);
    if (missing.length > 0) return { ok: false, error: `марки двигателей не найдены: ${missing.join(', ')}` };
  }
  const engineBrandIdsJson = brandIds ? await jsonbCanonicalText(brandIds) : null;
  const serviceTypeId = await typeIdOf('service');
  if (!serviceTypeId) return { ok: false, error: 'тип service не найден' };

  const existing = await db.select().from(directoryServices).where(eq(directoryServices.id, id as any)).limit(1);
  const cur = existing[0];
  if (cur && cur.deletedAt == null) return { ok: false, error: 'услуга с таким id уже есть' };
  const ts = nowMs();
  const description = patch.description ?? null;
  const unit = patch.unit ?? null;
  const price = patch.price ?? null;
  const dup = await findDuplicateServiceId({ id, name: patch.name, description, unit, price, engineBrandIdsJson });
  if (dup) return { ok: false, error: `Дубликат: уже существует объект ${dup}` };

  const [entityRow] = await db
    .insert(entities)
    .values({ id: id as any, typeId: serviceTypeId as any, createdAt: ts, updatedAt: ts, deletedAt: null, syncStatus: 'pending' } as any)
    .onConflictDoUpdate({
      target: entities.id,
      set: { typeId: serviceTypeId as any, updatedAt: ts, deletedAt: null, syncStatus: 'pending' },
    })
    .returning();
  await publish(
    actor,
    SyncTableName.Entities,
    id,
    { id, type_id: serviceTypeId, created_at: Number(entityRow?.createdAt ?? ts), updated_at: ts, deleted_at: null },
    ts,
  );

  const inserted = await db
    .insert(directoryServices)
    .values({
      id: id as any,
      name: patch.name,
      isActive: true,
      metadataJson: cur?.metadataJson ?? null,
      legacyServiceEntityId: cur?.legacyServiceEntityId ?? null,
      deprecatedAt: cur?.deprecatedAt ?? null,
      createdAt: cur ? Number(cur.createdAt) : ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      description,
      unit,
      price,
      engineBrandIdsJson,
    })
    .onConflictDoUpdate({
      target: directoryServices.id,
      set: {
        name: patch.name,
        isActive: true,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'pending',
        description,
        unit,
        price,
        engineBrandIdsJson,
      },
    })
    .returning();
  const row = inserted[0];
  if (!row) return { ok: false, error: 'не удалось создать услугу' };
  return { ok: true, row: toServiceRow(row) };
}

/** Полевой патч услуги: меняются только присланные поля, холостая запись не бампит. */
export async function patchServiceStrict(
  id: string,
  raw: unknown,
  _actor: PublishActor,
): Promise<Result<{ row: Record<string, unknown>; changed: boolean }>> {
  const serviceId = String(id ?? '').trim();
  if (!uuid.safeParse(serviceId).success) return { ok: false, error: 'неверный id услуги' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей услуги' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, SERVICE_PATCH_KEYS, 'услуги');
  if (rejected) return { ok: false, error: rejected };
  const parsed = servicePatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля услуги: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const patch = parsed.data;
  const existing = await db.select().from(directoryServices).where(eq(directoryServices.id, serviceId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'услуга не найдена' };

  let engineBrandIdsJson: string | null | undefined;
  if (patch.engine_brand_ids !== undefined) {
    if (patch.engine_brand_ids === null) {
      engineBrandIdsJson = null;
    } else {
      const missing = await findMissingBrandIds(patch.engine_brand_ids);
      if (missing.length > 0) return { ok: false, error: `марки двигателей не найдены: ${missing.join(', ')}` };
      engineBrandIdsJson = await jsonbCanonicalText(patch.engine_brand_ids);
    }
  }

  const nextName = patch.name ?? String(cur.name);
  const nextDescription = patch.description !== undefined ? (patch.description ?? null) : (cur.description ?? null);
  const nextUnit = patch.unit !== undefined ? (patch.unit ?? null) : (cur.unit ?? null);
  const nextPrice = patch.price !== undefined ? (patch.price ?? null) : (cur.price == null ? null : Number(cur.price));
  const nextBrands = engineBrandIdsJson !== undefined ? engineBrandIdsJson : (cur.engineBrandIdsJson ?? null);

  const set = {
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description ?? null } : {}),
    ...(patch.unit !== undefined ? { unit: patch.unit ?? null } : {}),
    ...(patch.price !== undefined ? { price: patch.price ?? null } : {}),
    ...(engineBrandIdsJson !== undefined ? { engineBrandIdsJson } : {}),
  };
  if (Object.keys(set).length === 0) return { ok: true, row: toServiceRow(cur), changed: false };

  const dup = await findDuplicateServiceId({
    id: serviceId,
    name: nextName,
    description: nextDescription,
    unit: nextUnit,
    price: nextPrice,
    engineBrandIdsJson: nextBrands,
  });
  if (dup) return { ok: false, error: `Дубликат: уже существует объект ${dup}` };

  const ts = nowMs();
  const updated = await db
    .update(directoryServices)
    .set({ ...set, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryServices.id, serviceId as any))
    .returning();
  const row = updated[0];
  if (!row) return { ok: false, error: 'не удалось сохранить услугу' };
  return { ok: true, row: toServiceRow(row), changed: true };
}

export async function getServiceStrict(id: string): Promise<Result<{ row: Record<string, unknown> }>> {
  const serviceId = String(id ?? '').trim();
  if (!uuid.safeParse(serviceId).success) return { ok: false, error: 'неверный id услуги' };
  const rows = await db.select().from(directoryServices).where(eq(directoryServices.id, serviceId as any)).limit(1);
  const row = rows[0];
  if (!row || row.deletedAt != null) return { ok: false, error: 'услуга не найдена' };
  return { ok: true, row: toServiceRow(row) };
}
