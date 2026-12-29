import { and, asc, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { DirectoryServiceReplica } from '@matricarmz/shared';

import { directoryServices } from '../database/schema.js';

function parseEngineBrandIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((value) => String(value ?? '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function toReplica(row: typeof directoryServices.$inferSelect): DirectoryServiceReplica {
  const price = row.price == null ? null : Number(row.price);
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    description: row.description ?? null,
    unit: row.unit ?? null,
    price: price != null && Number.isFinite(price) ? price : null,
    engineBrandIds: parseEngineBrandIds(row.engineBrandIdsJson),
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

export async function listDirectoryServices(db: BetterSQLite3Database): Promise<DirectoryServiceReplica[]> {
  const rows = await db
    .select()
    .from(directoryServices)
    .where(isNull(directoryServices.deletedAt))
    .orderBy(asc(directoryServices.name));
  return rows.map(toReplica);
}

export async function getDirectoryService(
  db: BetterSQLite3Database,
  id: string,
): Promise<DirectoryServiceReplica | null> {
  const rows = await db
    .select()
    .from(directoryServices)
    .where(and(eq(directoryServices.id, String(id)), isNull(directoryServices.deletedAt)))
    .limit(1);
  const row = rows[0];
  return row ? toReplica(row) : null;
}
