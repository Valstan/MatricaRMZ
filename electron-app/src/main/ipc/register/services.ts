import { ipcMain } from 'electron';
import { eq } from 'drizzle-orm';

import type {
  DirectoryServiceReplica,
  DirectoryServiceSaveArgs,
  DirectoryServiceSaveResult,
} from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import { httpAuthed } from '../../services/httpClient.js';
import { httpFailureText } from '../../services/httpFailureText.js';
import { directoryServices, entities, entityTypes } from '../../database/schema.js';

type ServerServiceRow = {
  id: string;
  name: string;
  description?: string | null;
  unit?: string | null;
  price?: number | null;
  engine_brand_ids?: string[] | null;
  is_active?: boolean;
  created_at?: number;
  updated_at?: number;
  deleted_at?: number | null;
};

function toReplica(row: ServerServiceRow): DirectoryServiceReplica {
  const price = row.price == null ? null : Number(row.price);
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    description: row.description ?? null,
    unit: row.unit ?? null,
    price: price != null && Number.isFinite(price) ? price : null,
    engineBrandIds: Array.isArray(row.engine_brand_ids) ? row.engine_brand_ids.map(String) : [],
    updatedAt: Number(row.updated_at ?? 0),
  };
}

/**
 * Write-through в локальную реплику `directory_services`: дверь пишет на сервер, а карточка и
 * списки читают реплику. Строка помечается SYNCED — серверную запись развозит публикатор
 * словарей, а клиентский пуш этой таблицы отбивается server-managed backstop'ом (как у
 * договоров/контрагентов). Заодно поднимаем строку `entities`: дверь создаёт её на сервере,
 * а EAV-вложения услуги (`attachments`, `part_ids`) пишутся по локальной сущности.
 */
async function upsertLocalService(ctx: IpcContext, replica: DirectoryServiceReplica, row: ServerServiceRow): Promise<void> {
  const db = ctx.dataDb();
  const now = Date.now();
  const engineBrandIdsJson = replica.engineBrandIds.length > 0 ? JSON.stringify(replica.engineBrandIds) : null;
  const values = {
    id: replica.id,
    name: replica.name,
    isActive: row.is_active !== false,
    metadataJson: null,
    deprecatedAt: null,
    createdAt: Number(row.created_at ?? replica.updatedAt ?? now),
    updatedAt: Number(replica.updatedAt || now),
    lastServerSeq: null,
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
    syncStatus: 'synced',
    description: replica.description,
    unit: replica.unit,
    price: replica.price,
    engineBrandIdsJson,
  };
  await db
    .insert(directoryServices)
    .values(values)
    .onConflictDoUpdate({
      target: directoryServices.id,
      set: {
        name: values.name,
        isActive: values.isActive,
        updatedAt: values.updatedAt,
        lastServerSeq: values.lastServerSeq,
        deletedAt: values.deletedAt,
        syncStatus: values.syncStatus,
        description: values.description,
        unit: values.unit,
        price: values.price,
        engineBrandIdsJson: values.engineBrandIdsJson,
      },
    });

  const typeRows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(eq(entityTypes.code, 'service'))
    .limit(1);
  if (!typeRows[0]) return;
  const typeId = String(typeRows[0].id);
  await db
    .insert(entities)
    .values({
      id: replica.id,
      typeId,
      createdAt: values.createdAt,
      updatedAt: values.updatedAt,
      deletedAt: values.deletedAt,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: entities.id,
      set: {
        typeId,
        updatedAt: values.updatedAt,
        deletedAt: values.deletedAt,
        syncStatus: 'synced',
      },
    });
}

/**
 * Дверь записи услуг для клиента (B5a-2 подшаг 2b-2b). Правка идёт на сервер под `services.edit`
 * и только онлайн: офлайн-сессия получает честную ошибку (как у договоров). Локальная реплика
 * обновляется сразу, чтобы карточка/списки не ждали pull.
 */
export function registerServicesIpc(ctx: IpcContext) {
  ipcMain.handle('admin:services:save', async (_e, args: DirectoryServiceSaveArgs): Promise<DirectoryServiceSaveResult> => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'services.edit');
    if (!gate.ok) return gate;
    try {
      const fields = args?.fields;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
        return { ok: false, error: 'ожидался объект полей услуги' };
      }
      const baseUrl = ctx.mgr.getApiBaseUrl();
      const headers = { 'Content-Type': 'application/json' };
      const id = String(args?.id ?? '').trim();
      let r: { ok: boolean; status: number; json?: unknown; text?: string };
      if (id) {
        const existing = await httpAuthed(ctx.sysDb, baseUrl, `/services/${encodeURIComponent(id)}`, { method: 'GET' });
        if (existing.ok) {
          r = await httpAuthed(ctx.sysDb, baseUrl, `/services/${encodeURIComponent(id)}/patch`, {
            method: 'POST',
            headers,
            body: JSON.stringify(fields),
          });
        } else if (existing.status === 404) {
          r = await httpAuthed(ctx.sysDb, baseUrl, '/services', {
            method: 'POST',
            headers,
            body: JSON.stringify({ id, ...fields }),
          });
        } else {
          return { ok: false, error: httpFailureText(existing) };
        }
      } else {
        r = await httpAuthed(ctx.sysDb, baseUrl, '/services', {
          method: 'POST',
          headers,
          body: JSON.stringify(fields),
        });
      }
      if (!r.ok) return { ok: false, error: httpFailureText(r) };
      const row = (r.json as { row?: ServerServiceRow } | undefined)?.row;
      if (!row?.id) return { ok: false, error: 'сервер не вернул строку услуги' };
      const replica = toReplica(row);
      await upsertLocalService(ctx, replica, row);
      return { ok: true, row: replica };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });
}
