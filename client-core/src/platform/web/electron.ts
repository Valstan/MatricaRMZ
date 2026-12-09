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

/**
 * «Окно» браузера — вкладка печати.
 *
 * ЗАЧЕМ ОНО НЕ ПУСТЫШКА. В Electron печать отчётов устроена так: скрытое
 * окно (`new BrowserWindow({ show: false })`), в него кладут HTML и вызывают
 * `webContents.print()` — так печатаются отчёты
 * (`electron-app/src/main/services/reportService.ts:104`). В браузере такого
 * окна нет, но есть РОВНО ТО ЖЕ, что нужно оператору: диалог печати браузера
 * (решение владельца 03.12.2026: «печать отчётов в вебе — диалог печати
 * браузера»).
 *
 * Поэтому окно здесь рабочее: `loadURL` помнит HTML из data:-адреса,
 * `webContents.print` открывает вкладку, пишет в неё этот HTML и вызывает
 * печать — тем же приёмом, что и рендерер (`ui/utils/printPreview.ts:376`:
 * `window.open` → `document.write` → `print()` из opener'а).
 *
 * ЧЕГО В БРАУЗЕРЕ НЕТ — И ЧТО ГОВОРИТ ПРИЧИНУ, А НЕ МОЛЧИТ:
 *   * `printToPDF` — PDF без диалога считается в скрытом окне Electron; в
 *     браузере такого окна нет (такие каналы и так отказаны картой отказов —
 *     `platform/web/failureMap.ts`);
 *   * `loadFile` — файловой системы у вкладки нет;
 *   * `getPrintersAsync` — список принтеров знает только машина оператора.
 */
type WebPrintWindow = {
  isDestroyed(): boolean;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  loadFile(path: string): Promise<void>;
  webContents: {
    send(channel: string, ...args: unknown[]): void;
    once(event: string, listener: (...args: unknown[]) => void): void;
    print(options: unknown, callback?: (ok: boolean, errorType?: string) => void): void;
    printToPDF(options: unknown): Promise<Uint8Array>;
    getPrintersAsync(): Promise<unknown[]>;
  };
};

/** HTML из data:-адреса — так его кладёт `renderHtmlWindow` (reportService.ts:112). */
function htmlFromDataUrl(url: string): string | null {
  const m = /^data:text\/html;charset=utf-8,([\s\S]*)$/.exec(url);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1] as string);
  } catch {
    return null;
  }
}

/** Открыть вкладку с HTML и вызвать в ней печать (приём — как в printPreview.ts). */
function printHtmlInBrowserTab(html: string): { ok: boolean; error?: string } {
  const opener = (globalThis as { open?: (u?: string, t?: string) => Window | null }).open;
  const w = opener?.('', '_blank');
  if (!w) return { ok: false, error: 'печать: браузер не открыл окно печати (заблокирован всплывающий диалог)' };
  try {
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.focus();
    w.print();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `печать: ${e instanceof Error ? e.message : String(e)}` };
  }
}

function createWebPrintWindow(_options?: { show?: boolean; webPreferences?: Record<string, unknown> }): WebPrintWindow {
  let html: string | null = null;
  let destroyed = false;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const win: WebPrintWindow = {
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true;
    },
    async loadURL(url: string) {
      const parsed = htmlFromDataUrl(url);
      if (parsed == null) {
        // Не data:-адрес ⇒ это не «отчёт в HTML», а попытка открыть внешний
        // адрес. В браузере окно печати так не умеет — отказ с причиной.
        throw new Error('в браузере окно печати умеет только HTML-отчёт (data:-адрес)');
      }
      html = parsed;
      const set = listeners.get('did-finish-load');
      if (set) for (const l of [...set]) l();
    },
    async loadFile(path: string) {
      throw new Error(
        `в браузере нет файловой системы: окно печати не может открыть файл ${String(path)} — печать картинок в вебе недоступна`,
      );
    },
    webContents: {
      send: (channel: string, ...args: unknown[]) => bus.ipcRenderer.send(channel, ...args),
      once: (event: string, listener: (...args: unknown[]) => void) => {
        let set = listeners.get(event);
        if (!set) listeners.set(event, (set = new Set()));
        set.add(listener);
      },
      print: (_options: unknown, callback?: (ok: boolean, errorType?: string) => void) => {
        if (destroyed) {
          callback?.(false, 'печать: окно закрыто');
          return;
        }
        if (!html) {
          callback?.(false, 'печать: в окно не загружен HTML отчёта');
          return;
        }
        const res = printHtmlInBrowserTab(html);
        callback?.(res.ok, res.ok ? undefined : res.error);
      },
      async printToPDF(): Promise<Uint8Array> {
        throw new Error(
          'PDF без диалога в браузере недоступен: он считается в скрытом окне Electron, которого у вкладки нет — печатайте через диалог браузера',
        );
      },
      async getPrintersAsync(): Promise<unknown[]> {
        throw new Error('в браузере список принтеров недоступен: принтеры знает только машина оператора');
      },
    },
  };
  return win;
}

/** Окно, которым управляют через `getAllWindows()` (события прогресса). */
const fakeWindow: WebPrintWindow = createWebPrintWindow();

/**
 * Конструктор окна: и `new BrowserWindow(...)`, и `getAllWindows()`.
 *
 * Тип объявлен руками: `Object.assign` возвращает функцию без «сигнатуры
 * конструктора», а код Electron пишет именно `new BrowserWindow({...})` —
 * без явного типа такая строка не проходит проверку типов.
 */
type WebWindowConstructor = {
  new (options?: { show?: boolean; webPreferences?: Record<string, unknown> }): WebPrintWindow;
  getAllWindows(): Array<WebPrintWindow>;
  getFocusedWindow(): null;
};

export const BrowserWindow = Object.assign(createWebPrintWindow, {
  getAllWindows(): Array<WebPrintWindow> {
    return [fakeWindow];
  },
  getFocusedWindow(): null {
    return null;
  },
}) as unknown as WebWindowConstructor;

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
