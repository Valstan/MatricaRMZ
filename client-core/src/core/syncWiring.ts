// Обвязка движка синка для клиентской платформы — ПОРТЫ, а не тела.
//
// ЗАЧЕМ ПОРТ. Тело движка синка живёт в `electron-app/src/main/services/syncService.ts`
// (6900 строк) и ОСТАЁТСЯ там: копия движка — это второй движок (риск №1 в плане
// нитки: «через полгода будет два разных движка синка»). Обвязка же — это
// ПРАВИЛО: «как именно клиентская платформа подставляет свою реплику в движок».
// Правило одно на все платформы; различаются только ЗНАЧЕНИЯ портов.
//
// ЧТО ЗДЕСЬ. Сборка исполнителя SQL поверх шва `AsyncSqlite` + транзакция поверх
// него. Это чистая механика (не привязана ни к Electron, ни к планшету) и
// потому живёт в переносимом ядре.
//
// ПОРТЫ (их задаёт платформа):
//   * `setSyncSqlExecutor`      — куда положить исполнителя (тело движка);
//   * `setEnsureClientSchemaCompatibleImpl` — мигратор схемы сервера;
//   * `setResetLocalDatabaseImpl` — как пересоздать реплику;
//   * `setSyncHost`             — каталог/версия/перезапуск платформы;
//   * `setSyncSessionProvider`  — откуда брать сессию;
//   * `setSyncSqlLimits`        — лимиты батча под платформу.
//
// ПЕРЕНОС (09.12.2026, нить веб-паритета, §Этап 2 «Что дальше»): раньше эти
// правила жили в `android-app/src/core/syncWiring.ts`, и веб скопировал бы их
// молча — а разошлись бы не «ошибкой», а «синк идёт, но данные не те».
//
// ОБРАЗЕЦ: `android-app/src/core/syncWiring.ts` (планшет) — до переноса тело
// было там единственным.

import type { AsyncSqlite, SqlValue } from '../db/asyncSqlite.js';

/**
 * Исполнитель SQL для движка синка.
 *
 * Контракт — тот же, что у десктопного `database/sqlExecutor.ts`: `run/all/get/exec`
 * и транзакция. Движок синка работает с ним одинаково на всех платформах.
 */
export type SyncSqlExecutor = {
  run(sql: string, params?: unknown[]): Promise<unknown>;
  all(sql: string, params?: unknown[]): Promise<unknown[]>;
  get(sql: string, params?: unknown[]): Promise<unknown>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T>;
};

/**
 * Собрать исполнителя поверх шва `AsyncSqlite`.
 *
 * Транзакция — `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`. IMMEDIATE (а не
 * DEFERRED) — потому что движок синка сначала пишет, потом читает: при
 * DEFERRED отложенная блокировка дала бы «SQLITE_BUSY» в середине батча.
 *
 * Ошибка в теле транзакции откатывает её и перебрасывается НАРУЖУ (искажение
 * ошибки было бы хуже самой ошибки: потерялся бы «auth required»).
 */
export function createSyncSqlExecutor(sqlite: AsyncSqlite): SyncSqlExecutor {
  return {
    run: async (sql, params = []) => sqlite.run(sql, params as SqlValue[]),
    all: async (sql, params = []) => sqlite.all(sql, params as SqlValue[]),
    get: async (sql, params = []) => sqlite.get(sql, params as SqlValue[]),
    exec: async (sql) => {
      await sqlite.exec(sql);
    },
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      await sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(sqlite);
        await sqlite.exec('COMMIT');
        return result;
      } catch (e) {
        try {
          await sqlite.exec('ROLLBACK');
        } catch {
          // важно не заслонить исходную ошибку
        }
        throw e;
      }
    },
  };
}

/**
 * Порты обвязки: куда положить исполнителя и остальные подстановки движка.
 *
 * Имена — те же, что у точек инъекции `electron-app/src/main/services/syncService.ts`
 * (`setSyncSqlExecutor`, `setEnsureClientSchemaCompatibleImpl`, `setResetLocalDatabaseImpl`),
 * чтобы читалось «один и тот же движок, разные исполнители».
 *
 * Обязателен только `setSyncSqlExecutor`: без него движку нечем ходить в реплику.
 * Остальное — платформенное и подставляется платформой рядом (мигратор схемы
 * сервера, сброс реплики, хост, провайдер сессии, лимиты батча).
 */
export type SyncWiringPorts = {
  /** Положить исполнителя SQL в движок синка. */
  setSyncSqlExecutor: (executor: SyncSqlExecutor) => void;
  /** Подставить мигратор схемы сервера (async-версия). */
  setEnsureClientSchemaCompatibleImpl?: (impl: (db: unknown, serverSchema: unknown, opts?: unknown) => Promise<unknown>) => void;
  /** Подставить сброс локальной реплики (пересоздание файла БД). */
  setResetLocalDatabaseImpl?: (impl: (db: unknown, reason: string) => Promise<{ ok: boolean; error?: string }>) => void;
  /** Хост платформы: каталог данных, версия, перезапуск, выход, журнал. */
  setSyncHost?: (host: {
    userDataPath: () => string;
    appVersion: () => string;
    relaunch: () => void;
    exit: () => void;
    appendLog: (line: string) => void;
  }) => void;
  /** Откуда движок берёт сессию (логин/токены). */
  setSyncSessionProvider?: (provider: unknown) => void;
  /** Лимиты батча под платформу (кап числа bind-параметров и размера чанка). */
  setSyncSqlLimits?: (limits: { maxBindParams: number; maxChunkBytes: number }) => void;
};

/**
 * Обвязать движок синка с клиентской платформой.
 *
 * Порядок НЕ важен для движка (он читает исполнителя в момент вызова), но
 * зафиксирован в одном месте — чтобы две платформы не разошлись в том, ЧТО
 * подставляется.
 */
export function wireSyncForPlatform(sqlite: AsyncSqlite, ports: SyncWiringPorts): void {
  ports.setSyncSqlExecutor(createSyncSqlExecutor(sqlite));
  if (ports.setSyncSqlLimits) {
    ports.setSyncSqlLimits({ maxBindParams: 900, maxChunkBytes: 700_000 });
  }
}
