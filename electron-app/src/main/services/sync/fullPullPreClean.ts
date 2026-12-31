/**
 * Предварительная чистка строгих реплик перед холодным снапшотом (грабля M284).
 *
 * Зачем: `clearLocalSyncTablesForFullPull` чистил ручным списком только EAV-ядро и
 * аккаунты. Строгие реплики (`employees`, `directory_departments`, `ppe_*`, …) не
 * чистились нигде, а холодный снапшот отдаёт только живые строки — удалённая на
 * сервере строка переживала полный pull и продолжала читаться офлайн.
 *
 * Объём чистки — только server-managed (pull-only) таблицы из карты владения
 * `SYNC_TABLE_OWNERSHIP`: клиент их не пишет, значит локальных неотправленных
 * строк в них нет и потерять при чистке нечего. Таблицы с клиентским push
 * (`card_drafts`, `ui_screens`, `erp_nomenclature`, `chat_reads`, `erp_tool_instances`,
 * карточки двигателей/изделий/платежей) не трогаем: там могут лежать строки
 * оператора, которые ещё не доехали до сервера.
 *
 * Второе условие — таблица обязана быть в `SyncTableRegistry`: полный pull идёт по
 * списку реестра, и таблицы вне него снапшотом не перезальются. Чистить то, что
 * не приедет обратно, — значит потерять реплику молча.
 */
import { SERVER_MANAGED_SYNC_TABLES, SyncTableRegistry } from '@matricarmz/shared';

export type FullPullPreCleanPlan = {
  /** Server-managed таблицы, которые есть локально и которые надо опустошить. */
  toClear: string[];
  /** Server-managed таблицы, которых в локальной базе нет — чистить нечего. */
  missing: string[];
};

/** Имя таблицы приходит из собственных констант проекта; фильтр — страховка от инъекции в raw SQL. */
const SAFE_TABLE_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * Какие локальные таблицы опустошить перед полным pull.
 *
 * @param existingTables имена таблиц локальной базы (`sqlite_master`).
 */
export function planFullPullPreClean(existingTables: Iterable<string>): FullPullPreCleanPlan {
  const existing = new Set<string>();
  for (const raw of existingTables) {
    const name = String(raw ?? '').trim();
    if (name) existing.add(name);
  }
  const pulledTables = new Set<string>(SyncTableRegistry.tableNames() as readonly string[]);
  const toClear: string[] = [];
  const missing: string[] = [];
  for (const table of SERVER_MANAGED_SYNC_TABLES) {
    if (!SAFE_TABLE_NAME.test(table)) continue;
    if (!pulledTables.has(table)) continue;
    if (existing.has(table)) toClear.push(table);
    else missing.push(table);
  }
  toClear.sort();
  missing.sort();
  return { toClear, missing };
}
