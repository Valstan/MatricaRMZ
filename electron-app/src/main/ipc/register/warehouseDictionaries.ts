import { ipcMain } from 'electron';

import type { WarehouseDictionaryCreateResult } from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import { httpAuthed } from '../../services/httpClient.js';
import { httpFailureText } from '../../services/httpFailureText.js';
import {
  directoryNomenclatureGroups,
  directoryStockWriteOffReasons,
  directoryUnits,
} from '../../database/schema.js';

type ServerRow = {
  id: string;
  name: string;
  kind?: string | null;
  shortCode?: string | null;
  code?: string | null;
  reasonClass?: string | null;
  isActive?: boolean;
  updatedAt?: number;
};

function toResult(r: { ok: boolean; status: number; json?: unknown; text?: string }): WarehouseDictionaryCreateResult {
  if (!r.ok) return { ok: false, error: httpFailureText(r) };
  const payload = r.json as { ok?: boolean; row?: ServerRow; existing?: boolean; error?: string } | undefined;
  if (!payload?.ok || !payload.row?.id) {
    return { ok: false, error: payload?.error ?? 'сервер не вернул строку справочника' };
  }
  return { ok: true, row: payload.row, existing: payload.existing === true };
}

async function post(
  ctx: IpcContext,
  path: string,
  body: Record<string, unknown>,
): Promise<WarehouseDictionaryCreateResult> {
  const r = await httpAuthed(ctx.sysDb, ctx.mgr.getApiBaseUrl(), path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return toResult(r);
}

/**
 * Двери записи складских справочников (B5b-2). Серверные таблицы pull-only: клиент
 * пишет их только через эти IPC, а после ответа кладёт строку в локальную реплику
 * (syncStatus='synced'), чтобы выпадающие списки сразу увидели новую запись.
 */
export function registerWarehouseDictionariesIpc(ctx: IpcContext) {
  ipcMain.handle('warehouse:nomenclatureGroup:create', async (_e, args: { name: string; kind?: string | null }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'erp.dictionary.edit');
    if (!gate.ok) return gate;
    try {
      const result = await post(ctx, '/warehouse/nomenclature-groups', {
        name: String(args?.name ?? ''),
        ...(args?.kind != null ? { kind: args.kind } : {}),
      });
      if (!result.ok) return result;
      const row = result.row;
      const now = Date.now();
      const updatedAt = Number(row.updatedAt ?? now);
      await ctx
        .dataDb()
        .insert(directoryNomenclatureGroups)
        .values({
          id: String(row.id),
          name: String(row.name),
          kind: row.kind ?? null,
          isActive: true,
          metadataJson: null,
          deprecatedAt: null,
          createdAt: now,
          updatedAt,
          lastServerSeq: null,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoUpdate({
          target: directoryNomenclatureGroups.id,
          set: {
            name: String(row.name),
            kind: row.kind ?? null,
            isActive: true,
            updatedAt,
            lastServerSeq: null,
            deletedAt: null,
            syncStatus: 'synced',
          },
        });
      return result;
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle('warehouse:unit:create', async (_e, args: { name: string; shortCode?: string | null }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'erp.dictionary.edit');
    if (!gate.ok) return gate;
    try {
      const result = await post(ctx, '/warehouse/units', {
        name: String(args?.name ?? ''),
        ...(args?.shortCode != null ? { shortCode: args.shortCode } : {}),
      });
      if (!result.ok) return result;
      const row = result.row;
      const now = Date.now();
      const updatedAt = Number(row.updatedAt ?? now);
      await ctx
        .dataDb()
        .insert(directoryUnits)
        .values({
          id: String(row.id),
          name: String(row.name),
          shortCode: row.shortCode ?? null,
          isActive: true,
          metadataJson: null,
          deprecatedAt: null,
          createdAt: now,
          updatedAt,
          lastServerSeq: null,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoUpdate({
          target: directoryUnits.id,
          set: {
            name: String(row.name),
            shortCode: row.shortCode ?? null,
            isActive: true,
            updatedAt,
            lastServerSeq: null,
            deletedAt: null,
            syncStatus: 'synced',
          },
        });
      return result;
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle(
    'warehouse:writeoffReason:create',
    async (_e, args: { name: string; code?: string | null; reasonClass?: string | null }) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.dictionary.edit');
      if (!gate.ok) return gate;
      try {
        const result = await post(ctx, '/warehouse/stock-write-off-reasons', {
          name: String(args?.name ?? ''),
          ...(args?.code != null ? { code: args.code } : {}),
          ...(args?.reasonClass != null ? { reasonClass: args.reasonClass } : {}),
        });
        if (!result.ok) return result;
        const row = result.row;
        const now = Date.now();
        const updatedAt = Number(row.updatedAt ?? now);
        await ctx
          .dataDb()
          .insert(directoryStockWriteOffReasons)
          .values({
            id: String(row.id),
            name: String(row.name),
            code: row.code ?? null,
            reasonClass: row.reasonClass ?? null,
            isActive: true,
            metadataJson: null,
            deprecatedAt: null,
            createdAt: now,
            updatedAt,
            lastServerSeq: null,
            deletedAt: null,
            syncStatus: 'synced',
          })
          .onConflictDoUpdate({
            target: directoryStockWriteOffReasons.id,
            set: {
              name: String(row.name),
              code: row.code ?? null,
              reasonClass: row.reasonClass ?? null,
              isActive: true,
              updatedAt,
              lastServerSeq: null,
              deletedAt: null,
              syncStatus: 'synced',
            },
          });
        return result;
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );
}
