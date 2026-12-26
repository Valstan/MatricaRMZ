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
import { matricarmzInstallDir } from '../../services/valentinkiLegacy.js';
import {
  chooseValentinkiLegacy,
  getValentinkiState,
  launchValentinkiNative,
  readValentinkiSettings,
  stopValentinkiNative,
  writeValentinkiSettings,
  type ValentinkiNativePaths,
} from '../../services/valentinkiService.js';
import { createFileLogger } from '../../utils/logger.js';

/**
 * Каталог установки «Матрицы РМЗ» — там стояла прежняя отдельная программа «Валентинки».
 *
 * В собранной программе — папка, где лежит сам клиент; в запуске для разработки —
 * стандартный каталог установки (`%LOCALAPPDATA%\Programs\MatricaRMZ`).
 */
function valentinkiAppDir(): string {
  return matricarmzInstallDir({ packagedExePath: app.isPackaged ? app.getPath('exe') : undefined });
}

/**
 * Пути, которые нужны сервису оформления: где клиент, где его данные, где профиль
 * пользователя (там ярлык автозапуска прежней программы) и где рабочий стол.
 */
function valentinkiPaths(): ValentinkiNativePaths {
  return {
    appDir: valentinkiAppDir(),
    userDataDir: app.getPath('userData'),
    appDataDir: app.getPath('appData'),
    desktopDir: app.getPath('desktop'),
  };
}

/**
 * Рассказать всем окнам, что происходит с оформлением («проверяю…», «убираю…»).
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
   * Праздничное оформление рабочего стола — нативная часть (переход на натив, 21.12.2026).
   *
   * Оформление рисует нативный оверлей клиента; отдельная программа «Валентинки» больше не
   * ставится и не запускается. Настройки оформления живут в её файле (`settings.ini`) —
   * своего второго места настроек у клиента нет (ADR-0004, п.4).
   */
  ipcMain.handle('clientOps:valentinki:status', async () => getValentinkiState(valentinkiPaths()));

  /**
   * Поднять нативное оформление.
   *
   * Отказ — честный и с причиной: при выборе «оставить» оформление ведёт отдельная
   * программа, а без решения мы второй источник оформления поднимать не вправе.
   */
  ipcMain.handle('clientOps:valentinki:launch', async () => {
    const { logToFile } = createFileLogger(app);
    try {
      const res = await launchValentinkiNative({ paths: valentinkiPaths() });
      if (res.ok) logToFile('valentinki overlay: запущен');
      else logToFile(`valentinki overlay failed: ${res.error}`);
      return res;
    } catch (e) {
      logToFile(`valentinki overlay error: ${String(e)}`);
      throw e;
    }
  });

  /** Снять нативное оформление. */
  ipcMain.handle('clientOps:valentinki:stop', async () => stopValentinkiNative());

  /**
   * Решение оператора по отдельной программе «Валентинки»: **заменить нативной** или
   * **оставить**.
   *
   * При «заменить» снимаются процессы, сносится папка установки и убираются ярлыки
   * (включая автозапуск); `settings.ini` сохраняется — нативный оверлей читает его дальше.
   * При «оставить» натив остаётся выключенным, а клиент в файл настроек не пишет.
   *
   * След в журнале: решение оператора — действие с последствиями, и «что было нажато» после
   * приёмки разобрать должно быть можно.
   */
  ipcMain.handle('clientOps:valentinki:legacy-choice', async (_e, choice: unknown) => {
    const { logToFile } = createFileLogger(app);
    const value = choice === 'replace' || choice === 'keep' ? choice : '';
    if (!value) {
      const error = 'не понял решение: нужно «replace» (заменить нативной) или «keep» (оставить)';
      logToFile(`valentinki legacy choice failed: ${error}`);
      return { ok: false, error };
    }
    try {
      const res = await chooseValentinkiLegacy({
        choice: value,
        paths: valentinkiPaths(),
        onProgress: broadcastValentinkiProgress,
      });
      if (res.ok) {
        logToFile(`valentinki legacy choice: ${res.choice}, removed=${res.removed}${res.warning ? `, ${res.warning}` : ''}`);
      } else {
        logToFile(`valentinki legacy choice failed: ${res.error}`);
      }
      return res;
    } catch (e) {
      logToFile(`valentinki legacy choice error: ${String(e)}`);
      throw e;
    }
  });

  /**
   * Настройки оформления — прямо в «Матрице РМЗ» (заказ владельца 07.12.2026).
   *
   * Хранятся в файле прежней программы (`%LOCALAPPDATA%\Валентинки\settings.ini`): своего
   * места настроек у клиента нет (ADR-0004, п.4). Утилиты перечитывают файл раз в секунду —
   * значит, переключение действует сразу.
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
    if (typeof patch?.fireworksDurationSeconds === 'number') {
      allowed.fireworksDurationSeconds = patch.fireworksDurationSeconds;
    }
    if (typeof patch?.fireworksRandom === 'boolean') allowed.fireworksRandom = patch.fireworksRandom;
    if (typeof patch?.fireworksRepeatSame === 'boolean') {
      allowed.fireworksRepeatSame = patch.fireworksRepeatSame;
    }
    return writeValentinkiSettings({ patch: allowed, paths: valentinkiPaths() });
  });
}
