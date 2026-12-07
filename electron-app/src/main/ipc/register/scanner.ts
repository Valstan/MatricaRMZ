import { BrowserWindow, ipcMain, app } from 'electron';

import {
  SCAN_DEFAULT_SETTINGS,
  SCAN_MODE_CHOICES,
  SCAN_RESOLUTION_CHOICES,
  SCAN_SIZE_CHOICES,
  sanitizeScanSettings,
  type ScanSettings,
} from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { isViewMode, requirePermOrResult, viewModeWriteError } from '../ipcContext.js';
import { rememberIssuedPath } from '../pathOriginRegistry.js';

import { filesDownloadDirGet } from '../../services/fileService.js';
import {
  captureScan,
  discardScan,
  freshScanCapabilities,
  getScanDeviceState,
  placeScan,
  probeScanCapabilities,
  refreshScanDeviceState,
  startScanDeviceWatch,
  stopScanDeviceWatch,
  subscribeScanDevice,
} from '../../services/scannerService.js';
import { SettingsKey, settingsGetString, settingsSetString } from '../../services/settingsStore.js';

// Сканер документов (промт КАРМАНА #148, настройки съёмки — #178).
//
// Каналы в main: WIA — это COM-объект Windows, в renderer его нет, и по правилам
// проекта нативные возможности живут в main-процессе.
//
// Каналы — по шагам сценария:
//   * `scan:device`     — что программа знает о сканере ПРЯМО СЕЙЧАС (устройство,
//                         его параметры, когда их прочитали);
//   * `scan:capabilities`— полная разведка: что умеет сканер (разрешения, режимы,
//                         размер стекла) — окно показывает оператору настоящие числа,
//                         а не обещания;
//   * `scan:watch`      — «следи за устройством»: пока окно скана открыто, параметры
//                         перечитываются на лету (сканер включили — программа увидела);
//   * `scan:settings:get` / `scan:settings:set` — настройки оператора помнятся;
//   * `scan:document`   — снять документ (кадр во временной папке, имя предложено);
//   * `scan:place`      — положить кадр в папку объекта под именем оператора;
//   * `scan:discard`    — убрать кадр, который оператор не стал прикладывать.
//
// Прогресс съёма летит событием `scan:progress` — по образцу `sync:progress` и
// `search:progress`. Честный, без выдуманных процентов: WIA отдаёт кадр целиком,
// поэтому полоса идёт по этапам «ищем сканер → снимаем → сохраняем».
//
// Право — то же, что у загрузки файла (`files.upload`): скан это вложение, и
// обойти право на загрузку через новый канал нельзя. Право на просмотр файлов
// (`files.view`) проверяется отдельно, когда карточка тянет карточку файла.
//
// Отказ называет причину: «сканер не найден», «не смог снять документ» —
// оператор должен понимать, что делать, а не гадать, «прав не хватает или прибор».

/**
 * Настройки приходят из renderer — им нельзя доверять: принимаем только те
 * значения, которые знает домен, остальное — в умолчание.
 */
function readScanSettings(raw: unknown): ScanSettings {
  const source = (raw ?? {}) as Record<string, unknown>;
  const mode = SCAN_MODE_CHOICES.find((m) => m === source.mode);
  const size = SCAN_SIZE_CHOICES.find((s) => s === source.size);
  const resolution = SCAN_RESOLUTION_CHOICES.find((r) => r === source.resolution);
  return {
    mode: mode ?? SCAN_DEFAULT_SETTINGS.mode,
    size: size ?? SCAN_DEFAULT_SETTINGS.size,
    resolution: resolution ?? SCAN_DEFAULT_SETTINGS.resolution,
  };
}

/** Отдать событие прогресса во все окна — окно скана могло открыться в любом из них. */
function broadcastScanProgress(payload: unknown): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      win.webContents.send('scan:progress', payload);
    }
  } catch {
    // окно могло закрыться — прогресс оператору уже не нужен
  }
}

/** Отдать состояние устройства во все окна — параметры обновились на лету. */
function broadcastScanDevice(payload: unknown): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      win.webContents.send('scan:device', payload);
    }
  } catch {
    // окно могло закрыться — состояние всё равно лежит в главном процессе
  }
}

export function registerScannerIpc(ctx: IpcContext) {
  // Состояние устройства живёт в главном процессе, а окно скана и панель
  // вложений показывают его оператору. Сторож устройства следит за появлением
  // сканера и шлёт новое состояние, когда оно изменилось.
  subscribeScanDevice((state) => broadcastScanDevice(state));

  /**
   * Что умеет сканер — на ВЫЗОВ ОКНА.
   *
   * Зовётся при открытии окна скана: окно показывает оператору «максимум
   * сканера: N dpi» и список режимов по правде. Если сканера нет — отказ с
   * названной причиной, а не пустое окно.
   */
  ipcMain.handle('scan:capabilities', async () => {
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;

    const result = await probeScanCapabilities();
    if (!result.ok) return { ok: false as const, error: result.error };
    return {
      ok: true as const,
      capabilities: result.capabilities,
      device: { deviceId: result.device.deviceId, deviceName: result.device.deviceName },
    };
  });

  /**
   * Состояние устройства — что программа знает о сканере ПРЯМО СЕЙЧАС.
   *
   * Без новой разведки: отдаётся то, что уже прочитано (с меткой времени).
   * Окно скана зовёт это, чтобы показать оператору текущие параметры, и
   * дальше следит за событиями `scan:device`.
   */
  ipcMain.handle('scan:device', async () => {
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;
    return { ok: true as const, device: getScanDeviceState() };
  });

  /**
   * «Следи за устройством» — окно скана открыто.
   *
   * Пока окно открыто, программа перечитывает параметры сканера и обновляет их
   * на лету: оператор включил сканер — через несколько секунд окно показывает
   * его настоящие параметры, и следующий кадр идёт с ними.
   */
  ipcMain.handle('scan:watch', async (_e, args: { active?: boolean } ) => {
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;
    if (args?.active === false) {
      stopScanDeviceWatch();
      return { ok: true as const };
    }
    startScanDeviceWatch();
    // Разведка сразу: окно открылось — оператор сразу видит текущее состояние.
    const state = await refreshScanDeviceState();
    return { ok: true as const, device: state };
  });

  /**
   * Настройки оператора — помнятся между съёмками.
   *
   * Хранятся МАШИННО (сканер привязан к рабочему месту, а не к человеку), в
   * той же машинной базе, что и папка загрузок файлов.
   */
  ipcMain.handle('scan:settings:get', async () => {
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ScanSettings);
    let parsed: unknown = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    return { ok: true as const, settings: sanitizeScanSettings(parsed) };
  });

  ipcMain.handle('scan:settings:set', async (_e, args: { settings?: unknown } ) => {
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;
    const settings = sanitizeScanSettings(args?.settings);
    await settingsSetString(ctx.sysDb, SettingsKey.ScanSettings, JSON.stringify(settings));
    return { ok: true as const, settings };
  });

  ipcMain.handle('scan:document', async (_e, args: { label?: string; settings?: ScanSettings }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;

    const label = String(args?.label ?? '').trim() || 'Карточка';
    const settings = readScanSettings(args?.settings);
    // Параметры перечитываются ПЕРЕД съёмкой: сканер могли включить после
    // того, как окно показало старые числа. Кадр обязан уйти с актуальными.
    const fresh = await freshScanCapabilities();
    const result = await captureScan({
      label,
      settings,
      capabilities: fresh.capabilities,
      deviceId: fresh.deviceId,
      onProgress: (event) => broadcastScanProgress(event),
    });
    if (!result.ok) return { ok: false as const, error: result.error };

    // Кадр пока во временной папке — он ещё не вложение. Право на загрузку
    // проверяется здесь же, чтобы скан нельзя было снять «в обход» и потом
    // положить в объект под чужой подписью.
    return {
      ok: true as const,
      path: result.path,
      fileName: result.fileName,
      actual: result.actual ?? null,
    };
  });

  ipcMain.handle('scan:place', async (_e, args: { path: string; fileName: string; label?: string }) => {
    if (isViewMode(ctx)) return viewModeWriteError();
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;

    const source = String(args?.path ?? '').trim();
    if (!source) return { ok: false as const, error: 'скан не получен' };

    const dir = await filesDownloadDirGet(ctx.sysDb, { defaultDir: app.getPath('downloads') });
    if (!dir.ok) return dir;

    const label = String(args?.label ?? '').trim() || 'Карточка';
    const result = await placeScan({
      path: source,
      fileName: String(args?.fileName ?? '').trim(),
      label,
      downloadDir: dir.path,
    });
    if (!result.ok) return { ok: false as const, error: result.error };

    // Путь выдал main — гейт путей (`files:upload`) пропустит этот файл: он лежит
    // в папке объекта, который собрал сам main, а не пришёл из renderer.
    rememberIssuedPath(result.path);
    return { ok: true as const, path: result.path, fileName: result.fileName };
  });

  ipcMain.handle('scan:discard', async (_e, args: { path: string }) => {
    const source = String(args?.path ?? '').trim();
    if (!source) return { ok: true as const };
    const result = await discardScan({ path: source });
    if (!result.ok) return { ok: false as const, error: result.error };
    return { ok: true as const };
  });
}
