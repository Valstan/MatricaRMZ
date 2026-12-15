// Ин-процесс шина IPC для браузера: ipcMain / ipcRenderer / contextBridge.
//
// ЗАЧЕМ ОТДЕЛЬНЫЙ ФАЙЛ (а не в `platform/web/shims.ts`). Шина — это НЕ шим
// платформы, а МЕХАНИЗМ доставки вызовов: тот же самый, что у Electron
// (contextBridge + ipcRenderer.invoke), только без процесса Electron. Правило
// «у каждого правила один дом»: шина одна, платформенные отказы — свои
// (планшет — `TABLET_*`, браузер — `WEB_*`).
//
// ОБРАЗЕЦ: `android-app/src/shims/electron.ts` (планшет) — там тот же механизм
// для WebView. Разница здесь — в отказах (карта отказов браузера) и в том, что
// браузеру не нужен `UtilityProcess`, `session` и прочий Electron-хвост.
//
// ОТЛИЧИЕ ОТ ELECTRON, ВАЖНОЕ ДЛЯ РАБОТЫ:
//  * `ipcMain.handle` — ИЗМЕНЯЕМЫЙ метод объекта: `installSectionIpcGate`
//    (electron-app/src/main/ipc/sectionGate.ts:555) подменяет его на время
//    установки гейта разделов. Если свойство не мутабельно — гейт не встанет,
//    и разделы перестанут закрываться (тихая утечка прав).
//  * `ipcRenderer.invoke` для незарегистрированного канала отвечает
//    `{ ok: false, error: <причина> }`, а не бросает: renderer ждёт этот формат
//    от каждого домена, и «краш» превратился бы в белый экран.

import { channelRefusalReason, type PlatformFailureMap } from '../failures.js';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: unknown, ...args: unknown[]) => void;

export type BrowserIpcBus = {
  ipcMain: {
    handle(channel: string, handler: IpcHandler): void;
    removeHandler(channel: string): void;
    on(channel: string, listener: IpcListener): void;
  };
  ipcRenderer: {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    send(channel: string, ...args: unknown[]): void;
    on(channel: string, listener: IpcListener): void;
    removeListener(channel: string, listener: IpcListener): void;
  };
  contextBridge: {
    exposeInMainWorld(key: string, value: unknown): void;
  };
  /** Счётчик незарегистрированных каналов — для диагностики и гейта. */
  missedChannels(): string[];
};

/**
 * Создать ин-процесс шину браузера.
 *
 * `failureMap` — карта отказов платформы (у веба — `WEB_FAILURE_MAP`):
 * она отвечает на вопрос «почему этого канала/домена в браузере нет».
 */
export function createBrowserIpcBus(failureMap: PlatformFailureMap): BrowserIpcBus {
  const handlers = new Map<string, IpcHandler>();
  const listeners = new Map<string, Set<IpcListener>>();
  const missed = new Set<string>();

  const ipcEvent = Object.freeze({ sender: { send: sendToRenderer } });

  function sendToRenderer(channel: string, ...args: unknown[]): void {
    const set = listeners.get(channel);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(ipcEvent, ...args);
      } catch (e) {
        console.error(`[web-ipc] ошибка слушателя канала ${channel}:`, e);
      }
    }
  }

  const ipcMain = {
    handle(channel: string, handler: IpcHandler): void {
      handlers.set(channel, handler);
    },
    removeHandler(channel: string): void {
      handlers.delete(channel);
    },
    on(channel: string, listener: IpcListener): void {
      let set = listeners.get(channel);
      if (!set) listeners.set(channel, (set = new Set()));
      set.add(listener);
    },
  };

  const ipcRenderer = {
    async invoke(channel: string, ...args: unknown[]): Promise<unknown> {
      const handler = handlers.get(channel);
      if (!handler) {
        // Незарегистрированный канал — это отказ с ПРИЧИНОЙ, а не «ничего».
        // Причина берётся из карты отказов платформы: у веба свой список
        // (client-core/src/platform/web/failureMap.ts), у планшета — свой.
        if (!missed.has(channel)) {
          missed.add(channel);
          console.warn(`[web-ipc] канал не заведён: ${channel}`);
        }
        const reason = channelRefusalReason(channel, failureMap);
        return {
          ok: false,
          error: reason
            ? `канал не заведён в браузере: ${channel} — ${reason}`
            : `канал не заведён в браузере: ${channel}`,
        };
      }
      return handler(ipcEvent, ...args);
    },
    send(channel: string, ...args: unknown[]): void {
      sendToRenderer(channel, ...args);
    },
    on(channel: string, listener: IpcListener): void {
      let set = listeners.get(channel);
      if (!set) listeners.set(channel, (set = new Set()));
      set.add(listener);
    },
    removeListener(channel: string, listener: IpcListener): void {
      listeners.get(channel)?.delete(listener);
    },
  };

  return {
    ipcMain,
    ipcRenderer,
    contextBridge: {
      /**
       * Положить API в глобальную область.
       *
       * В Electron `contextBridge.exposeInMainWorld` ОПРЕДЕЛЯЕТ свойство
       * (`Object.defineProperty` с `configurable: false`) — повторное присваивание
       * потом падает. В браузере определения нет, и обычное присваивание
       * `window.matrica = …` тоже может падать: свойство `matrica` на `Window`
       * read-only (если страницу открыли с уже объявленным `window.matrica`).
       *
       * Поэтому определяем свойство ЯВНО: `defineProperty` с `configurable: true`
       * — тогда и повторный вызов, и чтение работают, и в браузере, и в Electron.
       */
      exposeInMainWorld(key: string, value: unknown): void {
        Object.defineProperty(globalThis, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
    },
    missedChannels: () => [...missed].sort(),
  };
}
