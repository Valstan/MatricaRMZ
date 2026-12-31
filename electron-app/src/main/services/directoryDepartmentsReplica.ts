import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { EntityDetails, EntityListItem } from '@matricarmz/shared';

import type { IpcContext } from '../ipc/ipcContext.js';
import { attributeDefs, attributeValues, directoryDepartments, entities, entityTypes } from '../database/schema.js';
import { httpAuthed } from './httpClient.js';
import { httpFailureText } from './httpFailureText.js';

/**
 * Клиентская половина B5d для подразделений: реплика directory_departments читается
 * вместо EAV-сущностей department, запись идёт дверью /departments с write-through.
 * Вложения (EAV `attachments`) серверная таблица не хранит — дочитываем их из EAV.
 */

export type DepartmentDoorRow = {
  id: string;
  name: string;
  code: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

type DoorResult = { ok: true; row: DepartmentDoorRow; existing?: boolean; changed?: boolean } | { ok: false; error: string };

const DEPARTMENT_CORE_CODES = new Set(['name', 'code']);

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function departmentTypeId(db: BetterSQLite3Database): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'department'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

export async function isDepartmentTypeId(db: BetterSQLite3Database, typeId: string): Promise<boolean> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.id, String(typeId)), eq(entityTypes.code, 'department'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return !!rows[0];
}

async function findDepartmentRow(db: BetterSQLite3Database, id: string) {
  const rows = await db.select().from(directoryDepartments).where(eq(directoryDepartments.id, String(id))).limit(1);
  return rows[0] ?? null;
}

export async function isDepartmentEntity(db: BetterSQLite3Database, entityId: string): Promise<boolean> {
  if (await findDepartmentRow(db, entityId)) return true;
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .where(and(eq(entities.id, String(entityId)), eq(entityTypes.code, 'department'), isNull(entities.deletedAt)))
    .limit(1);
  return !!rows[0];
}

/** EAV-остатки подразделения (вложения): серверная таблица их не хранит. */
async function loadDepartmentExtras(db: BetterSQLite3Database, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (ids.length === 0) return out;
  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .innerJoin(entityTypes, eq(entityTypes.id, attributeDefs.entityTypeId))
    .where(and(eq(entityTypes.code, 'department'), isNull(attributeDefs.deletedAt), isNull(entityTypes.deletedAt)))
    .limit(500);
  const extraDefIds = defs.filter((d) => !DEPARTMENT_CORE_CODES.has(String(d.code))).map((d) => String(d.id));
  if (extraDefIds.length === 0) return out;
  const codeByDefId = new Map(defs.map((d) => [String(d.id), String(d.code)]));
  const values = await db
    .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(inArray(attributeValues.entityId, ids), inArray(attributeValues.attributeDefId, extraDefIds), isNull(attributeValues.deletedAt)))
    .limit(20_000);
  for (const v of values) {
    const code = codeByDefId.get(String(v.attributeDefId));
    if (!code || v.valueJson == null) continue;
    const attrs = out.get(String(v.entityId)) ?? {};
    attrs[code] = safeJsonParse(String(v.valueJson));
    out.set(String(v.entityId), attrs);
  }
  return out;
}

export async function listDepartmentsReplica(db: BetterSQLite3Database, entityTypeId: string): Promise<EntityListItem[]> {
  const rows = await db.select().from(directoryDepartments).where(isNull(directoryDepartments.deletedAt)).limit(2000);
  return rows
    .map((r): EntityListItem => {
      const name = String(r.name ?? '');
      return {
        id: String(r.id),
        typeId: entityTypeId,
        updatedAt: Number(r.updatedAt),
        syncStatus: String(r.syncStatus),
        ...(name.trim() ? { displayName: name } : {}),
        ...(name.trim() ? { searchText: name } : {}),
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listDepartmentsWithAttrsReplica(
  db: BetterSQLite3Database,
): Promise<Array<{ id: string; updatedAt: number; attributes: Record<string, unknown> }>> {
  const rows = await db.select().from(directoryDepartments).where(isNull(directoryDepartments.deletedAt)).limit(5000);
  const extras = await loadDepartmentExtras(db, rows.map((r) => String(r.id)));
  return rows.map((r) => ({
    id: String(r.id),
    updatedAt: Number(r.updatedAt),
    attributes: {
      name: String(r.name ?? ''),
      code: r.code == null ? null : String(r.code),
      ...(extras.get(String(r.id)) ?? {}),
    },
  }));
}

export async function getDepartmentDetailsReplica(
  db: BetterSQLite3Database,
  entityId: string,
  fallbackTypeId?: string,
): Promise<EntityDetails | null> {
  const row = await findDepartmentRow(db, entityId);
  if (!row) return null;
  const typeId = (await departmentTypeId(db)) ?? fallbackTypeId ?? '';
  const extras = await loadDepartmentExtras(db, [String(row.id)]);
  return {
    id: String(row.id),
    typeId,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    deletedAt: row.deletedAt == null ? null : Number(row.deletedAt),
    syncStatus: String(row.syncStatus),
    attributes: {
      name: String(row.name ?? ''),
      code: row.code == null ? null : String(row.code),
      ...(extras.get(String(row.id)) ?? {}),
    },
  };
}

function toDoorRow(raw: unknown): DepartmentDoorRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.id) return null;
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    code: r.code == null ? null : String(r.code),
    createdAt: Number(r.createdAt ?? Date.now()),
    updatedAt: Number(r.updatedAt ?? Date.now()),
    deletedAt: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

async function postDoor(ctx: IpcContext, path: string, body: Record<string, unknown>): Promise<DoorResult> {
  const r = await httpAuthed(ctx.sysDb, ctx.mgr.getApiBaseUrl(), path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) return { ok: false, error: httpFailureText(r) };
  const payload = r.json as { ok?: boolean; row?: unknown; existing?: boolean; changed?: boolean; error?: string } | undefined;
  const row = toDoorRow(payload?.row);
  if (!payload?.ok || !row) return { ok: false, error: payload?.error ?? 'сервер не вернул подразделение' };
  return {
    ok: true,
    row,
    ...(payload.existing !== undefined ? { existing: payload.existing === true } : {}),
    ...(payload.changed !== undefined ? { changed: payload.changed === true } : {}),
  };
}

export async function upsertDepartmentReplica(
  db: BetterSQLite3Database,
  row: DepartmentDoorRow,
  entityTypeId?: string | null,
): Promise<void> {
  await db
    .insert(directoryDepartments)
    .values({
      id: row.id,
      name: row.name,
      code: row.code,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastServerSeq: null,
      deletedAt: row.deletedAt,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: directoryDepartments.id,
      set: {
        name: row.name,
        code: row.code,
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
        syncStatus: 'synced',
      },
    });
  if (entityTypeId) {
    await db
      .insert(entities)
      .values({
        id: row.id,
        typeId: entityTypeId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
        syncStatus: 'synced',
      })
      .onConflictDoUpdate({
        target: entities.id,
        set: { typeId: entityTypeId, updatedAt: row.updatedAt, deletedAt: row.deletedAt, syncStatus: 'synced' },
      });
  }
}

export async function createDepartmentViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  input: { name?: string },
  entityTypeId?: string | null,
): Promise<DoorResult> {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name;
  const r = await postDoor(ctx, '/departments', body);
  if (r.ok) await upsertDepartmentReplica(db, r.row, entityTypeId);
  return r;
}

export async function patchDepartmentViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  id: string,
  patch: { name?: string; code?: string | null },
): Promise<DoorResult> {
  const r = await postDoor(ctx, `/departments/${encodeURIComponent(id)}/patch`, patch);
  if (r.ok) await upsertDepartmentReplica(db, r.row);
  return r;
}

export async function deleteDepartmentViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  id: string,
): Promise<DoorResult> {
  const r = await postDoor(ctx, `/departments/${encodeURIComponent(id)}/delete`, {});
  if (r.ok) await upsertDepartmentReplica(db, r.row);
  return r;
}

export async function getDepartmentNamesByIdReplica(db: BetterSQLite3Database, ids: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(ids.map((id) => String(id)).filter(Boolean)));
  if (unique.length === 0) return {};
  const rows = await db
    .select({ id: directoryDepartments.id, name: directoryDepartments.name })
    .from(directoryDepartments)
    .where(and(inArray(directoryDepartments.id, unique), isNull(directoryDepartments.deletedAt)))
    .limit(20_000);
  return rows.reduce<Record<string, string>>((acc, r) => {
    const name = String(r.name ?? '').trim();
    if (name) acc[String(r.id)] = name;
    return acc;
  }, {});
}
