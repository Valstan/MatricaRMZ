import { and, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { EntityDetails, EntityListItem } from '@matricarmz/shared';

import type { IpcContext } from '../ipc/ipcContext.js';
import { directoryPositions, entities, entityTypes } from '../database/schema.js';
import { httpAuthed } from './httpClient.js';
import { httpFailureText } from './httpFailureText.js';

/**
 * Клиентская половина B5d для должностей: реплика directory_positions читается вместо
 * EAV-сущностей position_ref, запись идёт дверью /positions с write-through в реплику.
 */

export type PositionDoorRow = {
  id: string;
  name: string;
  category: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};

type DoorResult = { ok: true; row: PositionDoorRow; existing?: boolean; changed?: boolean } | { ok: false; error: string };

export async function positionTypeId(db: BetterSQLite3Database): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'position_ref'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

export async function isPositionTypeId(db: BetterSQLite3Database, typeId: string): Promise<boolean> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.id, String(typeId)), eq(entityTypes.code, 'position_ref'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return !!rows[0];
}

async function findPositionRow(db: BetterSQLite3Database, id: string) {
  const rows = await db.select().from(directoryPositions).where(eq(directoryPositions.id, String(id))).limit(1);
  return rows[0] ?? null;
}

export async function isPositionEntity(db: BetterSQLite3Database, entityId: string): Promise<boolean> {
  if (await findPositionRow(db, entityId)) return true;
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .where(and(eq(entities.id, String(entityId)), eq(entityTypes.code, 'position_ref'), isNull(entities.deletedAt)))
    .limit(1);
  return !!rows[0];
}

export async function listPositionsReplica(db: BetterSQLite3Database, entityTypeId: string): Promise<EntityListItem[]> {
  const rows = await db.select().from(directoryPositions).where(isNull(directoryPositions.deletedAt)).limit(2000);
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

export async function listPositionsWithAttrsReplica(
  db: BetterSQLite3Database,
): Promise<Array<{ id: string; updatedAt: number; attributes: Record<string, unknown> }>> {
  const rows = await db.select().from(directoryPositions).where(isNull(directoryPositions.deletedAt)).limit(5000);
  return rows.map((r) => ({
    id: String(r.id),
    updatedAt: Number(r.updatedAt),
    attributes: { name: String(r.name ?? ''), category: r.category == null ? null : String(r.category) },
  }));
}

export async function getPositionDetailsReplica(
  db: BetterSQLite3Database,
  entityId: string,
  fallbackTypeId?: string,
): Promise<EntityDetails | null> {
  const row = await findPositionRow(db, entityId);
  if (!row) return null;
  const typeId = (await positionTypeId(db)) ?? fallbackTypeId ?? '';
  return {
    id: String(row.id),
    typeId,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    deletedAt: row.deletedAt == null ? null : Number(row.deletedAt),
    syncStatus: String(row.syncStatus),
    attributes: { name: String(row.name ?? ''), category: row.category == null ? null : String(row.category) },
  };
}

function toDoorRow(raw: unknown): PositionDoorRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.id) return null;
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    category: r.category == null ? null : String(r.category),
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
  if (!payload?.ok || !row) return { ok: false, error: payload?.error ?? 'сервер не вернул должность' };
  return {
    ok: true,
    row,
    ...(payload.existing !== undefined ? { existing: payload.existing === true } : {}),
    ...(payload.changed !== undefined ? { changed: payload.changed } : {}),
  };
}

export async function upsertPositionReplica(
  db: BetterSQLite3Database,
  row: PositionDoorRow,
  entityTypeId?: string | null,
): Promise<void> {
  await db
    .insert(directoryPositions)
    .values({
      id: row.id,
      name: row.name,
      category: row.category,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastServerSeq: null,
      deletedAt: row.deletedAt,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: directoryPositions.id,
      set: {
        name: row.name,
        category: row.category,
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

export async function createPositionViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  input: { name?: string; category?: string | null },
  entityTypeId?: string | null,
): Promise<DoorResult> {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name;
  if (input.category !== undefined) body.category = input.category;
  const r = await postDoor(ctx, '/positions', body);
  if (r.ok) await upsertPositionReplica(db, r.row, entityTypeId);
  return r;
}

export async function patchPositionViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  id: string,
  patch: { name?: string; category?: string | null },
): Promise<DoorResult> {
  const r = await postDoor(ctx, `/positions/${encodeURIComponent(id)}/patch`, patch);
  if (r.ok) await upsertPositionReplica(db, r.row);
  return r;
}

export async function deletePositionViaDoor(
  ctx: IpcContext,
  db: BetterSQLite3Database,
  id: string,
): Promise<DoorResult> {
  const r = await postDoor(ctx, `/positions/${encodeURIComponent(id)}/delete`, {});
  if (r.ok) await upsertPositionReplica(db, r.row);
  return r;
}
