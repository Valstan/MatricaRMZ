import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { appendMainLogLine } from '../utils/logger.js';

/**
 * Окно производственного календаря «Валентинок» (заказ владельца 26.12.2026).
 *
 * Открывается двойным щелчком по виджету «Календарь РМЗ» или пунктом «Календарь…»
 * в его меню. Окно отдельное: месячный вид — квадрат по центру, годовой — по размеру
 * раскладки; всегда поверх остальных, без системной рамки, со своей красной кнопкой
 * закрытия. Содержимое — отдельная страница рендера (`calendar.html`).
 *
 * `electron` здесь подгружается лениво: модуль импортируется хостом оверлея, а его
 * тесты живут в обычном node-окружении.
 */

let calendarWin: import('electron').BrowserWindow | null = null;
let ipcRegistered = false;
let appForLog: import('electron').App | null = null;

function resolveCalendarPreloadPath(appPath: string): string | null {
  const candidates = [
    join(appPath, 'dist/preload/calendar.cjs'),
    join(process.resourcesPath, 'app/dist/preload/calendar.cjs'),
    join(process.resourcesPath, 'app.asar/dist/preload/calendar.cjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function resolveCalendarHtmlUrl(): Promise<string> {
  const { app } = await import('electron');
  const appPath = app.getAppPath();
  const candidates = [
    join(appPath, 'dist/renderer/calendar.html'),
    join(process.resourcesPath, 'app/dist/renderer/calendar.html'),
    join(process.resourcesPath, 'app.asar/dist/renderer/calendar.html'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return `file:///${candidate.replaceAll('\\', '/')}`;
  }
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  return devUrl ? `${devUrl.replace(/\/+$/, '')}/calendar.html` : 'about:blank';
}

function isFiniteSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function centerWindow(
  win: import('electron').BrowserWindow,
  width: number,
  height: number,
  workArea: { x: number; y: number; width: number; height: number },
): void {
  const w = Math.max(320, Math.min(Math.round(width), workArea.width));
  const h = Math.max(320, Math.min(Math.round(height), workArea.height));
  win.setSize(w, h);
  win.setPosition(
    workArea.x + Math.floor((workArea.width - w) / 2),
    workArea.y + Math.floor((workArea.height - h) / 2),
  );
}

function registerIpc(electron: typeof import('electron')): void {
  if (ipcRegistered) return;
  ipcRegistered = true;
  const { ipcMain, screen, dialog } = electron;

  const fromCalendar = (event: import('electron').IpcMainEvent): boolean =>
    Boolean(calendarWin && !calendarWin.isDestroyed() && event.sender === calendarWin.webContents);

  ipcMain.on('valentinki-calendar:close', (event) => {
    if (!fromCalendar(event)) return;
    calendarWin?.close();
  });

  ipcMain.on('valentinki-calendar:resize', (event, payload: unknown) => {
    if (!fromCalendar(event) || !calendarWin) return;
    const size = payload as { width?: unknown; height?: unknown } | null;
    if (!isFiniteSize(size?.width) || !isFiniteSize(size?.height)) return;
    const display = screen.getDisplayMatching(calendarWin.getBounds());
    centerWindow(calendarWin, size.width, size.height, display.workArea);
  });

  ipcMain.on('valentinki-calendar:print', (event) => {
    if (!fromCalendar(event) || !calendarWin) return;
    calendarWin.webContents.print(
      { silent: false, printBackground: true, landscape: true },
      (_success, failureReason) => {
        if (failureReason && appForLog) {
          appendMainLogLine(appForLog, `valentinki calendar print: ${failureReason}`);
        }
      },
    );
  });

  ipcMain.handle('valentinki-calendar:save-file', async (event, payload: unknown) => {
    if (!calendarWin || event.sender !== calendarWin.webContents) {
      return { ok: false as const, error: 'окно календаря закрыто' };
    }
    const value = payload as {
      defaultName?: unknown;
      content?: unknown;
      filters?: unknown;
    } | null;
    const content = typeof value?.content === 'string' ? value.content : null;
    const defaultName = typeof value?.defaultName === 'string' ? value.defaultName : 'Календарь.txt';
    if (content == null) return { ok: false as const, error: 'нет содержимого файла' };
    const filters = Array.isArray(value?.filters)
      ? (value.filters as Array<{ name?: unknown; extensions?: unknown }>)
          .map((filter) => ({
            name: String(filter?.name ?? 'Файл'),
            extensions: Array.isArray(filter?.extensions)
              ? filter.extensions.map((ext) => String(ext)).filter(Boolean)
              : ['txt'],
          }))
          .filter((filter) => filter.extensions.length > 0)
      : undefined;
    const result = await dialog.showSaveDialog(calendarWin, {
      defaultPath: defaultName,
      ...(filters && filters.length > 0 ? { filters } : {}),
    });
    if (result.canceled || !result.filePath) return { ok: true as const, canceled: true };
    try {
      await writeFile(result.filePath, content, 'utf8');
      return { ok: true as const, path: result.filePath };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });
}

/** Открыть окно календаря; повторный вызов поднимает уже открытое. */
export async function openValentinkiCalendar(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  try {
    const electron = await import('electron');
    const { app, BrowserWindow, screen } = electron;
    appForLog = app;
    if (calendarWin && !calendarWin.isDestroyed()) {
      calendarWin.show();
      calendarWin.focus();
      return { ok: true };
    }
    registerIpc(electron);
    const display = screen.getPrimaryDisplay();
    const workArea = display.workArea;
    const side = Math.max(320, Math.floor(Math.min(workArea.width, workArea.height) * 0.88));
    const preload = resolveCalendarPreloadPath(app.getAppPath());
    const win = new BrowserWindow({
      x: workArea.x + Math.floor((workArea.width - side) / 2),
      y: workArea.y + Math.floor((workArea.height - side) / 2),
      width: side,
      height: side,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        ...(preload ? { preload } : {}),
      },
    });
    calendarWin = win;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.on('closed', () => {
      if (calendarWin === win) calendarWin = null;
    });
    await win.loadURL(await resolveCalendarHtmlUrl());
    win.show();
    win.focus();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `не удалось открыть календарь: ${String(e)}` };
  }
}

/** Закрыть окно календаря (если открыто). */
export function closeValentinkiCalendar(): void {
  const win = calendarWin;
  calendarWin = null;
  if (win && !win.isDestroyed()) win.close();
}
