import { and, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { EntityDetails, EntityListItem } from '@matricarmz/shared';

import type { IpcContext } from '../ipc/ipcContext.js';
import { directoryCategories, entities, entityTypes } from '../database/schema.js';
import { httpAuthed } from './httpClient.js';
import { httpFailureText } from './httpFailureText.js';

/**
 * Клиентская половина B5d для категорий: локальная реплика directory_categories
 * читается вместо EAV-сущностей category, а запись идёт серверной дверью /categories
 * с write-through в реплику (как у складских справочников из B5b-2).
 */

export type CategoryDoorRow = {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

type DoorResult = { ok: true; row: CategoryDoorRow; changed?: boolean } | { ok: false; error: string };

export async function categoryTypeId(db: BetterSQLite3Database): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'category'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

export async function isCategoryTypeId(db: BetterSQLite3Database, typeId: string): Promise<boolean> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.id, String(typeId)), eq(entityTypes.code, 'category'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return !!rows[0];
}

async function findCategoryRow(db: BetterSQLite3Database, id: string) {
  const rows = await db.select().from(directoryCategories).where(eq(directoryCategories.id, String(id))).limit(1);
  return rows[0] ?? null;
}

export async function isCategoryEntity(db: BetterSQLite3Database, entityId: string): Promise<boolean> {
  if (await findCategoryRow(db, entityId)) return true;
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .where(and(eq(entities.id, String(entityId)), eq(entityTypes.code, 'category'), isNull(entities.deletedAt)))
    .limit(1);
  return !!rows[0];
}

export async function listCategoriesReplica(db: BetterSQLite3Database, entityTypeId: string): Promise<EntityListItem[]> {
  const rows = await db
    .select()
    .from(directoryCategories)
    .where(isNull(directoryCategories.deletedAt))
    .limit(2000);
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

export async function listCategoriesWithAttrsReplica(
  db: BetterSQLite3Database,
): Promise<Array<{ id: string; updatedAt: number; attributes: Record<string, unknown> }>> {
  const rows = await db
    .select()
    .from(directoryCategories)
    .where(isNull(directoryCategories.deletedAt))
    .limit(5000);
  return rows.map((r) => ({
    id: String(r.id),
    updatedAt: Number(r.updatedAt),
    attributes: { name: String(r.name ?? ''), parent_id: r.parentId == null ? null : String(r.parentId) },
  }));
}

export async function getCategoryDetailsReplica(
  db: BetterSQLite3Database,
  entityId: string,
  fallbackTypeId?: string,
): Promise<EntityDetails | null> {
  const row = await findCategoryRow(db, entityId);
  if (!row) return null;
  const typeId = (await categoryTypeId(db)) ?? fallbackTypeId ?? '';
  return {
    id: String(row.id),
    typeId,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    deletedAt: row.deletedAt == null ? null : Number(row.deletedAt),
    syncStatus: String(row.syncStatus),
    attributes: {
      name: String(row.name ?? ''),
      parent_id: row.parentId == null ? null : String(row.parentId),
    },
  };
}

function toDoorRow(raw: unknown): CategoryDoorRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.id) return null;
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    parentId: r.parentId == null ? null : String(r.parentId),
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
  const payload = r.json as { ok?: boolean; row?: unknown; changed?: boolean; error?: string } | undefined;
  const row = toDoorRow(payload?.row);
  if (!payload?.ok || !row) return { ok: false, error: payload?.error ?? 'сервер не вернул категорию' };
  return { ok: true, row, ...(payload.changed !== undefined ? { changed: payload.changed } : {}) };
}

export async function upsertCategoryReplica(
  db: BetterSQLite3Database,
  row: CategoryDoorRow,
  entityTypeId?: string | null,
): Promise<void> {
  await db
    .insert(directoryCategories)
    .values({
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastServerSeq: null,
      deletedAt: row.deletedAt,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: directoryCategories.id,
      set: {
        name: row.name,
        parentId: row.parentId,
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

export async function createCategoryViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  input: { name?: string },
  entityTypeId: string,
): Promise<DoorResult> {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name;
  const r = await postDoor(ctx, '/categories', body);
  if (r.ok) await upsertCategoryReplica(db, r.row, entityTypeId);
  return r;
}

export async function patchCategoryViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  id: string,
  patch: { name?: string; parentId?: string | null },
): Promise<DoorResult> {
  const r = await postDoor(ctx, `/categories/${encodeURIComponent(id)}/patch`, patch);
  if (r.ok) await upsertCategoryReplica(db, r.row);
  return r;
}

export async function deleteCategoryViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  id: string,
): Promise<DoorResult> {
  const r = await postDoor(ctx, `/categories/${encodeURIComponent(id)}/delete`, {});
  if (r.ok) await upsertCategoryReplica(db, r.row);
  return r;
}
