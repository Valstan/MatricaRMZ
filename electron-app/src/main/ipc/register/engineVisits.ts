import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import type { EngineVisitRecord } from '@matricarmz/shared';
import { listEngineVisitRecords } from '../../services/engineVisitReplica.js';

/**
 * Реестр заездов двигателя — клиентский контур.
 *
 * Заезды живут в pull-only реплике (`erp_engine_visits`, владение server): строки
 * ведут триггеры на сервере из карточки двигателя и очереди рекламаций, публикатор
 * зеркала доводит их до журнала. Клиент только читает — без сети тоже.
 */
export function registerEngineVisitsIpc(ctx: IpcContext) {
  ipcMain.handle(
    'engineVisits:list',
    async (_e, engineId?: string | null): Promise<{ ok: true; rows: EngineVisitRecord[] } | { ok: false; error: string }> => {
      try {
        const rows = await listEngineVisitRecords(ctx.dataDb(), engineId ?? null);
        return { ok: true, rows };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    },
  );
}
