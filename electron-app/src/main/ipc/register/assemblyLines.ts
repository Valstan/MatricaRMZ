import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import {
  assemblyLineCancel,
  assemblyLineInstall,
  assemblyLineReserve,
  assemblyLinesList,
  assemblyLineUninstall,
} from '../../services/assemblyLineService.js';

/**
 * Сборка заезда (этап C плана engine-visits-and-part-instances-2026-12).
 * Чтение и действия идут на серверную дверь `/warehouse/assembly-lines*`: строки
 * сборки — серверные (остатки и статусы экземпляров считает сервер).
 */
export function registerAssemblyLinesIpc(ctx: IpcContext) {
  ipcMain.handle(
    'assemblyLines:list',
    async (_e, args?: { visitId?: string | null; engineId?: string | null; status?: string | null }) => {
      const gate = await requirePermOrResult(ctx, 'erp.documents.view');
      if (!gate.ok) return gate;
      return assemblyLinesList(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args ?? {});
    },
  );
  ipcMain.handle(
    'assemblyLines:reserve',
    async (_e, args: { visitId: string; nomenclatureId?: string | null; partInstanceId?: string | null; qty?: number; note?: string | null }) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.documents.post');
      if (!gate.ok) return gate;
      return assemblyLineReserve(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle('assemblyLines:install', async (_e, lineId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'erp.documents.post');
    if (!gate.ok) return gate;
    return assemblyLineInstall(ctx.sysDb, ctx.mgr.getApiBaseUrl(), String(lineId ?? ''));
  });
  ipcMain.handle('assemblyLines:cancel', async (_e, lineId: string) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'erp.documents.post');
    if (!gate.ok) return gate;
    return assemblyLineCancel(ctx.sysDb, ctx.mgr.getApiBaseUrl(), String(lineId ?? ''));
  });
  ipcMain.handle(
    'assemblyLines:uninstall',
    async (_e, args: { lineId: string; target?: 'in_fund' | 'scrapped' }) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.documents.post');
      if (!gate.ok) return gate;
      return assemblyLineUninstall(ctx.sysDb, ctx.mgr.getApiBaseUrl(), {
        lineId: String(args?.lineId ?? ''),
        target: args?.target === 'scrapped' ? 'scrapped' : 'in_fund',
      });
    },
  );
}
