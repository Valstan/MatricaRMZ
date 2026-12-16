// Холодный старт ANDROID-ядра: планшетный порт общего порядка старта.
//
// Дом ПОРЯДКА — общий пакет `@matricarmz/client-core`
// (client-core/src/core/boot.ts): порядок и набор шагов одинаковы для всех
// платформ, иначе веб скопировал бы его молча — а разошлись бы не «ошибкой»,
// а «миграция прошла, данных не те». Здесь — только ПЛАТФОРМЕННАЯ реализация
// шагов: обвязка syncService, clientId, SyncManager, heartbeat.
//
// ПЕРЕНОС (09.12.2026, нить веб-паритета, §Этап 2 «Что дальше»): раньше порядок
// жил здесь, целиком.
//
// ПОВЕДЕНИЕ НЕ ИЗМЕНЕНО: тот же порядок (миграции → drizzle → обвязка →
// clientId → SyncManager → heartbeat), тот же clientId, тот же автосинк с
// интервалом 15 секунд, тот же heartbeat. Гейт boot.test.ts остаётся зелёным —
// он проверяет именно это.
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { SyncManager } from '../../../electron-app/src/main/services/syncManager.js';
import { startClientSettingsPolling } from '../../../electron-app/src/main/services/clientAdminService.js';
import {
  SettingsKey,
  settingsGetString,
  settingsSetString,
} from '../../../electron-app/src/main/services/settingsStore.js';

import { bootClientCore } from '@matricarmz/client-core/core/boot';
import type { AsyncSqlite } from '@matricarmz/client-core/db/asyncSqlite';
import type { AsyncDrizzleDb } from '@matricarmz/client-core/db/drizzleAsync';

import { getAndroidPlatformHooks } from '../shims/platform.js';
import { ensureClientId } from './clientId.js';
import { wireSyncForAndroid } from './syncWiring.js';

export type AndroidCoreConfig = {
  sqlite: AsyncSqlite;
  /** Дефолтный API base URL первой установки; после — правится настройкой в БД. */
  defaultApiBaseUrl: string;
  resetLocalDatabaseFiles: () => Promise<void>;
  /** Доставка sync:progress в renderer (авто/ручной синк SyncManager + админ-команды heartbeat). */
  onSyncProgress?: NonNullable<ConstructorParameters<typeof SyncManager>[3]>['onProgress'];
  log?: (msg: string) => void;
};

export type AndroidCore = {
  sqlite: AsyncSqlite;
  db: AsyncDrizzleDb;
  /** Тот же db, приведённый к типу портированных сервисов. */
  serviceDb: BetterSQLite3Database;
  clientId: string;
  apiBaseUrl: string;
  syncManager: SyncManager;
  /** Heartbeat /client/settings раз в минуту (внутри — и админ-команды синка). */
  startHeartbeat: () => void;
};

export async function bootAndroidCore(cfg: AndroidCoreConfig): Promise<AndroidCore> {
  const booted = await bootClientCore({
    sqlite: cfg.sqlite,
    defaultApiBaseUrl: cfg.defaultApiBaseUrl,
    ports: {
      wireSync: ({ sqlite, db }) => {
        wireSyncForAndroid({ sqlite, db, resetLocalDatabaseFiles: cfg.resetLocalDatabaseFiles });
      },
      ensureClientId: ({ db }) => ensureClientId(db as unknown as BetterSQLite3Database),
      readApiBaseUrl: async ({ db }) =>
        settingsGetString(db as unknown as BetterSQLite3Database, SettingsKey.ApiBaseUrl).catch(() => null),
      writeApiBaseUrl: async ({ db, apiBaseUrl }) => {
        await settingsSetString(db as unknown as BetterSQLite3Database, SettingsKey.ApiBaseUrl, apiBaseUrl);
      },
      createSyncManager: ({ db, clientId, apiBaseUrl }) => {
        // onSyncProgress прокидывается и в SyncManager (авто/ручной синк), и в
        // heartbeat-поллер (админ-команды): renderer слушает sync:progress через
        // мост, и обёртка обязана доставлять события обоих источников (как
        // emitSyncProgress в десктопном registerIpc).
        const syncManager = new SyncManager(
          db as unknown as BetterSQLite3Database,
          clientId,
          apiBaseUrl,
          cfg.onSyncProgress ? { onProgress: cfg.onSyncProgress } : {},
        );
        // Страховочный тик: доставку держат пробуждение сервером и сторож своих
        // правок (внутри SyncManager), интервал — на случай, когда они недоступны.
        // На Android интервал уменьшен до 15 секунд для более быстрой синхронизации.
        syncManager.startAuto(15_000);
        return syncManager;
      },
      startHeartbeat: ({ db, apiBaseUrl, clientId }) => {
        startClientSettingsPolling({
          db: db as unknown as BetterSQLite3Database,
          apiBaseUrl,
          clientId,
          version: getAndroidPlatformHooks().appVersion(),
          ...(cfg.log ? { log: cfg.log } : {}),
          ...(cfg.onSyncProgress ? { onSyncProgress: cfg.onSyncProgress } : {}),
        });
      },
      ...(cfg.log ? { log: cfg.log } : {}),
    },
  });

  return {
    sqlite: booted.sqlite,
    db: booted.db,
    serviceDb: booted.db as unknown as BetterSQLite3Database,
    clientId: booted.clientId,
    apiBaseUrl: booted.apiBaseUrl,
    syncManager: booted.syncManager as SyncManager,
    startHeartbeat: () => {
      void booted.startHeartbeat();
    },
  };
}
