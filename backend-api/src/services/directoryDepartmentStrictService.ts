import { randomUUID } from 'node:crypto';

import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { SyncTableName } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { directoryDepartments, entities, entityTypes } from '../database/schema.js';
import { recordSyncChanges } from './sync/syncChangeService.js';

/**
 * Серверная дверь подразделений (трек B, B5d): строгая directory_departments, pull-only синк.
 * Строка пишется со sync_status='pending' и уезжает парку публикатором словарей.
 * EAV-коды department (name/code) заморожены; вложения остаются в EAV.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
type PublishActor = { id: string; username: string; role?: string };

const uuid = z.string().uuid();
const createSchema = z.object({
  name: z.string().max(500).optional(),
  code: z.string().max(200).nullable().optional(),
});
const patchSchema = z.object({
  name: z.string().max(500).optional(),
  code: z.string().max(200).nullable().optional(),
});

function nowMs(): number {
  return Date.now();
}

function normalizeDepartmentKey(value: string): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ');
}

async function departmentTypeId(): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'department'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

function toDepartmentRow(r: typeof directoryDepartments.$inferSelect) {
  return {
    id: String(r.id),
    name: String(r.name),
    code: r.code == null ? null : String(r.code),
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

export async function createDirectoryDepartment(
  raw: unknown,
  actor: PublishActor,
): Promise<Result<{ row: ReturnType<typeof toDepartmentRow>; existing: boolean }>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей подразделения' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, CREATE_KEYS, 'подразделения');
  if (rejected) return { ok: false, error: rejected };
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля подразделения: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const name = parsed.data.name ?? '';
  const key = normalizeDepartmentKey(name);
  if (key) {
    const rows = await db.select().from(directoryDepartments).where(isNull(directoryDepartments.deletedAt)).limit(5000);
    const hit = rows.find((r) => normalizeDepartmentKey(String(r.name)) === key);
    if (hit) return { ok: true, row: toDepartmentRow(hit), existing: true };
  }
  const typeId = await departmentTypeId();
  if (!typeId) return { ok: false, error: 'тип department не найден' };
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
    .insert(directoryDepartments)
    .values({
      id: id as any,
      name,
      code: parsed.data.code ?? null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    })
    .returning();
  if (!row) return { ok: false, error: 'не удалось создать подразделение' };
  return { ok: true, row: toDepartmentRow(row), existing: false };
}

export async function getDirectoryDepartment(id: string): Promise<Result<{ row: ReturnType<typeof toDepartmentRow> }>> {
  const departmentId = String(id ?? '').trim();
  if (!uuid.safeParse(departmentId).success) return { ok: false, error: 'неверный id подразделения' };
  const rows = await db.select().from(directoryDepartments).where(eq(directoryDepartments.id, departmentId as any)).limit(1);
  const row = rows[0];
  if (!row || row.deletedAt != null) return { ok: false, error: 'подразделение не найдено' };
  return { ok: true, row: toDepartmentRow(row) };
}

export async function patchDirectoryDepartment(
  id: string,
  raw: unknown,
): Promise<Result<{ row: ReturnType<typeof toDepartmentRow>; changed: boolean }>> {
  const departmentId = String(id ?? '').trim();
  if (!uuid.safeParse(departmentId).success) return { ok: false, error: 'неверный id подразделения' };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'ожидался объект полей подразделения' };
  const input = raw as Record<string, unknown>;
  const rejected = rejectUnknown(input, PATCH_KEYS, 'подразделения');
  if (rejected) return { ok: false, error: rejected };
  const parsed = patchSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `неверные поля подразделения: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}` };
  const existing = await db.select().from(directoryDepartments).where(eq(directoryDepartments.id, departmentId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'подразделение не найдено' };
  const set: { name?: string; code?: string | null } = {};
  if (parsed.data.name !== undefined && parsed.data.name !== cur.name) set.name = parsed.data.name;
  if (parsed.data.code !== undefined) {
    const next = parsed.data.code ?? null;
    const curCode = cur.code == null ? null : String(cur.code);
    if (next !== curCode) set.code = next;
  }
  if (Object.keys(set).length === 0) return { ok: true, row: toDepartmentRow(cur), changed: false };
  const ts = Math.max(nowMs(), Number(cur.updatedAt) + 1);
  const [updated] = await db
    .update(directoryDepartments)
    .set({ ...set, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryDepartments.id, departmentId as any))
    .returning();
  if (!updated) return { ok: false, error: 'не удалось сохранить подразделение' };
  return { ok: true, row: toDepartmentRow(updated), changed: true };
}

export async function deleteDirectoryDepartment(id: string): Promise<Result<{ row: ReturnType<typeof toDepartmentRow> }>> {
  const departmentId = String(id ?? '').trim();
  if (!uuid.safeParse(departmentId).success) return { ok: false, error: 'неверный id подразделения' };
  const existing = await db.select().from(directoryDepartments).where(eq(directoryDepartments.id, departmentId as any)).limit(1);
  const cur = existing[0];
  if (!cur || cur.deletedAt != null) return { ok: false, error: 'подразделение не найдено' };
  const ts = Math.max(nowMs(), Number(cur.updatedAt) + 1);
  const [updated] = await db
    .update(directoryDepartments)
    .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(directoryDepartments.id, departmentId as any))
    .returning();
  if (!updated) return { ok: false, error: 'не удалось удалить подразделение' };
  return { ok: true, row: toDepartmentRow(updated) };
}
