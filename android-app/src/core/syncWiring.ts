// Обвязка портированного syncService для android (Ф1.4): подставляет
// async-исполнитель, мигратор и reset-флоу через injection-точки syncService.
// Вызывается один раз на boot, до первого runSync.
//
// Дом ПРАВИЛА (исполнитель SQL поверх шва `AsyncSqlite` + транзакция) — общий
// пакет `@matricarmz/client-core` (client-core/src/core/syncWiring.ts): правило
// одно на все платформы. Здесь — только ПЛАТФОРМЕННЫЕ значения портов.
//
// ПЕРЕНОС (09.12.2026, нить веб-паритета, §Этап 2 «Что дальше»): раньше тело
// обвязки жило здесь целиком.
//
// ПОВЕДЕНИЕ НЕ ИЗМЕНЕНО: те же точки инъекции, тот же мигратор, тот же
// лимит батча (900 bind-параметров / 700 КБ на чанк — GOTCHAS M74: Capacitor-мост
// парсит каждый вызов как один JSON в Java-куче (256 МБ), и upsert прод-масштаба
// валил процесс OOM'ом до ответа SQLite). Гейт syncWiring.test.ts (настоящий
// alignSchemaWithServer сквозь executor) остаётся зелёным.
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  setEnsureClientSchemaCompatibleImpl,
  setResetLocalDatabaseImpl,
  setSyncSqlExecutor,
} from '../../../electron-app/src/main/services/syncService.js';
import { setSyncSqlLimits } from '../../../electron-app/src/main/services/sync/upsertChunks.js';
import { setSyncHost } from '../../../electron-app/src/main/services/syncHost.js';
import { setSyncSessionProvider } from '../../../electron-app/src/main/services/syncSession.js';
import { authSessionProvider } from '../../../electron-app/src/main/services/authService.js';
import { appendMainLogLine } from '../shims/logger.js';
import type { SqlExecutor } from '../../../electron-app/src/main/database/sqlExecutor.js';

import { wireSyncForPlatform } from '@matricarmz/client-core/core/syncWiring';
import type { AsyncSqlite } from '@matricarmz/client-core/db/asyncSqlite';
import type { AsyncDrizzleDb } from '@matricarmz/client-core/db/drizzleAsync';

import { ensureClientSchemaCompatible } from '../db/migrations/clientSchemaCompatible.js';
import { getAndroidPlatformHooks } from '../shims/platform.js';

export type AndroidSyncWiring = {
  sqlite: AsyncSqlite;
  db: AsyncDrizzleDb;
  /** Пересоздание локальной реплики на планшете (drop файла БД силами Capacitor-слоя). */
  resetLocalDatabaseFiles: () => Promise<void>;
};

export function wireSyncForAndroid(w: AndroidSyncWiring): void {
  // Платформенный хост движка синка: на планшете всё живёт в одном WebView, поэтому
  // каталог, версия и перезапуск берутся из хуков Capacitor-слоя — так же, как их
  // брал `electron`-шим до появления хоста.
  setSyncHost({
    // Только ключ для шима `node:fs/promises`: реального каталога у WebView нет.
    userDataPath: () => '/android/userData',
    appVersion: () => getAndroidPlatformHooks().appVersion(),
    relaunch: () => getAndroidPlatformHooks().relaunch(),
    exit: () => {},
    appendLog: (line) => appendMainLogLine(null, line),
  });
  // Сессию читает тот же процесс, что и логинится, — провайдер прямой, без порта.
  setSyncSessionProvider(authSessionProvider);

  // Общий порт: исполнитель SQL поверх реплики + лимиты батча.
  wireSyncForPlatform(w.sqlite, {
    setSyncSqlExecutor: (executor) => setSyncSqlExecutor(executor as unknown as SqlExecutor),
    // Легаси-кап 999 bind-переменных системного SQLite + байтовый кап bridge-вызова:
    // 700 КБ по .length ≈ до ~1.5 МБ UTF-8 — с запасом от капа кучи.
    setSyncSqlLimits: ({ maxBindParams, maxChunkBytes }) =>
      setSyncSqlLimits({ maxBindParams, maxChunkBytes }),
  });

  // Мигратор и reset подставляются ОТДЕЛЬНО от исполнителя: они платформенные
  // (мигратор — async-порт из client-core, reset — пересоздание файла БД силами
  // Capacitor-слоя), а общий порт задаёт только исполнителя и лимиты.
  //
  // Сигнатура electron-мигратора — (db, schema, opts); android-порт дополнительно
  // получает низкоуровневый фасад для будущих цепочек 12→N.
  setEnsureClientSchemaCompatibleImpl(async (db, serverSchema, opts) =>
    ensureClientSchemaCompatible(
      db as unknown as AsyncDrizzleDb,
      w.sqlite,
      serverSchema as Parameters<typeof ensureClientSchemaCompatible>[2],
      opts as Parameters<typeof ensureClientSchemaCompatible>[3],
    ),
  );
  setResetLocalDatabaseImpl(async (_db: BetterSQLite3Database, reason: string) => {
    try {
      await w.resetLocalDatabaseFiles();
      getAndroidPlatformHooks().relaunch();
      return { ok: true as const };
    } catch (e) {
      return { ok: false as const, error: `android reset failed (${reason}): ${String(e)}` };
    }
  });
}
