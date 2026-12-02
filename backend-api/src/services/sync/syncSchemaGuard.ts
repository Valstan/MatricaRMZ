import { LedgerTableName } from '@matricarmz/ledger';
import { SyncTableName } from '@matricarmz/shared';
import { pool } from '../../database/db.js';
import { logError, logInfo } from '../../utils/logger.js';
import { SERVER_ONLY_SYNC_TABLES } from './serverOnlySyncTables.js';

const DEFAULT_SCHEMA = 'public';

/**
 * Таблицы, которые НАМЕРЕННО несут колонки транспорта синка (`sync_status`,
 * `last_server_seq`), но в sync-контракт ещё не входят.
 *
 * Колонки заводятся вместе с таблицей (B3/R1, миграция 0086), потому что
 * добавить их позже на живой таблице дороже, чем сразу; вход в контракт —
 * отдельный шаг R3 с правкой реестра, DTO, ledger-enum и ОБЕИХ клиентских
 * цепочек миграций. Без этого списка сторож писал ERROR на каждом старте
 * бэкенда о состоянии, которое запланировано, — а сторож, который регулярно
 * кричит на ожидаемое, перестают читать. Ровно так гейт становится
 * декоративным.
 *
 * Список обязан оставаться узким и временным: как только таблица войдёт в
 * SyncTableName, запись отсюда надо убрать — за этим следит проверка ниже.
 *
 * Отдельный список — серверные таблицы, которые в контракт не войдут никогда
 * (`serverOnlySyncTables.ts`): там замысел другой, и лежит он в своём файле.
 */
// Пусто с B4/E3: erp_engine_cards вошла в контракт, запись снята тем же PR.
// Ожидающих таблиц сейчас нет.
export const SYNC_COLUMNS_PENDING_CONTRACT: Readonly<Record<string, string>> = {};

function guardMode() {
  const raw = String(process.env.MATRICA_SYNC_GUARD ?? 'warn').toLowerCase();
  if (raw === 'off' || raw === 'false' || raw === '0') return 'off';
  if (raw === 'strict' || raw === 'hard') return 'strict';
  return 'warn';
}

function handleMismatch(message: string, tables: string[]) {
  const mode = guardMode();
  logError(message, { tables, mode });
  if (mode === 'strict') {
    throw new Error(message);
  }
}

/**
 * Решение сторожа — чистая функция: на входе контракт и то, что нашлось в БД.
 *
 * Вынесено отдельно от запроса к БД, чтобы решение проверялось тестом без базы:
 * сторож, который на серверных таблицах кричит «ошибка», обесценивает себя —
 * а проверить это без БД нечем.
 */
export type SyncSchemaVerdict = {
  /** Таблицы контракта синка, которых нет в журнале (LedgerTableName). */
  missingInLedger: string[];
  /** Записи списка ожидания контракта, уже попавшие в контракт (список протух). */
  stalePendingContract: string[];
  /** Серверные таблицы вне контракта, попавшие в контракт (список протух). */
  staleServerOnly: string[];
  /** Таблицы с sync-колонками, которых нет ни в контракте, ни в известных списках. */
  missingInSyncList: string[];
  /** Таблицы списка ожидания контракта, найденные в БД. */
  pendingContract: string[];
  /** Серверные таблицы вне контракта, найденные в БД. */
  serverOnly: string[];
};

export function evaluateSyncSchema(args: {
  syncTables: Iterable<string>;
  ledgerTables: Iterable<string>;
  dbTables: Iterable<string>;
}): SyncSchemaVerdict {
  const syncTables = new Set(args.syncTables);
  const ledgerTables = new Set(args.ledgerTables);
  const dbTables = new Set(args.dbTables);
  const serverOnly = new Set(SERVER_ONLY_SYNC_TABLES.map((t) => t.table));

  return {
    missingInLedger: Array.from(syncTables).filter((t) => !ledgerTables.has(t)),
    stalePendingContract: Object.keys(SYNC_COLUMNS_PENDING_CONTRACT).filter((t) => syncTables.has(t)),
    staleServerOnly: Array.from(serverOnly).filter((t) => syncTables.has(t)),
    missingInSyncList: Array.from(dbTables).filter(
      (t) => !syncTables.has(t) && !(t in SYNC_COLUMNS_PENDING_CONTRACT) && !serverOnly.has(t),
    ),
    pendingContract: Array.from(dbTables).filter((t) => t in SYNC_COLUMNS_PENDING_CONTRACT),
    serverOnly: Array.from(dbTables).filter((t) => serverOnly.has(t)),
  };
}

export async function ensureSyncSchemaGuard() {
  const mode = guardMode();
  if (mode === 'off') {
    logInfo('sync schema guard disabled via MATRICA_SYNC_GUARD', {}, { critical: true });
    return;
  }

  const res = await pool.query(
    `select distinct table_name
     from information_schema.columns
     where table_schema = $1 and column_name = any($2::text[])`,
    [DEFAULT_SCHEMA, ['sync_status', 'last_server_seq']],
  );
  const dbTables = new Set(res.rows.map((r) => String(r.table_name)));

  const verdict = evaluateSyncSchema({
    syncTables: Object.values(SyncTableName) as string[],
    ledgerTables: Object.values(LedgerTableName) as string[],
    dbTables,
  });

  if (verdict.missingInLedger.length > 0) {
    handleMismatch(`sync tables missing in LedgerTableName: ${verdict.missingInLedger.join(', ')}`, verdict.missingInLedger);
  }

  // Протухшая запись списка ожидания: таблица уже в контракте, а её всё ещё
  // числят «войдёт позже». Молчаливое исключение из сторожа — худший вид дыры.
  if (verdict.stalePendingContract.length > 0) {
    handleMismatch(
      `таблицы уже в SyncTableName, но числятся ожидающими контракта — убрать из SYNC_COLUMNS_PENDING_CONTRACT: ${verdict.stalePendingContract.join(', ')}`,
      verdict.stalePendingContract,
    );
  }

  // То же для списка серверных таблиц: если такая таблица вошла в контракт,
  // список потерял смысл — пора перенести её в контракт и снять оттуда.
  if (verdict.staleServerOnly.length > 0) {
    handleMismatch(
      `серверные таблицы вошли в SyncTableName — перенести их в контракт и убрать из serverOnlySyncTables: ${verdict.staleServerOnly.join(', ')}`,
      verdict.staleServerOnly,
    );
  }

  if (verdict.missingInSyncList.length > 0) {
    handleMismatch(
      `db tables with sync columns are not in SyncTableName: ${verdict.missingInSyncList.join(', ')}`,
      verdict.missingInSyncList,
    );
  }
  if (verdict.pendingContract.length > 0) {
    // Info, а не error: состояние запланировано и описано. Но видимым остаётся —
    // иначе список ожидания превратится в свалку, о которой все забыли.
    // critical: true — иначе на проде строка не видна вовсе: обычный info там
    // отфильтрован уровнем логирования (проверено на живом старте — соседняя
    // строка «sync schema guard ok» видна ровно потому, что помечена так же).
    // Невидимый список ожидания и есть та свалка, ради которой он заводился.
    logInfo(
      'sync-колонки заведены заранее, контракт по плану позже',
      { tables: verdict.pendingContract.map((t) => `${t}: ${SYNC_COLUMNS_PENDING_CONTRACT[t]}`) },
      { critical: true },
    );
  }
  if (verdict.serverOnly.length > 0) {
    // Серверные таблицы вне контракта — законное состояние, а не ошибка:
    // колонки у них от шаблона, контракта не будет, клиент ходит по REST.
    // Раньше это уходило в лог как ERROR и в ленту «Критических событий» владельца
    // на каждом старте (промт КАРМАНА #677). Видимым остаётся — но не аварией.
    logInfo(
      'таблицы вне контракта синка: серверные по замыслу, sync-колонки от шаблона',
      {
        tables: verdict.serverOnly.map(
          (t) => `${t}: ${SERVER_ONLY_SYNC_TABLES.find((s) => s.table === t)?.why ?? 'серверная таблица'}`,
        ),
      },
      { critical: true },
    );
  }

  logInfo('sync schema guard ok', { tables: (Object.values(SyncTableName) as string[]).length, mode }, { critical: true });
}
