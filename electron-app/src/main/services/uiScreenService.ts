import { randomUUID } from 'node:crypto';

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { and, eq, isNull } from 'drizzle-orm';

import type { UiScreenListItem } from '@matricarmz/shared';

import { uiScreens } from '../database/schema.js';

/**
 * Operator-built screens (UI builder): strict table `ui_screens` (B5d), 
 * factory-wide via the regular sync. Section-access enforcement lives in the
 * IPC layer (register/uiScreens.ts) — this service is storage only.
 */

type ScreenRow = Omit<UiScreenListItem, 'canEdit'> & { specJson: string };

function toScreenRow(r: typeof uiScreens.$inferSelect): ScreenRow {
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    sectionId: String(r.sectionId ?? ''),
    createdBy: String(r.createdBy ?? ''),
    updatedAt: Number(r.updatedAt),
    specJson: String(r.specJson ?? ''),
  };
}

export async function listUiScreens(db: BetterSQLite3Database): Promise<ScreenRow[]> {
  const rows = await db.select().from(uiScreens).where(isNull(uiScreens.deletedAt)).limit(2000);
  return rows.map(toScreenRow).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getUiScreen(db: BetterSQLite3Database, id: string): Promise<ScreenRow | null> {
  const rows = await db
    .select()
    .from(uiScreens)
    .where(and(eq(uiScreens.id, String(id ?? '').trim()), isNull(uiScreens.deletedAt)))
    .limit(1);
  return rows[0] ? toScreenRow(rows[0]) : null;
}

export async function saveUiScreen(
  db: BetterSQLite3Database,
  args: { id?: string; name: string; sectionId: string; specJson: string; createdBy: string },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const requestedId = String(args.id ?? '').trim();
  const id = requestedId || randomUUID();
  const ts = Date.now();
  if (!requestedId) {
    await db.insert(uiScreens).values({
      id,
      name: args.name,
      sectionId: args.sectionId,
      specJson: args.specJson,
      createdBy: args.createdBy,
      createdAt: ts,
      updatedAt: ts,
      lastServerSeq: null,
      deletedAt: null,
      syncStatus: 'pending',
    });
    return { ok: true, id };
  }
  const existing = await db.select().from(uiScreens).where(eq(uiScreens.id, id)).limit(1);
  if (!existing[0]) return { ok: false, error: 'Экран не найден' };
  await db
    .update(uiScreens)
    .set({
      name: args.name,
      sectionId: args.sectionId,
      specJson: args.specJson,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    })
    .where(eq(uiScreens.id, id));
  return { ok: true, id };
}

export async function deleteUiScreen(db: BetterSQLite3Database, id: string): Promise<{ ok: true }> {
  const ts = Date.now();
  await db
    .update(uiScreens)
    .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(uiScreens.id, String(id ?? '').trim()));
  return { ok: true };
}
