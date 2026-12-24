import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import {
  partLotGet,
  partLotMove,
  partLotReceive,
  partLotsContractReport,
  partLotsList,
  partLotUpdatePlan,
} from '../../services/partLotService.js';

/**
 * Партии деталей по позиции договора (решение владельца 25.12.2026). Чтение и
 * действия идут на серверную дверь `/warehouse/part-lots*`: партии — серверные,
 * баланс по этапам считает сервер из журнала движений.
 */
export function registerPartLotsIpc(ctx: IpcContext) {
  ipcMain.handle(
    'partLots:list',
    async (_e, args?: { contractId?: string | null; search?: string | null }) => {
      const gate = await requirePermOrResult(ctx, 'erp.documents.view');
      if (!gate.ok) return gate;
      return partLotsList(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args ?? {});
    },
  );
  ipcMain.handle('partLots:get', async (_e, lotId: string) => {
    const gate = await requirePermOrResult(ctx, 'erp.documents.view');
    if (!gate.ok) return gate;
    return partLotGet(ctx.sysDb, ctx.mgr.getApiBaseUrl(), String(lotId ?? ''));
  });
  ipcMain.handle(
    'partLots:receipt',
    async (
      _e,
      args: {
        lotId?: string | null;
        contractId?: string | null;
        contractSection?: string | null;
        nomenclatureId: string;
        qty: number;
        occurredAt?: number | null;
        documentRef?: string | null;
        note?: string | null;
        plannedQty?: number | null;
        createNew?: boolean;
      },
    ) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.documents.post');
      if (!gate.ok) return gate;
      return partLotReceive(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle(
    'partLots:move',
    async (
      _e,
      args: {
        lotId: string;
        fromState: string;
        toState: string;
        qty: number;
        occurredAt?: number | null;
        documentRef?: string | null;
        note?: string | null;
      },
    ) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.documents.post');
      if (!gate.ok) return gate;
      return partLotMove(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle(
    'partLots:updatePlan',
    async (_e, args: { lotId: string; plannedQty: number; note?: string | null }) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.documents.post');
      if (!gate.ok) return gate;
      return partLotUpdatePlan(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
  ipcMain.handle('partLots:contractReport', async (_e, contractId: string) => {
    const gate = await requirePermOrResult(ctx, 'erp.documents.view');
    if (!gate.ok) return gate;
    return partLotsContractReport(ctx.sysDb, ctx.mgr.getApiBaseUrl(), String(contractId ?? ''));
  });
}
