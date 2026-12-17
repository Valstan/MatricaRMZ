import { BrowserWindow, app, ipcMain } from 'electron';

import type { ValentinkiProgress } from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';

import {
  getClientOpsBundle,
  launchClientOps,
  readAdminInstruction,
  revealClientOpsBundle,
  saveClientOpsBundleCopy,
} from '../../services/clientOpsService.js';
import {
  checkValentinkiRelease,
  getValentinkiState,
  installValentinki,
  matricarmzInstallDir,
  openValentinkiSettings,
  readValentinkiSettings,
  valentinkiSettingsPath,
  valentinkiSupply,
  writeValentinkiSettings,
} from '../../services/valentinkiService.js';
import {
  startValentinkiOverlay,
  stopValentinkiOverlay,
  valentinkiOverlayStatus,
} from '../../services/valentinkiOverlay.js';
import { createFileLogger } from '../../utils/logger.js';

/**
 * Каталог установки «Матрицы РМЗ» — «Валентинки» живут в нём (заказ владельца 07.12.2026).
 *
 * В собранной программе — папка, где лежит сам клиент; в запуске для разработки —
 * стандартный каталог установки (`%LOCALAPPDATA%\Programs\MatricaRMZ`).
 */
function valentinkiAppDir(): string {
  return matricarmzInstallDir({ packagedExePath: app.isPackaged ? app.getPath('exe') : undefined });
}

/**
 * Рассказать всем окнам, что происходит с «Валентинками» («проверяю…», «ставлю…»).
 *
 * Окно могло закрыться — оператору состояние уже не нужно, поэтому ошибку молча гасим.
 */
function broadcastValentinkiProgress(progress: ValentinkiProgress): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      win.webContents.send('clientOps:valentinki:progress', progress);
    }
  } catch {
    // окно могло закрыться — оператору состояние уже не нужно
  }
}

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
   * каталог установки самой «Матрицы РМЗ» (`%LOCALAPPDATA%\Programs\MatricaRMZ\Валентинки`),
   * а не в `Program Files`. Гейта по правам здесь нет намеренно — как и у остальных клиентских
   * операций.
   *
   * Поставка едет ВНУТРИ клиента (зашитый архив в resources), поэтому интернет не нужен:
   * нажатие достаёт установщик из ресурсов и ставит его тихо ключом `--install`.
   */
  ipcMain.handle('clientOps:valentinki:status', async () =>
    getValentinkiState({ supply: valentinkiSupply(app.getPath('userData')), appDir: valentinkiAppDir() }),
  );
  /**
   * Открыть окно настроек **уже установленной** программы.
   *
   * Установщик отсюда не запускается НИКОГДА — живой факт 15.12.2026: клик по кнопке
   * «Открыть настройки „Валентинок“» вместо окна с галочками уходил в установщик новой
   * версии и падал с «UNKNOWN: spawn UNKNOWN». Если программы на машине нет — приходит
   * честный отказ с `needsInstall`, и интерфейс предлагает отдельное действие.
   */
  ipcMain.handle('clientOps:valentinki:launch', async () => {
    // След в журнале: нажатие «Открыть настройки „Валентинок“» — это тоже действие оператора
    // (живой факт 15.12.2026, 15:35 МСК: нажатие было, а в журнале — пусто). Без следа разбор
    // «что делала кнопка» после приёмки невозможен.
    const { logToFile } = createFileLogger(app);
    try {
      const res = await openValentinkiSettings({
        supply: valentinkiSupply(app.getPath('userData')),
        appDir: valentinkiAppDir(),
        onProgress: broadcastValentinkiProgress,
      });
      if (res.ok) {
        logToFile(`valentinki launch: outcome=${res.outcome}, version=${res.state?.installedVersion || '?'}`);
      } else {
        logToFile(`valentinki launch failed: ${res.error}`);
      }
      return res;
    } catch (e) {
      logToFile(`valentinki launch error: ${String(e)}`);
      throw e;
    }
  });
  /**
   * Явное действие оператора: поставить или обновить праздничное оформление.
   *
   * Только здесь запускается установщик — по нажатию оператора (уточнение владельца
   * 15.12.2026: установка и обновление — только по явному действию пользователя).
   */
  ipcMain.handle('clientOps:valentinki:install', async () => {
    // След в журнале — по тем же основаниям, что и у кнопки настроек: явное действие
    // оператора должно оставаться разбираемым после приёмки.
    const { logToFile } = createFileLogger(app);
    try {
      const res = await installValentinki({
        supply: valentinkiSupply(app.getPath('userData')),
        appDir: valentinkiAppDir(),
        onProgress: broadcastValentinkiProgress,
      });
      if (res.ok) {
        logToFile(`valentinki install: action=${res.action}, version=${res.state?.installedVersion || '?'}`);
      } else {
        logToFile(`valentinki install failed: ${res.error}`);
      }
      return res;
    } catch (e) {
      logToFile(`valentinki install error: ${String(e)}`);
      throw e;
    }
  });

  /**
   * Настройки оформления — прямо в «Матрице РМЗ» (заказ владельца 07.12.2026).
   *
   * Хранятся в файле самой программы (`%LOCALAPPDATA%\Валентинки\settings.ini`): своего места
   * настроек у клиента нет (ADR-0004, п.4). Утилиты перечитывают файл раз в секунду — значит,
   * переключение действует сразу.
   */
  ipcMain.handle('clientOps:valentinki:settings', async () => readValentinkiSettings());
  ipcMain.handle('clientOps:valentinki:settings-set', async (_e, patch: Record<string, unknown>) => {
    const allowed: Record<string, boolean | number> = {};
    if (typeof patch?.calendarWidget === 'boolean') allowed.calendarWidget = patch.calendarWidget;
    if (typeof patch?.neonEdges === 'boolean') allowed.neonEdges = patch.neonEdges;
    if (typeof patch?.fireworks === 'boolean') allowed.fireworks = patch.fireworks;
    if (typeof patch?.fireworksIntervalMinutes === 'number') {
      allowed.fireworksIntervalMinutes = patch.fireworksIntervalMinutes;
    }
    if (typeof patch?.fireworksRandom === 'boolean') allowed.fireworksRandom = patch.fireworksRandom;
    if (typeof patch?.fireworksRepeatSame === 'boolean') {
      allowed.fireworksRepeatSame = patch.fireworksRepeatSame;
    }
    return writeValentinkiSettings(allowed);
  });

  /**
   * Проверка опубликованных релизов «Валентинок» — **и ставит то, чего на машине нет**.
   *
   * ⚠️ Это кнопка оператора, а не фоновая сверка: **оформления нет — ставим** (из поставки
   * самого клиента, сеть для этого не нужна). Иначе кнопка отвечала бы «обновлений нет» на
   * машине, где программы нет: метка версии переживает обновление клиента, а программа живёт
   * в каталоге установки, который обновление переписывает (живой факт 15.12.2026).
   *
   * И след в журнале: нажатие оператора должно оставаться в `matricarmz.log` — фоновая
   * проверка пишет туда, а ручная до сих пор не оставляла ничего.
   */
  ipcMain.handle('clientOps:valentinki:check-release', async () => {
    const { logToFile } = createFileLogger(app);
    try {
      const res = await checkValentinkiRelease({
        supply: valentinkiSupply(app.getPath('userData')),
        appDir: valentinkiAppDir(),
        installIfMissing: true,
        onProgress: broadcastValentinkiProgress,
      });
      if (res.ok) {
        logToFile(
          `valentinki release check (кнопка): published ${res.status.publishedVersion || '?'}, ` +
            `updated=${res.updated}, installed=${Boolean(res.installed)}, installedNow=${Boolean(res.installedNow)}, version=${res.version || '?'}`,
        );
        // Сеть не прошла — это заметка, а не поломка: в журнал идёт отдельной строкой.
        if (res.note) logToFile(`valentinki release check note: ${res.note}`);
      } else {
        logToFile(`valentinki release check failed (кнопка): ${res.error}`);
      }
      return res;
    } catch (e) {
      logToFile(`valentinki release check error (кнопка): ${String(e)}`);
      throw e;
    }
  });

  /**
   * Нативный оверлей оформления (фаза 1 порта) — управление из интерфейса и стенда.
   *
   * Сам себя оверлей не запускает: поднимает его явный вызов. Переключение с `.exe` на
   * натив и вырезка старого контура — фаза 3 плана, поэтому здесь только ручки.
   *
   * Настройки оверлей читает из того же файла программы (`settings.ini`) — второго места
   * настроек у клиента нет.
   */
  ipcMain.handle('clientOps:valentinki:overlay-status', async () => valentinkiOverlayStatus());
  ipcMain.handle('clientOps:valentinki:overlay-start', async () => {
    const { logToFile } = createFileLogger(app);
    const res = await startValentinkiOverlay({ settingsPath: valentinkiSettingsPath() });
    if (res.ok) logToFile('valentinki overlay: запущен');
    else logToFile(`valentinki overlay failed: ${res.error}`);
    return res;
  });
  ipcMain.handle('clientOps:valentinki:overlay-stop', async () => {
    stopValentinkiOverlay();
    return { ok: true };
  });
}
