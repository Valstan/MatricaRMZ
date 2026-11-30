import { BrowserWindow, app, ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';

import {
  getClientOpsBundle,
  launchClientOps,
  readAdminInstruction,
  revealClientOpsBundle,
  saveClientOpsBundleCopy,
} from '../../services/clientOpsService.js';
import { getValentinkiState, launchValentinki, valentinkiSupply } from '../../services/valentinkiService.js';

/**
 * Скрипты обслуживания машины парка. Доступны ЛЮБОМУ вошедшему: настройка антивируса и
 * правило брандмауэра — работа на своей машине, а не привилегия. Гейта по правам здесь нет
 * намеренно: он оставил бы половину парка без того, ради чего скрипты и писались.
 */
export function registerClientOpsIpc(_ctx: IpcContext) {
  ipcMain.handle('clientOps:bundle', async () => getClientOpsBundle());
  ipcMain.handle('clientOps:launch', async (_e, args: { tab?: string } = {}) => launchClientOps(args));
  ipcMain.handle('clientOps:reveal', async () => revealClientOpsBundle());
  ipcMain.handle('clientOps:saveCopy', async () => saveClientOpsBundleCopy());
  // Инструкция для системного администратора: открывается по кнопке в справочном окне.
  // Автопоказа при старте программы больше нет (решение владельца 19.11.2026) — вместе с ним
  // снята и метка «свежая установка», которой он управлялся.
  ipcMain.handle('clientOps:adminInstruction', async () => readAdminInstruction());

  /**
   * «Валентинки» — программа агента «Компик» на машине оператора.
   *
   * Тоже работа на своей машине, поэтому прав администратора не нужно: программа ставится в
   * профиль пользователя (`%LOCALAPPDATA%\Programs\Валентинки`), а не в `Program Files`.
   * Гейта по правам здесь нет намеренно — как и у остальных клиентских операций.
   *
   * Поставка едет ВНУТРИ клиента (зашитый архив в resources), поэтому интернет не нужен:
   * нажатие достаёт установщик из ресурсов и ставит его тихо ключом `--install`.
   */
  ipcMain.handle('clientOps:valentinki:status', async () =>
    getValentinkiState({ supply: valentinkiSupply(app.getPath('userData')) }),
  );
  ipcMain.handle('clientOps:valentinki:launch', async () =>
    launchValentinki({
      supply: valentinkiSupply(app.getPath('userData')),
      onProgress: (progress) => {
        try {
          for (const win of BrowserWindow.getAllWindows()) {
            if (win.isDestroyed()) continue;
            win.webContents.send('clientOps:valentinki:progress', progress);
          }
        } catch {
          // окно могло закрыться — оператору состояние уже не нужно
        }
      },
    }),
  );
}
