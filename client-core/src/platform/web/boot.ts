// Старт веб-клиента: подъём реплики, синка и моста в браузере.
//
// ЧТО ЭТО. Оболочка №3 над общим рендерером клиента. Порядок — тот же, что
// у планшета и десктопа, и берётся из общего ядра (`client-core/src/core/boot.ts`),
// поэтому схема реплики и поведение синка на всех платформах одни и те же.
//
// ЗАЧЕМ ОТДЕЛЬНЫЙ ФАЙЛ, А НЕ ПРОСТО `bootClientCore`. Ядро задаёт ПОРЯДОК и
// КОНТРАКТ шагов; тела шагов платформенные. Здесь — тела для браузера:
//   * реплика — sqlite-wasm в Worker поверх OPFS (файл переживает вкладку);
//   * обвязка синка — те же точки инъекции, что у десктопа и планшета;
//   * clientId — устойчивый, из localStorage;
//   * мост — домены поверх ин-процесс шины.
//
// ЧЕСТНОСТЬ. Чего в браузере нет — того нет: диска, WIA-сканера, установщика
// .exe, почты ОС, PDF без диалога. Отказы — с причиной (карта отказов веба).
//
// ОБРАЗЕЦ: `android-app/src/platform/bootCapacitor.ts` (планшет) — тот же приём
// для WebView: платформенный порт общего порядка старта.

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { SyncManager } from '../../../../electron-app/src/main/services/syncManager.js';
import { startClientSettingsPolling } from '../../../../electron-app/src/main/services/clientAdminService.js';
import {
  SettingsKey,
  settingsGetString,
  settingsSetString,
} from '../../../../electron-app/src/main/services/settingsStore.js';
import { setSyncHost } from '../../../../electron-app/src/main/services/syncHost.js';
import { setSyncSessionProvider } from '../../../../electron-app/src/main/services/syncSession.js';
import { authSessionProvider } from '../../../../electron-app/src/main/services/authService.js';
import {
  setEnsureClientSchemaCompatibleImpl,
  setResetLocalDatabaseImpl,
  setSyncSqlExecutor,
} from '../../../../electron-app/src/main/services/syncService.js';
import { setSyncSqlLimits } from '../../../../electron-app/src/main/services/sync/upsertChunks.js';

import { bootClientCore } from '../../core/boot.js';
import { wireSyncForPlatform } from '../../core/syncWiring.js';
import type { AsyncSqlite } from '../../db/asyncSqlite.js';
import type { AsyncDrizzleDb } from '../../db/drizzleAsync.js';
import { ensureClientSchemaCompatible } from '../../db/migrations/clientSchemaCompatible.js';

import { ensureClientId } from './clientId.js';
import { wireIpcForWeb, type WebCore } from './ipcWiring.js';
import { openWebSqliteAdapter } from '../../sqlite/webSqlite.js';

/** Опции подъёма веб-клиента. */
export type WebBootOptions = {
  /** URL воркера браузерной реплики (задаёт сборщик веба). */
  workerUrl: string;
  /** URL wasm-файла sqlite-wasm (задаёт сборщик веба). */
  wasmUrl: string;
  /** Адрес сервера для ПЕРВОЙ установки; после — берётся из настроек реплики. */
  defaultApiBaseUrl: string;
  /** Версия приложения (для heartbeat и отчётов). */
  appVersion: string;
  /** Имя устройства для clientId (устойчивое между вкладками). */
  deviceName?: string;
  /** Путь файла реплики внутри OPFS. */
  replicaPath?: string;
  log?: (message: string) => void;
};

/**
 * Поднять веб-клиент.
 *
 * Порядок шагов — общий (`bootClientCore`): миграции → drizzle → обвязка
 * синка → адрес сервера → clientId → SyncManager → heartbeat.
 */
export async function bootWebClient(options: WebBootOptions): Promise<WebCore> {
  const log = options.log ?? (() => {});
  const deviceName = options.deviceName ?? 'web';

  // Реплика: настоящий файл в OPFS (Worker + sqlite-wasm). Переживает вкладку —
  // иначе после перезагрузки пришлось бы тянуть парк заново.
  const sqlite: AsyncSqlite = await openWebSqliteAdapter({
    workerUrl: options.workerUrl,
    wasmUrl: options.wasmUrl,
    path: options.replicaPath ?? '/client-core.sqlite3',
  });

  const booted = await bootClientCore({
    sqlite,
    defaultApiBaseUrl: options.defaultApiBaseUrl,
    ports: {
      wireSync: ({ sqlite: s, db }: { sqlite: AsyncSqlite; db: AsyncDrizzleDb }) => {
        wireSyncForWeb(s, db, deviceName, options.appVersion);
      },
      ensureClientId: ({ db }: { db: AsyncDrizzleDb }) =>
        ensureClientId(db as unknown as BetterSQLite3Database, deviceName),
      readApiBaseUrl: async ({ db }: { db: AsyncDrizzleDb }) =>
        settingsGetString(db as unknown as BetterSQLite3Database, SettingsKey.ApiBaseUrl).catch(() => null),
      writeApiBaseUrl: async ({ db, apiBaseUrl }: { db: AsyncDrizzleDb; apiBaseUrl: string }) => {
        await settingsSetString(db as unknown as BetterSQLite3Database, SettingsKey.ApiBaseUrl, apiBaseUrl);
      },
      createSyncManager: ({ db, clientId, apiBaseUrl }: { db: AsyncDrizzleDb; clientId: string; apiBaseUrl: string }) => {
        const syncManager = new SyncManager(
          db as unknown as BetterSQLite3Database,
          clientId,
          apiBaseUrl,
        );
        syncManager.startAuto(30_000);
        return syncManager;
      },
      startHeartbeat: ({ db, apiBaseUrl, clientId }: { db: AsyncDrizzleDb; apiBaseUrl: string; clientId: string }) => {
        startClientSettingsPolling({
          db: db as unknown as BetterSQLite3Database,
          apiBaseUrl,
          clientId,
          version: options.appVersion,
          log,
        });
      },
      log,
    },
  });

  const core: WebCore = {
    db: booted.db,
    serviceDb: booted.db as unknown as BetterSQLite3Database,
    clientId: booted.clientId,
    apiBaseUrl: booted.apiBaseUrl,
    syncManager: booted.syncManager,
  };

  // Мост: настоящие домены клиента поверх ин-процесс шины.
  wireIpcForWeb(core);

  log(`веб-клиент поднят: clientId=${booted.clientId} api=${booted.apiBaseUrl}`);
  return core;
}

/**
 * Обвязка движка синка для браузера.
 *
 * Тела движка — те же, что у десктопа и планшета (`syncService.ts`); здесь
 * только значения портов. Копии движка нет и быть не должно: два движка
 * разошлись бы тихо (риск №1 плана нитки).
 */
function wireSyncForWeb(
  sqlite: AsyncSqlite,
  db: AsyncDrizzleDb,
  deviceName: string,
  appVersion: string,
): void {
  // Хост платформы: у вкладки нет ни каталога данных программы, ни перезапуска
  // процесса — есть перезагрузка страницы.
  setSyncHost({
    userDataPath: () => '/web/userData',
    appVersion: () => appVersion,
    relaunch: () => {
      (globalThis as { location?: { reload?: () => void } }).location?.reload?.();
    },
    exit: () => {},
    appendLog: (line) => console.info(`[web-sync] ${line}`),
  });
  setSyncSessionProvider(authSessionProvider);

  wireSyncForPlatform(sqlite, {
    setSyncSqlExecutor: (executor) =>
      setSyncSqlExecutor(executor as unknown as Parameters<typeof setSyncSqlExecutor>[0]),
    // Байтовый кап bridge-вызова: 700 КБ по .length ≈ до ~1.5 МБ UTF-8 (GOTCHAS M74).
    setSyncSqlLimits: ({ maxBindParams, maxChunkBytes }) =>
      setSyncSqlLimits({ maxBindParams, maxChunkBytes }),
  });

  setEnsureClientSchemaCompatibleImpl(async (dbArg, serverSchema, opts) =>
    ensureClientSchemaCompatible(
      dbArg as unknown as AsyncDrizzleDb,
      sqlite,
      serverSchema as Parameters<typeof ensureClientSchemaCompatible>[2],
      opts as Parameters<typeof ensureClientSchemaCompatible>[3],
    ),
  );
  setResetLocalDatabaseImpl(async () => ({
    ok: false as const,
    error:
      'в браузере локальную реплику не пересоздать автоматически: файл лежит в OPFS профиля — сбросить его можно только очисткой данных сайта',
  }));

  void deviceName;
}
