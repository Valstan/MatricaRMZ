import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import type { PartInstanceEventRecord, PartInstanceRecord } from '@matricarmz/shared';
import { listPartInstanceEventRecords, listPartInstanceRecords } from '../../services/partInstanceReplica.js';
import { partInstanceSetLot } from '../../services/partInstanceService.js';

/**
 * Реестр экземпляров деталей — клиентский контур (этап B плана
 * engine-visits-and-part-instances-2026-12).
 *
 * Экземпляры и их журнал живут в pull-only реплике (`erp_part_instances`,
 * `erp_part_instance_events`, владение server); строки пишет серверная дверь
 * (приход с дефектовки/склада/выпуска), публикатор зеркала доводит их до журнала.
 */
export function registerPartInstancesIpc(ctx: IpcContext) {
  ipcMain.handle(
    'partInstances:list',
    async (_e, args?: { query?: string | null; status?: string | null; nomenclatureId?: string | null; lotId?: string | null }): Promise<{ ok: true; rows: PartInstanceRecord[] } | { ok: false; error: string }> => {
      try {
        const rows = await listPartInstanceRecords(ctx.dataDb(), args ?? {});
        return { ok: true, rows };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );
  ipcMain.handle(
    'partInstances:events',
    async (_e, instanceId: string): Promise<{ ok: true; rows: PartInstanceEventRecord[] } | { ok: false; error: string }> => {
      try {
        const rows = await listPartInstanceEventRecords(ctx.dataDb(), String(instanceId ?? ''));
        return { ok: true, rows };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );
  ipcMain.handle(
    'partInstances:setLot',
    async (_e, args: { instanceId: string; lotId: string | null }) => {
      if (isViewMode(ctx)) return viewModeWriteError();
      const gate = await requirePermOrResult(ctx, 'erp.documents.post');
      if (!gate.ok) return gate;
      return partInstanceSetLot(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
    },
  );
}
