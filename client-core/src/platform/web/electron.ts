// Шим модуля 'electron' для БРАУЗЕРА.
//
// ЧТО ЭТО. Main-сервисы Electron-клиента (`electron-app/src/main/**`) написаны
// против узкой поверхности Electron: `ipcMain`, `ipcRenderer`, `contextBridge`,
// `app`, `net`, `safeStorage`, `dialog`, `shell`, `BrowserWindow`, `clipboard`,
// `nativeImage`, `webUtils`. В браузере Electron нет — но и не нужно: тело
// программы исполняется в той же вкладке, поэтому IPC становится
// ВНУТРИПРОЦЕССНЫМ (как у планшета — см. `android-app/src/shims/electron.ts`).
//
// ЗАЧЕМ ОТДЕЛЬНЫЙ ОТ `platform/web/shims.ts`. Тот файл — шимы ПРОЧЕГО (secure
// storage, E2E, node:os, сеть). Здесь — поверхность САМОГО Electron-модуля:
// замена `import { … } from 'electron'` при сборке веб-оболочки.
//
// ЧЕСТНОСТЬ ОТКАЗОВ. Чего в браузере нет физически — того нет: диалогов ОС,
// скрытого окна для PDF, показа файла в папке, WIA-сканера, установщика .exe,
// UtilityProcess. Всё это отказывает С ПРИЧИНОЙ (карта отказов:
// `platform/web/failureMap.ts`), а не молчит: «молчащий отказ» выглядит для
// оператора как «нет прав» — ровно тот неверный диагноз, который владелец ставил
// неверно (промт КАРМАНА #142).
//
// ШИМ ПЕЧАТИ. Решение владельца от 03.12.2026: печать отчётов в вебе — диалог
// печати БРАУЗЕРА (он интерактивен и в браузере). Поэтому `printToPDF`
// (скрытое окно Electron) и печать картинок (Windows-специфична) — отказ с
// причиной, а `window.print()` в рендерере работает сам (см. этап 5 плана).

import { createBrowserIpcBus, type BrowserIpcBus } from './ipcBus.js';
import { WEB_FAILURE_MAP } from './failureMap.js';
import { e2eCrypto, nodeOs, safeStorage } from './shims.js';

const bus: BrowserIpcBus = createBrowserIpcBus(WEB_FAILURE_MAP);

export const ipcMain = bus.ipcMain;
export const ipcRenderer = bus.ipcRenderer;
export const contextBridge = bus.contextBridge;

/**
 * `net.fetch` — HTTP в браузере.
 *
 * В Electron `net.fetch` — это fetch с сетевой оптимизацией Chromium и без CORS
 * (запрос идёт из main-процесса). В браузере CORS применяется, поэтому
 * origin веба обязан быть в `MATRICA_CORS_ORIGINS` на сервере (этап 3, п. 8).
 * Отсюда и требование «только HTTP(S)-эндпоинты, которые сервер разрешил».
 */
export const net = {
  fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    globalThis.fetch(input as RequestInfo, init),
  /** Запрос с таймаутом — в Electron это делает сетевой стек, в браузере — AbortController. */
  async request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    data?: unknown;
    timeout?: number;
  }): Promise<{ statusCode: number; body: string }> {
    const controller = new AbortController();
    const timer = options.timeout ? setTimeout(() => controller.abort(), options.timeout) : null;
    try {
      // exactOptionalPropertyTypes: undefined-свойства в init нельзя — собираем
      // объект только из заданных полей.
      const init: RequestInit = {
        method: options.method ?? 'GET',
        signal: controller.signal,
      };
      if (options.headers) init.headers = options.headers;
      if (options.data != null) init.body = String(options.data);
      const res = await globalThis.fetch(options.url, init);
      return { statusCode: res.status, body: await res.text() };
    } finally {
      if (timer) clearTimeout(timer);
    }
  },
  isOnline: (): boolean => {
    const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
    return nav?.onLine !== false;
  },
};

/**
 * `app` — жизненный цикл приложения. В браузере «приложение» — вкладка.
 *
 * `getPath` отдаёт ПСЕВДОПУТИ (как у планшета: `/android/…`, здесь `/web/…`).
 * Это осознанно: путь, который нельзя записать, — ложь; такие пути честно
 * нерабочие (файловый домен веба отказывает с причиной — см. failureMap).
 */
export const app = {
  getPath(name: string): string {
    return `/web/${name}`;
  },
  getAppPath(): string {
    return '/web/app';
  },
  getVersion(): string {
    return (globalThis as { __MATRICA_APP_VERSION__?: string }).__MATRICA_APP_VERSION__ ?? '0.0.0-web';
  },
  getGPUFeatureStatus(): { webgl: string } {
    return { webgl: 'disabled' };
  },
  getGPUInfo(): { gpuDevices: unknown[] } {
    return { gpuDevices: [] };
  },
  /** Перезапуск вкладки — единственный «перезапуск приложения», который в вебе возможен. */
  relaunch(): void {
    (globalThis as { location?: { reload?: () => void } }).location?.reload?.();
  },
  exit(): void {
    (globalThis as { close?: () => void }).close?.();
  },
  quit(): void {
    (globalThis as { close?: () => void }).close?.();
  },
  on(): void {
    /* событий жизненного цикла приложения у вкладки нет */
  },
  off(): void {
    /* см. on() */
  },
};

/**
 * Диалоги ОС в браузере нет.
 *
 * Выгрузка файла в браузере делается иначе (якорь с `download`), поэтому
 * отказ здесь означает «диалога ОС нет», а не «нельзя выгрузить».
 */
export const dialog = {
  async showSaveDialog(): Promise<{ canceled: true; filePath: string }> {
    return { canceled: true, filePath: '' };
  },
  async showOpenDialog(): Promise<{ canceled: true; filePaths: string[] }> {
    return { canceled: true, filePaths: [] };
  },
  async showMessageBox(): Promise<{ response: number }> {
    return { response: 1 };
  },
  showErrorBox(): void {
    /* окна ошибки ОС у вкладки нет — ошибку покажет интерфейс */
  },
};

/**
 * Оболочка ОС: показать файл, открыть ссылку.
 *
 * `openExternal` — единственный рабочий вызов (открыть ссылку в новой вкладке
 * умеет браузер). Остальное — физически невозможно в браузере.
 */
export const shell = {
  async openExternal(url: string): Promise<void> {
    (globalThis as { open?: (u: string, t?: string) => void }).open?.(url, '_blank');
  },
  openPath(): string {
    return 'в браузере нет файловой системы: открыть путь негде';
  },
  showItemInFolder(): void {
    /* показать файл в папке в браузере негде */
  },
  writeShortcutLink(): void {
    /* ярлыки — дело Windows-машины, не вкладки */
  },
};

/** «Окно» браузера — единственное (как у планшета: WebView). */
const fakeWindow = {
  isDestroyed: () => false,
  webContents: { send: (channel: string, ...args: unknown[]) => bus.ipcRenderer.send(channel, ...args) },
};

export const BrowserWindow = {
  getAllWindows(): Array<typeof fakeWindow> {
    return [fakeWindow];
  },
  getFocusedWindow(): null {
    return null;
  },
};

/** Буфер обмена: у вкладки есть только текстовый (navigator.clipboard). */
export const clipboard = {
  availableFormats(): string[] {
    return [];
  },
  readBuffer(): Uint8Array {
    return new Uint8Array(0);
  },
  readImage(): { isEmpty: () => boolean } {
    return { isEmpty: () => true };
  },
  readText(): string {
    return '';
  },
  writeText(): void {
    /* запись в буфер требует разрешения пользователя — интерфейс спросит сам */
  },
  writeImage(): void {
    /* см. writeText() */
  },
};

/** Растровые изображения: декодировать в браузере нечем (и не нужно). */
const EMPTY_IMAGE = {
  isEmpty: () => true,
  getSize: () => ({ width: 0, height: 0 }),
  resize: () => EMPTY_IMAGE,
  crop: () => EMPTY_IMAGE,
  toPNG: () => new Uint8Array(0),
  toDataURL: () => '',
  toBitmap: () => new Uint8Array(0),
};

export const nativeImage = {
  createFromPath: () => EMPTY_IMAGE,
  createFromDataURL: () => EMPTY_IMAGE,
  createFromBuffer: () => EMPTY_IMAGE,
  createEmpty: () => EMPTY_IMAGE,
};

/** `webUtils.getPathForFile` — путь файла на диске; в браузере его нет. */
export const webUtils = {
  getPathForFile(): string {
    return '';
  },
};

export { safeStorage, e2eCrypto, nodeOs };

/** Счётчик незарегистрированных каналов — для диагностики стенда. */
export function missedChannels(): string[] {
  return bus.missedChannels();
}

export default {
  ipcMain,
  ipcRenderer,
  contextBridge,
  net,
  app,
  dialog,
  shell,
  BrowserWindow,
  clipboard,
  nativeImage,
  webUtils,
  safeStorage,
  e2eCrypto,
};
