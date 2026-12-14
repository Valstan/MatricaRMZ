import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import {
  loadFeatureMap,
  readFeatureMapFile,
  writeFeatureMapOwnerTitle,
} from '../../services/featureMapService.js';

/**
 * Карта функций программы — каналы экрана «Карта функций».
 *
 * Канон данных лежит в файле `docs/feature-map/modules.json`; правка названия
 * владельцем — в настройках клиента (по логину). Ни то, ни другое не ходит на
 * сервер: карта — про устройство программы, а правка — личная заметка владельца.
 */
export function registerFeatureMapIpc(ctx: IpcContext) {
  ipcMain.handle('featureMap:list', async (_e, args?: { userId?: string }) => {
    try {
      const map = await loadFeatureMap(ctx.sysDb, args?.userId);
      return {
        ok: true as const,
        nodes: map.nodes,
        source: map.source,
        emptyReason: map.emptyReason,
      };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle(
    'featureMap:setTitle',
    async (_e, args: { userId?: string; id: string; title: string }) => {
      try {
        const file = readFeatureMapFile();
        const node = file.nodes.find((n) => n.id === String(args?.id ?? '').trim());
        if (!node) return { ok: false as const, error: 'узел карты не найден' };
        await writeFeatureMapOwnerTitle(
          ctx.sysDb,
          args?.userId,
          node.id,
          String(args?.title ?? ''),
          node.ownerRenameable !== false,
        );
        const map = await loadFeatureMap(ctx.sysDb, args?.userId);
        return { ok: true as const, nodes: map.nodes };
      } catch (e) {
        return { ok: false as const, error: String(e) };
      }
    },
  );
}
