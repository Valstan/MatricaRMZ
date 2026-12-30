import { randomUUID } from 'node:crypto';

import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { SyncTableName } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { directoryPositions, entities, entityTypes } from '../database/schema.js';
import { recordSyncChanges } from './sync/syncChangeService.js';

/**
 * Серверная дверь должностей (трек B, B5d): строгая directory_positions, pull-only синк.
 * Строка пишется со sync_status='pending' и уезжает парку публикатором словарей.
 * Создание доступно не только masterdata.edit: карточка сотрудника заводит должность
 * по узким правам employees.create / employees.position.edit (решение 03.11.2026).
 * EAV-коды position_ref (name/category) заморожены; пустое имя допустимо для UI-создания.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
type PublishActor = { id: string; username: string; role?: string };

const uuid = z.string().uuid();
const createSchema = z.object({
  name: z.string().max(500).optional(),
  category: z.string().max(500).nullable().optional(),
});
const patchSchema = z.object({
  name: z.string().max(500).optional(),
  category: z.string().max(500).nullable().optional(),
});

function nowMs(): number {
  return Date.now();
}

function normalizePositionKey(value: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ');
}

async function positionTypeId(): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'position_ref'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

function toPositionRow(r: typeof directoryPositions.$inferSelect) {
  return {
    id: String(r.id),
    name: String(r.name),
    category: r.category == null ? null : String(r.category),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

function rejectUnknown(input: Record<string, unknown>, known: Set<string>, what: string): string | null {
  const bad = Object.keys(input).filter((k) => !known.has(k));
  return bad.length > 0 ? `неизвестные поля ${what}: ${bad.join(', ')}` : null;
}

const CREATE_KEYS = new Set(Object.keys(createSchema.shape));
const PATCH_KEYS = new Set(Object.keys(patchSchema.shape));

export async function createDirectoryPosition(
  raw: unknown,
  actor: PublishActor,
): Promise<Result<{ row: ReturnType<typeof toPositionRow>; existing: boolean }>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей должности' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, CREATE_KEYS, 'должности');
  if (rejected) return { ok: false, error: rejected };
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля должности: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const name = parsed.data.name ?? '';
  const key = normalizePositionKey(name);
  if (key) {
    const rows = await db.select().from(directoryPositions).where(isNull(directoryPositions.deletedAt)).limit(5000);
    const hit = rows.find((r) => normalizePositionKey(String(r.name)) === key);
    if (hit) return { ok: true, row: toPositionRow(hit), existing: true };
  }
  const typeId = await positionTypeId();
  if (!typeId) return { ok: false, error: 'тип position_ref не найден' };
  const id = randomUUID();
  const ts = nowMs();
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
    .insert(directoryPositions)
    .values({
      id: id as any,
      name,
      category: parsed.data.category ?? null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    })
    .returning();
  if (!row) return { ok: false, error: 'не удалось создать должность' };
  return { ok: true, row: toPositionRow(row), existing: false };
}

export async function getDirectoryPosition(id: string): Promise<Result<{ row: ReturnType<typeof toPositionRow> }>> {
  const positionId = String(id ?? '').trim();
  if (!uuid.safeParse(positionId).success) return { ok: false, error: 'неверный id должности' };
  const rows = await db.select().from(directoryPositions).where(eq(directoryPositions.id, positionId as any)).limit(1);
  const row = rows[0];
  if (!row || row.deletedAt != null) return { ok: false, error: 'должность не найдена' };
  return { ok: true, row: toPositionRow(row) };
}

export async function patchDirectoryPosition(
  id: string,
  raw: unknown,
): Promise<Result<{ row: ReturnType<typeof toPositionRow>; changed: boolean }>> {
  const positionId = String(id ?? '').trim();
  if (!uuid.safeParse(positionId).success) return { ok: false, error: 'неверный id должности' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей должности' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, PATCH_KEYS, 'должности');
  if (rejected) return { ok: false, error: rejected };
  const parsed = patchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля должности: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const existing = await db.select().from(directoryPositions).where(eq(directoryPositions.id, positionId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'должность не найдена' };
  const set: { name?: string; category?: string | null } = {};
  if (parsed.data.name !== undefined && parsed.data.name !== cur.name) set.name = parsed.data.name;
  if (parsed.data.category !== undefined) {
    const next = parsed.data.category ?? null;
    const curCategory = cur.category == null ? null : String(cur.category);
    if (next !== curCategory) set.category = next;
  }
  if (Object.keys(set).length === 0) return { ok: true, row: toPositionRow(cur), changed: false };
  const ts = Math.max(nowMs(), Number(cur.updatedAt) + 1);
  const [updated] = await db
    .update(directoryPositions)
    .set({ ...set, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryPositions.id, positionId as any))
    .returning();
  if (!updated) return { ok: false, error: 'не удалось сохранить должность' };
  return { ok: true, row: toPositionRow(updated), changed: true };
}

export async function deleteDirectoryPosition(id: string): Promise<Result<{ row: ReturnType<typeof toPositionRow> }>> {
  const positionId = String(id ?? '').trim();
  if (!uuid.safeParse(positionId).success) return { ok: false, error: 'неверный id должности' };
  const existing = await db.select().from(directoryPositions).where(eq(directoryPositions.id, positionId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'должность не найдена' };
  const ts = Math.max(nowMs(), Number(cur.updatedAt) + 1);
  const [updated] = await db
    .update(directoryPositions)
    .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryPositions.id, positionId as any))
    .returning();
  if (!updated) return { ok: false, error: 'не удалось удалить должность' };
  return { ok: true, row: toPositionRow(updated) };
}
