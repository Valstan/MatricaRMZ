/**
 * Пересборка локальной реплики: пометка «идёт» и чтение времени начала.
 *
 * Зачем это нужно (инцидент 02.12.2026, PC78 — промт КАРМАНА #675):
 * машина пересобирала реплику по команде сервера (`reset_sync_state_and_pull` —
 * курсор в ноль и полный pull журнала на 6,5 млн записей). Всё это время push не
 * идёт, и строки, которые оператор заводит в это время, копятся в очереди.
 * Через 15 минут счётчик «застряло» поднимал тревогу «очередь отправки на сервер
 * застряла» — а очередь ждала не застоя, а конца пересборки: как только
 * пересборка догнала журнал, всё ушло само (PC78: тревога 10:24:58, очередь
 * обнулилась 10:34:59, данные целы).
 *
 * Правило отсрочки: пересборка даёт отсрочку, но только на время её самой.
 * Строка, которая висела ДО начала пересборки, отсрочки не получает — она
 * застряла по-настоящему, и про неё тревога обязана прозвучать.
 *
 * Метка живёт в базе, а не в памяти: пересборка длинная (десятки минут), а
 * снимок диагностики и проба очереди идут из другого места программы.
 */
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { SqlExecutor } from '../../database/sqlExecutor.js';
import { SettingsKey, settingsGetNumber, settingsSetNumber } from '../settingsStore.js';

/** Пометить: пересборка началась. Возвращает время начала (unix-мс). */
export async function markRebuildStarted(db: BetterSQLite3Database): Promise<number> {
  const at = Date.now();
  await settingsSetNumber(db, SettingsKey.RebuildStartedAt, at);
  return at;
}

/** Пометить: пересборка закончилась — отсрочка кончилась вместе с ней. */
export async function markRebuildFinished(db: BetterSQLite3Database): Promise<void> {
  await settingsSetNumber(db, SettingsKey.RebuildStartedAt, 0);
}

/** Когда началась пересборка (unix-мс); `null` — пересборки нет. */
export async function readRebuildStartedAt(db: BetterSQLite3Database): Promise<number | null> {
  const at = Number(await settingsGetNumber(db, SettingsKey.RebuildStartedAt, 0));
  return Number.isFinite(at) && at > 0 ? at : null;
}

/**
 * То же, но через исполнитель запросов — для проб, у которых нет открытой БД
 * (проба очереди: программа может закрыть базу, и тогда «не знаю» — честный
 * ответ, а не ноль).
 */
export async function readRebuildStartedAtExec(exec: SqlExecutor): Promise<number | null> {
  try {
    const row = await exec.get<{ value: string | number | null }>('SELECT value FROM sync_state WHERE key = ?', [
      SettingsKey.RebuildStartedAt,
    ]);
    const at = Number(row?.value ?? 0);
    return Number.isFinite(at) && at > 0 ? at : null;
  } catch {
    return null;
  }
}
