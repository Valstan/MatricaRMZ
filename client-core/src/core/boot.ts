// Порядок холодного старта клиентского ядра — ПРАВИЛО ОДНО на все платформы.
//
// ПОЧЕМУ ПОРТ, А НЕ ТЕЛО. Тело старта у каждой платформы своё: планшет
// поднимает Capacitor-реплику, веб — sqlite-wasm в OPFS, десктоп —
// better-sqlite3. Общее у них РОВНО ОДНО: порядок и набор шагов.
//
// Порядок (его и держит этот файл):
//   1. миграции клиентской схемы  — реплика обязана иметь ту же схему, что и
//      десктоп, ДО первого чтения;
//   2. drizzle поверх шва         — дальше все сервисы работают с ней;
//   3. обвязка движка синка        — исполнитель SQL, мигратор, reset;
//   4. clientId                    — устойчивый идентификатор клиента;
//   5. SyncManager                 — работа с сервером;
//   6. heartbeat                   — фоновые команды администратора.
//
// ПЕРЕНОС (09.12.2026, нить веб-паритета, §Этап 2 «Что дальше»): раньше порядок
// жил в `android-app/src/core/boot.ts`, и веб скопировал бы его молча — а
// разошлись бы не «ошибкой», а «миграция прошла, данных не те».
//
// ОБРАЗЕЦ: `android-app/src/core/boot.ts` (планшет) — тот же порядок, до
// переноса тело было там единственным.

import type { AsyncSqlite } from '../db/asyncSqlite.js';
import { createDrizzleAsync, type AsyncDrizzleDb } from '../db/drizzleAsync.js';
import { migrateSqliteAsync } from '../db/migrate.js';

/**
 * Шаги, которые различаются между платформами.
 *
 * Каждый шаг — порт: платформа даёт реализацию, ядро задаёт порядок.
 */
export type BootPorts = {
  /**
   * Обвязка движка синка (шаг 3): исполнитель SQL поверх реплики, мигратор
   * схемы сервера и сброс локальной БД.
   */
  wireSync: (args: { sqlite: AsyncSqlite; db: AsyncDrizzleDb }) => void | Promise<void>;
  /**
   * Устойчивый идентификатор клиента (шаг 4). Формат — как у десктопа:
   * `<host>-<uuid>` (его понимают и sidecar-валидация, и флот-инструменты).
   */
  ensureClientId: (args: { db: AsyncDrizzleDb }) => Promise<string>;
  /**
   * Создание менеджера синка (шаг 5). Тело — платформенное (SyncManager
   * десктопа), поэтому ядро его только запрашивает.
   */
  createSyncManager: (args: {
    db: AsyncDrizzleDb;
    clientId: string;
    apiBaseUrl: string;
  }) => unknown;
  /**
   * Чтение/запись адреса сервера в настройках реплики (шаг 3.5 — между
   * обвязкой и clientId): `null` означает «не задан — взять умолчание».
   */
  readApiBaseUrl?: (args: { db: AsyncDrizzleDb }) => Promise<string | null>;
  writeApiBaseUrl?: (args: { db: AsyncDrizzleDb; apiBaseUrl: string }) => Promise<void>;
  /** Запуск heartbeat/фоновых команд (шаг 6). */
  startHeartbeat?: (args: {
    db: AsyncDrizzleDb;
    apiBaseUrl: string;
    clientId: string;
  }) => void | Promise<void>;
  /** Лог старта (диагностика). */
  log?: (message: string) => void;
};

export type BootOptions = {
  /** Реплика: уже открытая платформенная БД. */
  sqlite: AsyncSqlite;
  /** Адрес сервера для ПЕРВОЙ установки; после — берётся из настроек реплики. */
  defaultApiBaseUrl: string;
  ports: BootPorts;
};

export type BootedCore = {
  sqlite: AsyncSqlite;
  db: AsyncDrizzleDb;
  clientId: string;
  apiBaseUrl: string;
  syncManager: unknown;
  startHeartbeat: () => void | Promise<void>;
};

/**
 * Холодный старт клиентского ядра.
 *
 * Порядок шагов — см. шапку файла. Каждый шаг обязан быть выполнен ДО следующего:
 * читать реплику до миграций нельзя (схема может отстать), а обвязывать синк
 * до мигратора — нельзя (мигратору нужен готовый исполнитель).
 */
export async function bootClientCore(options: BootOptions): Promise<BootedCore> {
  const { sqlite, ports } = options;
  const log = ports.log ?? (() => {});

  // 1. Миграции клиентской схемы.
  await migrateSqliteAsync(sqlite);

  // 2. Drizzle поверх шва — с этого момента сервисы читают реплику.
  const db = createDrizzleAsync(sqlite);

  // 3. Обвязка движка синка (исполнитель SQL, мигратор, reset).
  await ports.wireSync({ sqlite, db });

  // 3.5. Адрес сервера: из реплики, иначе умолчание первой установки.
  const stored = ports.readApiBaseUrl ? await ports.readApiBaseUrl({ db }) : null;
  const apiBaseUrl = (stored ?? '').trim() || options.defaultApiBaseUrl;
  if (!stored && ports.writeApiBaseUrl) {
    await ports.writeApiBaseUrl({ db, apiBaseUrl });
  }

  // 4. Устойчивый идентификатор клиента.
  const clientId = await ports.ensureClientId({ db });

  // 5. Менеджер синка.
  const syncManager = ports.createSyncManager({ db, clientId, apiBaseUrl });

  // 6. Heartbeat и фоновые команды администратора.
  const startHeartbeat = async (): Promise<void> => {
    if (!ports.startHeartbeat) return;
    await ports.startHeartbeat({ db, apiBaseUrl, clientId });
  };
  log(`клиентское ядро поднято: clientId=${clientId} api=${apiBaseUrl}`);

  return { sqlite, db, clientId, apiBaseUrl, syncManager, startHeartbeat };
}
