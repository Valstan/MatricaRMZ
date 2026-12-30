import { randomUUID } from 'node:crypto';

import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { SyncTableName } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { directoryCategories, entities, entityTypes } from '../database/schema.js';
import { recordSyncChanges } from './sync/syncChangeService.js';

/**
 * Серверная дверь категорий (трек B, B5d): строгая directory_categories, pull-only синк.
 * Строка пишется со sync_status='pending' и уезжает парку публикатором словарей; entities-
 * строка (id тот же) публикуется сразу — на неё опираются входящие ссылки и старые списки.
 * EAV-коды category (name/parent_id) заморожены; пустое имя допустимо: UI создаёт запись
 * без названия и заполняет его следующим сохранением.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
type PublishActor = { id: string; username: string; role?: string };

const uuid = z.string().uuid();
const categoryCreateSchema = z.object({
  name: z.string().max(500).optional(),
  parentId: uuid.nullable().optional(),
});
const categoryPatchSchema = z.object({
  name: z.string().max(500).optional(),
  parentId: uuid.nullable().optional(),
});

function nowMs(): number {
  return Date.now();
}

function toCategoryRow(r: typeof directoryCategories.$inferSelect) {
  return {
    id: String(r.id),
    name: String(r.name),
    parentId: r.parentId == null ? null : String(r.parentId),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

async function categoryTypeId(): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'category'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

function rejectUnknown(input: Record<string, unknown>, known: Set<string>, what: string): string | null {
  const bad = Object.keys(input).filter((k) => !known.has(k));
  return bad.length > 0 ? `неизвестные поля ${what}: ${bad.join(', ')}` : null;
}

const CREATE_KEYS = new Set(Object.keys(categoryCreateSchema.shape));
const PATCH_KEYS = new Set(Object.keys(categoryPatchSchema.shape));

async function parentError(id: string | null, parentId: string | null): Promise<string | null> {
  if (!parentId) return null;
  if (id && parentId === id) return 'категория не может быть родителем сама себе';
  let cur: string | null = parentId;
  for (let depth = 0; cur && depth < 1000; depth += 1) {
    const rows: Array<{ id: string; parentId: string | null; deletedAt: number | null }> = await db
      .select({ id: directoryCategories.id, parentId: directoryCategories.parentId, deletedAt: directoryCategories.deletedAt })
      .from(directoryCategories)
      .where(eq(directoryCategories.id, cur as any))
      .limit(1);
    const row = rows[0];
    if (!row || row.deletedAt != null) return 'родительская категория не найдена';
    if (id && String(row.id) === id) return 'категория не может быть вложена сама в себя';
    cur = row.parentId == null ? null : String(row.parentId);
  }
  return null;
}

export async function createDirectoryCategory(
  raw: unknown,
  actor: PublishActor,
): Promise<Result<{ row: ReturnType<typeof toCategoryRow> }>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей категории' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, CREATE_KEYS, 'категории');
  if (rejected) return { ok: false, error: rejected };
  const parsed = categoryCreateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля категории: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const parentId = parsed.data.parentId ?? null;
  const parentErr = await parentError(null, parentId);
  if (parentErr) return { ok: false, error: parentErr };
  const typeId = await categoryTypeId();
  if (!typeId) return { ok: false, error: 'тип category не найден' };

  const id = randomUUID();
  const ts = nowMs();
  const name = parsed.data.name ?? '';
  const [entityRow] = await db
    .insert(entities)
    .values({ id: id as any, typeId: typeId as any, createdAt: ts, updatedAt: ts, deletedAt: null, syncStatus: 'pending' } as any)
    .returning();
  await recordSyncChanges(actor, [
    {
      tableName: SyncTableName.Entities,
      rowId: id,
      op: 'upsert',
      payload: { id, type_id: typeId, created_at: Number(entityRow?.createdAt ?? ts), updated_at: ts, deleted_at: null },
      ts,
    },
  ]);
  const [row] = await db
    .insert(directoryCategories)
    .values({ id: id as any, name, parentId: parentId as any, createdAt: ts, updatedAt: ts, deletedAt: null, syncStatus: 'pending' })
    .returning();
  if (!row) return { ok: false, error: 'не удалось создать категорию' };
  return { ok: true, row: toCategoryRow(row) };
}

export async function getDirectoryCategory(id: string): Promise<Result<{ row: ReturnType<typeof toCategoryRow> }>> {
  const categoryId = String(id ?? '').trim();
  if (!uuid.safeParse(categoryId).success) return { ok: false, error: 'неверный id категории' };
  const rows = await db.select().from(directoryCategories).where(eq(directoryCategories.id, categoryId as any)).limit(1);
  const row = rows[0];
  if (!row || row.deletedAt != null) return { ok: false, error: 'категория не найдена' };
  return { ok: true, row: toCategoryRow(row) };
}

export async function patchDirectoryCategory(
  id: string,
  raw: unknown,
  _actor: PublishActor,
): Promise<Result<{ row: ReturnType<typeof toCategoryRow>; changed: boolean }>> {
  const categoryId = String(id ?? '').trim();
  if (!uuid.safeParse(categoryId).success) return { ok: false, error: 'неверный id категории' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей категории' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, PATCH_KEYS, 'категории');
  if (rejected) return { ok: false, error: rejected };
  const parsed = categoryPatchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля категории: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const existing = await db.select().from(directoryCategories).where(eq(directoryCategories.id, categoryId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'категория не найдена' };

  const set: { name?: string; parentId?: string | null } = {};
  if (parsed.data.name !== undefined && parsed.data.name !== cur.name) set.name = parsed.data.name;
  if (parsed.data.parentId !== undefined) {
    const nextParent = parsed.data.parentId ?? null;
    const curParent = cur.parentId == null ? null : String(cur.parentId);
    if (nextParent !== curParent) {
      const parentErr = await parentError(categoryId, nextParent);
      if (parentErr) return { ok: false, error: parentErr };
      set.parentId = nextParent;
    }
  }
  if (Object.keys(set).length === 0) return { ok: true, row: toCategoryRow(cur), changed: false };

  const ts = Math.max(nowMs(), Number(cur.updatedAt) + 1);
  const [updated] = await db
    .update(directoryCategories)
    .set({ ...set, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryCategories.id, categoryId as any))
    .returning();
  if (!updated) return { ok: false, error: 'не удалось сохранить категорию' };
  return { ok: true, row: toCategoryRow(updated), changed: true };
}

export async function deleteDirectoryCategory(
  id: string,
  _actor: PublishActor,
): Promise<Result<{ row: ReturnType<typeof toCategoryRow> }>> {
  const categoryId = String(id ?? '').trim();
  if (!uuid.safeParse(categoryId).success) return { ok: false, error: 'неверный id категории' };
  const existing = await db.select().from(directoryCategories).where(eq(directoryCategories.id, categoryId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'категория не найдена' };
  const ts = Math.max(nowMs(), Number(cur.updatedAt) + 1);
  const [updated] = await db
    .update(directoryCategories)
    .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryCategories.id, categoryId as any))
    .returning();
  if (!updated) return { ok: false, error: 'не удалось удалить категорию' };
  return { ok: true, row: toCategoryRow(updated) };
}
