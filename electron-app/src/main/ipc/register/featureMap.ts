import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import {
  loadFeatureMap,
  readFeatureMapFile,
  writeFeatureMapTitleOverride,
} from '../../services/featureMapService.js';

/**
 * Карта функций программы — каналы экрана «Карта функций».
 *
 * Канон данных лежит в файле `docs/feature-map/modules.json`; правка названия
 * владельцем — в настройках клиента (форма — `docs/feature-map/overrides.example.json`).
 * Ни то, ни другое не ходит на сервер: карта — про устройство программы, а правка —
 * личная заметка владельца.
 *
 * Файл читается через платформенный слой (`node:fs/promises` в сервисе): на
 * десктопе — диск, на планшете и в вебе — хранилище оболочки. Прямой `node:fs`
 * здесь ломал сборку android/web (14.12.2026).
 */
export function registerFeatureMapIpc(ctx: IpcContext) {
  ipcMain.handle('featureMap:list', async () => {
    try {
      const map = await loadFeatureMap(ctx.sysDb);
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

  ipcMain.handle('featureMap:setTitle', async (_e, args: { id: string; title: string }) => {
    try {
      const file = await readFeatureMapFile();
      const node = file.nodes.find((n) => n.id === String(args?.id ?? '').trim());
      if (!node) return { ok: false as const, error: 'узел карты не найден' };
      await writeFeatureMapTitleOverride(
        ctx.sysDb,
        node.id,
        String(args?.title ?? ''),
        node.ownerRenameable !== false,
      );
      const map = await loadFeatureMap(ctx.sysDb);
      return { ok: true as const, nodes: map.nodes };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });
}
