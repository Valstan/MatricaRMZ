import {
  EntityTypeCode,
  SyncTableName,
  SyncTableRegistry,
  attributeValueRowSchema,
  auditLogRowSchema,
  attributeDefRowSchema,
  chatReadRowSchema,
  chatMessageRowSchema,
  entityRowSchema,
  noteRowSchema,
  noteShareRowSchema,
  cardDraftRowSchema,
  aiChatRequestRowSchema,
  operationRowSchema,
  parseEngineReservationSkipReason,
  describeSyncSkipReason,
  userPresenceRowSchema,
  erpEngineInventoryLineRowSchema,
  erpContractPaymentSlotRowSchema,
  erpContractPaymentRowSchema,
  erpEngineCardRowSchema,
  erpToolInstanceRowSchema,
  directoryToolPropertyRowSchema,
  uiScreenRowSchema,
  type SyncPullResponse,
  type SyncPushRequest,
} from '@matricarmz/shared';
import { and, eq, inArray, isNull, like, notLike, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getSyncHost } from './syncHost.js';
import { assignOperationVisitIds } from './operationVisitAssignment.js';
import { randomUUID } from 'node:crypto';

import { getSqliteHandle } from '../database/db.js';
import { createBetterSqlite3Executor, type SqlExecutor } from '../database/sqlExecutor.js';
import {
  attributeDefs,
  attributeValues,
  auditLog,
  chatMessages,
  chatReads,
  chatRooms,
  erpEngineAssemblyBom,
  erpEngineAssemblyBomBrandLinks,
  erpEngineAssemblyBomLines,
  erpEngineInventoryLines,
  erpEngineInstances,
  erpNomenclature,
  erpRegStockBalance,
  erpRegStockMovements,
  entities,
  entityTypes,
  erpContracts,
  erpCounterparties,
  erpContractPaymentSlots,
  erpContractPayments,
  erpEngineCards,
  erpEngineNumbers,
  erpProductCards,
  erpProductCardNumbers,
  erpEmployeeCards,
  employees,
  directoryEngineBrands,
  directoryNomenclatureGroups,
  directoryServices,
  directoryStockWriteOffReasons,
  directoryCategories,
  directoryPositions,
  directoryDepartments,
  uiScreens,
  directoryToolProperties,
  directoryUnits,
  erpToolInstances,
  ppeNormSets,
  ppeNormLines,
  ppeOccupationRef,
  ppeNormLineSpecs,
  ppeIssueCards,
  ppeCardNorms,
  ppeIssueEntries,
  ppeEmployeeCards,
  ppePrintTemplates,
  ppeAbsences,
  ppeGroups,
  ppeGroupMembers,
  ppeGroupNorms,
  ppeCollectives,
  ppeCollectiveLines,
  signatureDefaults,
  erpProductionPrograms,
  erpProductionProgramRows,
  erpEngineReclamations,
  erpEngineVisits,
  erpPartInstances,
  erpPartInstanceEvents,
  erpEmployeeChildren,
  erpOrgEvents,
  erpGiftRecords,
  noteShares,
  notes,
  cardDrafts,
  aiChatRequests,
  operations,
  userPresence,
  users,
  userSectionAccess,
  warehouseLocations,
} from '../database/schema.js';
import type { SyncRunResult } from '@matricarmz/shared';
import { clearSyncSession, readSyncSession, refreshSyncSession } from './syncSession.js';
import { ensureClientSchemaCompatible } from './migrations/clientSchemaMigrations.js';
import { buildOrphanCleanupSql } from './sync/repairSql.js';
import { planFullPullPreClean } from './sync/fullPullPreClean.js';
import { markUpgradeRequired } from './sync/upgradeRequired.js';
import { dedupNomenclatureByCode } from './sync/nomenclatureDedup.js';
import { runPullLoopWithTimelineGuard } from './sync/pullTimelineGuard.js';
import { buildStateSnapshotQueryParams } from './sync/stateSnapshotQuery.js';
import { DEPENDENCY_TABLE, planDependencyRequeue, type SkippedRowLike } from './sync/dependencyRequeue.js';
import { skippedRowAction, supersededRowsByTable } from './sync/skipReasonPolicy.js';
import { partitionDraftsForPush, shouldApplyIncomingDraft } from './sync/legacySharedDraftPolicy.js';
import { buildCardDraftPullConflictSet, draftTombstonesToKeepPending } from './sync/cardDraftSyncRules.js';
import { confirmedRows } from './sync/confirmedRows.js';
import {
  mergeSettledRows,
  parseSettledRows,
  pickRowsToRequeue,
  removeSettledRows,
  serializeSettledRows,
  settledIdsForTable,
} from './sync/settledRows.js';
import { budgetForTable, operationsReserve as reserveOperations } from './sync/pushBudget.js';
import {
  blockedIdsForTable,
  mergeBlockedRows,
  parseBlockedRows,
  releaseResolvedBlockedRows,
  serializeBlockedRows,
  type BlockedRowInput,
} from './sync/blockedRows.js';
import { clearPullGaps, gapsToRetry, listPullGaps, recordPullGaps } from './sync/pullGaps.js';
import { SettingsKey, settingsGetNumber, settingsGetString, settingsSetNumber, settingsSetString } from './settingsStore.js';
import { logMessage, logPerfWarn } from './logService.js';
import { encryptRowSensitive, decryptRowSensitive, getE2eKeys } from './sync/e2eCrypto.js';
import { getSyncSqlLimits, nextUpsertChunkEnd } from './sync/upsertChunks.js';
import {
  markPendingError,
  settlePendingChatReads as settlePendingChatReadsRecovery,
  isChatReadsDuplicateError,
  isDependencyMissingError,
  isConflictError,
  isInvalidRowError,
  isNotFoundSyncError,
  markAllEntityTypesPending,
  markAllAttributeDefsPending,
} from './sync/errorRecovery.js';
import { sendDiagnosticsSnapshot as sendDiagnosticsSnapshotImpl } from './sync/diagnosticsReporter.js';
import {
  buildAiChatPullConflictSet,
  isAlreadyAnsweredServerError,
  isClientAnswerRow,
  selectClientAnswerRows,
  stripStaleBaseSeq,
} from './sync/clientAnswer.js';
import { isOfflineSyncError } from './sync/syncErrorClassifier.js';
import { collectAppliedSeqs, writeAppliedSeqs, type AppliedSeqRow } from './sync/appliedSeq.js';
import { DEFERRED_AUDIT_ACTION_PREFIX, countPendingLocalRows, countPendingLocalRowsByTable, countStuckPendingLocalRows } from './sync/localPending.js';
import { readRebuildStartedAtExec, markRebuildFinished, markRebuildStarted } from './sync/rebuildState.js';
import { PENDING_EXPORT_PREFIX, PENDING_EXPORT_SUFFIX, markExportFileKept, readKeptExportFiles, unmarkExportFileKept } from './sync/pendingExportState.js';
import type { StuckPendingProbe } from './sync/localPending.js';
import { nowMs, yieldToEventLoop } from './sync/progressEmitter.js';
import { fetchWithRetry } from './netFetch.js';

const PUSH_TIMEOUT_MS = 180_000;
const PULL_TIMEOUT_MS = 180_000;
/** Прогон дольше — с разбивкой по фазам в серверный лог (тот же порог, что у сторожа). */
const SYNC_SLOW_WARN_MS = 30_000;
const PULL_PAGE_SIZE = 2000;
const FULL_STATE_PAGE_SIZE = 2000;
const MAX_TOTAL_ROWS_PER_PUSH = 1200;
let localDbRestartScheduled = false;
const MAX_ROWS_PER_TABLE: Partial<Record<SyncTableName, number>> = {
  [SyncTableName.EntityTypes]: 1000,
  [SyncTableName.Entities]: 200,
  [SyncTableName.AttributeDefs]: 1000,
  [SyncTableName.AttributeValues]: 500,
  [SyncTableName.Operations]: 500,
  [SyncTableName.AuditLog]: 500,
  [SyncTableName.ChatMessages]: 800,
  [SyncTableName.ChatReads]: 800,
  [SyncTableName.UserPresence]: 50,
  [SyncTableName.Notes]: 500,
  [SyncTableName.NoteShares]: 500,
  [SyncTableName.CardDrafts]: 500,
  [SyncTableName.AiChatRequests]: 100,
  // Один лист — до 659 строк; лист и его строки должны уехать одним пушем (иначе сервер
  // выведет строки из meta_json сам — с теми же id, но лишней транзакцией).
  [SyncTableName.ErpEngineInventoryLines]: 1500,
};
// Bind-param limit lives in sync/upsertChunks.ts (desktop 32000; android injects 900
// + byte cap via setSyncSqlLimits — GOTCHAS M74). Large chunks matter on desktop:
// each INSERT statement outside a transaction is its own commit, and cold full pull
// with 900-param chunks produced ~300 commits (~4s of the apply phase).
// Conservative limit for retry if the runtime SQLite still enforces the legacy 999 cap.
const SQLITE_BIND_PARAM_LIMIT_LEGACY = 900;
const CHUNK_SIZE_FALLBACK = 200;
const MAX_UPSERT_CHUNK_ROWS = 2000;
const IN_ARRAY_CHUNK = 400;

function getUpsertChunkSize(rows: Array<Record<string, unknown>>, bindLimit = getSyncSqlLimits().maxBindParams) {
  if (!rows.length) return CHUNK_SIZE_FALLBACK;
  const keyCount = Math.max(
    1,
    rows.reduce((maxKeys, row) => {
      const keys = row ? Object.keys(row).length : 0;
      return Math.max(maxKeys, keys);
    }, 0),
  );
  return Math.max(1, Math.min(MAX_UPSERT_CHUNK_ROWS, Math.floor(bindLimit / keyCount)));
}

function chunkArrayBySize<T>(items: T[], chunkSize: number): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

async function queryInChunks<T>(
  values: string[],
  queryFn: (chunk: string[]) => Promise<T[]>,
): Promise<T[]> {
  const chunks = chunkArrayBySize(values, IN_ARRAY_CHUNK);
  if (chunks.length === 0) return [];
  if (chunks.length === 1) return queryFn(chunks[0] ?? []);
  const out: T[] = [];
  for (const chunk of chunks) {
    const rows = await queryFn(chunk);
    if (rows.length > 0) out.push(...rows);
  }
  return out;
}

async function queryInDualChunks<T>(
  leftValues: string[],
  rightValues: string[],
  queryFn: (leftChunk: string[], rightChunk: string[]) => Promise<T[]>,
): Promise<T[]> {
  const leftChunks = chunkArrayBySize(leftValues, IN_ARRAY_CHUNK);
  const rightChunks = chunkArrayBySize(rightValues, IN_ARRAY_CHUNK);
  if (leftChunks.length === 0 || rightChunks.length === 0) return [];
  const out: T[] = [];
  for (const leftChunk of leftChunks) {
    for (const rightChunk of rightChunks) {
      const rows = await queryFn(leftChunk, rightChunk);
      if (rows.length > 0) out.push(...rows);
    }
  }
  return out;
}

function warnLargeInArray(label: string, ...arrays: Array<{ name: string; length: number }>) {
  const total = arrays.reduce((sum, item) => sum + Number(item.length || 0), 0);
  if (total <= 800) return;
  logSync(`warn inarray near limit label=${label} total=${total} ${arrays.map((x) => `${x.name}=${x.length}`).join(' ')}`);
}

async function upsertPulledRowsInChunks<T extends Record<string, unknown>>(
  db: BetterSQLite3Database,
  drizzleTable: any,
  rows: T[],
  conflictTarget: any,
  conflictSet: Record<string, unknown>,
) {
  if (rows.length === 0) return;
  let chunkSize = getUpsertChunkSize(rows);
  const { maxChunkBytes } = getSyncSqlLimits();
  for (let i = 0; i < rows.length; ) {
    const end = nextUpsertChunkEnd(rows, i, chunkSize, maxChunkBytes);
    const chunk = rows.slice(i, end);
    try {
      await db
        .insert(drizzleTable)
        .values(chunk)
        .onConflictDoUpdate({
          target: conflictTarget,
          set: conflictSet,
        });
      i = end;
    } catch (e) {
      const legacyChunkSize = getUpsertChunkSize(rows, SQLITE_BIND_PARAM_LIMIT_LEGACY);
      if (chunkSize > legacyChunkSize && /too many (sql )?variables/i.test(String(e))) {
        logSync(`upsert chunk fallback to legacy bind limit chunkSize=${chunkSize}->${legacyChunkSize}`);
        chunkSize = legacyChunkSize;
        continue;
      }
      throw e;
    }
  }
}

const SYNC_SCHEMA_CACHE_TTL_MS = 6 * 60 * 60_000;
const SYNC_V2_ENABLED = String(process.env.MATRICA_SYNC_V2 ?? '1') !== '0';
/**
 * Полный пулл при rebuild — единый источник истины через SyncTableRegistry.
 * Раньше список вёлся вручную и расходился с registry (в результате новые таблицы могли «не загружаться»
 * после полного сброса). Теперь — все таблицы из registry в зависимости-сейф порядке.
 */
const FULL_STATE_SYNC_TABLES: string[] = SyncTableRegistry.tableNames() as string[];

/**
 * Progressive fill (client-perf п.3): на холодном snapshot-пулле UI-критичные таблицы
 * (EAV-ядро + ERP-склад) качаются первыми, объёмные не-UI таблицы — в хвосте.
 * Стабильная партиция registry-порядка, поэтому topological-зависимости сохраняются:
 * deps хвостовых таблиц (chat_reads←chat_messages, note_shares←notes) остаются внутри
 * хвоста в прежнем относительном порядке, deps ERP-таблиц (entities, erp_nomenclature)
 * — в головной части.
 */
const FULL_STATE_DEFERRED_TABLES = new Set<string>([
  'audit_log',
  'chat_messages',
  'chat_reads',
  'user_presence',
  'notes',
  'note_shares',
]);
const FULL_STATE_SYNC_TABLES_PRIORITIZED: string[] = [
  ...FULL_STATE_SYNC_TABLES.filter((t) => !FULL_STATE_DEFERRED_TABLES.has(t)),
  ...FULL_STATE_SYNC_TABLES.filter((t) => FULL_STATE_DEFERRED_TABLES.has(t)),
];

// Moved to sync/progressEmitter.ts

// Moved to sync/progressEmitter.ts

function logSync(message: string) {
  getSyncHost().appendLog(`sync ${message}`);
}

// Адрес сервера последнего запуска синка. Сбор pending-строк и карантин живут
// вне функции запуска, а доложить о застрявшей работе они обязаны тем же
// адресом, которым ходит сам синк.
let lastKnownApiBaseUrl: string | null = null;

/**
 * Причина отказа схемы — путём и кодом, без значений: строка карточки едет в
 * серверный лог, а там значения полей были бы ПДн (AGENTS.md §«Персональные
 * данные сотрудников»). Путь и код отвечают на «что именно не так», значение —
 * не нужно.
 */
function describeParseFailure(parsed: { success: boolean; error?: unknown }): string[] {
  if (parsed.success) return [];
  const issues = (parsed.error as { issues?: Array<{ path?: unknown[]; code?: string }> } | undefined)?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return ['unknown'];
  const out = new Set<string>();
  for (const issue of issues) {
    const path = Array.isArray(issue?.path) && issue.path.length > 0 ? issue.path.join('.') : '(root)';
    out.add(`${path}:${String(issue?.code ?? 'invalid')}`);
  }
  return Array.from(out);
}

// Async-шов над сырым SQLite (см. database/sqlExecutor.ts): десктоп оборачивает
// better-sqlite3, android-порт подставляет свой async-исполнитель. Все сырые
// обращения синка (repair/remap/align) ходят через него.
let sqlExecutorOverride: SqlExecutor | null = null;

export function setSyncSqlExecutor(executor: SqlExecutor | null): void {
  sqlExecutorOverride = executor;
}

// Android-порт подменяет version-chained мигратор своим async-портом
// (android-app/src/db/migrations/clientSchemaCompatible.ts): electron-версия
// тянет better-sqlite3-handle и sync node:crypto, в WebView она неисполнима.
let ensureClientSchemaCompatibleImpl: typeof ensureClientSchemaCompatible = ensureClientSchemaCompatible;

export function setEnsureClientSchemaCompatibleImpl(impl: typeof ensureClientSchemaCompatible): void {
  ensureClientSchemaCompatibleImpl = impl;
}

function getSqlExecutor(): SqlExecutor | null {
  if (sqlExecutorOverride) return sqlExecutorOverride;
  const sqlite = getSqliteHandle();
  return sqlite ? createBetterSqlite3Executor(sqlite) : null;
}

function scheduleAppRestartAfterDbReset(reason: string) {
  if (localDbRestartScheduled) return;
  localDbRestartScheduled = true;
  logSync(`local db restart scheduled reason=${reason}`);
  setTimeout(() => {
    try {
      getSyncHost().relaunch();
    } catch (e) {
      logSync(`local db relaunch failed: ${String(e)}`);
    }
    getSyncHost().exit(0);
  }, 300);
}

type SyncSchemaColumn = {
  name: string;
  notNull: boolean;
};

type SyncSchemaForeignKey = {
  column: string;
  refTable: string;
  refColumn: string;
};

type SyncSchemaTable = {
  columns: SyncSchemaColumn[];
  foreignKeys: SyncSchemaForeignKey[];
  uniqueConstraints?: Array<{ columns: string[]; isPrimary?: boolean }>;
};

type SyncSchemaSnapshot = {
  generatedAt: number;
  tables: Record<string, SyncSchemaTable>;
};

type ServerEntityTypeRow = {
  id: string;
  code: string;
  name: string;
  created_at: number;
  updated_at: number;
  deleted_at?: number | null;
};

type ServerAttributeDefRow = {
  id: string;
  entity_type_id: string;
  code: string;
  name: string;
  data_type: string;
  is_required: boolean;
  sort_order: number;
  meta_json?: string | null;
  created_at: number;
  updated_at: number;
  deleted_at?: number | null;
};

type ServerSchemaSnapshot = {
  ok: boolean;
  entity_types: ServerEntityTypeRow[];
  attribute_defs: ServerAttributeDefRow[];
  fingerprint: string;
};

type LedgerPushSubmitResponse = {
  ok: boolean;
  applied?: number;
  /**
   * Подтверждение сервера: какие строки он принял и под каким номером журнала.
   *
   * Номер (`serverSeq`) клиенту нужен, чтобы знать версию своей строки: без него
   * база правки протухает (сервер принял правку и поставил строке свежий номер
   * журнала, а клиент узнаёт его только с pull'а) ⇒ следующая правка той же
   * строки уходит в отказ «серверная копия новее» (промт КАРМАНА #1080, п. F.4).
   */
  applied_rows?: Array<{
    table?: SyncTableName;
    rowId?: string;
    row_id?: string;
    serverSeq?: number;
    server_seq?: number;
  }>;
  id_remaps?: {
    entity_types?: Record<string, string>;
    attribute_defs?: Record<string, string>;
    /** Строка значения атрибута: id клиента → id серверной строки (пара «сущность+поле»). */
    attribute_values?: Record<string, string>;
  };
  skipped?: Array<{
    table: SyncTableName;
    row_id: string;
    reason: string;
    permanent?: boolean;
  }>;
};

function quoteIdent(name: string) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function loadCachedSyncSchema(db: BetterSQLite3Database): Promise<SyncSchemaSnapshot | null> {
  const raw = await settingsGetString(db, SettingsKey.DiagnosticsSchemaJson).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SyncSchemaSnapshot;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.tables || typeof parsed.tables !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchSyncSchemaSnapshot(db: BetterSQLite3Database, apiBaseUrl: string): Promise<SyncSchemaSnapshot | null> {
  const lastFetched = await settingsGetNumber(db, SettingsKey.DiagnosticsSchemaLastFetchedAt, 0);
  const cached = await loadCachedSyncSchema(db);
  const now = nowMs();
  if (cached && now - lastFetched < SYNC_SCHEMA_CACHE_TTL_MS) return cached;
  // Клиент ПРЕДСТАВЛЯЕТСЯ версией. Сервер по ней решает, можно ли отдавать
  // расширенный снимок схемы: сборки до 3.5.0 на смену его хеша отвечают
  // ПЕРЕСБОРКОЙ локальной базы вместе с неотправленной работой, а версии в
  // запросе у них нет и появиться не может — значит «не представился» сервер
  // обязан читать как «старый» и отдавать прежний состав таблиц.
  const url = `${apiBaseUrl}/diagnostics/sync-schema?client_version=${encodeURIComponent(getSyncHost().appVersion())}`;
  const res = await fetchAuthed(db, apiBaseUrl, url, { method: 'GET' }, { attempts: 2, timeoutMs: 15_000, label: 'pull' });
  if (!res.ok) {
    const body = await safeBodyText(res);
    logSync(`sync schema fetch failed status=${res.status} body=${body}`);
    return cached ?? null;
  }
  try {
    const json = (await res.json()) as { ok: boolean; schema?: SyncSchemaSnapshot };
    if (!json?.schema || typeof json.schema !== 'object') return cached ?? null;
    await settingsSetString(db, SettingsKey.DiagnosticsSchemaJson, JSON.stringify(json.schema));
    await settingsSetNumber(db, SettingsKey.DiagnosticsSchemaLastFetchedAt, now);
    return json.schema;
  } catch (e) {
    logSync(`sync schema parse failed err=${formatError(e)}`);
    return cached ?? null;
  }
}

async function getLocalTableInfo(sqlite: SqlExecutor, table: string) {
  return (await sqlite.all(`PRAGMA table_info(${quoteIdent(table)})`)) as Array<{
    name: string;
    notnull: number;
    dflt_value: string | null;
  }>;
}

async function getLocalForeignKeys(sqlite: SqlExecutor, table: string) {
  return (await sqlite.all(`PRAGMA foreign_key_list(${quoteIdent(table)})`)) as Array<{
    table: string;
    from: string;
    to: string;
  }>;
}

async function getLocalUniqueConstraints(sqlite: SqlExecutor, table: string) {
  const indexes = (await sqlite.all(`PRAGMA index_list(${quoteIdent(table)})`)) as Array<{
    name: string;
    unique: number;
    origin: string;
  }>;
  const uniques = indexes.filter((idx) => Number(idx.unique) === 1 && idx.origin !== 'pk');
  const result: Array<{ columns: string[]; isPrimary: boolean }> = [];
  for (const idx of uniques) {
    const cols = (await sqlite.all(`PRAGMA index_info(${quoteIdent(idx.name)})`)) as Array<{ name: string }>;
    const names = cols.map((c) => String(c.name)).filter(Boolean);
    if (names.length > 0) result.push({ columns: names, isPrimary: false });
  }
  return result;
}

function isUnpushedStatus(status: unknown): boolean {
  return status === 'pending' || status === 'error';
}

function pickSurvivor(rows: Array<{ id: string; updated_at: number | null; deleted_at: number | null; sync_status?: string | null }>) {
  return rows
    .slice()
    .sort((a, b) => {
      // Unpushed local work wins the duplicate contest: deleting the pending row
      // would silently destroy something the operator wrote but nobody received.
      const aPending = isUnpushedStatus(a.sync_status) ? 1 : 0;
      const bPending = isUnpushedStatus(b.sync_status) ? 1 : 0;
      if (aPending !== bPending) return bPending - aPending;
      const aAlive = a.deleted_at == null ? 1 : 0;
      const bAlive = b.deleted_at == null ? 1 : 0;
      if (aAlive !== bAlive) return bAlive - aAlive;
      const aUpdated = Number(a.updated_at ?? 0);
      const bUpdated = Number(b.updated_at ?? 0);
      return bUpdated - aUpdated;
    })[0];
}

// Дедуп по серверным unique — единственный шаг ремонта, который УДАЛЯЕТ строки реплики по
// признаку, пришедшему с сервера. До 04.09.2026 сервер не объявлял ни одного unique (тип
// name[] не разбирался драйвером), поэтому этот путь ни разу не исполнялся на парке.
// Оживляем в два шага: сначала парк ТОЛЬКО ОТЧИТЫВАЕТСЯ, что удалил бы (строка в серверный
// лог клиента), и лишь после разбора отчётов флаг переводится в true отдельным релизом.
const UNIQUE_DEDUP_APPLY = false;

async function repairLocalSyncTables(db: BetterSQLite3Database, serverSchema: SyncSchemaSnapshot | null, apiBaseUrl = '') {
  const sqlite = getSqlExecutor();
  if (!sqlite) return;
  const dedupReport: Array<{ table: string; groups: number; wouldDelete: number; sample: string[] }> = [];
  const tables = Object.values(SyncTableName);
  const localInfoByTable = new Map<string, Awaited<ReturnType<typeof getLocalTableInfo>>>();
  for (const table of tables) {
    localInfoByTable.set(table, await getLocalTableInfo(sqlite, table));
  }
  const reverseFks = new Map<string, Array<{ table: string; column: string }>>();
  if (serverSchema?.tables) {
    for (const [table, info] of Object.entries(serverSchema.tables)) {
      for (const fk of info.foreignKeys ?? []) {
        if (!fk?.refTable || !fk?.column) continue;
        const arr = reverseFks.get(fk.refTable) ?? [];
        arr.push({ table, column: fk.column });
        reverseFks.set(fk.refTable, arr);
      }
    }
  } else {
    for (const table of tables) {
      const fkList = await getLocalForeignKeys(sqlite, table);
      for (const fk of fkList) {
        const arr = reverseFks.get(fk.table) ?? [];
        arr.push({ table, column: fk.from });
        reverseFks.set(fk.table, arr);
      }
    }
  }
  for (const table of tables) {
    const pragma = localInfoByTable.get(table) ?? [];
    if (!pragma || pragma.length === 0) continue;
    const localByName = new Map(pragma.map((c) => [c.name, c]));
    // Never repair away rows the operator wrote but has not pushed yet: a
    // constraint violation in a pending row is the push pipeline's problem
    // (markPendingError), not a reason to silently delete local work.
    const pendingGuard = localByName.has('sync_status') ? ` AND (sync_status IS NULL OR sync_status NOT IN ('pending','error'))` : '';
    const serverCols = serverSchema?.tables?.[table]?.columns ?? null;
    const requiredCols =
      serverCols && serverCols.length > 0
        ? serverCols.filter((c) => c.notNull && localByName.has(c.name)).map((c) => c.name)
        : pragma.filter((c) => Number(c.notnull) === 1).map((c) => c.name);
    const notNullCols = requiredCols.map((name) => localByName.get(name)).filter(Boolean) as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
    }>;
    if (notNullCols.length > 0) {
      for (const col of notNullCols) {
        if (col.dflt_value != null) {
          const res = await sqlite.run(
            `UPDATE ${quoteIdent(table)} SET ${quoteIdent(col.name)} = ${col.dflt_value} WHERE ${quoteIdent(
              col.name,
            )} IS NULL`,
          );
          const fixed = Number(res?.changes ?? 0);
          if (fixed > 0) logSync(`repair ${table} set default ${col.name} count=${fixed}`);
        }
      }
      const where = notNullCols.map((c) => `${quoteIdent(c.name)} IS NULL`).join(' OR ');
      if (where) {
        const res = await sqlite.run(`DELETE FROM ${quoteIdent(table)} WHERE (${where})${pendingGuard}`);
        const dropped = Number(res?.changes ?? 0);
        if (dropped > 0) logSync(`repair ${table} dropped=${dropped}`);
      }
    }

    const uniqueConstraints =
      serverSchema?.tables?.[table]?.uniqueConstraints?.length
        ? serverSchema.tables[table].uniqueConstraints ?? []
        : await getLocalUniqueConstraints(sqlite, table);
    const serverDeclared = !!serverSchema?.tables?.[table]?.uniqueConstraints?.length;
    const tableReport = { table, groups: 0, wouldDelete: 0, sample: [] as string[] };
    for (const uq of uniqueConstraints) {
      const cols = Array.isArray(uq.columns) ? uq.columns.map(String).filter(Boolean) : [];
      if (cols.length === 0) continue;
      if (uq.isPrimary) continue;
      if (cols.length === 1 && cols[0] === 'id') continue;
      if (cols.some((c) => !localByName.has(c))) continue;
      const whereNotNull = cols.map((c) => `${quoteIdent(c)} IS NOT NULL`).join(' AND ');
      const groups = (await sqlite.all(
        `SELECT ${cols.map(quoteIdent).join(', ')}, COUNT(*) AS cnt
           FROM ${quoteIdent(table)}
           WHERE ${whereNotNull}
           GROUP BY ${cols.map(quoteIdent).join(', ')}
           HAVING cnt > 1`,
      )) as Array<Record<string, unknown>>;
      for (const g of groups) {
        const values = cols.map((c) => g[c]);
        const hasSyncStatus = localByName.has('sync_status');
        const rows = (await sqlite.all(
          `SELECT id, updated_at, deleted_at${hasSyncStatus ? ', sync_status' : ''} FROM ${quoteIdent(table)} WHERE ${cols
            .map((c) => `${quoteIdent(c)} = ?`)
            .join(' AND ')}`,
          values,
        )) as Array<{ id: string; updated_at: number | null; deleted_at: number | null; sync_status?: string | null }>;
        if (!rows || rows.length <= 1) continue;
        const survivor = pickSurvivor(rows);
        if (!survivor) continue;
        const refs = reverseFks.get(table) ?? [];
        tableReport.groups += 1;
        for (const row of rows) {
          if (!row?.id || row.id === survivor.id) continue;
          if (isUnpushedStatus(row.sync_status)) {
            // A pending duplicate loser stays: local SQLite tolerates it, the push
            // pipeline resolves or flags it. Deleting it would lose local work.
            logSync(`repair ${table} kept pending duplicate id=${row.id} (survivor=${survivor.id})`);
            continue;
          }
          if (serverDeclared && !UNIQUE_DEDUP_APPLY) {
            tableReport.wouldDelete += 1;
            if (tableReport.sample.length < 5) tableReport.sample.push(`${row.id}->${survivor.id}`);
            logSync(`repair ${table} unique dedup REPORT ONLY would delete id=${row.id} (survivor=${survivor.id}, key=${cols.join('+')})`);
            continue;
          }
          for (const ref of refs) {
            const refInfo = localInfoByTable.get(ref.table) ?? [];
            const refCols = new Set(refInfo.map((c) => c.name));
            if (!refCols.has(ref.column)) continue;
            await sqlite.run(
              `UPDATE ${quoteIdent(ref.table)} SET ${quoteIdent(ref.column)} = ? WHERE ${quoteIdent(ref.column)} = ?`,
              [survivor.id, row.id],
            );
          }
          await sqlite.run(`DELETE FROM ${quoteIdent(table)} WHERE id = ?`, [row.id]);
        }
      }
    }
    if (tableReport.wouldDelete > 0) dedupReport.push(tableReport);

    const fkList =
      serverSchema?.tables?.[table]?.foreignKeys?.length
        ? serverSchema.tables[table].foreignKeys
        : (await getLocalForeignKeys(sqlite, table)).map((fk) => ({ column: fk.from, refTable: fk.table, refColumn: fk.to }));
    for (const fk of fkList) {
      if (!fk?.column || !fk?.refTable || !fk?.refColumn) continue;
      if (!localByName.has(fk.column)) continue;
      const refInfo = localInfoByTable.get(fk.refTable) ?? [];
      if (!refInfo || refInfo.length === 0) continue;
      const refColNames = new Set(refInfo.map((c) => c.name));
      if (!refColNames.has(fk.refColumn)) continue;
      // Форма запроса вынесена в sync/repairSql.ts и покрыта тестом: на
      // самоссылке (users.delete_requested_by -> users.id, первая такая в
      // контракте) без псевдонима родителя он сносил бы КАЖДУЮ строку с
      // непустым FK. См. комментарий там.
      const orphanSql = buildOrphanCleanupSql({
        table,
        column: fk.column,
        refTable: fk.refTable,
        refColumn: fk.refColumn,
        pendingGuard,
      });
      const resFk = await sqlite.run(orphanSql);
      const droppedFk = Number(resFk?.changes ?? 0);
      if (droppedFk > 0) logSync(`repair ${table} orphan fk=${fk.column}->${fk.refTable}.${fk.refColumn} dropped=${droppedFk}`);
    }
  }
  // Отчёт парка в серверный лог клиента (client-*.log на боксе): по нему решается,
  // включать ли UNIQUE_DEDUP_APPLY. Не critical — это не отказ, а замер.
  if (dedupReport.length > 0 && apiBaseUrl) {
    const total = dedupReport.reduce((s, r) => s + r.wouldDelete, 0);
    void logMessage(db, apiBaseUrl, 'warn', `repair unique dedup REPORT ONLY: would delete ${total} rows in ${dedupReport.length} tables`, {
      component: 'sync',
      action: 'repair_unique_dedup_report',
      tables: dedupReport,
    }).catch(() => {});
  }
}

async function clearLocalSyncTablesForFullPull(db: BetterSQLite3Database) {
  // Important: clear tables in child -> parent order so referential links do not
  // keep stale IDs from old corrupted states.
  //
  // `chat_reads` НЕ чистим — и это не упущение. Отметка о прочтении — это не чужие
  // данные, а состояние оператора («что я уже прочитал»): сервер держит копию, но
  // она может там не оказаться (отметка не доехала до сервера, сервер её отбросил
  // как «сообщение неизвестно», клиент при ошибке дубликата удалял строку). Чистка
  // здесь стирала отметку — и колокольчик непрочитанных возвращался после полного
  // pull, хотя оператор всё прочитал (промт КАРМАНА #1015).
  //
  // Что делать с «сиротами» (отметка на сообщение, которого больше нет): ничего.
  // Счётчик считает по парам «сообщение + я», и лишняя строка просто ни с чем не
  // совпадёт. Внешнего ключа у `chat_reads` нет, чистить таблицу не нужно.
  await db.delete(noteShares);
  // B3/R3, child -> parent. Чистка обязательна именно для реплики аккаунтов:
  // холодный снапшот отдаёт только живые строки (тумбстоуны в него не попадают),
  // поэтому без предварительной очистки отозванный или переименованный аккаунт
  // пережил бы полный pull и продолжал открывать разделы офлайн.
  await db.delete(userSectionAccess);
  await db.delete(users);
  await db.delete(attributeValues);
  await db.delete(operations);
  await db.delete(userPresence);
  await db.delete(chatMessages);
  await db.delete(notes);
  await db.delete(auditLog);
  await db.delete(entities);
  await db.delete(attributeDefs);
  await db.delete(entityTypes);
  // M284: строгие server-managed реплики (pull-only) тоже обязаны быть пусты перед
  // снапшотом — холодный снимок отдаёт только живые строки, и без чистки удалённая
  // на сервере строка пережила бы полный pull. Список выводится из карты владения и
  // реестра (`planFullPullPreClean`), руками не ведётся; таблицы с клиентским push
  // (черновики, экраны, номенклатура, отметки прочтения) не трогаются.
  const localTableRows = (await db.all(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)) as Array<{ name: string }>;
  const preCleanPlan = planFullPullPreClean(localTableRows.map((r) => String(r?.name ?? '')));
  for (const table of preCleanPlan.toClear) {
    await db.run(sql.raw(`DELETE FROM "${table}"`));
  }
  logSync(
    `full pull pre-clean: server-managed replicas cleared tables=${preCleanPlan.toClear.length} missing=${preCleanPlan.missing.length}`,
  );
  logSync('full pull pre-clean: local sync tables cleared');
}

// Moved to sync/e2eCrypto.ts

// getE2eKeys: Moved to sync/e2eCrypto.ts

// Moved to sync/e2eCrypto.ts

// Moved to sync/e2eCrypto.ts

// Moved to sync/e2eCrypto.ts

// Moved to sync/e2eCrypto.ts

async function safeBodyText(r: Response): Promise<string> {
  try {
    const t = await r.text();
    return t.length > 4000 ? t.slice(0, 4000) + '…' : t;
  } catch {
    return '';
  }
}

function formatError(e: unknown): string {
  if (!e) return 'unknown error';
  const anyE = e as any;
  const name = anyE?.name ? String(anyE.name) : '';
  const message = anyE?.message ? String(anyE.message) : String(e);
  const cause = anyE?.cause ? ` cause=${String(anyE.cause)}` : '';
  const code = anyE?.code ? ` code=${String(anyE.code)}` : '';
  const stack = anyE?.stack ? `\n${String(anyE.stack)}` : '';
  return `${name ? name + ': ' : ''}${message}${code}${cause}${stack}`;
}

// hashSnapshot: Moved to sync/diagnosticsReporter.ts

// snapshotTable: Moved to sync/diagnosticsReporter.ts

// snapshotEntityType: Moved to sync/diagnosticsReporter.ts

// safeJsonParseValue: Moved to sync/diagnosticsReporter.ts

// findLabelDefId: Moved to sync/diagnosticsReporter.ts

// loadLabelMap: Moved to sync/diagnosticsReporter.ts

// listPendingEntities: Moved to sync/diagnosticsReporter.ts

// buildDiagnosticsSnapshot: Moved to sync/diagnosticsReporter.ts

// sendDiagnosticsSnapshot: Moved to sync/diagnosticsReporter.ts

// isChatReadsDuplicateError: Moved to sync/errorRecovery.ts

// isDependencyMissingError: Moved to sync/errorRecovery.ts

// isConflictError: Moved to sync/errorRecovery.ts

// isInvalidAttributeDefError: Moved to sync/errorRecovery.ts

// isInvalidEntityError: Moved to sync/errorRecovery.ts

// isInvalidChatMessageError: Moved to sync/errorRecovery.ts

// isInvalidChatReadError: Moved to sync/errorRecovery.ts

// isInvalidAttributeValueError: Moved to sync/errorRecovery.ts

// isInvalidNotesError: Moved to sync/errorRecovery.ts

// isInvalidOperationsError: Moved to sync/errorRecovery.ts

// settlePendingChatReads: Moved to sync/errorRecovery.ts

// markPendingAttributeDefsError: Moved to sync/errorRecovery.ts

// markPendingEntitiesError: Moved to sync/errorRecovery.ts

// markPendingChatMessagesError: Moved to sync/errorRecovery.ts

// markPendingOperationsError: Moved to sync/errorRecovery.ts

// markPendingChatReadsError: Moved to sync/errorRecovery.ts

// markPendingAttributeValuesError: Moved to sync/errorRecovery.ts

// markPendingNotesError: Moved to sync/errorRecovery.ts

// markPendingNoteSharesError: Moved to sync/errorRecovery.ts

// markPendingAuditLogError: Moved to sync/errorRecovery.ts

// markPendingUserPresenceError: Moved to sync/errorRecovery.ts

type SyncFetchOpts = {
  attempts: number;
  timeoutMs: number;
  /** `push-ai-answer` — отдельная операция доставки ответов локального звена. */
  label: 'push' | 'pull' | 'wake' | 'push-ai-answer';
  retryOnStatuses?: number[];
  /** Не писать в лог удачный ответ. Для ждущего запроса: он висит постоянно, и
   *  строка на каждое окно засорила бы лог, куда смотрят при разборе синка. */
  quiet?: boolean;
};

async function fetchWithRetryLogged(url: string, init: RequestInit, opts: SyncFetchOpts): Promise<Response> {
  const started = nowMs();
  try {
    const res = await fetchWithRetry(url, init, {
      attempts: opts.attempts,
      timeoutMs: opts.timeoutMs,
      backoffMs: 800,
      maxBackoffMs: 6000,
      jitterMs: 250,
      ...(opts.retryOnStatuses != null ? { retryOnStatuses: opts.retryOnStatuses } : {}),
    });
    const dur = nowMs() - started;
    if (!opts.quiet || !res.ok) logSync(`${opts.label} attempt=ok status=${res.status} durMs=${dur} url=${url}`);
    return res;
  } catch (e) {
    const dur = nowMs() - started;
    logSync(`${opts.label} attempt=failed durMs=${dur} url=${url} err=${formatError(e)}`);
    throw e;
  }
}

function withAuthHeader(init: RequestInit, accessToken: string | null): RequestInit {
  if (!accessToken) return init;
  const headers = new Headers(init.headers ?? {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  return { ...init, headers };
}

async function fetchAuthed(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  url: string,
  init: RequestInit,
  opts: SyncFetchOpts,
): Promise<Response> {
  const session = await readSyncSession(db);
  const first = await fetchWithRetryLogged(url, withAuthHeader(init, session?.accessToken ?? null), opts);

  // Если токен протух/невалиден (401) — пробуем refresh один раз и повторяем.
  // 403 — вердикт о правах живой сессии (гейт SyncUse и т.п.): refresh его не
  // изменит, и стоить сессии он не должен.
  if (first.status === 401 && session?.canRefresh) {
    logSync(`${opts.label} auth failed status=${first.status}, trying refresh`);
    const refreshed = await refreshSyncSession(db, { apiBaseUrl });
    if (!refreshed.ok) {
      logSync(`${opts.label} refresh failed: ${refreshed.error}`);
      // refreshSyncSession handles session clearing for definitive auth rejection (401/403).
      return first;
    }
    logSync(`${opts.label} refresh ok, retrying`);
    return await fetchWithRetryLogged(url, withAuthHeader(init, refreshed.accessToken), opts);
  }

  return first;
}

function looksLikeUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value ?? ''));
}

async function mergeAttributeValuesByDefId(sqlite: SqlExecutor, fromDefId: string, toDefId: string, ts: number) {
  if (!fromDefId || !toDefId || fromDefId === toDefId) return;
  await sqlite.run(
    `DELETE FROM attribute_values
       WHERE attribute_def_id = ?
         AND entity_id IN (
           SELECT src.entity_id
           FROM attribute_values src
           JOIN attribute_values dst
             ON dst.entity_id = src.entity_id
            AND dst.attribute_def_id = ?
           WHERE src.attribute_def_id = ?
         )`,
    [fromDefId, toDefId, fromDefId],
  );
  await sqlite.run('UPDATE attribute_values SET attribute_def_id = ?, updated_at = ? WHERE attribute_def_id = ?', [
    toDefId,
    ts,
    fromDefId,
  ]);
}

/**
 * Строка значения атрибута: сервер переименовал id клиента на свой (по паре
 * «сущность+поле»). Клиент обязан это знать — иначе его строка навсегда
 * остаётся в pending: подтверждение приходит с серверным id, локальная строка
 * с чужим id не снимается, и клиент шлёт её снова и снова (прод-инцидент
 * 03.11.2026: 3.6 млн записей в журнале за сутки от одной машины).
 *
 * Серверная строка — уже применённая версия, поэтому локальный дубль удаляем,
 * а оставшуюся строку помечаем synced: правка доехала, повторный пуш не нужен.
 */
async function remapAttributeValueInSqlite(sqlite: SqlExecutor, fromId: string, toId: string, ts: number) {
  if (!fromId || !toId || fromId === toId) return;
  const target = (await sqlite.get('SELECT id FROM attribute_values WHERE id = ? LIMIT 1', [toId])) as
    | { id?: string }
    | undefined;
  if (target?.id) {
    await sqlite.run('DELETE FROM attribute_values WHERE id = ?', [fromId]);
    await sqlite.run("UPDATE attribute_values SET sync_status = 'synced' WHERE id = ?", [toId]);
    return;
  }
  await sqlite.run(
    "UPDATE attribute_values SET id = ?, updated_at = ?, sync_status = 'synced' WHERE id = ?",
    [toId, ts, fromId],
  );
}

async function remapAttributeDefInSqlite(sqlite: SqlExecutor, fromDefId: string, toDefId: string, ts: number) {
  if (!fromDefId || !toDefId || fromDefId === toDefId) return;
  await mergeAttributeValuesByDefId(sqlite, fromDefId, toDefId, ts);
  const target = (await sqlite.get('SELECT id FROM attribute_defs WHERE id = ? LIMIT 1', [toDefId])) as
    | { id?: string }
    | undefined;
  if (target?.id) {
    await sqlite.run('DELETE FROM attribute_defs WHERE id = ?', [fromDefId]);
    return;
  }
  await sqlite.run('UPDATE attribute_defs SET id = ?, updated_at = ? WHERE id = ?', [toDefId, ts, fromDefId]);
}

async function remapEntityTypeInSqlite(sqlite: SqlExecutor, fromTypeId: string, toTypeId: string, ts: number) {
  if (!fromTypeId || !toTypeId || fromTypeId === toTypeId) return;
  const duplicateDefs = (await sqlite.all(
    `SELECT src.id AS src_id, dst.id AS dst_id
       FROM attribute_defs src
       JOIN attribute_defs dst
         ON dst.entity_type_id = ?
        AND src.entity_type_id = ?
        AND dst.code = src.code`,
    [toTypeId, fromTypeId],
  )) as Array<{ src_id?: string; dst_id?: string }>;
  for (const pair of duplicateDefs) {
    const srcId = String(pair.src_id ?? '');
    const dstId = String(pair.dst_id ?? '');
    if (!srcId || !dstId || srcId === dstId) continue;
    await remapAttributeDefInSqlite(sqlite, srcId, dstId, ts);
  }
  await sqlite.run('UPDATE entities SET type_id = ?, updated_at = ? WHERE type_id = ?', [toTypeId, ts, fromTypeId]);
  await sqlite.run('UPDATE attribute_defs SET entity_type_id = ?, updated_at = ? WHERE entity_type_id = ?', [
    toTypeId,
    ts,
    fromTypeId,
  ]);
  const target = (await sqlite.get('SELECT id FROM entity_types WHERE id = ? LIMIT 1', [toTypeId])) as
    | { id?: string }
    | undefined;
  if (target?.id) {
    await sqlite.run('DELETE FROM entity_types WHERE id = ?', [fromTypeId]);
    return;
  }
  await sqlite.run('UPDATE entity_types SET id = ?, updated_at = ? WHERE id = ?', [toTypeId, ts, fromTypeId]);
}

async function applyServerIdRemaps(db: BetterSQLite3Database, idRemaps: LedgerPushSubmitResponse['id_remaps'] | null | undefined) {
  void db;
  const sqlite = getSqlExecutor();
  if (!sqlite || !idRemaps) return;
  const entityTypeMap = (idRemaps.entity_types ?? {}) as Record<string, string>;
  const attrDefMap = (idRemaps.attribute_defs ?? {}) as Record<string, string>;
  const entityTypeEntries = Object.entries(entityTypeMap).filter(
    ([fromId, toId]) => looksLikeUuid(fromId) && looksLikeUuid(toId) && fromId !== toId,
  );
  const attrDefEntries = Object.entries(attrDefMap).filter(
    ([fromId, toId]) => looksLikeUuid(fromId) && looksLikeUuid(toId) && fromId !== toId,
  );
  const attrValueMap = (idRemaps.attribute_values ?? {}) as Record<string, string>;
  const attrValueEntries = Object.entries(attrValueMap).filter(
    ([fromId, toId]) => looksLikeUuid(fromId) && looksLikeUuid(toId) && fromId !== toId,
  );
  if (entityTypeEntries.length === 0 && attrDefEntries.length === 0 && attrValueEntries.length === 0) return;
  const ts = nowMs();
  await sqlite.transaction(async () => {
    for (const [fromId, toId] of entityTypeEntries) {
      await remapEntityTypeInSqlite(sqlite, fromId, toId, ts);
    }
    for (const [fromId, toId] of attrDefEntries) {
      await remapAttributeDefInSqlite(sqlite, fromId, toId, ts);
    }
    for (const [fromId, toId] of attrValueEntries) {
      await remapAttributeValueInSqlite(sqlite, fromId, toId, ts);
    }
  });
}

export async function alignSchemaWithServer(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  opts?: { allowUnauthenticated?: boolean; attempts?: number; timeoutMs?: number },
) {
  const baseUrl = normalizeApiBaseUrl(apiBaseUrl);
  if (!baseUrl) return { ok: false as const, reason: 'empty_api_base' };
  const url = `${baseUrl}/ledger/schema/snapshot`;
  // Старт клиента зовёт сверку с коротким бюджетом (одна попытка, секунды):
  // иначе мёртвая сеть держит запуск минутой. Синк оставляет прежние 2×20 с.
  const res = await fetchAuthed(
    db,
    baseUrl,
    url,
    { method: 'GET' },
    { attempts: opts?.attempts ?? 2, timeoutMs: opts?.timeoutMs ?? 20_000, label: 'pull' },
  ).catch(() => null);
  if (!res) return { ok: false as const, reason: 'network_error' };
  if (!res.ok) {
    if ((res.status === 401 || res.status === 403) && opts?.allowUnauthenticated) {
      return { ok: false as const, reason: 'auth_required' };
    }
    const body = await safeBodyText(res);
    logSync(`schema align fetch failed status=${res.status} body=${body}`);
    return { ok: false as const, reason: `http_${res.status}` };
  }
  const payload = (await res.json().catch(() => null)) as ServerSchemaSnapshot | null;
  if (!payload || payload.ok !== true || !Array.isArray(payload.entity_types) || !Array.isArray(payload.attribute_defs)) {
    return { ok: false as const, reason: 'invalid_schema_payload' };
  }
  const fingerprint = String(payload.fingerprint ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) {
    return { ok: false as const, reason: 'invalid_fingerprint' };
  }
  const sqlite = getSqlExecutor();
  if (!sqlite) return { ok: false as const, reason: 'sqlite_unavailable' };
  const ts = nowMs();
  await sqlite.transaction(async () => {
    for (const typeRow of payload.entity_types) {
      const serverId = String(typeRow.id ?? '').trim();
      const code = String(typeRow.code ?? '').trim();
      if (!looksLikeUuid(serverId) || !code) continue;
      const existingByCode = (await sqlite.get('SELECT id FROM entity_types WHERE code = ? LIMIT 1', [code])) as
        | { id?: string }
        | undefined;
      const localId = String(existingByCode?.id ?? '').trim();
      if (localId && localId !== serverId) {
        await remapEntityTypeInSqlite(sqlite, localId, serverId, ts);
      }
      await sqlite.run(
        `INSERT INTO entity_types (id, code, name, created_at, updated_at, deleted_at, sync_status)
           VALUES (?, ?, ?, ?, ?, ?, 'synced')
           ON CONFLICT(id) DO UPDATE SET
             code = excluded.code,
             name = excluded.name,
             updated_at = excluded.updated_at,
             deleted_at = excluded.deleted_at,
             sync_status = 'synced'`,
        [
          serverId,
          code,
          String(typeRow.name ?? '').trim() || code,
          Number(typeRow.created_at ?? ts),
          Number(typeRow.updated_at ?? ts),
          typeRow.deleted_at ?? null,
        ],
      );
    }

    for (const defRow of payload.attribute_defs) {
      const serverId = String(defRow.id ?? '').trim();
      const typeId = String(defRow.entity_type_id ?? '').trim();
      const code = String(defRow.code ?? '').trim();
      if (!looksLikeUuid(serverId) || !looksLikeUuid(typeId) || !code) continue;

      const existingByKey = (await sqlite.get(
        'SELECT id FROM attribute_defs WHERE entity_type_id = ? AND code = ? LIMIT 1',
        [typeId, code],
      )) as { id?: string } | undefined;
      const localId = String(existingByKey?.id ?? '').trim();
      if (localId && localId !== serverId) {
        await remapAttributeDefInSqlite(sqlite, localId, serverId, ts);
      }

      await sqlite.run(
        `INSERT INTO attribute_defs (
             id, entity_type_id, code, name, data_type, is_required, sort_order, meta_json, created_at, updated_at, deleted_at, sync_status
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced')
           ON CONFLICT(id) DO UPDATE SET
             entity_type_id = excluded.entity_type_id,
             code = excluded.code,
             name = excluded.name,
             data_type = excluded.data_type,
             is_required = excluded.is_required,
             sort_order = excluded.sort_order,
             meta_json = excluded.meta_json,
             updated_at = excluded.updated_at,
             deleted_at = excluded.deleted_at,
             sync_status = 'synced'`,
        [
          serverId,
          typeId,
          code,
          String(defRow.name ?? '').trim() || code,
          String(defRow.data_type ?? 'text'),
          defRow.is_required ? 1 : 0,
          Number(defRow.sort_order ?? 0),
          defRow.meta_json ?? null,
          Number(defRow.created_at ?? ts),
          Number(defRow.updated_at ?? ts),
          defRow.deleted_at ?? null,
        ],
      );
    }
  });
  await settingsSetString(db, SettingsKey.SyncSchemaFingerprint, fingerprint);
  return { ok: true as const, fingerprint };
}

async function getSyncStateNumber(db: BetterSQLite3Database, key: SettingsKey, fallback: number) {
  return await settingsGetNumber(db, key, fallback);
}

async function setSyncStateNumber(db: BetterSQLite3Database, key: SettingsKey, value: number) {
  await settingsSetNumber(db, key, value);
}

export async function resetSyncState(db: BetterSQLite3Database) {
  await settingsSetNumber(db, SettingsKey.LastPulledServerSeq, 0);
  await settingsSetNumber(db, SettingsKey.LastSyncAt, 0);
  await settingsSetNumber(db, SettingsKey.LastAppliedAt, 0);
}

async function collectPending(db: BetterSQLite3Database) {
  // Заезд операции (этап A): незасинканным операциям без visit_id проставляем заезд по
  // локальной реплике заездов — тем же правилом, что серверный триггер/бэкфилл 0153.
  await assignOperationVisitIds(db);
  const pending = 'pending';
  const errored = 'error';

  /** Сколько строк таблицы ждёт отправки (нужно для резерва бюджета и диагностики). */
  const countPendingRows = async (table: any): Promise<number> => {
    const res = (await db
      .select({ n: sql<number>`count(*)` })
      .from(table)
      .where(eq(table.syncStatus, pending))) as any[];
    return Number(res?.[0]?.n ?? 0);
  };

  const packs: SyncPushRequest['upserts'] = [];
  let total = 0;

  function isUuid(raw: string) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw);
  }

  async function fixEntityTypeIdIfCode(row: any): Promise<string | null> {
    const raw = row?.typeId == null ? '' : String(row.typeId).trim();
    if (!raw || isUuid(raw)) return null;
    const rows = await db
      .select({ id: entityTypes.id })
      .from(entityTypes)
      .where(and(eq(entityTypes.code, raw), isNull(entityTypes.deletedAt)))
      .limit(1);
    let match = rows[0]?.id ? String(rows[0].id) : '';
    if (!match && raw.toLowerCase() !== raw) {
      const lower = raw.toLowerCase();
      const rowsLower = await db
        .select({ id: entityTypes.id })
        .from(entityTypes)
        .where(and(eq(entityTypes.code, lower), isNull(entityTypes.deletedAt)))
        .limit(1);
      if (rowsLower[0]?.id) match = String(rowsLower[0].id);
    }
    if (!match) return null;
    await db
      .update(entities)
      .set({ typeId: match, updatedAt: nowMs(), syncStatus: pending as any })
      .where(eq(entities.id, row.id));
    return match;
  }

  async function recoverErroredRows(
    table: any,
    schema: { safeParse: (row: unknown) => { success: boolean } },
    tableName: SyncTableName,
    fixRow?: (row: any) => Promise<string | null>,
    limit = 500,
  ) {
    const rows = await db.select().from(table).where(eq(table.syncStatus, errored as any)).limit(limit);
    if (!rows.length) return;
    // Карантин не воскрешаем: у этих строк валидна схема и отсутствует родитель,
    // а проверка ниже смотрит ровно на схему — без этого гарда лечение
    // «строка без зависимости уходит в error» отменялось на следующем же цикле
    // (sync/blockedRows.ts).
    const blockedIds = blockedIdsForTable(blockedRows, tableName);
    const recoveredIds: string[] = [];
    for (const row of rows as any[]) {
      if (blockedIds.has(String(row.id))) continue;
      let parsed = schema.safeParse(toSyncRow(tableName, row));
      if (!parsed.success && fixRow) {
        const fixed = await fixRow(row);
        if (fixed) row.typeId = fixed;
        parsed = schema.safeParse(toSyncRow(tableName, row));
      }
      if (parsed.success) recoveredIds.push(String(row.id));
    }
    if (recoveredIds.length === 0) return;
    await db.update(table).set({ syncStatus: pending as any }).where(inArray(table.id, recoveredIds as any));
    logSync(`push recover error rows table=${tableName} count=${recoveredIds.length}`);
  }

  /**
   * Self-heal «отправлено, но сервером не подтверждено» (инцидент на PC51 2026-07-29:
   * двигатель висел sync_status='synced' локально, а на сервер так и не доехал — и без
   * единой ошибки нигде). Сигнатура застревания: строка помечена synced, но
   * last_server_seq пуст — сервер её ни разу не вернул pull'ом, значит подтверждения
   * не было (после нормального цикла push→pull своя строка приходит обратно с seq).
   * Такие строки возвращаем в pending — повторный push идемпотентен (upsert по id,
   * LWW-гарды сервера защищают от отката чужих правок, tombstone-гард — от воскрешения).
   * Грейс 30 минут — свежепушенным строкам seq штатно приходит следующим pull'ом;
   * окно 45 дней — не гоняем весь исторический хвост старых реплик.
   *
   * КРУГ, который тут был (промт КАРМАНА #1033, машина PC76, 03.12.2026): сервер
   * отвергал строку как устаревшую (`lww_rejected` — серверная копия новее), клиент
   * снимал с неё `pending` — и это самолечение через 30 минут возвращало её обратно
   * (номера журнала у строки нет: серверная копия ещё не приехала pull'ом, а курсор
   * машины отставал от журнала на миллионы записей). Строка ходила по кругу, очередь
   * не уменьшалась никогда, а тревога «очередь застряла» поднималась снова и снова.
   * Лечение: строку, которую сервер УЖЕ разобрал, в очередь не возвращать — она
   * ждёт pull'а (серверная копия новее и приедет).
   */
  async function requeueUnconfirmedRows(table: any, tableName: SyncTableName, limit = 500) {
    const now = nowMs();
    const graceMs = 30 * 60_000;
    const windowMs = 45 * 24 * 3_600_000;
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          eq(table.syncStatus, 'synced' as any),
          isNull(table.lastServerSeq),
          sql`${table.updatedAt} < ${now - graceMs}`,
          sql`${table.updatedAt} > ${now - windowMs}`,
        ),
      )
      .limit(limit);
    if (!rows.length) return;
    // Строку, которую сервер УЖЕ подтвердил, возвращать в очередь нельзя: она на
    // сервере есть. Без этой оговорки самолечение крутило no-op строку по кругу —
    // инцидент PC63 17–25.11.2026 (4 строки `attribute_values` в pending неделю).
    const confirmed = (rows as any[])
      .map((r) => String(r.id))
      .filter((id) => !confirmedRows.isConfirmed(tableName, id, now));
    // …и строку, которую сервер РАЗОБРАЛ и отверг как устаревшую: её серверная
    // копия новее, её привезёт pull. Возвращать её в очередь — значит снова и
    // снова переотправлять то, что сервер уже отверг (промт КАРМАНА #1033).
    const settled = settledIdsForTable(settledRows, tableName);
    const ids = pickRowsToRequeue(confirmed, settled);
    if (!ids.length) return;
    await db.update(table).set({ syncStatus: pending as any }).where(inArray(table.id, ids as any));
    logSync(`push requeue unconfirmed rows table=${tableName} count=${ids.length}`);
  }

  // Карантин читается один раз за сбор: он нужен и чтобы не воскрешать его строки,
  // и чтобы отпустить те, чья зависимость успела приехать pull'ом.
  await releaseBlockedRowsWithDependency(db).catch((e) => {
    logSync(`push blocked rows release failed err=${formatError(e)}`);
  });
  const blockedRows = parseBlockedRows(await settingsGetString(db, SettingsKey.SyncBlockedRows).catch(() => null));

  // Строки, которые сервер УЖЕ разобрал и отверг (sync/settledRows.ts): их не
  // возвращает самолечение — иначе строка ходит по кругу «pending → отвергнута →
  // pending» (промт КАРМАНА #1033, PC76). Читается один раз за сбор, как карантин.
  const settledRows = parseSettledRows(await settingsGetString(db, SettingsKey.SyncSettledRows).catch(() => null));

  await requeueUnconfirmedRows(entities, SyncTableName.Entities);
  await requeueUnconfirmedRows(attributeDefs, SyncTableName.AttributeDefs);
  await requeueUnconfirmedRows(attributeValues, SyncTableName.AttributeValues);
  await requeueUnconfirmedRows(operations, SyncTableName.Operations);

  await recoverErroredRows(entities, entityRowSchema, SyncTableName.Entities, fixEntityTypeIdIfCode);
  await recoverErroredRows(attributeDefs, attributeDefRowSchema, SyncTableName.AttributeDefs);
  await recoverErroredRows(attributeValues, attributeValueRowSchema, SyncTableName.AttributeValues);
  await recoverErroredRows(operations, operationRowSchema, SyncTableName.Operations);
  await recoverErroredRows(auditLog, auditLogRowSchema, SyncTableName.AuditLog);
  await recoverErroredRows(chatMessages, chatMessageRowSchema, SyncTableName.ChatMessages);
  await recoverErroredRows(chatReads, chatReadRowSchema, SyncTableName.ChatReads);
  await recoverErroredRows(notes, noteRowSchema, SyncTableName.Notes);
  await recoverErroredRows(noteShares, noteShareRowSchema, SyncTableName.NoteShares);
  await recoverErroredRows(cardDrafts, cardDraftRowSchema, SyncTableName.CardDrafts);
  await recoverErroredRows(aiChatRequests, aiChatRequestRowSchema, SyncTableName.AiChatRequests);
  await recoverErroredRows(userPresence, userPresenceRowSchema, SyncTableName.UserPresence);
  await recoverErroredRows(erpEngineInventoryLines, erpEngineInventoryLineRowSchema, SyncTableName.ErpEngineInventoryLines);
  await recoverErroredRows(erpContractPaymentSlots, erpContractPaymentSlotRowSchema, SyncTableName.ErpContractPaymentSlots);
  await recoverErroredRows(erpContractPayments, erpContractPaymentRowSchema, SyncTableName.ErpContractPaymentPayments);
  await recoverErroredRows(erpEngineCards, erpEngineCardRowSchema, SyncTableName.ErpEngineCards);
  await recoverErroredRows(erpToolInstances, erpToolInstanceRowSchema, SyncTableName.ErpToolInstances);
  await recoverErroredRows(directoryToolProperties, directoryToolPropertyRowSchema, SyncTableName.DirectoryToolProperties);
  await recoverErroredRows(uiScreens, uiScreenRowSchema, SyncTableName.UiScreens);

  /**
   * Приоритет таблиц (план #114, шаг 27): `operations` (в т.ч. история ремонта) не
   * должен вытесняться первыми четырьмя таблицами. Раньше бюджет push резался по
   * остатку, и когда первые таблицы набирали 1200 строк, пачка `operations` не
   * собиралась ВООБЩЕ — без единой ошибки: строка висела `pending` вечно. Теперь
   * под `operations` резервируется место, а отсечение таблицы бюджетом не молчит.
   */
  const operationsReserve = reserveOperations(
    await countPendingRows(operations),
    MAX_ROWS_PER_TABLE[SyncTableName.Operations] ?? MAX_TOTAL_ROWS_PER_PUSH,
  );
  const budgetFor = (table: SyncTableName) => budgetForTable(table, operationsReserve, MAX_TOTAL_ROWS_PER_PUSH);

  async function add(table: SyncTableName, rows: unknown[]) {
    if (rows.length === 0) return;
    if (total >= budgetFor(table)) {
      logSync(`push budget cut table=${table} collected=0 (остаток в pending уедет следующим push)`);
      return;
    }
    const perTableLimit = MAX_ROWS_PER_TABLE[table] ?? MAX_TOTAL_ROWS_PER_PUSH;
    const remaining = budgetFor(table) - total;
    const take = Math.max(0, Math.min(rows.length, perTableLimit, remaining));
    if (take === 0) {
      logSync(`push budget cut table=${table} collected=0 (остаток в pending уедет следующим push)`);
      return;
    }
    if (take < rows.length) {
      logSync(`push budget cut table=${table} collected=${take} dropped=${rows.length - take}`);
    }
    const sliced = rows.slice(0, take);
    // Важно: клиентская БД использует camelCase поля (drizzle),
    // а контракт синхронизации (shared DTO) — snake_case.
    // Перед push нормализуем в snake_case, чтобы сервер Zod-парсер принимал данные стабильно.
    packs.push({ table, rows: sliced.map((r) => toSyncRow(table, r)) });
    total += take;
  }

  const limitFor = (table: SyncTableName) => {
    if (total >= budgetFor(table)) return 0;
    const perTableLimit = MAX_ROWS_PER_TABLE[table] ?? MAX_TOTAL_ROWS_PER_PUSH;
    const remaining = budgetFor(table) - total;
    return Math.max(0, Math.min(perTableLimit, remaining));
  };

  /**
   * Лимит строк таблицы — С ИМЕНЕМ отсечения.
   *
   * Зачем: бюджет push'а общий, и таблица, до которой не дошла, получает ноль строк.
   * Раньше это молчало: в лог попадало только отсечение пяти таблиц, берущих строки
   * через `takePending`, а остальные брали строки сырым `.limit(limitFor(…))` — и при
   * съеденном бюджете уезжали ни с чем. Строка висела `pending` вечно, и никто не
   * знал почему (инцидент 26.11.2026 — очередь в `audit_log` на PC20).
   */
  const limitForLoud = (table: SyncTableName) => {
    const limit = limitFor(table);
    if (limit <= 0) {
      logSync(`push budget cut table=${table} budget=0 (остаток в pending уедет следующим push)`);
    }
    return limit;
  };

  /**
   * Забирает pending-строки таблицы с запасом на одну строку: так видно, что
   * таблица отсечена лимитом, и это можно НАЗВАТЬ в логе. Раньше отсечение было
   * молчанием (план #114, шаг 27): строка висела `pending`, и никто не знал почему.
   */
  async function takePending(table: any, tableName: SyncTableName): Promise<any[]> {
    const perTableLimit = MAX_ROWS_PER_TABLE[tableName] ?? MAX_TOTAL_ROWS_PER_PUSH;
    const budgetRemaining = budgetFor(tableName) - total;
    const limit = Math.max(0, Math.min(perTableLimit, budgetRemaining));
    if (limit <= 0) {
      const pendingNow = await countPendingRows(table);
      if (pendingNow > 0) {
        logSync(`push budget cut table=${tableName} collected=0 pending=${pendingNow}`);
      }
      return [];
    }
    const rows = (await db
      .select()
      .from(table)
      .where(eq(table.syncStatus, pending))
      .limit(limit + 1)) as any[];
    if (rows.length > limit) {
      logSync(
        `push budget cut table=${tableName} collected=${limit} reason=${budgetRemaining < perTableLimit ? 'push_budget' : 'table_limit'}`,
      );
      return rows.slice(0, limit);
    }
    return rows;
  }

  const pendingEntityTypes = await takePending(entityTypes, SyncTableName.EntityTypes);
  await add(SyncTableName.EntityTypes, pendingEntityTypes);

  const pendingEntities = await takePending(entities, SyncTableName.Entities);
  {
    const valid: typeof pendingEntities = [];
    const invalidIds: string[] = [];
    const invalidReasons = new Set<string>();
    for (const row of pendingEntities) {
      let parsed = entityRowSchema.safeParse(toSyncRow(SyncTableName.Entities, row));
      if (!parsed.success) {
        const fixed = await fixEntityTypeIdIfCode(row);
        if (fixed) row.typeId = fixed;
        parsed = entityRowSchema.safeParse(toSyncRow(SyncTableName.Entities, row));
      }
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
        for (const reason of describeParseFailure(parsed)) invalidReasons.add(reason);
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.Entities, invalidIds);
      // Причину пишем полем, а не одним счётчиком: карточка, которую местная
      // проверка не пускает в push, не доедет до сервера НИКОГДА, и до этой
      // правки узнать почему было неоткуда — строка молча оседала в `error`.
      logSync(
        `push drop invalid entities count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')} reasons=${Array.from(invalidReasons).slice(0, 5).join(';')}`,
      );
      // Через тот же карантин: он и защищает от воскрешения, и помнит, о чём уже
      // доложено. Зависимости у этой причины нет — строка выйдет из карантина,
      // когда перестанет быть `error` (карточку поправили).
      const { added } = await quarantineRows(
        db,
        invalidIds.map((id) => ({ table: SyncTableName.Entities, id, dependency: 'schema', missingId: '' })),
      );
      if (added.length > 0 && lastKnownApiBaseUrl) {
        void logMessage(db, lastKnownApiBaseUrl, 'error', `sync_invalid_row entities: ${added.length} row(s) rejected locally before push`, {
          component: 'sync',
          action: 'drop_invalid_rows',
          critical: true,
          table: SyncTableName.Entities,
          ids: added.slice(0, 5).map((r) => r.id),
          reasons: Array.from(invalidReasons).slice(0, 5),
        }).catch(() => {});
      }
    }
    await add(SyncTableName.Entities, valid);
  }

  // Ensure entity_types rows are pushed alongside pending entities so server can remap IDs by code.
  // This prevents sync_dependency_missing on server when client type IDs differ.
  const pendingTypeIds = new Set(pendingEntities.map((e) => String(e.typeId)));
  const alreadyIncludedTypeIds = new Set(pendingEntityTypes.map((e) => String(e.id)));
  const missingTypeIds = Array.from(pendingTypeIds).filter((id) => id && !alreadyIncludedTypeIds.has(id));
  if (missingTypeIds.length > 0 && total < MAX_TOTAL_ROWS_PER_PUSH) {
    const limit = limitFor(SyncTableName.EntityTypes);
    if (limit > 0) {
      const forcedEntityTypes = await db
        .select()
        .from(entityTypes)
        .where(inArray(entityTypes.id, missingTypeIds))
        .limit(limit);
      await add(SyncTableName.EntityTypes, forcedEntityTypes);
    }
  }
  {
    const pendingDefs = await takePending(attributeDefs, SyncTableName.AttributeDefs);
    const valid: typeof pendingDefs = [];
    const invalidIds: string[] = [];
    for (const row of pendingDefs) {
      const syncRow = toSyncRow(SyncTableName.AttributeDefs, row);
      const parsed = attributeDefRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.AttributeDefs, invalidIds);
      logSync(`push drop invalid attribute_defs count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.AttributeDefs, valid);
  }
  {
    const pendingValues = await takePending(attributeValues, SyncTableName.AttributeValues);
    const valid: typeof pendingValues = [];
    const invalidIds: string[] = [];
    for (const row of pendingValues) {
      const syncRow = toSyncRow(SyncTableName.AttributeValues, row);
      const parsed = attributeValueRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.AttributeValues, invalidIds);
      logSync(`push drop invalid attribute_values count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.AttributeValues, valid);
  }
  {
    const pendingOps = await takePending(operations, SyncTableName.Operations);
    const valid: typeof pendingOps = [];
    const invalidIds: string[] = [];
    for (const row of pendingOps) {
      const syncRow = toSyncRow(SyncTableName.Operations, row);
      const parsed = operationRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.Operations, invalidIds);
      logSync(`push drop invalid operations count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.Operations, valid);
  }
  {
    // Журнал действий: БИЗНЕС-строки идут первыми, телеметрия (`ui.*`) — на остаток
    // лимита. Иначе тысячи телеметрических строк вытесняют из бюджета `app.session.*`
    // и другие бизнес-строки — и те висят `pending` (инцидент 26.11.2026: три строки
    // журнала на PC20 пролежали двое суток, пока телеметрия занимала очередь).
    const auditLimit = limitForLoud(SyncTableName.AuditLog);
    let pendingAudit: typeof auditLog.$inferSelect[] = [];
    if (auditLimit > 0) {
      const business = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.syncStatus, pending), notLike(auditLog.action, DEFERRED_AUDIT_ACTION_PREFIX)))
        .limit(auditLimit);
      pendingAudit = business;
      const rest = auditLimit - business.length;
      if (rest > 0) {
        const telemetry = await db
          .select()
          .from(auditLog)
          .where(and(eq(auditLog.syncStatus, pending), like(auditLog.action, DEFERRED_AUDIT_ACTION_PREFIX)))
          .limit(rest);
        pendingAudit = pendingAudit.concat(telemetry);
      }
    }
    const valid: typeof pendingAudit = [];
    const invalidIds: string[] = [];
    for (const row of pendingAudit) {
      const syncRow = toSyncRow(SyncTableName.AuditLog, row);
      const parsed = auditLogRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.AuditLog, invalidIds);
      logSync(`push drop invalid audit_log count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.AuditLog, valid);
  }
  {
    const pendingRooms = await db
      .select()
      .from(chatRooms)
      .where(eq(chatRooms.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ChatRooms));
    await add(SyncTableName.ChatRooms, pendingRooms);
  }
  {
    const pendingMessages = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ChatMessages));
    const valid: typeof pendingMessages = [];
    const invalidIds: string[] = [];
    for (const row of pendingMessages) {
      const syncRow = toSyncRow(SyncTableName.ChatMessages, row);
      const parsed = chatMessageRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ChatMessages, invalidIds);
      logSync(`push drop invalid chat_messages count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ChatMessages, valid);
  }
  {
    const pendingReads = await db
      .select()
      .from(chatReads)
      .where(eq(chatReads.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ChatReads));
    const valid: typeof pendingReads = [];
    const invalidIds: string[] = [];
    for (const row of pendingReads) {
      const syncRow = toSyncRow(SyncTableName.ChatReads, row);
      const parsed = chatReadRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ChatReads, invalidIds);
      logSync(`push drop invalid chat_reads count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ChatReads, valid);
  }
  {
    const pendingNotes = await db
      .select()
      .from(notes)
      .where(eq(notes.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.Notes));
    const valid: typeof pendingNotes = [];
    const invalidIds: string[] = [];
    for (const row of pendingNotes) {
      const syncRow = toSyncRow(SyncTableName.Notes, row);
      const parsed = noteRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.Notes, invalidIds);
      logSync(`push drop invalid notes count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.Notes, valid);
  }
  {
    const pendingShares = await db
      .select()
      .from(noteShares)
      .where(eq(noteShares.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.NoteShares));
    const valid: typeof pendingShares = [];
    const invalidIds: string[] = [];
    for (const row of pendingShares) {
      const syncRow = toSyncRow(SyncTableName.NoteShares, row);
      const parsed = noteShareRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.NoteShares, invalidIds);
      logSync(`push drop invalid note_shares count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.NoteShares, valid);
  }
  {
    const pendingDrafts = await db
      .select()
      .from(cardDrafts)
      .where(eq(cardDrafts.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.CardDrafts));
    // Общие старые черновики (uuid v4) в push НЕ идут: с 3.154.0 черновик принадлежит
    // МАШИНЕ (uuid v5), а общая строка — общая на логин. Её переписывают обе машины,
    // сервер отдаёт копию по LWW, и шлёшь её — получаешь отказ по КАЖДОМУ push'у
    // (замер 03.12.2026 на PC79: 42 отказа по 4 строкам, те же id по кругу часами),
    // а бюджет push и очередь пухнут на ровном месте. Общую строку не шлём и снимаем
    // с очереди: серверная копия приедет pull'ом. Свои (v5) — как раньше.
    const { own: ownDrafts, legacy: legacyDraftIds } = partitionDraftsForPush(pendingDrafts);
    if (legacyDraftIds.length > 0) {
      await db.update(cardDrafts).set({ syncStatus: 'synced' }).where(inArray(cardDrafts.id, legacyDraftIds));
      logSync(
        `push skip legacy shared card_drafts count=${legacyDraftIds.length} ids=${legacyDraftIds.slice(0, 5).join(',')}`,
      );
    }
    const valid: typeof pendingDrafts = [];
    const invalidIds: string[] = [];
    for (const row of ownDrafts) {
      const syncRow = toSyncRow(SyncTableName.CardDrafts, row);
      const parsed = cardDraftRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.CardDrafts, invalidIds);
      logSync(`push drop invalid card_drafts count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.CardDrafts, valid);
  }
  {
    const pendingAiRequests = await db
      .select()
      .from(aiChatRequests)
      .where(eq(aiChatRequests.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.AiChatRequests));
    const valid: typeof pendingAiRequests = [];
    const invalidIds: string[] = [];
    for (const row of pendingAiRequests) {
      const syncRow = toSyncRow(SyncTableName.AiChatRequests, row);
      const parsed = aiChatRequestRowSchema.safeParse(syncRow);
      if (parsed.success) {
        // Ответ, посчитанный локальным звеном, уходит ОТДЕЛЬНОЙ операцией
        // (sync/clientAnswer.ts): он едет без базового seq, иначе сервер отвергнет
        // весь батч как устаревший (регресс F-D01). В обычный push такие строки не
        // берём — иначе они уедут общим батчем и упадут вместе с ним.
        if (isClientAnswerRow(row)) continue;
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.AiChatRequests, invalidIds);
      logSync(`push drop invalid ai_chat_requests count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.AiChatRequests, valid);
  }
  {
    const pendingPresence = await db
      .select()
      .from(userPresence)
      .where(eq(userPresence.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.UserPresence));
    const valid: typeof pendingPresence = [];
    const invalidIds: string[] = [];
    for (const row of pendingPresence) {
      const syncRow = toSyncRow(SyncTableName.UserPresence, row);
      const parsed = userPresenceRowSchema.safeParse(syncRow);
      if (parsed.success) {
        valid.push(row);
      } else {
        invalidIds.push(String(row.id));
      }
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.UserPresence, invalidIds);
      logSync(`push drop invalid user_presence count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.UserPresence, valid);
  }
  {
    // E2.3: строки списка деталей — первая строгая таблица, которую клиент ПИШЕТ. Лист
    // (operations) уходит в этом же пуше выше; сервер, видя строки таблицы для листа, свой
    // вывод из meta_json для него не делает (syncWriteService.deriveLinesForAppliedOperations).
    const pendingLines = await db
      .select()
      .from(erpEngineInventoryLines)
      .where(eq(erpEngineInventoryLines.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ErpEngineInventoryLines));
    const valid: typeof pendingLines = [];
    const invalidIds: string[] = [];
    for (const row of pendingLines) {
      const parsed = erpEngineInventoryLineRowSchema.safeParse(toSyncRow(SyncTableName.ErpEngineInventoryLines, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ErpEngineInventoryLines, invalidIds);
      logSync(`push drop invalid erp_engine_inventory_lines count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ErpEngineInventoryLines, valid);
  }
  {
    // Слоты/платежи договоров (contract-payments-strict-2026-10): клиент пишет push-ом
    // (бухгалтерия и планшет в цеху). Слоты раньше платежей — сервер скипает строки
    // без родителя, а healSkippedDependencies вернёт их в очередь следующим пушем.
    const pendingSlots = await db
      .select()
      .from(erpContractPaymentSlots)
      .where(eq(erpContractPaymentSlots.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ErpContractPaymentSlots));
    const valid: typeof pendingSlots = [];
    const invalidIds: string[] = [];
    for (const row of pendingSlots) {
      const parsed = erpContractPaymentSlotRowSchema.safeParse(toSyncRow(SyncTableName.ErpContractPaymentSlots, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ErpContractPaymentSlots, invalidIds);
      logSync(`push drop invalid erp_contract_payment_slots count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ErpContractPaymentSlots, valid);
  }
  {
    const pendingPayments = await db
      .select()
      .from(erpContractPayments)
      .where(eq(erpContractPayments.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ErpContractPaymentPayments));
    const valid: typeof pendingPayments = [];
    const invalidIds: string[] = [];
    for (const row of pendingPayments) {
      const parsed = erpContractPaymentRowSchema.safeParse(toSyncRow(SyncTableName.ErpContractPaymentPayments, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ErpContractPaymentPayments, invalidIds);
      logSync(`push drop invalid erp_contract_payments count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ErpContractPaymentPayments, valid);
  }
  {
    // Карточки двигателей (план engine-cards-strict-2026-10, E3b): клиент пишет
    // push-ом (цех с планшета, офлайн). Гейты дублей — серверной pre-sign
    // партицией; отбитая строка остаётся pending и гасится в error ниже
    // (см. обработку skipped), карточка показывает баннер при открытии.
    const pendingCards = await db
      .select()
      .from(erpEngineCards)
      .where(eq(erpEngineCards.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ErpEngineCards));
    const valid: typeof pendingCards = [];
    const invalidIds: string[] = [];
    for (const row of pendingCards) {
      const parsed = erpEngineCardRowSchema.safeParse(toSyncRow(SyncTableName.ErpEngineCards, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ErpEngineCards, invalidIds);
      logSync(`push drop invalid erp_engine_cards count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ErpEngineCards, valid);
  }
  {
    // B5c-2: инструмент — строгая erp_tool_instances, клиент пишет push-ом (офлайн).
    const pendingTools = await db
      .select()
      .from(erpToolInstances)
      .where(eq(erpToolInstances.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.ErpToolInstances));
    const valid: typeof pendingTools = [];
    const invalidIds: string[] = [];
    for (const row of pendingTools) {
      const parsed = erpToolInstanceRowSchema.safeParse(toSyncRow(SyncTableName.ErpToolInstances, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.ErpToolInstances, invalidIds);
      logSync(`push drop invalid erp_tool_instances count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.ErpToolInstances, valid);
  }
  {
    // B5c-2: справочник свойств инструмента — строгая directory_tool_properties, push клиента.
    const pendingProperties = await db
      .select()
      .from(directoryToolProperties)
      .where(eq(directoryToolProperties.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.DirectoryToolProperties));
    const valid: typeof pendingProperties = [];
    const invalidIds: string[] = [];
    for (const row of pendingProperties) {
      const parsed = directoryToolPropertyRowSchema.safeParse(toSyncRow(SyncTableName.DirectoryToolProperties, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.DirectoryToolProperties, invalidIds);
      logSync(`push drop invalid directory_tool_properties count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.DirectoryToolProperties, valid);
  }

  {
    // B5d: экраны конструктора — строгая ui_screens, push клиента (офлайн-конструктор).
    const pendingScreens = await db
      .select()
      .from(uiScreens)
      .where(eq(uiScreens.syncStatus, pending))
      .limit(limitForLoud(SyncTableName.UiScreens));
    const valid: typeof pendingScreens = [];
    const invalidIds: string[] = [];
    for (const row of pendingScreens) {
      const parsed = uiScreenRowSchema.safeParse(toSyncRow(SyncTableName.UiScreens, row));
      if (parsed.success) valid.push(row);
      else invalidIds.push(String(row.id));
    }
    if (invalidIds.length > 0) {
      await markPendingError(db, SyncTableName.UiScreens, invalidIds);
      logSync(`push drop invalid ui_screens count=${invalidIds.length} ids=${invalidIds.slice(0, 5).join(',')}`);
    }
    await add(SyncTableName.UiScreens, valid);
  }

  return packs;
}

/** Convert DB row (camelCase) -> DTO row (snake_case) using the shared registry. */
function toSyncRow(table: SyncTableName, row: any): any {
  return SyncTableRegistry.toSyncRow(table, row as Record<string, unknown>);
}

/** Check if a row is already in snake_case DTO format (vs camelCase DB format). */
function isSyncRow(_table: SyncTableName, row: any): boolean {
  if (!row || typeof row !== 'object') return false;
  return 'created_at' in row;
}

function toLedgerTx(table: SyncTableName, row: any) {
  const { primary } = getE2eKeys();
  const normalized = isSyncRow(table, row) ? row : toSyncRow(table, row);
  const syncRow = encryptRowSensitive(normalized, primary);
  const deletedAt = (syncRow as any)?.deleted_at ?? null;
  return {
    type: deletedAt ? 'delete' : 'upsert',
    table,
    row: syncRow,
    row_id: syncRow.id,
  };
}

/** Сколько клиентских ответов клиент отправляет одной операцией. */
const CLIENT_ANSWER_BATCH_LIMIT = 50;

/**
 * ОТДЕЛЬНАЯ ОПЕРАЦИЯ: доставка ответов, посчитанных локальным звеном.
 *
 * Ответ — это обновление строки, которая уже уехала на сервер (вопрос клиент
 * отправил сразу, ответ досчитал минуту-две позже). Он уезжает СВОИМ запросом
 * (не общим батчем) и БЕЗ базового seq — иначе сервер отвергнет батч как
 * устаревший: сервер проставляет `last_server_seq` PG-строке на этапе подписи
 * журнала, то есть до сверки конфликта, и база клиента отстаёт всегда.
 * Подробности и замеры — в `sync/clientAnswer.ts`.
 *
 * Свой запрос — потому что сервер на такой ответ отвечает отказом на ВЕСЬ
 * батч (`sync_policy_denied: ai_chat_not_pending`, когда ответ на сервере уже
 * есть). Общим батчем такой отказ уронил бы push остальных строк.
 *
 * Ответ, который сервер принял, помечается `synced`; ответ, который сервер
 * отверг как «на сервере уже есть», тоже помечается `synced` (серверная версия
 * приедет pull'ом). Остальное остаётся `pending` и уйдёт в следующем цикле.
 */
async function pushClientAnswerOperation(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  clientId: string,
): Promise<number> {
  const pendingRows = await db
    .select()
    .from(aiChatRequests)
    .where(eq(aiChatRequests.syncStatus, 'pending'))
    .limit(CLIENT_ANSWER_BATCH_LIMIT);
  const answerRows = selectClientAnswerRows(pendingRows as any[]);
  if (answerRows.length === 0) return 0;
  const ids = answerRows.map((row) => String(row.id));
  const txs = answerRows.map((row) =>
    toLedgerTx(SyncTableName.AiChatRequests, stripStaleBaseSeq(toSyncRow(SyncTableName.AiChatRequests, row))),
  );
  const url = `${apiBaseUrl}/ledger/tx/submit`;
  const schemaFingerprint = await settingsGetString(db, SettingsKey.SyncSchemaFingerprint).catch(() => null);
  let r: Response;
  try {
    r = await fetchAuthed(
      db,
      apiBaseUrl,
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          txs,
          idempotency_key: randomUUID(),
          client_id: clientId,
          ...(schemaFingerprint ? { schema_fingerprint: schemaFingerprint } : {}),
        }),
      },
      { attempts: 3, timeoutMs: PUSH_TIMEOUT_MS, label: 'push-ai-answer', retryOnStatuses: [502, 503, 504] },
    );
  } catch (e) {
    logSync(`push ai-answer failed err=${formatError(e)}`);
    return 0;
  }
  if (!r.ok) {
    const body = await safeBodyText(r);
    if (isAlreadyAnsweredServerError(body)) {
      // Ответ на сервере уже есть (его забрал серверный воркер или он уже
      // приехал) — повторная доставка не нужна: снимаем pending, серверная
      // версия приедет pull'ом.
      await markAllSynced(db, SyncTableName.AiChatRequests, ids);
      logSync(`push ai-answer skipped already-answered count=${ids.length}`);
      return 0;
    }
    // Строка остаётся pending: уйдёт в следующем цикле (сеть, 409 схемы и т.п.).
    logSync(`push ai-answer failed status=${r.status} url=${url} body=${body}`);
    return 0;
  }
  const json = (await r.json().catch(() => null)) as LedgerPushSubmitResponse | null;
  const appliedIds = new Set<string>();
  for (const row of Array.isArray(json?.applied_rows) ? json.applied_rows : []) {
    if (String(row?.table ?? '') !== SyncTableName.AiChatRequests) continue;
    const id = String(row?.rowId ?? row?.row_id ?? '');
    if (id) appliedIds.add(id);
  }
  // Per-row skip: серверная копия новее — клиентский ответ устарел, отдаём его серверу.
  const skippedIds = new Set<string>();
  for (const row of Array.isArray(json?.skipped) ? json.skipped : []) {
    if (String(row?.table ?? '') !== SyncTableName.AiChatRequests) continue;
    const reason = String(row?.reason ?? '');
    if (reason !== 'lww_rejected' && reason !== 'conflict') continue;
    const id = String(row?.row_id ?? '');
    if (id) skippedIds.add(id);
  }
  const done = [...appliedIds, ...skippedIds].filter((id) => ids.includes(id));
  if (done.length > 0) await markAllSynced(db, SyncTableName.AiChatRequests, done);
  logSync(`push ai-answer ok pushed=${appliedIds.size} skipped=${skippedIds.size} ids=${ids.join(',')}`);
  return appliedIds.size;
}

// Пропущенные сервером строки «нет зависимости»: зависимость, которая есть локально,
// возвращается в очередь (следующий push повезёт её первой); строка без зависимости и
// здесь уходит в error, а не крутится в каждом push вечно. Правила — sync/dependencyRequeue.ts.
async function healSkippedDependencies(
  db: BetterSQLite3Database,
  skipped: SkippedRowLike[],
  refusedDependencies?: ReadonlySet<string>,
) {
  const sqlite = getSqlExecutor();
  if (!sqlite) return;
  const skippedDetails = new Map<string, { dependency: string; missingId: string }>();
  for (const row of skipped) {
    const table = String(row?.table ?? '');
    const rowId = String(row?.row_id ?? '');
    if (!table || !rowId) continue;
    skippedDetails.set(`${table}:${rowId}`, {
      dependency: String(row?.dependency ?? ''),
      missingId: String(row?.missing_id ?? ''),
    });
  }
  const plan = await planDependencyRequeue(
    skipped,
    async (table, id) => {
      const rows = (await sqlite.all(`SELECT 1 AS one FROM ${quoteIdent(table)} WHERE id = ? LIMIT 1`, [id])) as unknown[];
      return rows.length > 0;
    },
    refusedDependencies,
  );
  for (const [table, ids] of plan.requeue) {
    let requeued = 0;
    for (const id of ids) {
      const res = await sqlite.run(`UPDATE ${quoteIdent(table)} SET sync_status = 'pending' WHERE id = ? AND sync_status <> 'pending'`, [id]);
      requeued += Number(res?.changes ?? 0);
      if (table === SyncTableName.Entities) {
        // Атрибуты сущности едут отдельными строками; без них сервер получит пустую карточку.
        await sqlite.run(
          `UPDATE ${quoteIdent(SyncTableName.AttributeValues)} SET sync_status = 'pending' WHERE entity_id = ? AND sync_status = 'synced'`,
          [id],
        );
      }
    }
    logSync(`push dependency requeue table=${table} ids=${ids.length} requeued=${requeued}`);
  }
  const blockedInputs: BlockedRowInput[] = [];
  for (const [table, ids] of plan.markError) {
    await markPendingError(db, table, ids);
    logSync(`push dependency missing locally too: table=${table} marked error ids=${ids.length} sample=${ids.slice(0, 3).join(',')}`);
    for (const id of ids) {
      const detail = skippedDetails.get(`${table}:${id}`);
      blockedInputs.push({
        table,
        id,
        dependency: detail?.dependency ?? '',
        missingId: detail?.missingId ?? '',
      });
    }
  }
  if (blockedInputs.length === 0) return;
  const { added, total } = await quarantineRows(db, blockedInputs);
  if (added.length === 0 || !lastKnownApiBaseUrl) return;
  // Доклад — один раз на строку (карантин помнит, что уже сказано), и он
  // `critical`: иначе застрявшая работа оператора видна только по чужому
  // симптому — счётчику пропусков на сервере, — а на самой машине никак.
  void logMessage(db, lastKnownApiBaseUrl, 'error', `sync blocked rows: ${added.length} row(s) cannot be sent, dependency missing here too`, {
    component: 'sync',
    action: 'blocked_rows',
    critical: true,
    added: added.length,
    total,
    sample: added.slice(0, 5).map((r) => `${r.table}:${r.id}->${r.dependency}:${r.missingId}`),
  }).catch(() => {});
}

/**
 * Помнить строки, которые сервер разобрал и отверг как устаревшие.
 *
 * Смысл: серверная копия строки новее присланной, её привезёт pull. Возвращать
 * такую строку в очередь бессмысленно — она уйдёт в push снова и будет отвергнута
 * снова (промт КАРМАНА #1033, PC76: строка ходила по кругу, очередь не уменьшалась
 * никогда, а тревога «очередь застряла» поднималась снова и снова).
 *
 * Память живёт в базе (`sync.settledRows`) — в памяти процесса она забылась бы при
 * перезапуске программы, и круг начался бы заново.
 */
async function rememberSettledRows(db: BetterSQLite3Database, table: SyncTableName, ids: string[]) {
  if (!ids.length) return;
  const raw = await settingsGetString(db, SettingsKey.SyncSettledRows).catch(() => null);
  const existing = parseSettledRows(raw);
  const { rows, added, overflow } = mergeSettledRows(
    existing,
    ids.map((id) => ({ table, id })),
    nowMs(),
  );
  // Пишем, если список изменился: добавились строки ИЛИ протухли старые (их
  // вычистил сбор — иначе они копились бы в базе вечно).
  if (added.length === 0 && overflow === 0 && rows.length === existing.length) return;
  if (overflow > 0) {
    logSync(`push settled rows cap reached total=${rows.length} not_settled=${overflow}`);
  }
  await settingsSetString(db, SettingsKey.SyncSettledRows, serializeSettledRows(rows)).catch((e) => {
    logSync(`push settled rows save failed err=${formatError(e)}`);
  });
  logSync(`push settled rows remembered table=${table} count=${added.length} total=${rows.length}`);
}

/**
 * Забыть строки, которые сервер ПРИНЯЛ: они на сервере, ждать нечего, и в
 * «разобранных» им не место — вдруг та же строка потом попадёт под no-op
 * (номера журнала не будет), и её должно будет вытащить самолечение.
 */
async function forgetSettledRows(db: BetterSQLite3Database, applied: ReadonlyMap<SyncTableName, string[]>) {
  const flat: Array<{ table: SyncTableName; id: string }> = [];
  for (const [table, ids] of applied.entries()) {
    for (const id of ids ?? []) flat.push({ table, id: String(id) });
  }
  if (flat.length === 0) return;
  const raw = await settingsGetString(db, SettingsKey.SyncSettledRows).catch(() => null);
  const existing = parseSettledRows(raw);
  const { rows, removed } = removeSettledRows(existing, flat);
  if (removed === 0) return;
  await settingsSetString(db, SettingsKey.SyncSettledRows, serializeSettledRows(rows)).catch(() => {});
  logSync(`push settled rows forgotten count=${removed}`);
}

/**
 * Кладёт строки в карантин. Пометки `error` мало: её снимает
 * `recoverErroredRows` (см. `sync/blockedRows.ts`), и до этой правки строка
 * возвращалась в цикл на следующем же push. Возвращает то, что добавилось
 * ВПЕРВЫЕ, — по нему вызывающий решает, докладывать ли: повторный доклад об
 * одной и той же строке превратил бы вечный цикл строк в вечный цикл тревог.
 */
async function quarantineRows(db: BetterSQLite3Database, inputs: BlockedRowInput[]) {
  const raw = await settingsGetString(db, SettingsKey.SyncBlockedRows).catch(() => null);
  const { rows, added, overflow } = mergeBlockedRows(parseBlockedRows(raw), inputs, Date.now());
  if (added.length > 0) {
    await settingsSetString(db, SettingsKey.SyncBlockedRows, serializeBlockedRows(rows)).catch((e) => {
      logSync(`push blocked rows save failed err=${formatError(e)}`);
    });
    logSync(`push blocked rows added=${added.length} total=${rows.length}`);
  }
  if (overflow > 0) {
    logSync(`push blocked rows cap reached total=${rows.length} not_quarantined=${overflow}`);
  }
  return { added, total: rows.length, overflow };
}

/**
 * Чистка карантина перед сбором push'а. Два выхода из него:
 * - строка больше не в `error` (оператор поправил карточку, строку удалили,
 *   базу перезалили) — запись карантина протухла, снимаем её и ничего не
 *   трогаем: строка и так живёт своей жизнью;
 * - зависимость появилась локально (её привёз pull) — возвращаем строку в
 *   очередь, следующий push повезёт её вместе с родителем.
 */
async function releaseBlockedRowsWithDependency(db: BetterSQLite3Database) {
  const raw = await settingsGetString(db, SettingsKey.SyncBlockedRows).catch(() => null);
  const stored = parseBlockedRows(raw);
  if (stored.length === 0) return;
  const sqlite = getSqlExecutor();
  if (!sqlite) return;

  const stillParked: typeof stored = [];
  let stale = 0;
  for (const row of stored) {
    const found = (await sqlite
      .all(`SELECT sync_status AS status FROM ${quoteIdent(row.table)} WHERE id = ? LIMIT 1`, [row.id])
      .catch(() => [])) as Array<{ status?: unknown }>;
    if (found.length === 0 || String(found[0]?.status ?? '') !== 'error') {
      stale += 1;
      continue;
    }
    stillParked.push(row);
  }

  const { blocked, released } = await releaseResolvedBlockedRows(
    stillParked,
    async (table, id) => {
      const rows = (await sqlite.all(`SELECT 1 AS one FROM ${quoteIdent(table)} WHERE id = ? LIMIT 1`, [id])) as unknown[];
      return rows.length > 0;
    },
    DEPENDENCY_TABLE,
  );
  if (released.length === 0 && stale === 0) return;
  for (const row of released) {
    await sqlite
      .run(`UPDATE ${quoteIdent(row.table)} SET sync_status = 'pending' WHERE id = ? AND sync_status <> 'pending'`, [row.id])
      .catch(() => {});
  }
  await settingsSetString(db, SettingsKey.SyncBlockedRows, serializeBlockedRows(blocked)).catch(() => {});
  logSync(`push blocked rows released=${released.length} stale=${stale} still_blocked=${blocked.length}`);
}

async function markAllSynced(db: BetterSQLite3Database, table: SyncTableName, ids: string[]) {
  if (ids.length === 0) return;
  // Важно: не трогаем updatedAt при простом подтверждении синка,
  // чтобы не создавать “ложных обновлений” в UI и не плодить лишний churn.
  const chunkSize = 400; // SQLite variable limit safety
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    switch (table) {
      case SyncTableName.EntityTypes:
        await db.update(entityTypes).set({ syncStatus: 'synced' }).where(inArray(entityTypes.id, chunk));
        break;
      case SyncTableName.Entities:
        await db.update(entities).set({ syncStatus: 'synced' }).where(inArray(entities.id, chunk));
        break;
      case SyncTableName.AttributeDefs:
        await db.update(attributeDefs).set({ syncStatus: 'synced' }).where(inArray(attributeDefs.id, chunk));
        break;
      case SyncTableName.AttributeValues:
        await db.update(attributeValues).set({ syncStatus: 'synced' }).where(inArray(attributeValues.id, chunk));
        break;
      case SyncTableName.Operations:
        await db.update(operations).set({ syncStatus: 'synced' }).where(inArray(operations.id, chunk));
        break;
      case SyncTableName.AuditLog:
        await db.update(auditLog).set({ syncStatus: 'synced' }).where(inArray(auditLog.id, chunk));
        break;
      case SyncTableName.ChatMessages:
        await db.update(chatMessages).set({ syncStatus: 'synced' }).where(inArray(chatMessages.id, chunk));
        break;
      case SyncTableName.ChatReads:
        await db.update(chatReads).set({ syncStatus: 'synced' }).where(inArray(chatReads.id, chunk));
        break;
      case SyncTableName.Notes:
        await db.update(notes).set({ syncStatus: 'synced' }).where(inArray(notes.id, chunk));
        break;
      case SyncTableName.NoteShares:
        await db.update(noteShares).set({ syncStatus: 'synced' }).where(inArray(noteShares.id, chunk));
        break;
      case SyncTableName.CardDrafts:
        await db.update(cardDrafts).set({ syncStatus: 'synced' }).where(inArray(cardDrafts.id, chunk));
        break;
      case SyncTableName.AiChatRequests:
        await db.update(aiChatRequests).set({ syncStatus: 'synced' }).where(inArray(aiChatRequests.id, chunk));
        break;
      case SyncTableName.UserPresence:
        await db.update(userPresence).set({ syncStatus: 'synced' }).where(inArray(userPresence.id, chunk));
        break;
      case SyncTableName.ErpEngineInventoryLines:
        await db.update(erpEngineInventoryLines).set({ syncStatus: 'synced' }).where(inArray(erpEngineInventoryLines.id, chunk));
        break;
      case SyncTableName.ErpContractPaymentSlots:
        await db.update(erpContractPaymentSlots).set({ syncStatus: 'synced' }).where(inArray(erpContractPaymentSlots.id, chunk));
        break;
      case SyncTableName.ErpContractPaymentPayments:
        await db.update(erpContractPayments).set({ syncStatus: 'synced' }).where(inArray(erpContractPayments.id, chunk));
        break;
      case SyncTableName.ErpEngineCards:
        await db.update(erpEngineCards).set({ syncStatus: 'synced' }).where(inArray(erpEngineCards.id, chunk));
        break;
      // Карточки изделий и реестр их номеров — реплика едет своими строками.
      case SyncTableName.ErpProductCards:
        await db.update(erpProductCards).set({ syncStatus: 'synced' }).where(inArray(erpProductCards.id, chunk));
        break;
      case SyncTableName.ErpProductCardNumbers:
        await db
          .update(erpProductCardNumbers)
          .set({ syncStatus: 'synced' })
          .where(inArray(erpProductCardNumbers.id, chunk));
        break;
    }
  }
}

// markAllEntityTypesPending: Moved to sync/errorRecovery.ts

// markAllAttributeDefsPending: Moved to sync/errorRecovery.ts

async function applyPulledChanges(
  db: BetterSQLite3Database,
  changes: SyncPullResponse['changes'],
  opts?: {
    onProgress?: (
      event: Pick<SyncProgressEvent, 'stage' | 'detail' | 'table' | 'counts' | 'breakdown' | 'service'>,
    ) => void;
  },
): Promise<{ unknownTables: string[]; changedTables: Record<string, number> }> {
  if (changes.length === 0) return { unknownTables: [], changedTables: {} };
  const ts = nowMs();
  const applyStartedAt = ts;
  let parseDoneAt = 0;
  let remapDoneAt = 0;
  let dedupDoneAt = 0;
  const { all: e2eKeys } = getE2eKeys();
  // Таблицы, которых эта сборка не знает: их строки нельзя применить, но и терять
  // молча нельзя — курсор уедет вперёд, и строки станут недостижимы (sync/pullGaps.ts).
  const unknownTables = new Map<string, number>();

  // Client-side ID remap (important for UNIQUE constraints):
  // - SQLite enforces unique(entity_types.code)
  // - Some older clients could have created local entity_types/attribute_defs with different UUIDs,
  //   but the same logical unique keys (code / (entity_type_id, code)).
  // When pulling from server we may receive rows with "server IDs" that conflict with local unique keys.
  // We remap incoming IDs to already-existing local IDs by matching unique keys, and apply this remap
  // to dependent rows in the same pull batch.
  const entityTypeIdRemap = new Map<string, string>(); // serverId -> localId
  const attributeDefIdRemap = new Map<string, string>(); // serverId -> localId

  // 1) Pre-scan incoming payloads to build remap maps (by unique keys).
  // We do it before grouping/inserting so we can rewrite IDs consistently across tables.
  const incomingEntityTypes: Array<{ id: string; code: string }> = [];
  const incomingAttrDefs: Array<{ id: string; entity_type_id: string; code: string }> = [];
  const parsedChanges: Array<{ ch: SyncPullResponse['changes'][number]; payloadRaw: any }> = [];

  for (const ch of changes) {
    let payloadRaw: any;
    try {
      payloadRaw = decryptRowSensitive(JSON.parse(ch.payload_json) as any, e2eKeys);
    } catch {
      continue;
    }
    parsedChanges.push({ ch, payloadRaw });
    if (ch.table === SyncTableName.EntityTypes) {
      if (payloadRaw?.id && payloadRaw?.code) {
        incomingEntityTypes.push({ id: String(payloadRaw.id), code: String(payloadRaw.code) });
      }
    } else if (ch.table === SyncTableName.AttributeDefs) {
      if (payloadRaw?.id && payloadRaw?.entity_type_id && payloadRaw?.code) {
        incomingAttrDefs.push({
          id: String(payloadRaw.id),
          entity_type_id: String(payloadRaw.entity_type_id),
          code: String(payloadRaw.code),
        });
      }
    }
  }

  parseDoneAt = nowMs();

  // EntityTypes: match by code -> existing local id
  {
    const codes = Array.from(new Set(incomingEntityTypes.map((x) => x.code)));
    if (codes.length > 0) {
      warnLargeInArray('pull_entity_types_by_code', { name: 'codes', length: codes.length });
      const existing = await queryInChunks(codes, async (codeChunk) =>
        db
          .select({ id: entityTypes.id, code: entityTypes.code })
          .from(entityTypes)
          .where(inArray(entityTypes.code, codeChunk as any))
          .limit(50_000),
      );
      const byCode = new Map<string, string>();
      for (const r of existing) byCode.set(String(r.code), String(r.id));
      for (const inc of incomingEntityTypes) {
        const localId = byCode.get(inc.code);
        if (localId && localId !== inc.id) entityTypeIdRemap.set(inc.id, localId);
      }
    }
  }

  // AttributeDefs: match by (entity_type_id, code) -> existing local id
  // Note: incoming attribute_defs may reference server entity_type IDs; apply entityTypeIdRemap first.
  {
    const normalized = incomingAttrDefs.map((r) => {
      const mappedTypeId = entityTypeIdRemap.get(r.entity_type_id);
      return mappedTypeId ? { ...r, entity_type_id: mappedTypeId } : r;
    });
    const typeIds = Array.from(new Set(normalized.map((x) => x.entity_type_id)));
    const codes = Array.from(new Set(normalized.map((x) => x.code)));
    if (typeIds.length > 0 && codes.length > 0) {
      warnLargeInArray(
        'pull_attr_defs_by_type',
        { name: 'typeIds', length: typeIds.length },
        { name: 'codes', length: codes.length },
      );
      const existing = await queryInChunks(typeIds, async (typeIdChunk) =>
        db
          .select({ id: attributeDefs.id, entityTypeId: attributeDefs.entityTypeId, code: attributeDefs.code })
          .from(attributeDefs)
          .where(inArray(attributeDefs.entityTypeId, typeIdChunk as any))
          .limit(50_000),
      );
      const keyToId = new Map<string, string>();
      for (const r of existing) {
        keyToId.set(`${String(r.entityTypeId)}::${String(r.code)}`, String(r.id));
      }
      for (const inc of normalized) {
        const localId = keyToId.get(`${inc.entity_type_id}::${inc.code}`);
        if (localId && localId !== inc.id) attributeDefIdRemap.set(inc.id, localId);
      }
    }
  }

  remapDoneAt = nowMs();

  const groups: Record<SyncTableName, any[]> = {
    [SyncTableName.EntityTypes]: [],
    [SyncTableName.Entities]: [],
    [SyncTableName.AttributeDefs]: [],
    [SyncTableName.AttributeValues]: [],
    [SyncTableName.Operations]: [],
    [SyncTableName.AuditLog]: [],
    [SyncTableName.ChatMessages]: [],
    [SyncTableName.ChatReads]: [],
    [SyncTableName.ChatRooms]: [],
    [SyncTableName.UserPresence]: [],
    [SyncTableName.Notes]: [],
    [SyncTableName.NoteShares]: [],
    [SyncTableName.CardDrafts]: [],
    [SyncTableName.AiChatRequests]: [],
    [SyncTableName.ErpNomenclature]: [],
    [SyncTableName.ErpEngineAssemblyBom]: [],
    [SyncTableName.ErpEngineAssemblyBomLines]: [],
    [SyncTableName.ErpEngineAssemblyBomBrandLinks]: [],
    [SyncTableName.ErpEngineInstances]: [],
    [SyncTableName.ErpRegStockBalance]: [],
    [SyncTableName.ErpRegStockMovements]: [],
    [SyncTableName.ErpEngineInventoryLines]: [],
    [SyncTableName.WarehouseLocations]: [],
    [SyncTableName.ErpCounterparties]: [],
    [SyncTableName.ErpContracts]: [],
    [SyncTableName.DirectoryEngineBrands]: [],
    [SyncTableName.DirectoryServices]: [],
    [SyncTableName.DirectoryNomenclatureGroups]: [],
    [SyncTableName.DirectoryUnits]: [],
    [SyncTableName.DirectoryStockWriteOffReasons]: [],
    [SyncTableName.DirectoryCategories]: [],
    [SyncTableName.DirectoryPositions]: [],
    [SyncTableName.DirectoryDepartments]: [],
    [SyncTableName.UiScreens]: [],
    [SyncTableName.DirectoryToolProperties]: [],
    [SyncTableName.ErpToolInstances]: [],
    [SyncTableName.ErpContractPaymentSlots]: [],
    [SyncTableName.ErpContractPaymentPayments]: [],
    [SyncTableName.ErpEngineCards]: [],
    [SyncTableName.ErpEngineNumbers]: [],
    [SyncTableName.ErpProductCards]: [],
    [SyncTableName.ErpProductCardNumbers]: [],
    [SyncTableName.PpeNormSets]: [],
    [SyncTableName.PpeNormLines]: [],
    [SyncTableName.PpeIssueCards]: [],
    [SyncTableName.PpeCardNorms]: [],
    [SyncTableName.PpeIssueEntries]: [],
    // Кладовщик (СИЗ), фаза 2: отпуска, группы, коллективная выдача.
    [SyncTableName.PpeAbsences]: [],
    [SyncTableName.PpeGroups]: [],
    [SyncTableName.PpeGroupMembers]: [],
    [SyncTableName.PpeGroupNorms]: [],
    [SyncTableName.PpeCollectives]: [],
    [SyncTableName.PpeCollectiveLines]: [],
    // Сотрудники СИЗ (PR-6): зеркало карточек — реплика для пикеров и отчётов.
    [SyncTableName.ErpEmployeeCards]: [],
    [SyncTableName.Employees]: [],
    // Приказ о СИЗ (Минтруд 767н): профессии, «приказные» строки норм, личная
    // карточка СИЗ и шаблоны печатных форм — реплика для пикеров и печати.
    [SyncTableName.PpeOccupationRef]: [],
    [SyncTableName.PpeNormLineSpecs]: [],
    [SyncTableName.PpeEmployeeCards]: [],
    [SyncTableName.PpePrintTemplates]: [],
    [SyncTableName.SignatureDefaults]: [],
    // Производственная программа (ПП): план ведёт сервер, клиент читает реплику.
    [SyncTableName.ErpProductionPrograms]: [],
    [SyncTableName.ErpProductionProgramRows]: [],
    // Рекламации двигателя: очередь заездов ведёт сервер, клиент читает реплику.
    [SyncTableName.ErpEngineReclamations]: [],
    // Реестр заездов двигателя: строки ведут триггеры на сервере, клиент читает реплику.
    [SyncTableName.ErpEngineVisits]: [],
    // Экземпляры деталей (этап B): серверная дверь и публикатор, клиент читает реплику.
    [SyncTableName.ErpPartInstances]: [],
    [SyncTableName.ErpPartInstanceEvents]: [],
    // Детский и организационный модуль: карточки детей, мероприятия и журнал выдачи
    // ведёт сервер, клиент читает реплику.
    [SyncTableName.ErpEmployeeChildren]: [],
    [SyncTableName.ErpOrgEvents]: [],
    [SyncTableName.ErpGiftRecords]: [],
    [SyncTableName.Users]: [],
    [SyncTableName.UserSectionAccess]: [],
  };
  const warehouseNomenclatureRows: any[] = [];
  const warehouseBalanceRows: any[] = [];
  const warehouseMovementRows: any[] = [];

  for (const item of parsedChanges) {
    const ch = item.ch;
    const payloadRaw = item.payloadRaw;
    switch (ch.table) {
      case SyncTableName.EntityTypes:
        {
          const mappedId = entityTypeIdRemap.get(String(payloadRaw.id));
          const payload = mappedId ? { ...payloadRaw, id: mappedId } : payloadRaw;
          groups.entity_types.push({
            id: payload.id,
            code: payload.code,
            name: payload.name,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.Entities:
        {
          const mappedTypeId = entityTypeIdRemap.get(String(payloadRaw.type_id));
          const payload = mappedTypeId ? { ...payloadRaw, type_id: mappedTypeId } : payloadRaw;
          groups.entities.push({
            id: payload.id,
            typeId: payload.type_id,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.AttributeDefs:
        {
          const mappedTypeId = entityTypeIdRemap.get(String(payloadRaw.entity_type_id));
          const afterType = mappedTypeId ? { ...payloadRaw, entity_type_id: mappedTypeId } : payloadRaw;
          const mappedId = attributeDefIdRemap.get(String(afterType.id));
          const payload = mappedId ? { ...afterType, id: mappedId } : afterType;
          groups.attribute_defs.push({
            id: payload.id,
            entityTypeId: payload.entity_type_id,
            code: payload.code,
            name: payload.name,
            dataType: payload.data_type,
            isRequired: !!payload.is_required,
            sortOrder: payload.sort_order ?? 0,
            metaJson: payload.meta_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.AttributeValues:
        {
          const mappedDefId = attributeDefIdRemap.get(String(payloadRaw.attribute_def_id));
          const payload = mappedDefId ? { ...payloadRaw, attribute_def_id: mappedDefId } : payloadRaw;
          groups.attribute_values.push({
            id: payload.id,
            entityId: payload.entity_id,
            attributeDefId: payload.attribute_def_id,
            valueJson: payload.value_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.Operations:
        {
          const payload = payloadRaw;
          groups.operations.push({
            id: payload.id,
            engineEntityId: payload.engine_entity_id,
            operationType: payload.operation_type,
            status: payload.status,
            note: payload.note ?? null,
            performedAt: payload.performed_at ?? null,
            performedBy: payload.performed_by ?? null,
            metaJson: payload.meta_json ?? null,
            visitId: payload.visit_id ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.AuditLog:
        {
          const payload = payloadRaw;
          groups.audit_log.push({
            id: payload.id,
            actor: payload.actor,
            action: payload.action,
            entityId: payload.entity_id ?? null,
            tableName: payload.table_name ?? null,
            payloadJson: payload.payload_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ChatRooms:
        {
          const payload = payloadRaw;
          groups.chat_rooms.push({
            id: payload.id,
            ownerUserId: payload.owner_user_id,
            title: payload.title,
            membersJson: payload.members_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ChatMessages:
        {
          const payload = payloadRaw;
          groups.chat_messages.push({
            id: payload.id,
            senderUserId: payload.sender_user_id,
            senderUsername: payload.sender_username,
            recipientUserId: payload.recipient_user_id ?? null,
            roomId: payload.room_id ?? null,
            messageType: payload.message_type,
            bodyText: payload.body_text ?? null,
            payloadJson: payload.payload_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ChatReads:
        {
          const payload = payloadRaw;
          groups.chat_reads.push({
            id: payload.id,
            messageId: payload.message_id,
            userId: payload.user_id,
            readAt: payload.read_at,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.Notes:
        {
          const payload = payloadRaw;
          groups.notes.push({
            id: payload.id,
            ownerUserId: payload.owner_user_id,
            title: payload.title,
            bodyJson: payload.body_json ?? null,
            importance: payload.importance,
            dueAt: payload.due_at ?? null,
            // null = «сервер этого поля не знает» — строка остаётся legacy, и её
            // `due_at` считается одной точкой (правило чтения в shared).
            remindersJson: payload.reminders_json ?? null,
            sortOrder: payload.sort_order ?? 0,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.NoteShares:
        {
          const payload = payloadRaw;
          groups.note_shares.push({
            id: payload.id,
            noteId: payload.note_id,
            recipientUserId: payload.recipient_user_id,
            hidden: !!payload.hidden,
            sortOrder: payload.sort_order ?? 0,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.CardDrafts:
        {
          const payload = payloadRaw;
          // Общий старый черновик (uuid v4) с сервера НЕ применяем: локальный снимок
          // остаётся (он и есть видимая работа), а иначе сброшенный оператором общий
          // черновик воскресал бы pull'ом и снова появлялся в панели «черновики».
          if (!shouldApplyIncomingDraft(String(payload.id ?? ''))) break;
          groups.card_drafts.push({
            id: payload.id,
            ownerUserId: payload.owner_user_id,
            cardType: payload.card_type,
            cardId: payload.card_id,
            kind: payload.kind,
            title: payload.title ?? null,
            payloadJson: payload.payload_json ?? null,
            baseUpdatedAt: payload.base_updated_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.AiChatRequests:
        {
          const payload = payloadRaw;
          groups.ai_chat_requests.push({
            id: payload.id,
            userId: payload.user_id,
            username: payload.username,
            questionText: payload.question_text,
            questionFileJson: payload.question_file_json ?? null,
            status: payload.status ?? 'pending',
            answerText: payload.answer_text ?? null,
            answerFilesJson: payload.answer_files_json ?? null,
            answeredAt: payload.answered_at ?? null,
            escalationNote: payload.escalation_note ?? null,
            verdictText: payload.verdict_text ?? null,
            answerSource: payload.answer_source ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // B3/R3 — реплика аккаунтов. Ветки обязательны: без `case` таблица не даёт
      // ошибки — её строки просто исчезают. Живое доказательство было в этом же файле:
      // `erpEngineInstances` не упоминался здесь ни разу, хотя сервер их отдаёт.
      // С 29.10.2026 у switch есть `default`, который такие таблицы записывает в
      // журнал дырок (sync/pullGaps.ts) и добирает их позже — но `case` всё равно
      // обязан быть у каждой таблицы контракта, иначе строки приходят дважды.
      case SyncTableName.Users:
        {
          const payload = payloadRaw;
          groups.users.push({
            id: payload.id,
            login: payload.login,
            systemRole: payload.system_role,
            // Сервер отдаёт boolean, SQLite хранит 0/1 — приводим явно, иначе
            // строковый 'false' стал бы истиной.
            accessEnabled: payload.access_enabled === true || payload.access_enabled === 1,
            deleteRequestedAt: payload.delete_requested_at ?? null,
            deleteRequestedBy: payload.delete_requested_by ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Справочник складов и цехов — pull-only реплика (0024). Без ветки строки просто
      // исчезли бы: у switch нет `default`, и молчаливая потеря таблицы здесь уже случалась.
      case SyncTableName.WarehouseLocations:
        {
          const payload = payloadRaw;
          groups.warehouse_locations.push({
            id: payload.id,
            type: payload.type,
            code: payload.code,
            name: payload.name,
            workshopId: payload.workshop_id ?? null,
            // Сервер отдаёт boolean, SQLite хранит 0/1 — приводим явно.
            isActive: payload.is_active === true || payload.is_active === 1,
            sortOrder: Number(payload.sort_order ?? 0),
            metadataJson: payload.metadata_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Словарные зеркала pull-only (план sync-mirror-dictionaries-2026-10).
      // Контрагенты раньше договоров — клиентская чистка FK-сирот не должна снести
      // договор, чей заказчик едет тем же батчем (порядок применения — ниже).
      case SyncTableName.ErpCounterparties:
        {
          const payload = payloadRaw;
          const txt = (v: unknown) => (typeof v === 'string' ? v : null);
          groups.erp_counterparties.push({
            id: payload.id,
            name: payload.name,
            shortName: payload.short_name ?? null,
            inn: payload.inn ?? null,
            kpp: payload.kpp ?? null,
            address: payload.address ?? null,
            email: payload.email ?? null,
            phone: payload.phone ?? null,
            // Ручной вид двигателя по умолчанию для заказчика: '' — вид сняли оператором,
            // null — вида не было. Различать нужно только ради COALESCE на сервере.
            engineKind: txt(payload.engine_kind) ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpContracts:
        {
          const payload = payloadRaw;
          groups.erp_contracts.push({
            id: payload.id,
            number: payload.number ?? null,
            internalNumber: payload.internal_number ?? null,
            gozName: payload.goz_name ?? null,
            gozIgk: payload.goz_igk ?? null,
            gozSeparateAccountNumber: payload.goz_separate_account_number ?? null,
            gozSeparateAccountBank: payload.goz_separate_account_bank ?? null,
            gozSeparateAccount: payload.goz_separate_account ?? null,
            signedAt: payload.signed_at ?? null,
            dueAt: payload.due_at ?? null,
            customerId: payload.customer_id ?? null,
            comment: payload.comment ?? null,
            sectionsJson: payload.sections_json ?? null,
            executionPartsJson: payload.execution_parts_json ?? null,
            paymentsJson: payload.payments_json ?? null,
            // B6.2-1b-iii: строгие колонки договора (миграция сервера 0180).
            status: payload.status ?? null,
            engineCountTotal: payload.engine_count_total ?? null,
            contractAmountRub: payload.contract_amount_rub ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryEngineBrands:
        {
          const payload = payloadRaw;
          groups.directory_engine_brands.push({
            id: payload.id,
            name: payload.name,
            isActive: payload.is_active === true || payload.is_active === 1,
            metadataJson: payload.metadata_json ?? null,
            deprecatedAt: payload.deprecated_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryServices:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryServices].push({
            id: payload.id,
            name: payload.name,
            isActive: payload.is_active === true || payload.is_active === 1,
            metadataJson: payload.metadata_json ?? null,
            deprecatedAt: payload.deprecated_at ?? null,
            description: payload.description ?? null,
            unit: payload.unit ?? null,
            price: payload.price ?? null,
            engineBrandIdsJson: payload.engine_brand_ids_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryNomenclatureGroups:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryNomenclatureGroups].push({
            id: payload.id,
            name: payload.name,
            kind: payload.kind ?? null,
            isActive: payload.is_active === true || payload.is_active === 1,
            metadataJson: payload.metadata_json ?? null,
            deprecatedAt: payload.deprecated_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryUnits:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryUnits].push({
            id: payload.id,
            name: payload.name,
            shortCode: payload.short_code ?? null,
            isActive: payload.is_active === true || payload.is_active === 1,
            metadataJson: payload.metadata_json ?? null,
            deprecatedAt: payload.deprecated_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryStockWriteOffReasons:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryStockWriteOffReasons].push({
            id: payload.id,
            name: payload.name,
            code: payload.code ?? null,
            reasonClass: payload.reason_class ?? null,
            isActive: payload.is_active === true || payload.is_active === 1,
            metadataJson: payload.metadata_json ?? null,
            deprecatedAt: payload.deprecated_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryToolProperties:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryToolProperties].push({
            id: payload.id,
            name: payload.name,
            params: payload.params ?? null,
            isActive: payload.is_active === true || payload.is_active === 1,
            metadataJson: payload.metadata_json ?? null,
            deprecatedAt: payload.deprecated_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryCategories:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryCategories].push({
            id: payload.id,
            name: String(payload.name ?? ''),
            parentId: payload.parent_id ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryPositions:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryPositions].push({
            id: payload.id,
            name: String(payload.name ?? ''),
            category: payload.category ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.DirectoryDepartments:
        {
          const payload = payloadRaw;
          groups[SyncTableName.DirectoryDepartments].push({
            id: payload.id,
            name: String(payload.name ?? ''),
            code: payload.code ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.UiScreens:
        {
          const payload = payloadRaw;
          groups[SyncTableName.UiScreens].push({
            id: payload.id,
            name: String(payload.name ?? ''),
            sectionId: String(payload.section_id ?? ''),
            specJson: String(payload.spec_json ?? '{}'),
            createdBy: String(payload.created_by ?? ''),
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpToolInstances:
        {
          const payload = payloadRaw;
          groups[SyncTableName.ErpToolInstances].push({
            id: payload.id,
            name: payload.name ?? null,
            toolNumber: payload.tool_number ?? null,
            serialNumber: payload.serial_number ?? null,
            description: payload.description ?? null,
            nomenclatureId: payload.nomenclature_id ?? null,
            departmentId: payload.department_id ?? null,
            receivedAt: payload.received_at ?? null,
            retiredAt: payload.retired_at ?? null,
            retireReason: payload.retire_reason ?? null,
            propertiesJson: payload.properties_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpContractPaymentSlots:
        {
          const payload = payloadRaw;
          groups.erp_contract_payment_slots.push({
            id: payload.id,
            contractId: payload.contract_id,
            sectionKey: payload.section_key,
            engineBrandId: payload.engine_brand_id ?? null,
            engineId: payload.engine_id ?? null,
            contractPriceKop: payload.contract_price_kop ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpContractPaymentPayments:
        {
          const payload = payloadRaw;
          groups.erp_contract_payments.push({
            id: payload.id,
            slotId: payload.slot_id,
            date: payload.date,
            amountKop: payload.amount_kop,
            kind: payload.kind,
            note: payload.note ?? null,
            countdownStart: payload.countdown_start === true || payload.countdown_start === 1,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpEngineCards:
        {
          const payload = payloadRaw;
          const bool = (v: unknown) => v === true || v === 1;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          const txt = (v: unknown) => (typeof v === 'string' ? v : null);
          groups.erp_engine_cards.push({
            id: payload.id,
            engineNumber: txt(payload.engine_number),
            engineInternalNumber: txt(payload.engine_internal_number),
            engineInternalNumberYear: num(payload.engine_internal_number_year),
            engineBrandId: txt(payload.engine_brand_id),
            engineBrand: txt(payload.engine_brand),
            // Карточка продукции (заказ владельца 17.12.2026): позиция номенклатуры
            // экземпляра, вид экземпляра, вид работ. Без этих трёх полей значения
            // не доезжали бы в реплику — тихая потеря данных (сторож
            // `sync/pullColumnCoverage.guard.test.ts`).
            nomenclatureId: txt(payload.nomenclature_id),
            productType: txt(payload.product_type),
            workKind: txt(payload.work_kind),
            productName: txt(payload.product_name),
            // B6.2-1b: вложения карточки двигателя (JSON-текст списков FileRef).
            attachmentsJson: txt(payload.attachments_json),
            passportAttachmentsJson: txt(payload.passport_attachments_json),
            reclamationAttachmentsJson: txt(payload.reclamation_attachments_json),
            arrivalDate: num(payload.arrival_date),
            customerId: txt(payload.customer_id),
            contractId: txt(payload.contract_id),
            contractSectionNumber: txt(payload.contract_section_number),
            workshopId: txt(payload.workshop_id),
            statusReworkSent: bool(payload.status_rework_sent),
            statusReworkSentDate: num(payload.status_rework_sent_date),
            statusScrapConfirmed: bool(payload.status_scrap_confirmed),
            statusScrapConfirmedDate: num(payload.status_scrap_confirmed_date),
            statusRepairStarted: bool(payload.status_repair_started),
            statusRepairStartedDate: num(payload.status_repair_started_date),
            statusRepaired: bool(payload.status_repaired),
            statusRepairedDate: num(payload.status_repaired_date),
            statusCustomerSent: bool(payload.status_customer_sent),
            statusCustomerSentDate: num(payload.status_customer_sent_date),
            statusCustomerAccepted: bool(payload.status_customer_accepted),
            statusCustomerAcceptedDate: num(payload.status_customer_accepted_date),
            statusStorageReceived: bool(payload.status_storage_received),
            statusStorageReceivedDate: num(payload.status_storage_received_date),
            statusRejected: bool(payload.status_rejected),
            statusRejectedDate: num(payload.status_rejected_date),
            scrapReason: txt(payload.scrap_reason),
            reclamationFlag: bool(payload.reclamation_flag),
            reclamationAcceptedDate: num(payload.reclamation_accepted_date),
            reclamationCustomerReason: txt(payload.reclamation_customer_reason),
            reclamationActualDefect: txt(payload.reclamation_actual_defect),
            reclamationDefectNature: txt(payload.reclamation_defect_nature),
            reclamationActNumber: txt(payload.reclamation_act_number),
            reclamationVerdictDate: num(payload.reclamation_verdict_date),
            reclamationShippedDate: num(payload.reclamation_shipped_date),
            reclamationComment: txt(payload.reclamation_comment),
            reclamationVerdict: txt(payload.reclamation_verdict),
            reclamationRepairStatus: txt(payload.reclamation_repair_status),
            repeatArrivalFlag: bool(payload.repeat_arrival_flag),
            numberCollisionFlag: bool(payload.number_collision_flag),
            previousArrivalId: txt(payload.previous_arrival_id),
            mergedInto: txt(payload.merged_into),
            arrivalInvoice: txt(payload.arrival_invoice),
            shipmentInvoice: txt(payload.shipment_invoice),
            engineNote: txt(payload.engine_note),
            docsState: txt(payload.docs_state),
            docsAspvrContractorDate: num(payload.docs_aspvr_contractor_date),
            docsVpSentDate: num(payload.docs_vp_sent_date),
            docsVpReturnedDate: num(payload.docs_vp_returned_date),
            docsAspvrCustomerScanDate: num(payload.docs_aspvr_customer_scan_date),
            docsAspvrCustomerOriginalDate: num(payload.docs_aspvr_customer_original_date),
            docsTrackOrAct: txt(payload.docs_track_or_act),
            docsAspvrSignedCustomerDate: num(payload.docs_aspvr_signed_customer_date),
            docsAspvrCustomerReceived: bool(payload.docs_aspvr_customer_received),
            docsReturnScanDate: num(payload.docs_return_scan_date),
            docsReturnOriginalDate: num(payload.docs_return_original_date),
            docsNote: txt(payload.docs_note),
            // Ручной вид двигателя: '' — вид сняли оператором, null — вида не было.
            engineKind: txt(payload.engine_kind) ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Карточки изделий (заказ владельца 09.12.2026). Отдельная таблица от
      // карточек двигателей: изделие не двигатель, и его реплика едет своей
      // строкой — иначе изделие было бы неотличимо от двигателя в реплике.
      case SyncTableName.ErpProductCards:
        {
          const payload = payloadRaw;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          const txt = (v: unknown) => (typeof v === 'string' ? v : null);
          groups.erp_product_cards.push({
            id: payload.id,
            productNumber: txt(payload.product_number),
            productName: txt(payload.product_name),
            productKind: txt(payload.product_kind),
            nomenclatureId: txt(payload.nomenclature_id),
            contractId: txt(payload.contract_id),
            contractSectionNumber: txt(payload.contract_section_number),
            customerId: txt(payload.customer_id),
            workshopId: txt(payload.workshop_id),
            arrivalDate: num(payload.arrival_date),
            shippingDate: num(payload.shipping_date),
            currentStageCode: txt(payload.current_stage_code),
            currentStageAt: num(payload.current_stage_at),
            productNote: txt(payload.product_note),
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpProductCardNumbers:
        {
          const payload = payloadRaw;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          const txt = (v: unknown) => (typeof v === 'string' ? v : null);
          groups.erp_product_card_numbers.push({
            id: payload.id,
            productNumber: txt(payload.product_number) ?? '',
            productId: txt(payload.product_id),
            issuedYear: num(payload.issued_year),
            issuedBy: txt(payload.issued_by),
            issuedAt: num(payload.issued_at) ?? 0,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpEngineNumbers:
        {
          const payload = payloadRaw;
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          const txt = (v: unknown) => (typeof v === 'string' ? v : null);
          groups.erp_engine_numbers.push({
            id: payload.id,
            seq: Number(payload.seq),
            status: String(payload.status ?? 'active'),
            createdBy: txt(payload.created_by),
            cardDeletedAt: num(payload.card_deleted_at),
            cardDeletedBy: txt(payload.card_deleted_by),
            deleteReason: txt(payload.delete_reason),
            snapshotJson: txt(payload.snapshot_json),
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Кладовщик (СИЗ), MVP: pull-only реплики. Без веток строки исчезли бы:
      // у switch нет `default` (см. комментарий у WarehouseLocations выше).
      case SyncTableName.PpeNormSets:
        {
          const payload = payloadRaw;
          groups.ppe_norm_sets.push({
            id: payload.id,
            name: payload.name,
            postTitle: payload.post_title ?? null,
            departmentId: payload.department_id ?? null,
            gender: payload.gender ?? null,
            season: payload.season ?? null,
            isDuty: payload.is_duty === true ? 1 : 0,
            // Приказ о СИЗ: привязка набора к профессии приказа и подпись источника.
            occupationId: payload.occupation_id ?? null,
            sourceKind: payload.source_kind ?? null,
            sourceLabel: payload.source_label ?? null,
            // Вид набора (миграция 0131): 'workwear' — спецодежда, 'soap' — мыло.
            // Без этого поля insert брал дефолт колонки ('workwear'), и набор по мылу
            // в реплике выглядел как набор по спецодежде — молча, без ошибки.
            kind: payload.kind ?? 'workwear',
            validFrom: payload.valid_from,
            validTo: payload.valid_to ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeNormLines:
        {
          const payload = payloadRaw;
          groups.ppe_norm_lines.push({
            id: payload.id,
            normSetId: payload.norm_set_id,
            nomenclatureId: payload.nomenclature_id,
            qty: Number(payload.qty ?? 0),
            // wear_months бывает null: норма «до износа» срока не имеет.
            wearMonths: payload.wear_months == null ? null : Number(payload.wear_months),
            // Приказ о СИЗ: «приказная» строка, единица измерения и форма срока.
            specId: payload.spec_id ?? null,
            unit: payload.unit ?? null,
            wearKind: payload.wear_kind ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Приказ о СИЗ (Минтруд 767н): справочник профессий с пунктами приложений.
      case SyncTableName.PpeOccupationRef:
        {
          const payload = payloadRaw;
          groups.ppe_occupation_ref.push({
            id: payload.id,
            code: payload.code,
            postTitle: payload.post_title,
            tonKind: payload.ton_kind ?? 'ton',
            tonLabel: payload.ton_label ?? null,
            tonYear: payload.ton_year == null ? null : Number(payload.ton_year),
            departmentId: payload.department_id ?? null,
            isActive: payload.is_active === false ? 0 : 1,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // «Приказная» строка нормы: что написано в приказе, до разбора нормы.
      case SyncTableName.PpeNormLineSpecs:
        {
          const payload = payloadRaw;
          groups.ppe_norm_line_specs.push({
            id: payload.id,
            occupationId: payload.occupation_id,
            name: payload.name,
            ppeType: payload.ppe_type ?? null,
            qty: Number(payload.qty ?? 0),
            unit: payload.unit ?? null,
            wearKind: payload.wear_kind ?? null,
            wearMonths: payload.wear_months == null ? null : Number(payload.wear_months),
            sortOrder: Number(payload.sort_order ?? 0),
            sourceRef: payload.source_ref ?? null,
            sourceKind: payload.source_kind ?? null,
            sourceLabel: payload.source_label ?? null,
            nomenclatureId: payload.nomenclature_id ?? null,
            // Торговое наименование и сертификат позиции набора (сервер: миграция 0132).
            // Без них строка приказа в реплике теряла имя позиции — выгрузка для 1С
            // брала itemName из этого join'а и выдавала пустоту.
            tradeName: payload.trade_name ?? null,
            certificate: payload.certificate ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Личная карточка СИЗ по форме приложения №3.
      case SyncTableName.PpeEmployeeCards:
        {
          const payload = payloadRaw;
          groups.ppe_employee_cards.push({
            id: payload.id,
            employeeId: payload.employee_id,
            fullName: payload.full_name ?? null,
            lastName: payload.last_name ?? null,
            firstName: payload.first_name ?? null,
            middleName: payload.middle_name ?? null,
            personnelNo: payload.personnel_no ?? null,
            departmentId: payload.department_id ?? null,
            departmentName: payload.department_name ?? null,
            postTitle: payload.post_title ?? null,
            occupationId: payload.occupation_id ?? null,
            gender: payload.gender ?? null,
            height: payload.height ?? null,
            sizeClothes: payload.size_clothes ?? null,
            sizeShoes: payload.size_shoes ?? null,
            sizeGloves: payload.size_gloves ?? null,
            sizeHeadgear: payload.size_headgear ?? null,
            sizeRespirator: payload.size_respirator ?? null,
            sizeOd: payload.size_od ?? null,
            sizeHands: payload.size_hands ?? null,
            hireDate: payload.hire_date == null ? null : Number(payload.hire_date),
            positionChangedDate: payload.position_changed_date == null ? null : Number(payload.position_changed_date),
            occupationNotes: payload.occupation_notes ?? null,
            issuedBy: payload.issued_by ?? null,
            preparedBy: payload.prepared_by ?? null,
            preparedAt: payload.prepared_at == null ? null : Number(payload.prepared_at),
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Шаблон печатной формы: секции и колонки, включённые или отключённые.
      case SyncTableName.PpePrintTemplates:
        {
          const payload = payloadRaw;
          groups.ppe_print_templates.push({
            id: payload.id,
            ownerId: payload.owner_id,
            formKey: payload.form_key,
            name: payload.name,
            layoutJson: payload.layout_json,
            isDefault: payload.is_default === true ? 1 : 0,
            updatedAt: payload.updated_at,
            updatedBy: payload.updated_by ?? null,
            createdAt: payload.created_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeIssueCards:
        {
          const payload = payloadRaw;
          groups.ppe_issue_cards.push({
            id: payload.id,
            employeeId: payload.employee_id,
            // Вид карточки выдачи (миграция 0131): 'workwear' — спецодежда, 'soap' — мыло.
            // Это поле клиент до 20.11.2026 не вез вовсе: insert брал дефолт колонки
            // ('workwear'), и карточка по мылу вставала в реплику как ещё одна карточка
            // по спецодежде — а на неё бил уникальный индекс открытой карточки, и падал
            // весь батч pull (весь парк). Старые строки журнала без поля kind — это
            // спецодежда, дефолт сервера.
            kind: payload.kind ?? 'workwear',
            openedAt: payload.opened_at,
            closedAt: payload.closed_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeCardNorms:
        {
          const payload = payloadRaw;
          groups.ppe_card_norms.push({
            id: payload.id,
            cardId: payload.card_id,
            normSetId: payload.norm_set_id,
            assignedAt: payload.assigned_at,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeIssueEntries:
        {
          const payload = payloadRaw;
          groups.ppe_issue_entries.push({
            id: payload.id,
            cardId: payload.card_id,
            nomenclatureId: payload.nomenclature_id,
            qty: Number(payload.qty ?? 0),
            issuedAt: payload.issued_at,
            documentId: payload.document_id,
            // Возврат СИЗ (сервер: миграция 0126): «получил обратно», кто принял, износ.
            returnedAt: payload.returned_at == null ? null : Number(payload.returned_at),
            returnedBy: payload.returned_by ?? null,
            wearPercent: payload.wear_percent == null ? null : Number(payload.wear_percent),
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Кладовщик (СИЗ), фаза 2: pull-only реплики (отпуска, группы, коллектив).
      case SyncTableName.PpeAbsences:
        {
          const payload = payloadRaw;
          groups.ppe_absences.push({
            id: payload.id,
            employeeId: payload.employee_id,
            fromMs: payload.from_ms,
            toMs: payload.to_ms,
            kind: payload.kind ?? 'vacation',
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeGroups:
        {
          const payload = payloadRaw;
          groups.ppe_groups.push({
            id: payload.id,
            name: payload.name,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeGroupMembers:
        {
          const payload = payloadRaw;
          groups.ppe_group_members.push({
            id: payload.id,
            groupId: payload.group_id,
            employeeId: payload.employee_id,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeGroupNorms:
        {
          const payload = payloadRaw;
          groups.ppe_group_norms.push({
            id: payload.id,
            groupId: payload.group_id,
            normSetId: payload.norm_set_id,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeCollectives:
        {
          const payload = payloadRaw;
          groups.ppe_collectives.push({
            id: payload.id,
            departmentId: payload.department_id,
            warehouseId: payload.warehouse_id,
            documentId: payload.document_id ?? null,
            distributedAt: payload.distributed_at ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.PpeCollectiveLines:
        {
          const payload = payloadRaw;
          groups.ppe_collective_lines.push({
            id: payload.id,
            collectiveId: payload.collective_id,
            employeeId: payload.employee_id,
            nomenclatureId: payload.nomenclature_id,
            qty: Number(payload.qty ?? 0),
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Сотрудники СИЗ (PR-6): pull-only зеркало серверной двери импорта ЗУП.
      // В зеркало не едет attrs_json — PII (даты рождения/приёма) остаётся на сервере.
      // Без ветки строки исчезли бы: у switch нет `default` (см. комментарий выше).
      case SyncTableName.ErpEmployeeCards:
        {
          const payload = payloadRaw;
          groups.erp_employee_cards.push({
            id: payload.id,
            personnelNo: payload.personnel_no ?? null,
            fullName: payload.full_name,
            roleCode: payload.role_code ?? null,
            isActive: payload.is_active === true || payload.is_active === 1,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // B6.1a: HR-карточка сотрудника — строгая реплика employees (pull-only на первом шаге).
      case SyncTableName.Employees:
        {
          const payload = payloadRaw;
          groups[SyncTableName.Employees].push({
            id: payload.id,
            lastName: payload.last_name ?? null,
            firstName: payload.first_name ?? null,
            middleName: payload.middle_name ?? null,
            fullName: payload.full_name ?? null,
            role: payload.role ?? null,
            employmentStatus: payload.employment_status ?? null,
            birthDate: payload.birth_date ?? null,
            hireDate: payload.hire_date ?? null,
            terminationDate: payload.termination_date ?? null,
            personnelNumber: payload.personnel_number ?? null,
            workshopId: payload.workshop_id ?? null,
            departmentId: payload.department_id ?? null,
            categoryId: payload.category_id ?? null,
            sectionId: payload.section_id ?? null,
            ceh: payload.ceh ?? null,
            attachmentsJson: payload.attachments_json ?? null,
            transfersJson: payload.transfers_json ?? null,
            ppeSizeClothes: payload.ppe_size_clothes ?? null,
            ppeHeight: payload.ppe_height ?? null,
            ppeSizeShoes: payload.ppe_size_shoes ?? null,
            telegramLogin: payload.telegram_login ?? null,
            maxLogin: payload.max_login ?? null,
            mergedInto: payload.merged_into ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Умолчания подписей (PR-5): pull-only реплика. Без ветки строки исчезли бы:
      // у switch нет `default` (см. комментарий у WarehouseLocations выше).
      case SyncTableName.SignatureDefaults:
        {
          const payload = payloadRaw;
          groups.signature_defaults.push({
            id: payload.id,
            fieldKey: payload.field_key,
            employeeId: payload.employee_id ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Производственная программа (ПП): pull-only реплика. Без ветки строки исчезли бы:
      // у switch нет `default` (см. комментарий у WarehouseLocations выше).
      case SyncTableName.ErpProductionPrograms:
        {
          const payload = payloadRaw;
          groups.erp_production_programs.push({
            id: payload.id,
            periodStart: payload.period_start,
            periodEnd: payload.period_end,
            shop: payload.shop,
            // Связь с цехом по id (владелец 24.11.2026): null — у программы,
            // заведённой до появления связи.
            workshopId: payload.workshop_id ?? null,
            title: payload.title,
            status: payload.status,
            signatureSlots: payload.signature_slots ?? null,
            // Ссылка на шаблон подписей (промт КАРМАНА #120): null — шаблон не
            // применялся.
            signatureTemplateId: payload.signature_template_id ?? null,
            // Фото и документы программы: перечень файлов (JSON-текст). null —
            // файлов нет. Без этой строки колонка реплики осталась бы пустой,
            // а вкладка «Фото и документы» — пустой на чужом компьютере.
            attachments: payload.attachments ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpProductionProgramRows:
        {
          const payload = payloadRaw;
          groups.erp_production_program_rows.push({
            id: payload.id,
            programId: payload.program_id,
            orderNo: payload.order_no,
            contractId: payload.contract_id ?? null,
            groupLabel: payload.group_label,
            contractKind: payload.contract_kind ?? null,
            engineId: payload.engine_id ?? null,
            engineMark: payload.engine_mark,
            engineNumber: payload.engine_number,
            // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. null у
            // строки-двигателя.
            nomenclatureId: payload.nomenclature_id ?? null,
            nomenclatureName: payload.nomenclature_name ?? '',
            // Карточка изделия — заказ владельца 09.12.2026: третий вид позиции
            // плана. null у строки-двигателя и строки-детали.
            productId: payload.product_id ?? null,
            productName: payload.product_name ?? '',
            productNumber: payload.product_number ?? '',
            state: payload.state ?? null,
            shippingPlanAt: payload.shipping_plan_at ?? null,
            factors: payload.factors,
            note: payload.note,
            // Ручная отметка оператора ('attention') — без неё отметка осталась бы
            // на одном компьютере (а она как раз для обмена между операторами).
            operatorNote: payload.operator_note ?? null,
            // Пометка переноса строки на следующую половину месяца.
            carriedFrom: payload.carried_from ?? '',
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Рекламации двигателя: очередь заездов по рекламации. Без ветки строки
      // исчезли бы: у switch нет `default` (см. комментарий у WarehouseLocations выше).
      case SyncTableName.ErpEngineReclamations:
        {
          const payload = payloadRaw;
          groups.erp_engine_reclamations.push({
            id: payload.id,
            engineId: payload.engine_id,
            queueNo: payload.queue_no,
            acceptedAt: payload.accepted_at ?? null,
            shippedAt: payload.shipped_at ?? null,
            // Свой договор и контрагент заезда (владелец 19.11.2026): без них в реплике
            // заезд остался бы без заказчика, а вкладка «История заездов» — без сторон.
            contractId: payload.contract_id ?? null,
            customerId: payload.customer_id ?? null,
            arrivalInvoice: payload.arrival_invoice ?? null,
            shipmentInvoice: payload.shipment_invoice ?? null,
            customerReason: payload.customer_reason ?? null,
            actualDefect: payload.actual_defect ?? null,
            defectNature: payload.defect_nature ?? null,
            actNumber: payload.act_number ?? null,
            actDate: payload.act_date ?? null,
            comment: payload.comment ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Реестр заездов двигателя: один заезд — одна карточка списка. Без ветки строки
      // исчезли бы: у switch нет default (см. комментарий у WarehouseLocations выше).
      case SyncTableName.ErpEngineVisits:
        {
          const payload = payloadRaw;
          groups.erp_engine_visits.push({
            id: payload.id,
            engineId: payload.engine_id,
            kind: payload.kind,
            seq: Number(payload.seq ?? 1),
            engineNumber: payload.engine_number ?? null,
            engineBrand: payload.engine_brand ?? null,
            arrivalDate: payload.arrival_date ?? null,
            shippingDate: payload.shipping_date ?? null,
            contractId: payload.contract_id ?? null,
            customerId: payload.customer_id ?? null,
            arrivalInvoice: payload.arrival_invoice ?? null,
            shipmentInvoice: payload.shipment_invoice ?? null,
            source: payload.source ?? 'engine_card',
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpPartInstances:
        {
          const payload = payloadRaw;
          groups.erp_part_instances.push({
            id: payload.id,
            nomenclatureId: payload.nomenclature_id,
            serialNumber: payload.serial_number,
            partId: payload.part_id ?? null,
            partLabel: payload.part_label ?? null,
            sourceVisitId: payload.source_visit_id ?? null,
            sourceEngineEntityId: payload.source_engine_entity_id ?? null,
            lotId: payload.lot_id ?? null,
            classification: payload.classification ?? null,
            status: payload.status ?? 'in_fund',
            location: payload.location ?? 'repair_fund',
            createdBy: payload.created_by ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpPartInstanceEvents:
        {
          const payload = payloadRaw;
          groups.erp_part_instance_events.push({
            id: payload.id,
            instanceId: payload.instance_id,
            eventType: payload.event_type,
            visitId: payload.visit_id ?? null,
            engineEntityId: payload.engine_entity_id ?? null,
            note: payload.note ?? null,
            payloadJson: payload.payload_json ?? null,
            createdBy: payload.created_by ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      // Детский и организационный модуль: карточка ребёнка, мероприятие и запись
      // о выдаче подарка. Без ветки строки исчезли бы: у switch нет `default`
      // (см. комментарий у WarehouseLocations выше).
      case SyncTableName.ErpEmployeeChildren:
        {
          const payload = payloadRaw;
          groups.erp_employee_children.push({
            id: payload.id,
            employeeId: payload.employee_id ?? null,
            fullName: payload.full_name,
            birthDate: payload.birth_date ?? null,
            gender: payload.gender ?? '',
            tagsJson: payload.tags_json ?? null,
            note: payload.note ?? '',
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpOrgEvents:
        {
          const payload = payloadRaw;
          groups.erp_org_events.push({
            id: payload.id,
            title: payload.title,
            kind: payload.kind,
            eventDate: payload.event_date ?? null,
            description: payload.description ?? '',
            selectionsJson: payload.selections_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpGiftRecords:
        {
          const payload = payloadRaw;
          groups.erp_gift_records.push({
            id: payload.id,
            eventId: payload.event_id ?? null,
            recipientKind: payload.recipient_kind,
            recipientEmployeeId: payload.recipient_employee_id ?? null,
            recipientChildId: payload.recipient_child_id ?? null,
            kind: payload.kind,
            title: payload.title ?? '',
            place: payload.place ?? '',
            givenAt: payload.given_at ?? null,
            note: payload.note ?? '',
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpEngineInventoryLines:
        {
          const payload = payloadRaw;
          const bool = (v: unknown) => v === true || v === 1;
          const optBool = (v: unknown) => (v == null ? null : bool(v));
          groups.erp_engine_inventory_lines.push({
            id: payload.id,
            operationId: payload.operation_id,
            engineEntityId: payload.engine_entity_id,
            lineKey: payload.line_key,
            sortOrder: Number(payload.sort_order ?? 0),
            partId: payload.part_id ?? null,
            brandManaged: bool(payload.brand_managed),
            partName: String(payload.part_name ?? ''),
            assemblyUnitNumber: String(payload.assembly_unit_number ?? ''),
            partNumber: String(payload.part_number ?? ''),
            stampedNumber: String(payload.stamped_number ?? ''),
            bomVariantGroup: payload.bom_variant_group ?? null,
            quantity: Number(payload.quantity ?? 0),
            present: bool(payload.present),
            actualQty: Number(payload.actual_qty ?? 0),
            repairableQty: Number(payload.repairable_qty ?? 0),
            scrapQty: Number(payload.scrap_qty ?? 0),
            replaceQty: Number(payload.replace_qty ?? 0),
            replenishmentBranch: payload.replenishment_branch ?? null,
            scrapReason: String(payload.scrap_reason ?? ''),
            inCompletenessAct: optBool(payload.in_completeness_act),
            inDefectAct: optBool(payload.in_defect_act),
            inCompletenessActOverride: optBool(payload.in_completeness_act_override),
            inDefectActOverride: optBool(payload.in_defect_act_override),
            hasOwnNumber: optBool(payload.has_own_number),
            hasOwnNumberOverride: optBool(payload.has_own_number_override),
            selected: bool(payload.selected),
            photosJson: payload.photos_json ?? null,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.UserSectionAccess:
        {
          const payload = payloadRaw;
          groups.user_section_access.push({
            id: payload.id,
            userId: payload.user_id,
            sectionId: payload.section_id,
            level: payload.level,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.UserPresence:
        {
          const payload = payloadRaw;
          groups.user_presence.push({
            id: payload.id,
            userId: payload.user_id,
            lastActivityAt: payload.last_activity_at,
            createdAt: payload.created_at,
            updatedAt: payload.updated_at,
            lastServerSeq: payload.last_server_seq ?? null,
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
          });
        }
        break;
      case SyncTableName.ErpNomenclature:
        {
          const payload = payloadRaw;
          // Полная строка, а не «тонкая» копия: с E1 (17.09.2026) список номенклатуры читает
          // реплику первой, и без источника / родителя / артикула слепнут фильтр «Источник»,
          // колонка «Обобщённая позиция» и дедуп по карточке-источнику.
          warehouseNomenclatureRows.push({
            id: payload.id,
            code: payload.code,
            sku: payload.sku ?? null,
            name: payload.name,
            itemType: payload.item_type,
            category: payload.category ?? null,
            directoryKind: payload.directory_kind ?? null,
            directoryRefId: payload.directory_ref_id ?? null,
            groupId: payload.group_id ?? null,
            unitId: payload.unit_id ?? null,
            barcode: payload.barcode ?? null,
            minStock: payload.min_stock ?? null,
            maxStock: payload.max_stock ?? null,
            defaultBrandId: payload.default_brand_id ?? null,
            isSerialTracked: payload.is_serial_tracked === true,
            defaultWarehouseId: payload.default_warehouse_id ?? null,
            specJson: payload.spec_json ?? null,
            parentNomenclatureId: payload.parent_nomenclature_id ?? null,
            isActive: payload.is_active !== false,
            lastServerSeq: payload.last_server_seq ?? null,
            createdAt: Number(payload.created_at ?? ts),
            updatedAt: Number(payload.updated_at ?? ts),
            deletedAt: payload.deleted_at ?? null,
          });
        }
        break;
      case SyncTableName.ErpEngineAssemblyBom:
        {
          const payload = payloadRaw;
          groups[SyncTableName.ErpEngineAssemblyBom].push({
            id: payload.id,
            name: payload.name,
            engineNomenclatureId: payload.engine_nomenclature_id ?? null,
            version: Number(payload.version ?? 1),
            status: payload.status ?? 'draft',
            isDefault: payload.is_default === true,
            defaultVariantKey: payload.default_variant_key ?? null,
            executionProfileJson: payload.execution_profile_json ?? null,
            notes: payload.notes ?? null,
            createdAt: Number(payload.created_at ?? ts),
            updatedAt: Number(payload.updated_at ?? ts),
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
            lastServerSeq: payload.last_server_seq ?? null,
          });
        }
        break;
      case SyncTableName.ErpEngineAssemblyBomLines:
        {
          const payload = payloadRaw;
          groups[SyncTableName.ErpEngineAssemblyBomLines].push({
            id: payload.id,
            bomId: payload.bom_id,
            componentNomenclatureId: payload.component_nomenclature_id,
            componentType: payload.component_type ?? 'other',
            qtyPerUnit: Number(payload.qty_per_unit ?? 1),
            variantGroup: payload.variant_group ?? null,
            isRequired: payload.is_required !== false,
            priority: Number(payload.priority ?? 100),
            notes: payload.notes ?? null,
            positionKey: payload.position_key ?? null,
            positionLabel: payload.position_label ?? null,
            isDefaultOption: payload.is_default_option !== false,
            createdAt: Number(payload.created_at ?? ts),
            updatedAt: Number(payload.updated_at ?? ts),
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
            lastServerSeq: payload.last_server_seq ?? null,
          });
        }
        break;
      case SyncTableName.ErpEngineAssemblyBomBrandLinks:
        {
          const payload = payloadRaw;
          groups[SyncTableName.ErpEngineAssemblyBomBrandLinks].push({
            id: payload.id,
            bomId: payload.bom_id,
            engineBrandId: payload.engine_brand_id,
            isPrimary: payload.is_primary === true,
            isDefaultForBrand: payload.is_default_for_brand === true,
            createdAt: Number(payload.created_at ?? ts),
            updatedAt: Number(payload.updated_at ?? ts),
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
            lastServerSeq: payload.last_server_seq ?? null,
          });
        }
        break;
      // Реплика экземпляров двигателей. Ветки не было с самого начала — сервер их
      // отдаёт, клиент выбрасывал (см. сторож pullApplyCoverage.guard.test.ts).
      case SyncTableName.ErpEngineInstances:
        {
          const payload = payloadRaw;
          groups[SyncTableName.ErpEngineInstances].push({
            id: payload.id,
            nomenclatureId: payload.nomenclature_id,
            serialNumber: payload.serial_number,
            contractId: payload.contract_id ?? null,
            currentStatus: payload.current_status ?? 'in_stock',
            warehouseLocationId: payload.warehouse_location_id ?? null,
            createdAt: Number(payload.created_at ?? ts),
            updatedAt: Number(payload.updated_at ?? ts),
            deletedAt: payload.deleted_at ?? null,
            syncStatus: 'synced',
            lastServerSeq: payload.last_server_seq ?? null,
          });
        }
        break;
      case SyncTableName.ErpRegStockBalance:
        {
          const payload = payloadRaw;
          warehouseBalanceRows.push({
            id: payload.id,
            nomenclatureId: payload.nomenclature_id ?? null,
            partCardId: payload.part_card_id ?? null,
            warehouseId: payload.warehouse_id ?? 'default',
            warehouseLocationId: payload.warehouse_location_id ?? null,
            qty: Number(payload.qty ?? 0),
            reservedQty: Number(payload.reserved_qty ?? 0),
            updatedAt: Number(payload.updated_at ?? ts),
          });
        }
        break;
      case SyncTableName.ErpRegStockMovements:
        {
          const payload = payloadRaw;
          warehouseMovementRows.push({
            id: payload.id,
            nomenclatureId: payload.nomenclature_id,
            warehouseId: payload.warehouse_id ?? 'default',
            warehouseLocationId: payload.warehouse_location_id ?? null,
            documentHeaderId: payload.document_header_id ?? null,
            movementType: payload.movement_type ?? 'receipt',
            qty: Number(payload.qty ?? 0),
            direction: payload.direction ?? 'in',
            counterpartyId: payload.counterparty_id ?? null,
            reason: payload.reason ?? null,
            performedAt: Number(payload.performed_at ?? ts),
            performedBy: payload.performed_by ?? null,
            createdAt: Number(payload.created_at ?? ts),
          });
        }
        break;
      default:
        {
          const unknown = String(ch.table ?? '').trim();
          if (unknown) unknownTables.set(unknown, (unknownTables.get(unknown) ?? 0) + 1);
        }
        break;
    }
  }

  if (unknownTables.size > 0) {
    const summary = Array.from(unknownTables.entries())
      .map(([table, rows]) => `${table}=${rows}`)
      .join(', ');
    logSync(`pull unknown tables dropped: ${summary} — recorded as pull gap, rows will be backfilled`);
    await recordPullGaps(db, unknownTables, nowMs()).catch((e) => {
      logSync(`pull gap record failed: ${formatError(e)}`);
    });
  }

  // Что реально применено — по таблицам. Отдаём наружу, чтобы окна перечитали только
  // затронутые экраны: прогон на 50k строк иначе дёргает все открытые вкладки подряд.
  const changedTables: Record<string, number> = {};
  for (const [table, rows] of Object.entries(groups)) {
    if (rows.length > 0) changedTables[table] = rows.length;
  }

  // De-duplicate within this pull batch by primary key (prefer newest server_seq).
  function isNewerRow(prev: any, next: any) {
    const prevSeq = Number(prev?.lastServerSeq ?? 0);
    const nextSeq = Number(next?.lastServerSeq ?? 0);
    if (prevSeq > 0 || nextSeq > 0) return nextSeq >= prevSeq;
    return Number(prev?.updatedAt ?? 0) < Number(next?.updatedAt ?? 0);
  }

  // De-duplicate within this pull batch by primary key (keep the newest updatedAt),
  // to avoid SQLite unique issues when the server returns multiple changes for the same row.
  function dedupById(arr: any[]) {
    if (arr.length <= 1) return arr;
    const m = new Map<string, any>();
    for (const r of arr) {
      const id = String(r.id ?? '');
      if (!id) continue;
      const prev = m.get(id);
      if (!prev || isNewerRow(prev, r)) m.set(id, r);
    }
    return Array.from(m.values());
  }
  function dedupByKey(arr: any[], makeKey: (row: any) => string) {
    if (arr.length <= 1) return arr;
    const m = new Map<string, any>();
    for (const r of arr) {
      const key = makeKey(r);
      if (!key) continue;
      const prev = m.get(key);
      if (!prev || isNewerRow(prev, r)) m.set(key, r);
    }
    return Array.from(m.values());
  }
  groups.entity_types = dedupById(groups.entity_types);
  groups.entities = dedupById(groups.entities);
  groups.attribute_defs = dedupById(groups.attribute_defs);
  groups.attribute_values = dedupById(groups.attribute_values);
  groups.operations = dedupById(groups.operations);
  groups.audit_log = dedupById(groups.audit_log);
  groups.chat_rooms = dedupById(groups.chat_rooms);
  groups.chat_messages = dedupById(groups.chat_messages);
  groups.chat_reads = dedupById(groups.chat_reads);
  groups.notes = dedupById(groups.notes);
  groups.note_shares = dedupById(groups.note_shares);
  groups.user_presence = dedupById(groups.user_presence);
  groups.users = dedupById(groups.users);
  groups.user_section_access = dedupById(groups.user_section_access);
  groups.erp_engine_inventory_lines = dedupById(groups.erp_engine_inventory_lines);
  groups[SyncTableName.ErpEngineAssemblyBom] = dedupById(groups[SyncTableName.ErpEngineAssemblyBom]);
  groups[SyncTableName.ErpEngineAssemblyBomLines] = dedupById(groups[SyncTableName.ErpEngineAssemblyBomLines]);
  groups[SyncTableName.ErpEngineAssemblyBomBrandLinks] = dedupById(
    groups[SyncTableName.ErpEngineAssemblyBomBrandLinks],
  );
  const dedupWarehouseNomenclature = dedupNomenclatureByCode(dedupById(warehouseNomenclatureRows));
  const dedupWarehouseBalances = dedupById(warehouseBalanceRows);
  const dedupWarehouseMovements = dedupById(warehouseMovementRows);

  if (groups.attribute_values.length > 0) {
    const invalid = groups.attribute_values.filter((row: any) => !row.entityId || !row.attributeDefId);
    if (invalid.length > 0) {
      logSync(
        `pull drop attribute_values without entity_id/attribute_def_id count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.attribute_values = groups.attribute_values.filter((row: any) => !!row.entityId && !!row.attributeDefId);
    }
  }
  if (groups.operations.length > 0) {
    const invalid = groups.operations.filter((row: any) => !row.engineEntityId);
    if (invalid.length > 0) {
      logSync(
        `pull drop operations without engine_entity_id count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.operations = groups.operations.filter((row: any) => !!row.engineEntityId);
    }
  }
  if (groups.chat_messages.length > 0) {
    const invalid = groups.chat_messages.filter(
      (row: any) => !row.senderUserId || !row.senderUsername || !row.messageType,
    );
    if (invalid.length > 0) {
      logSync(
        `pull drop chat_messages without sender_user_id/sender_username/message_type count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.chat_messages = groups.chat_messages.filter(
        (row: any) => !!row.senderUserId && !!row.senderUsername && !!row.messageType,
      );
    }
  }
  if (groups.chat_reads.length > 0) {
    const invalid = groups.chat_reads.filter(
      (row: any) => !row.messageId || !row.userId || row.readAt == null,
    );
    if (invalid.length > 0) {
      logSync(
        `pull drop chat_reads without message_id/user_id/read_at count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.chat_reads = groups.chat_reads.filter(
        (row: any) => !!row.messageId && !!row.userId && row.readAt != null,
      );
    }
  }
  if (groups.notes.length > 0) {
    const invalid = groups.notes.filter((row: any) => !row.ownerUserId || !row.title);
    if (invalid.length > 0) {
      logSync(
        `pull drop notes without owner_user_id/title count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.notes = groups.notes.filter((row: any) => !!row.ownerUserId && !!row.title);
    }
  }
  if (groups.attribute_values.length > 0) {
    const entityIds = Array.from(new Set(groups.attribute_values.map((r: any) => String(r.entityId))));
    const defIds = Array.from(new Set(groups.attribute_values.map((r: any) => String(r.attributeDefId))));
    if (entityIds.length > 0 && defIds.length > 0) {
      warnLargeInArray(
        'pull_attr_values_lookup',
        { name: 'entityIds', length: entityIds.length },
        { name: 'defIds', length: defIds.length },
      );
      const existing = await queryInDualChunks(entityIds, defIds, async (entityChunk, defChunk) =>
        db
          .select({ id: attributeValues.id, entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId })
          .from(attributeValues)
          .where(and(inArray(attributeValues.entityId, entityChunk as any), inArray(attributeValues.attributeDefId, defChunk as any)))
          .limit(50_000),
      );
      const keyToId = new Map<string, string>();
      for (const r of existing as any[]) {
        keyToId.set(`${String(r.entityId)}::${String(r.attributeDefId)}`, String(r.id));
      }
      const remapped = groups.attribute_values.map((r: any) => {
        const key = `${String(r.entityId)}::${String(r.attributeDefId)}`;
        const existingId = keyToId.get(key);
        if (existingId && existingId !== String(r.id)) {
          return { ...r, id: existingId };
        }
        return r;
      });
      groups.attribute_values = dedupById(remapped);
    }
    groups.attribute_values = dedupByKey(
      groups.attribute_values,
      (r: any) => `${String(r.entityId ?? '')}::${String(r.attributeDefId ?? '')}`,
    );
  }

  if (groups.chat_reads.length > 0) {
    const messageIds = Array.from(new Set(groups.chat_reads.map((r: any) => String(r.messageId))));
    const userIds = Array.from(new Set(groups.chat_reads.map((r: any) => String(r.userId))));
    if (messageIds.length > 0 && userIds.length > 0) {
      warnLargeInArray(
        'pull_chat_reads_lookup',
        { name: 'messageIds', length: messageIds.length },
        { name: 'userIds', length: userIds.length },
      );
      const existing = await queryInDualChunks(messageIds, userIds, async (messageChunk, userChunk) =>
        db
          .select({ id: chatReads.id, messageId: chatReads.messageId, userId: chatReads.userId })
          .from(chatReads)
          .where(and(inArray(chatReads.messageId, messageChunk as any), inArray(chatReads.userId, userChunk as any)))
          .limit(50_000),
      );
      const keyToId = new Map<string, string>();
      for (const r of existing as any[]) {
        keyToId.set(`${String(r.messageId)}::${String(r.userId)}`, String(r.id));
      }
      const remapped = groups.chat_reads.map((r: any) => {
        const key = `${String(r.messageId)}::${String(r.userId)}`;
        const existingId = keyToId.get(key);
        if (existingId && existingId !== String(r.id)) {
          return { ...r, id: existingId };
        }
        return r;
      });
      const byPair = new Map<string, any>();
      for (const r of remapped) {
        const key = `${String(r.messageId)}::${String(r.userId)}`;
        const prev = byPair.get(key);
        if (!prev || isNewerRow(prev, r)) {
          byPair.set(key, r);
        }
      }
      groups.chat_reads = dedupById(Array.from(byPair.values()));
    }
  }

  if (groups.note_shares.length > 0) {
    const noteIds = Array.from(new Set(groups.note_shares.map((r: any) => String(r.noteId))));
    const userIds = Array.from(new Set(groups.note_shares.map((r: any) => String(r.recipientUserId))));
    if (noteIds.length > 0 && userIds.length > 0) {
      warnLargeInArray(
        'pull_note_shares_lookup',
        { name: 'noteIds', length: noteIds.length },
        { name: 'userIds', length: userIds.length },
      );
      const existing = await queryInDualChunks(noteIds, userIds, async (noteChunk, userChunk) =>
        db
          .select({ id: noteShares.id, noteId: noteShares.noteId, recipientUserId: noteShares.recipientUserId })
          .from(noteShares)
          .where(and(inArray(noteShares.noteId, noteChunk as any), inArray(noteShares.recipientUserId, userChunk as any)))
          .limit(50_000),
      );
      const keyToId = new Map<string, string>();
      for (const r of existing as any[]) {
        keyToId.set(`${String(r.noteId)}::${String(r.recipientUserId)}`, String(r.id));
      }
      const remapped = groups.note_shares.map((r: any) => {
        const key = `${String(r.noteId)}::${String(r.recipientUserId)}`;
        const existingId = keyToId.get(key);
        if (existingId && existingId !== String(r.id)) {
          return { ...r, id: existingId };
        }
        return r;
      });
      const byPair = new Map<string, any>();
      for (const r of remapped) {
        const key = `${String(r.noteId)}::${String(r.recipientUserId)}`;
        const prev = byPair.get(key);
        if (!prev || isNewerRow(prev, r)) byPair.set(key, r);
      }
      groups.note_shares = dedupById(Array.from(byPair.values()));
    }
  }

  dedupDoneAt = nowMs();

  const emitApply = (table: SyncTableName, count: number, breakdown?: SyncProgressEvent['breakdown']) => {
    if (!opts?.onProgress || count <= 0) return;
    opts.onProgress({
      stage: 'apply',
      service: 'sync',
      table,
      detail: `строк: ${count}`,
      counts: { batch: count },
      ...(breakdown ? { breakdown } : {}),
    });
  };
  const emitApplyRaw = (table: string, count: number) => {
    if (!opts?.onProgress || count <= 0) return;
    opts.onProgress({
      stage: 'apply',
      service: 'sync',
      ...(table != null ? { table } : {}),
      detail: `строк: ${count}`,
      counts: { batch: count },
    });
  };
  const maybeYieldAfterBatch = async (count: number) => {
    if (count >= 800) await yieldToEventLoop();
  };

  const entityTypeCodeById = new Map<string, string>();
  for (const row of groups.entity_types) {
    if (row?.id && row?.code) entityTypeCodeById.set(String(row.id), String(row.code));
  }
  const ensureEntityTypeCodes = async (ids: string[]) => {
    const missing = ids.filter((id) => id && !entityTypeCodeById.has(String(id)));
    if (missing.length === 0) return;
    warnLargeInArray('pull_ensure_entity_type_codes', { name: 'missing', length: missing.length });
    const rows = await queryInChunks(missing, async (missingChunk) =>
      db
        .select({ id: entityTypes.id, code: entityTypes.code })
        .from(entityTypes)
        .where(inArray(entityTypes.id, missingChunk as any))
        .limit(50_000),
    );
    for (const r of rows) {
      if (r?.id && r?.code) entityTypeCodeById.set(String(r.id), String(r.code));
    }
  };
  const buildEntityTypeBreakdown = (typeIds: string[]) => {
    const counts = new Map<string, number>();
    for (const id of typeIds) {
      const code = entityTypeCodeById.get(String(id));
      if (!code) continue;
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    if (counts.size === 0) return undefined;
    const obj: Record<string, number> = {};
    for (const [code, count] of counts.entries()) obj[code] = count;
    return { entityTypes: obj };
  };

  // IMPORTANT:
  // Drizzle (better-sqlite3) uses async query API. Running it inside better-sqlite3's native transaction
  // callback (which MUST be synchronous) is unsafe.
  // For correctness we apply pulled rows sequentially without wrapping them in a SQLite transaction.
  if (groups.entity_types.length > 0) {
    emitApply(SyncTableName.EntityTypes, groups.entity_types.length);
    groups.entity_types = groups.entity_types.map((row) => {
      const createdAt = Number.isFinite(Number(row.createdAt ?? NaN)) ? Number(row.createdAt) : Number(row.updatedAt ?? ts);
      const updatedAt = Number.isFinite(Number(row.updatedAt ?? NaN)) ? Number(row.updatedAt) : createdAt;
      return { ...row, createdAt, updatedAt };
    });
    await upsertPulledRowsInChunks(db, entityTypes, groups.entity_types, entityTypes.id, {
      code: sql`excluded.code`,
      name: sql`excluded.name`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
    await maybeYieldAfterBatch(groups.entity_types.length);
  }
  if (groups.entities.length > 0) {
    await ensureEntityTypeCodes(groups.entities.map((row: any) => String(row.typeId ?? '')));
    emitApply(SyncTableName.Entities, groups.entities.length, buildEntityTypeBreakdown(groups.entities.map((row: any) => row.typeId)));
    const invalid = groups.entities.filter((row: any) => !row.typeId);
    if (invalid.length > 0) {
      logSync(
        `pull drop entities without type_id count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.entities = groups.entities.filter((row: any) => !!row.typeId);
    }
  }
  if (groups.entities.length > 0) {
    emitApply(SyncTableName.Entities, groups.entities.length);
    await upsertPulledRowsInChunks(db, entities, groups.entities, entities.id, {
      typeId: sql`excluded.type_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
    await maybeYieldAfterBatch(groups.entities.length);
  }
  if (groups.attribute_defs.length > 0) {
    await ensureEntityTypeCodes(groups.attribute_defs.map((row: any) => String(row.entityTypeId ?? '')));
    emitApply(
      SyncTableName.AttributeDefs,
      groups.attribute_defs.length,
      buildEntityTypeBreakdown(groups.attribute_defs.map((row: any) => row.entityTypeId)),
    );
    const invalid = groups.attribute_defs.filter((row: any) => !row.entityTypeId);
    if (invalid.length > 0) {
      logSync(
        `pull drop attribute_defs without entity_type_id count=${invalid.length} sample=${invalid
          .slice(0, 3)
          .map((r: any) => r.id)
          .join(',')}`,
      );
      groups.attribute_defs = groups.attribute_defs.filter((row: any) => !!row.entityTypeId);
    }
    const typeIds = Array.from(new Set(groups.attribute_defs.map((r: any) => String(r.entityTypeId))));
    const codes = Array.from(new Set(groups.attribute_defs.map((r: any) => String(r.code))));
    if (typeIds.length > 0 && codes.length > 0) {
      warnLargeInArray(
        'pull_attr_defs_lookup',
        { name: 'typeIds', length: typeIds.length },
        { name: 'codes', length: codes.length },
      );
      const existing = await queryInDualChunks(typeIds, codes, async (typeChunk, codeChunk) =>
        db
          .select({ id: attributeDefs.id, entityTypeId: attributeDefs.entityTypeId, code: attributeDefs.code })
          .from(attributeDefs)
          .where(and(inArray(attributeDefs.entityTypeId, typeChunk as any), inArray(attributeDefs.code, codeChunk as any)))
          .limit(50_000),
      );
      const keyToId = new Map<string, string>();
      for (const r of existing as any[]) {
        keyToId.set(`${String(r.entityTypeId)}::${String(r.code)}`, String(r.id));
      }
      const remapped = groups.attribute_defs.map((r: any) => {
        const key = `${String(r.entityTypeId)}::${String(r.code)}`;
        const existingId = keyToId.get(key);
        if (existingId && existingId !== String(r.id)) {
          return { ...r, id: existingId };
        }
        return r;
      });
      groups.attribute_defs = dedupById(remapped);
    }
    groups.attribute_defs = dedupByKey(
      groups.attribute_defs,
      (r: any) => `${String(r.entityTypeId ?? '')}::${String(r.code ?? '')}`,
    );
  }
  if (groups.attribute_defs.length > 0) {
    emitApply(SyncTableName.AttributeDefs, groups.attribute_defs.length);
    await upsertPulledRowsInChunks(db, attributeDefs, groups.attribute_defs, attributeDefs.id, {
      entityTypeId: sql`excluded.entity_type_id`,
      code: sql`excluded.code`,
      name: sql`excluded.name`,
      dataType: sql`excluded.data_type`,
      isRequired: sql`excluded.is_required`,
      sortOrder: sql`excluded.sort_order`,
      metaJson: sql`excluded.meta_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
    await maybeYieldAfterBatch(groups.attribute_defs.length);
  }
  if (groups.attribute_values.length > 0) {
    emitApply(SyncTableName.AttributeValues, groups.attribute_values.length);
    await upsertPulledRowsInChunks(db, attributeValues, groups.attribute_values, attributeValues.id, {
      // Rows are pre-remapped by (entityId, attributeDefId) above, so conflict by id is safer:
      // it avoids PRIMARY KEY crashes when local id and pair drifted in old clients.
      entityId: sql`excluded.entity_id`,
      attributeDefId: sql`excluded.attribute_def_id`,
      valueJson: sql`excluded.value_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
    await maybeYieldAfterBatch(groups.attribute_values.length);
  }
  if (groups.operations.length > 0) {
    emitApply(SyncTableName.Operations, groups.operations.length);
    await upsertPulledRowsInChunks(db, operations, groups.operations, operations.id, {
      engineEntityId: sql`excluded.engine_entity_id`,
      operationType: sql`excluded.operation_type`,
      status: sql`excluded.status`,
      note: sql`excluded.note`,
      performedAt: sql`excluded.performed_at`,
      performedBy: sql`excluded.performed_by`,
      metaJson: sql`excluded.meta_json`,
      visitId: sql`excluded.visit_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
    await maybeYieldAfterBatch(groups.operations.length);
  }
  if (groups.audit_log.length > 0) {
    emitApply(SyncTableName.AuditLog, groups.audit_log.length);
    await upsertPulledRowsInChunks(db, auditLog, groups.audit_log, auditLog.id, {
      actor: sql`excluded.actor`,
      action: sql`excluded.action`,
      entityId: sql`excluded.entity_id`,
      tableName: sql`excluded.table_name`,
      payloadJson: sql`excluded.payload_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
    await maybeYieldAfterBatch(groups.audit_log.length);
  }

  // Комнаты применяются ДО сообщений: сообщение комнаты, чьей строки ещё нет, было бы нечем
  // подписать в списке бесед.
  if (groups.chat_rooms.length > 0) {
    emitApply(SyncTableName.ChatRooms, groups.chat_rooms.length);
    await upsertPulledRowsInChunks(db, chatRooms, groups.chat_rooms, chatRooms.id, {
      ownerUserId: sql`excluded.owner_user_id`,
      title: sql`excluded.title`,
      membersJson: sql`excluded.members_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.chat_messages.length > 0) {
    emitApply(SyncTableName.ChatMessages, groups.chat_messages.length);
    await upsertPulledRowsInChunks(db, chatMessages, groups.chat_messages, chatMessages.id, {
      senderUserId: sql`excluded.sender_user_id`,
      senderUsername: sql`excluded.sender_username`,
      recipientUserId: sql`excluded.recipient_user_id`,
      roomId: sql`excluded.room_id`,
      messageType: sql`excluded.message_type`,
      bodyText: sql`excluded.body_text`,
      payloadJson: sql`excluded.payload_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.chat_reads.length > 0) {
    emitApply(SyncTableName.ChatReads, groups.chat_reads.length);
    await upsertPulledRowsInChunks(db, chatReads, groups.chat_reads, chatReads.id, {
      messageId: sql`excluded.message_id`,
      userId: sql`excluded.user_id`,
      readAt: sql`excluded.read_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.notes.length > 0) {
    emitApply(SyncTableName.Notes, groups.notes.length);
    await upsertPulledRowsInChunks(db, notes, groups.notes, notes.id, {
      ownerUserId: sql`excluded.owner_user_id`,
      title: sql`excluded.title`,
      bodyJson: sql`excluded.body_json`,
      importance: sql`excluded.importance`,
      dueAt: sql`excluded.due_at`,
      sortOrder: sql`excluded.sort_order`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ai_chat_requests.length > 0) {
    emitApply(SyncTableName.AiChatRequests, groups.ai_chat_requests.length);
    // Набор колонок с гардом: ответ, посчитанный локальным звеном, до его
    // подтверждения сервером не затирается pull'ом (sync/clientAnswer.ts).
    await upsertPulledRowsInChunks(
      db,
      aiChatRequests,
      groups.ai_chat_requests,
      aiChatRequests.id,
      buildAiChatPullConflictSet(aiChatRequests),
    );
  }

  if (groups.card_drafts.length > 0) {
    emitApply(SyncTableName.CardDrafts, groups.card_drafts.length);
    // П2 (общие правила черновиков): живая серверная копия НЕ воскрешает локальный
    // съём, который сервер ещё не подтвердил. Без этого pull возвращал снятый
    // черновик в панель «Черновики» (инцидент 03.12.2026, PC76).
    await upsertPulledRowsInChunks(
      db,
      cardDrafts,
      groups.card_drafts,
      cardDrafts.id,
      buildCardDraftPullConflictSet(cardDrafts),
    );
  }

  if (groups.note_shares.length > 0) {
    emitApply(SyncTableName.NoteShares, groups.note_shares.length);
    await upsertPulledRowsInChunks(db, noteShares, groups.note_shares, noteShares.id, {
      // Rows are pre-remapped by (noteId, recipientUserId), then upserted by id
      // to avoid accidental PRIMARY KEY collisions during full-pull replay.
      noteId: sql`excluded.note_id`,
      recipientUserId: sql`excluded.recipient_user_id`,
      hidden: sql`excluded.hidden`,
      sortOrder: sql`excluded.sort_order`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // B3/R3. Порядок обязателен: аккаунты раньше доступов. `repairLocalSyncTables`
  // чистит FK-сирот и снесла бы доступы, приехавшие раньше своего аккаунта.
  if (groups.users.length > 0) {
    emitApply(SyncTableName.Users, groups.users.length);
    await upsertPulledRowsInChunks(db, users, groups.users, users.id, {
      login: sql`excluded.login`,
      systemRole: sql`excluded.system_role`,
      accessEnabled: sql`excluded.access_enabled`,
      deleteRequestedAt: sql`excluded.delete_requested_at`,
      deleteRequestedBy: sql`excluded.delete_requested_by`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.user_section_access.length > 0) {
    emitApply(SyncTableName.UserSectionAccess, groups.user_section_access.length);
    await upsertPulledRowsInChunks(db, userSectionAccess, groups.user_section_access, userSectionAccess.id, {
      userId: sql`excluded.user_id`,
      sectionId: sql`excluded.section_id`,
      level: sql`excluded.level`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Справочник складов и цехов: ни от кого не зависит, порядок безразличен.
  if (groups.warehouse_locations.length > 0) {
    emitApply(SyncTableName.WarehouseLocations, groups.warehouse_locations.length);
    await upsertPulledRowsInChunks(db, warehouseLocations, groups.warehouse_locations, warehouseLocations.id, {
      type: sql`excluded.type`,
      code: sql`excluded.code`,
      name: sql`excluded.name`,
      workshopId: sql`excluded.workshop_id`,
      isActive: sql`excluded.is_active`,
      sortOrder: sql`excluded.sort_order`,
      metadataJson: sql`excluded.metadata_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Словарные зеркала: контрагенты раньше договоров (FK customer_id).
  if (groups.erp_counterparties.length > 0) {
    emitApply(SyncTableName.ErpCounterparties, groups.erp_counterparties.length);
    await upsertPulledRowsInChunks(db, erpCounterparties, groups.erp_counterparties, erpCounterparties.id, {
      name: sql`excluded.name`,
      shortName: sql`excluded.short_name`,
      inn: sql`excluded.inn`,
      kpp: sql`excluded.kpp`,
      address: sql`excluded.address`,
      email: sql`excluded.email`,
      phone: sql`excluded.phone`,
      engineKind: sql`excluded.engine_kind`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.erp_contracts.length > 0) {
    emitApply(SyncTableName.ErpContracts, groups.erp_contracts.length);
    await upsertPulledRowsInChunks(db, erpContracts, groups.erp_contracts, erpContracts.id, {
      number: sql`excluded.number`,
      internalNumber: sql`excluded.internal_number`,
      gozName: sql`excluded.goz_name`,
      gozIgk: sql`excluded.goz_igk`,
      gozSeparateAccountNumber: sql`excluded.goz_separate_account_number`,
      gozSeparateAccountBank: sql`excluded.goz_separate_account_bank`,
      gozSeparateAccount: sql`excluded.goz_separate_account`,
      signedAt: sql`excluded.signed_at`,
      dueAt: sql`excluded.due_at`,
      customerId: sql`excluded.customer_id`,
      comment: sql`excluded.comment`,
      sectionsJson: sql`excluded.sections_json`,
      executionPartsJson: sql`excluded.execution_parts_json`,
      paymentsJson: sql`excluded.payments_json`,
      // B6.2-1b-iii: строгие колонки договора обновляются при повторном pull.
      status: sql`excluded.status`,
      engineCountTotal: sql`excluded.engine_count_total`,
      contractAmountRub: sql`excluded.contract_amount_rub`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Слоты/платежи договоров — строго после договоров (родитель): холодный full-state
  // чистит FK-сирот, и слот без договора снесло бы до применения договоров.
  if (groups.erp_contract_payment_slots.length > 0) {
    emitApply(SyncTableName.ErpContractPaymentSlots, groups.erp_contract_payment_slots.length);
    await upsertPulledRowsInChunks(db, erpContractPaymentSlots, groups.erp_contract_payment_slots, erpContractPaymentSlots.id, {
      contractId: sql`excluded.contract_id`,
      sectionKey: sql`excluded.section_key`,
      engineBrandId: sql`excluded.engine_brand_id`,
      engineId: sql`excluded.engine_id`,
      contractPriceKop: sql`excluded.contract_price_kop`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.erp_contract_payments.length > 0) {
    emitApply(SyncTableName.ErpContractPaymentPayments, groups.erp_contract_payments.length);
    await upsertPulledRowsInChunks(db, erpContractPayments, groups.erp_contract_payments, erpContractPayments.id, {
      slotId: sql`excluded.slot_id`,
      date: sql`excluded.date`,
      amountKop: sql`excluded.amount_kop`,
      kind: sql`excluded.kind`,
      note: sql`excluded.note`,
      countdownStart: sql`excluded.countdown_start`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.erp_engine_cards.length > 0) {
    emitApply(SyncTableName.ErpEngineCards, groups.erp_engine_cards.length);
    await upsertPulledRowsInChunks(db, erpEngineCards, groups.erp_engine_cards, erpEngineCards.id, {
      engineNumber: sql`excluded.engine_number`,
      engineInternalNumber: sql`excluded.engine_internal_number`,
      engineInternalNumberYear: sql`excluded.engine_internal_number_year`,
      engineBrandId: sql`excluded.engine_brand_id`,
      engineBrand: sql`excluded.engine_brand`,
      // Карточка продукции (заказ владельца 17.12.2026): без этих трёх колонок
      // в конфликт-set реплика хранила бы ПЕРВОЕ значение, а не серверное —
      // тихая потеря правки (сторож `sync/pullColumnCoverage.guard.test.ts`).
      nomenclatureId: sql`excluded.nomenclature_id`,
      productType: sql`excluded.product_type`,
      workKind: sql`excluded.work_kind`,
      productName: sql`excluded.product_name`,
      // B6.2-1b: вложения карточки двигателя — обновляются при повторном pull.
      attachmentsJson: sql`excluded.attachments_json`,
      passportAttachmentsJson: sql`excluded.passport_attachments_json`,
      reclamationAttachmentsJson: sql`excluded.reclamation_attachments_json`,
      arrivalDate: sql`excluded.arrival_date`,
      customerId: sql`excluded.customer_id`,
      contractId: sql`excluded.contract_id`,
      contractSectionNumber: sql`excluded.contract_section_number`,
      workshopId: sql`excluded.workshop_id`,
      statusReworkSent: sql`excluded.status_rework_sent`,
      statusReworkSentDate: sql`excluded.status_rework_sent_date`,
      statusScrapConfirmed: sql`excluded.status_scrap_confirmed`,
      statusScrapConfirmedDate: sql`excluded.status_scrap_confirmed_date`,
      statusRepairStarted: sql`excluded.status_repair_started`,
      statusRepairStartedDate: sql`excluded.status_repair_started_date`,
      statusRepaired: sql`excluded.status_repaired`,
      statusRepairedDate: sql`excluded.status_repaired_date`,
      statusCustomerSent: sql`excluded.status_customer_sent`,
      statusCustomerSentDate: sql`excluded.status_customer_sent_date`,
      statusCustomerAccepted: sql`excluded.status_customer_accepted`,
      statusCustomerAcceptedDate: sql`excluded.status_customer_accepted_date`,
      statusStorageReceived: sql`excluded.status_storage_received`,
      statusStorageReceivedDate: sql`excluded.status_storage_received_date`,
      statusRejected: sql`excluded.status_rejected`,
      statusRejectedDate: sql`excluded.status_rejected_date`,
      scrapReason: sql`excluded.scrap_reason`,
      reclamationFlag: sql`excluded.reclamation_flag`,
      reclamationAcceptedDate: sql`excluded.reclamation_accepted_date`,
      reclamationCustomerReason: sql`excluded.reclamation_customer_reason`,
      reclamationActualDefect: sql`excluded.reclamation_actual_defect`,
      reclamationDefectNature: sql`excluded.reclamation_defect_nature`,
      reclamationActNumber: sql`excluded.reclamation_act_number`,
      reclamationVerdictDate: sql`excluded.reclamation_verdict_date`,
      reclamationShippedDate: sql`excluded.reclamation_shipped_date`,
      reclamationComment: sql`excluded.reclamation_comment`,
      reclamationVerdict: sql`excluded.reclamation_verdict`,
      reclamationRepairStatus: sql`excluded.reclamation_repair_status`,
      repeatArrivalFlag: sql`excluded.repeat_arrival_flag`,
      numberCollisionFlag: sql`excluded.number_collision_flag`,
      previousArrivalId: sql`excluded.previous_arrival_id`,
      mergedInto: sql`excluded.merged_into`,
      arrivalInvoice: sql`excluded.arrival_invoice`,
      shipmentInvoice: sql`excluded.shipment_invoice`,
      engineNote: sql`excluded.engine_note`,
      docsState: sql`excluded.docs_state`,
      docsAspvrContractorDate: sql`excluded.docs_aspvr_contractor_date`,
      docsVpSentDate: sql`excluded.docs_vp_sent_date`,
      docsVpReturnedDate: sql`excluded.docs_vp_returned_date`,
      docsAspvrCustomerScanDate: sql`excluded.docs_aspvr_customer_scan_date`,
      docsAspvrCustomerOriginalDate: sql`excluded.docs_aspvr_customer_original_date`,
      docsTrackOrAct: sql`excluded.docs_track_or_act`,
      docsAspvrSignedCustomerDate: sql`excluded.docs_aspvr_signed_customer_date`,
      docsAspvrCustomerReceived: sql`excluded.docs_aspvr_customer_received`,
      docsReturnScanDate: sql`excluded.docs_return_scan_date`,
      docsReturnOriginalDate: sql`excluded.docs_return_original_date`,
      docsNote: sql`excluded.docs_note`,
      engineKind: sql`excluded.engine_kind`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Реестр номеров РМЗ: строки не удаляются, поэтому и приезжают как есть — с историей.
  if (groups.erp_engine_numbers.length > 0) {
    emitApply(SyncTableName.ErpEngineNumbers, groups.erp_engine_numbers.length);
    await upsertPulledRowsInChunks(db, erpEngineNumbers, groups.erp_engine_numbers, erpEngineNumbers.id, {
      seq: sql`excluded.seq`,
      status: sql`excluded.status`,
      createdBy: sql`excluded.created_by`,
      cardDeletedAt: sql`excluded.card_deleted_at`,
      cardDeletedBy: sql`excluded.card_deleted_by`,
      deleteReason: sql`excluded.delete_reason`,
      snapshotJson: sql`excluded.snapshot_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Карточки изделий (заказ владельца 09.12.2026). Реплика едет своими строками:
  // изделие не двигатель, и в реплике они лежат отдельно.
  if (groups.erp_product_cards.length > 0) {
    emitApply(SyncTableName.ErpProductCards, groups.erp_product_cards.length);
    await upsertPulledRowsInChunks(db, erpProductCards, groups.erp_product_cards, erpProductCards.id, {
      productNumber: sql`excluded.product_number`,
      productName: sql`excluded.product_name`,
      productKind: sql`excluded.product_kind`,
      nomenclatureId: sql`excluded.nomenclature_id`,
      contractId: sql`excluded.contract_id`,
      contractSectionNumber: sql`excluded.contract_section_number`,
      customerId: sql`excluded.customer_id`,
      workshopId: sql`excluded.workshop_id`,
      arrivalDate: sql`excluded.arrival_date`,
      shippingDate: sql`excluded.shipping_date`,
      currentStageCode: sql`excluded.current_stage_code`,
      currentStageAt: sql`excluded.current_stage_at`,
      productNote: sql`excluded.product_note`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Реестр номеров изделий: строки не удаляются, поэтому и приезжают как есть — с историей.
  if (groups.erp_product_card_numbers.length > 0) {
    emitApply(SyncTableName.ErpProductCardNumbers, groups.erp_product_card_numbers.length);
    await upsertPulledRowsInChunks(
      db,
      erpProductCardNumbers,
      groups.erp_product_card_numbers,
      erpProductCardNumbers.id,
      {
        productNumber: sql`excluded.product_number`,
        productId: sql`excluded.product_id`,
        issuedYear: sql`excluded.issued_year`,
        issuedBy: sql`excluded.issued_by`,
        issuedAt: sql`excluded.issued_at`,
        updatedAt: sql`excluded.updated_at`,
        lastServerSeq: sql`excluded.last_server_seq`,
        deletedAt: sql`excluded.deleted_at`,
        syncStatus: 'synced',
      },
    );
  }

  // Кладовщик (СИЗ), MVP: наборы раньше строк, карточки раньше привязок и выдач.
  // Приказ о СИЗ: профессии и приказные строки — раньше наборов (набор ссылается на
  // профессию приказа, строка нормы — на набор). Эти таблицы приезжали в pull, но
  // в реплику не писались: строки собирались и молча терялись — выгрузка для 1С
  // брала из них имя позиции, подразделение и должность и выдавала пустоту.
  if (groups.ppe_occupation_ref.length > 0) {
    emitApply(SyncTableName.PpeOccupationRef, groups.ppe_occupation_ref.length);
    await upsertPulledRowsInChunks(db, ppeOccupationRef, groups.ppe_occupation_ref, ppeOccupationRef.id, {
      code: sql`excluded.code`,
      postTitle: sql`excluded.post_title`,
      tonKind: sql`excluded.ton_kind`,
      tonLabel: sql`excluded.ton_label`,
      tonYear: sql`excluded.ton_year`,
      departmentId: sql`excluded.department_id`,
      isActive: sql`excluded.is_active`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_norm_line_specs.length > 0) {
    emitApply(SyncTableName.PpeNormLineSpecs, groups.ppe_norm_line_specs.length);
    await upsertPulledRowsInChunks(db, ppeNormLineSpecs, groups.ppe_norm_line_specs, ppeNormLineSpecs.id, {
      occupationId: sql`excluded.occupation_id`,
      name: sql`excluded.name`,
      ppeType: sql`excluded.ppe_type`,
      qty: sql`excluded.qty`,
      unit: sql`excluded.unit`,
      wearKind: sql`excluded.wear_kind`,
      wearMonths: sql`excluded.wear_months`,
      sortOrder: sql`excluded.sort_order`,
      sourceRef: sql`excluded.source_ref`,
      sourceKind: sql`excluded.source_kind`,
      sourceLabel: sql`excluded.source_label`,
      nomenclatureId: sql`excluded.nomenclature_id`,
      tradeName: sql`excluded.trade_name`,
      certificate: sql`excluded.certificate`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_norm_sets.length > 0) {
    emitApply(SyncTableName.PpeNormSets, groups.ppe_norm_sets.length);
    await upsertPulledRowsInChunks(db, ppeNormSets, groups.ppe_norm_sets, ppeNormSets.id, {
      name: sql`excluded.name`,
      postTitle: sql`excluded.post_title`,
      departmentId: sql`excluded.department_id`,
      gender: sql`excluded.gender`,
      season: sql`excluded.season`,
      isDuty: sql`excluded.is_duty`,
      // Привязка набора к профессии приказа и подпись источника — тоже обновляются:
      // без них набор «прирос» бы к старой профессии навсегда.
      occupationId: sql`excluded.occupation_id`,
      sourceKind: sql`excluded.source_kind`,
      sourceLabel: sql`excluded.source_label`,
      kind: sql`excluded.kind`,
      validFrom: sql`excluded.valid_from`,
      validTo: sql`excluded.valid_to`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_issue_cards.length > 0) {
    emitApply(SyncTableName.PpeIssueCards, groups.ppe_issue_cards.length);
    await upsertPulledRowsInChunks(db, ppeIssueCards, groups.ppe_issue_cards, ppeIssueCards.id, {
      employeeId: sql`excluded.employee_id`,
      kind: sql`excluded.kind`,
      openedAt: sql`excluded.opened_at`,
      closedAt: sql`excluded.closed_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_norm_lines.length > 0) {
    emitApply(SyncTableName.PpeNormLines, groups.ppe_norm_lines.length);
    await upsertPulledRowsInChunks(db, ppeNormLines, groups.ppe_norm_lines, ppeNormLines.id, {
      normSetId: sql`excluded.norm_set_id`,
      nomenclatureId: sql`excluded.nomenclature_id`,
      qty: sql`excluded.qty`,
      wearMonths: sql`excluded.wear_months`,
      // Вид нормы едет в парк вместе со строкой: годовая норма без срока и норма
      // «до износа» — разные правила, и без вида клиент не отличит их.
      wearKind: sql`excluded.wear_kind`,
      unit: sql`excluded.unit`,
      specId: sql`excluded.spec_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_card_norms.length > 0) {
    emitApply(SyncTableName.PpeCardNorms, groups.ppe_card_norms.length);
    await upsertPulledRowsInChunks(db, ppeCardNorms, groups.ppe_card_norms, ppeCardNorms.id, {
      cardId: sql`excluded.card_id`,
      normSetId: sql`excluded.norm_set_id`,
      assignedAt: sql`excluded.assigned_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_issue_entries.length > 0) {
    emitApply(SyncTableName.PpeIssueEntries, groups.ppe_issue_entries.length);
    await upsertPulledRowsInChunks(db, ppeIssueEntries, groups.ppe_issue_entries, ppeIssueEntries.id, {
      cardId: sql`excluded.card_id`,
      nomenclatureId: sql`excluded.nomenclature_id`,
      qty: sql`excluded.qty`,
      issuedAt: sql`excluded.issued_at`,
      documentId: sql`excluded.document_id`,
      returnedAt: sql`excluded.returned_at`,
      returnedBy: sql`excluded.returned_by`,
      wearPercent: sql`excluded.wear_percent`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Кладовщик (СИЗ), фаза 2: шапки раньше строк (группы раньше членов
  // и привязок, коллективы раньше строк распределения).
  if (groups.ppe_absences.length > 0) {
    emitApply(SyncTableName.PpeAbsences, groups.ppe_absences.length);
    await upsertPulledRowsInChunks(db, ppeAbsences, groups.ppe_absences, ppeAbsences.id, {
      employeeId: sql`excluded.employee_id`,
      fromMs: sql`excluded.from_ms`,
      toMs: sql`excluded.to_ms`,
      kind: sql`excluded.kind`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_groups.length > 0) {
    emitApply(SyncTableName.PpeGroups, groups.ppe_groups.length);
    await upsertPulledRowsInChunks(db, ppeGroups, groups.ppe_groups, ppeGroups.id, {
      name: sql`excluded.name`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_group_members.length > 0) {
    emitApply(SyncTableName.PpeGroupMembers, groups.ppe_group_members.length);
    await upsertPulledRowsInChunks(db, ppeGroupMembers, groups.ppe_group_members, ppeGroupMembers.id, {
      groupId: sql`excluded.group_id`,
      employeeId: sql`excluded.employee_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_group_norms.length > 0) {
    emitApply(SyncTableName.PpeGroupNorms, groups.ppe_group_norms.length);
    await upsertPulledRowsInChunks(db, ppeGroupNorms, groups.ppe_group_norms, ppeGroupNorms.id, {
      groupId: sql`excluded.group_id`,
      normSetId: sql`excluded.norm_set_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_collectives.length > 0) {
    emitApply(SyncTableName.PpeCollectives, groups.ppe_collectives.length);
    await upsertPulledRowsInChunks(db, ppeCollectives, groups.ppe_collectives, ppeCollectives.id, {
      departmentId: sql`excluded.department_id`,
      warehouseId: sql`excluded.warehouse_id`,
      documentId: sql`excluded.document_id`,
      distributedAt: sql`excluded.distributed_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_collective_lines.length > 0) {
    emitApply(SyncTableName.PpeCollectiveLines, groups.ppe_collective_lines.length);
    await upsertPulledRowsInChunks(db, ppeCollectiveLines, groups.ppe_collective_lines, ppeCollectiveLines.id, {
      collectiveId: sql`excluded.collective_id`,
      employeeId: sql`excluded.employee_id`,
      nomenclatureId: sql`excluded.nomenclature_id`,
      qty: sql`excluded.qty`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Сотрудники СИЗ (PR-6): зеркало серверной двери, порядок не важен.
  if (groups.erp_employee_cards.length > 0) {
    emitApply(SyncTableName.ErpEmployeeCards, groups.erp_employee_cards.length);
    await upsertPulledRowsInChunks(db, erpEmployeeCards, groups.erp_employee_cards, erpEmployeeCards.id, {
      personnelNo: sql`excluded.personnel_no`,
      fullName: sql`excluded.full_name`,
      roleCode: sql`excluded.role_code`,
      isActive: sql`excluded.is_active`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.Employees].length > 0) {
    emitApply(SyncTableName.Employees, groups[SyncTableName.Employees].length);
    await upsertPulledRowsInChunks(db, employees, groups[SyncTableName.Employees], employees.id, {
      lastName: sql`excluded.last_name`,
      firstName: sql`excluded.first_name`,
      middleName: sql`excluded.middle_name`,
      fullName: sql`excluded.full_name`,
      role: sql`excluded.role`,
      employmentStatus: sql`excluded.employment_status`,
      birthDate: sql`excluded.birth_date`,
      hireDate: sql`excluded.hire_date`,
      terminationDate: sql`excluded.termination_date`,
      personnelNumber: sql`excluded.personnel_number`,
      workshopId: sql`excluded.workshop_id`,
      departmentId: sql`excluded.department_id`,
      categoryId: sql`excluded.category_id`,
      sectionId: sql`excluded.section_id`,
      ceh: sql`excluded.ceh`,
      attachmentsJson: sql`excluded.attachments_json`,
      transfersJson: sql`excluded.transfers_json`,
      ppeSizeClothes: sql`excluded.ppe_size_clothes`,
      ppeHeight: sql`excluded.ppe_height`,
      ppeSizeShoes: sql`excluded.ppe_size_shoes`,
      telegramLogin: sql`excluded.telegram_login`,
      maxLogin: sql`excluded.max_login`,
      mergedInto: sql`excluded.merged_into`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Личная карточка СИЗ (форма приложения №3) и шаблоны печатных форм: приезжали
  // в pull, но в реплику не писались. Карточка нужна выгрузке для 1С (подразделение,
  // должность, размеры), шаблон — запасным печать личной карточки, когда сервер
  // недоступен.
  if (groups.ppe_employee_cards.length > 0) {
    emitApply(SyncTableName.PpeEmployeeCards, groups.ppe_employee_cards.length);
    await upsertPulledRowsInChunks(db, ppeEmployeeCards, groups.ppe_employee_cards, ppeEmployeeCards.id, {
      employeeId: sql`excluded.employee_id`,
      fullName: sql`excluded.full_name`,
      lastName: sql`excluded.last_name`,
      firstName: sql`excluded.first_name`,
      middleName: sql`excluded.middle_name`,
      personnelNo: sql`excluded.personnel_no`,
      departmentId: sql`excluded.department_id`,
      departmentName: sql`excluded.department_name`,
      postTitle: sql`excluded.post_title`,
      occupationId: sql`excluded.occupation_id`,
      gender: sql`excluded.gender`,
      height: sql`excluded.height`,
      sizeClothes: sql`excluded.size_clothes`,
      sizeShoes: sql`excluded.size_shoes`,
      sizeGloves: sql`excluded.size_gloves`,
      sizeHeadgear: sql`excluded.size_headgear`,
      sizeRespirator: sql`excluded.size_respirator`,
      sizeOd: sql`excluded.size_od`,
      sizeHands: sql`excluded.size_hands`,
      hireDate: sql`excluded.hire_date`,
      positionChangedDate: sql`excluded.position_changed_date`,
      occupationNotes: sql`excluded.occupation_notes`,
      issuedBy: sql`excluded.issued_by`,
      preparedBy: sql`excluded.prepared_by`,
      preparedAt: sql`excluded.prepared_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.ppe_print_templates.length > 0) {
    emitApply(SyncTableName.PpePrintTemplates, groups.ppe_print_templates.length);
    await upsertPulledRowsInChunks(db, ppePrintTemplates, groups.ppe_print_templates, ppePrintTemplates.id, {
      ownerId: sql`excluded.owner_id`,
      formKey: sql`excluded.form_key`,
      name: sql`excluded.name`,
      layoutJson: sql`excluded.layout_json`,
      isDefault: sql`excluded.is_default`,
      updatedAt: sql`excluded.updated_at`,
      updatedBy: sql`excluded.updated_by`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Умолчания подписей (PR-5): порядок не важен, зависимостей нет.
  if (groups.signature_defaults.length > 0) {
    emitApply(SyncTableName.SignatureDefaults, groups.signature_defaults.length);
    await upsertPulledRowsInChunks(db, signatureDefaults, groups.signature_defaults, signatureDefaults.id, {
      fieldKey: sql`excluded.field_key`,
      employeeId: sql`excluded.employee_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Производственная программа (ПП): реплика плана. Строки плана идут после шапки —
  // жёсткой FK нет, но порядок «сначала программа, потом строки» читается честнее.
  if (groups.erp_production_programs.length > 0) {
    emitApply(SyncTableName.ErpProductionPrograms, groups.erp_production_programs.length);
    await upsertPulledRowsInChunks(db, erpProductionPrograms, groups.erp_production_programs, erpProductionPrograms.id, {
      periodStart: sql`excluded.period_start`,
      periodEnd: sql`excluded.period_end`,
      shop: sql`excluded.shop`,
      workshopId: sql`excluded.workshop_id`,
      title: sql`excluded.title`,
      status: sql`excluded.status`,
      signatureSlots: sql`excluded.signature_slots`,
      signatureTemplateId: sql`excluded.signature_template_id`,
      // Фото и документы программы: перечень файлов едет в реплику вместе с
      // шапкой — без него вкладка «Фото и документы» на чужом компьютере была
      // бы пустой (класс M265: колонка есть, а pull её не заполняет).
      attachments: sql`excluded.attachments`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }
  if (groups.erp_production_program_rows.length > 0) {
    emitApply(SyncTableName.ErpProductionProgramRows, groups.erp_production_program_rows.length);
    await upsertPulledRowsInChunks(db, erpProductionProgramRows, groups.erp_production_program_rows, erpProductionProgramRows.id, {
      programId: sql`excluded.program_id`,
      orderNo: sql`excluded.order_no`,
      contractId: sql`excluded.contract_id`,
      groupLabel: sql`excluded.group_label`,
      contractKind: sql`excluded.contract_kind`,
      engineId: sql`excluded.engine_id`,
      engineMark: sql`excluded.engine_mark`,
      engineNumber: sql`excluded.engine_number`,
      // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13.
      nomenclatureId: sql`excluded.nomenclature_id`,
      nomenclatureName: sql`excluded.nomenclature_name`,
      // Карточка изделия — заказ владельца 09.12.2026.
      productId: sql`excluded.product_id`,
      productName: sql`excluded.product_name`,
      productNumber: sql`excluded.product_number`,
      state: sql`excluded.state`,
      shippingPlanAt: sql`excluded.shipping_plan_at`,
      factors: sql`excluded.factors`,
      note: sql`excluded.note`,
      operatorNote: sql`excluded.operator_note`,
      carriedFrom: sql`excluded.carried_from`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.directory_engine_brands.length > 0) {
    emitApply(SyncTableName.DirectoryEngineBrands, groups.directory_engine_brands.length);
    await upsertPulledRowsInChunks(db, directoryEngineBrands, groups.directory_engine_brands, directoryEngineBrands.id, {
      name: sql`excluded.name`,
      isActive: sql`excluded.is_active`,
      metadataJson: sql`excluded.metadata_json`,
      deprecatedAt: sql`excluded.deprecated_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryServices].length > 0) {
    emitApply(SyncTableName.DirectoryServices, groups[SyncTableName.DirectoryServices].length);
    await upsertPulledRowsInChunks(db, directoryServices, groups[SyncTableName.DirectoryServices], directoryServices.id, {
      name: sql`excluded.name`,
      isActive: sql`excluded.is_active`,
      metadataJson: sql`excluded.metadata_json`,
      deprecatedAt: sql`excluded.deprecated_at`,
      description: sql`excluded.description`,
      unit: sql`excluded.unit`,
      price: sql`excluded.price`,
      engineBrandIdsJson: sql`excluded.engine_brand_ids_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryNomenclatureGroups].length > 0) {
    emitApply(SyncTableName.DirectoryNomenclatureGroups, groups[SyncTableName.DirectoryNomenclatureGroups].length);
    await upsertPulledRowsInChunks(db, directoryNomenclatureGroups, groups[SyncTableName.DirectoryNomenclatureGroups], directoryNomenclatureGroups.id, {
      name: sql`excluded.name`,
      kind: sql`excluded.kind`,
      isActive: sql`excluded.is_active`,
      metadataJson: sql`excluded.metadata_json`,
      deprecatedAt: sql`excluded.deprecated_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryUnits].length > 0) {
    emitApply(SyncTableName.DirectoryUnits, groups[SyncTableName.DirectoryUnits].length);
    await upsertPulledRowsInChunks(db, directoryUnits, groups[SyncTableName.DirectoryUnits], directoryUnits.id, {
      name: sql`excluded.name`,
      shortCode: sql`excluded.short_code`,
      isActive: sql`excluded.is_active`,
      metadataJson: sql`excluded.metadata_json`,
      deprecatedAt: sql`excluded.deprecated_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryStockWriteOffReasons].length > 0) {
    emitApply(SyncTableName.DirectoryStockWriteOffReasons, groups[SyncTableName.DirectoryStockWriteOffReasons].length);
    await upsertPulledRowsInChunks(db, directoryStockWriteOffReasons, groups[SyncTableName.DirectoryStockWriteOffReasons], directoryStockWriteOffReasons.id, {
      name: sql`excluded.name`,
      code: sql`excluded.code`,
      reasonClass: sql`excluded.reason_class`,
      isActive: sql`excluded.is_active`,
      metadataJson: sql`excluded.metadata_json`,
      deprecatedAt: sql`excluded.deprecated_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryToolProperties].length > 0) {
    emitApply(SyncTableName.DirectoryToolProperties, groups[SyncTableName.DirectoryToolProperties].length);
    await upsertPulledRowsInChunks(db, directoryToolProperties, groups[SyncTableName.DirectoryToolProperties], directoryToolProperties.id, {
      name: sql`excluded.name`,
      params: sql`excluded.params`,
      isActive: sql`excluded.is_active`,
      metadataJson: sql`excluded.metadata_json`,
      deprecatedAt: sql`excluded.deprecated_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryCategories].length > 0) {
    emitApply(SyncTableName.DirectoryCategories, groups[SyncTableName.DirectoryCategories].length);
    await upsertPulledRowsInChunks(db, directoryCategories, groups[SyncTableName.DirectoryCategories], directoryCategories.id, {
      name: sql`excluded.name`,
      parentId: sql`excluded.parent_id`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryPositions].length > 0) {
    emitApply(SyncTableName.DirectoryPositions, groups[SyncTableName.DirectoryPositions].length);
    await upsertPulledRowsInChunks(db, directoryPositions, groups[SyncTableName.DirectoryPositions], directoryPositions.id, {
      name: sql`excluded.name`,
      category: sql`excluded.category`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.DirectoryDepartments].length > 0) {
    emitApply(SyncTableName.DirectoryDepartments, groups[SyncTableName.DirectoryDepartments].length);
    await upsertPulledRowsInChunks(db, directoryDepartments, groups[SyncTableName.DirectoryDepartments], directoryDepartments.id, {
      name: sql`excluded.name`,
      code: sql`excluded.code`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.UiScreens].length > 0) {
    emitApply(SyncTableName.UiScreens, groups[SyncTableName.UiScreens].length);
    await upsertPulledRowsInChunks(db, uiScreens, groups[SyncTableName.UiScreens], uiScreens.id, {
      name: sql`excluded.name`,
      sectionId: sql`excluded.section_id`,
      specJson: sql`excluded.spec_json`,
      createdBy: sql`excluded.created_by`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.ErpToolInstances].length > 0) {
    emitApply(SyncTableName.ErpToolInstances, groups[SyncTableName.ErpToolInstances].length);
    await upsertPulledRowsInChunks(db, erpToolInstances, groups[SyncTableName.ErpToolInstances], erpToolInstances.id, {
      name: sql`excluded.name`,
      toolNumber: sql`excluded.tool_number`,
      serialNumber: sql`excluded.serial_number`,
      description: sql`excluded.description`,
      nomenclatureId: sql`excluded.nomenclature_id`,
      departmentId: sql`excluded.department_id`,
      receivedAt: sql`excluded.received_at`,
      retiredAt: sql`excluded.retired_at`,
      retireReason: sql`excluded.retire_reason`,
      propertiesJson: sql`excluded.properties_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Рекламации двигателя: очередь заездов по рекламации. Реплика — server-write:
  // ведёт серверная дверь, клиент читает и правит на вкладке «Рекламация».
  if (groups.erp_engine_reclamations.length > 0) {
    emitApply(SyncTableName.ErpEngineReclamations, groups.erp_engine_reclamations.length);
    await upsertPulledRowsInChunks(db, erpEngineReclamations, groups.erp_engine_reclamations, erpEngineReclamations.id, {
      engineId: sql`excluded.engine_id`,
      queueNo: sql`excluded.queue_no`,
      acceptedAt: sql`excluded.accepted_at`,
      shippedAt: sql`excluded.shipped_at`,
      contractId: sql`excluded.contract_id`,
      customerId: sql`excluded.customer_id`,
      arrivalInvoice: sql`excluded.arrival_invoice`,
      shipmentInvoice: sql`excluded.shipment_invoice`,
      customerReason: sql`excluded.customer_reason`,
      actualDefect: sql`excluded.actual_defect`,
      defectNature: sql`excluded.defect_nature`,
      actNumber: sql`excluded.act_number`,
      actDate: sql`excluded.act_date`,
      comment: sql`excluded.comment`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Реестр заездов двигателя: один заезд — одна карточка списка. Реплика — server-write:
  // строки ведут триггеры на сервере, клиент только читает.
  if (groups.erp_engine_visits.length > 0) {
    emitApply(SyncTableName.ErpEngineVisits, groups.erp_engine_visits.length);
    await upsertPulledRowsInChunks(db, erpEngineVisits, groups.erp_engine_visits, erpEngineVisits.id, {
      engineId: sql`excluded.engine_id`,
      kind: sql`excluded.kind`,
      seq: sql`excluded.seq`,
      engineNumber: sql`excluded.engine_number`,
      engineBrand: sql`excluded.engine_brand`,
      arrivalDate: sql`excluded.arrival_date`,
      shippingDate: sql`excluded.shipping_date`,
      contractId: sql`excluded.contract_id`,
      customerId: sql`excluded.customer_id`,
      arrivalInvoice: sql`excluded.arrival_invoice`,
      shipmentInvoice: sql`excluded.shipment_invoice`,
      source: sql`excluded.source`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Экземпляры деталей (этап B): реплика server-write (серверная дверь/публикатор).
  if (groups.erp_part_instances.length > 0) {
    emitApply(SyncTableName.ErpPartInstances, groups.erp_part_instances.length);
    await upsertPulledRowsInChunks(db, erpPartInstances, groups.erp_part_instances, erpPartInstances.id, {
      nomenclatureId: sql`excluded.nomenclature_id`,
      serialNumber: sql`excluded.serial_number`,
      partId: sql`excluded.part_id`,
      partLabel: sql`excluded.part_label`,
      sourceVisitId: sql`excluded.source_visit_id`,
      sourceEngineEntityId: sql`excluded.source_engine_entity_id`,
      lotId: sql`excluded.lot_id`,
      classification: sql`excluded.classification`,
      status: sql`excluded.status`,
      location: sql`excluded.location`,
      createdBy: sql`excluded.created_by`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }
  if (groups.erp_part_instance_events.length > 0) {
    emitApply(SyncTableName.ErpPartInstanceEvents, groups.erp_part_instance_events.length);
    await upsertPulledRowsInChunks(db, erpPartInstanceEvents, groups.erp_part_instance_events, erpPartInstanceEvents.id, {
      instanceId: sql`excluded.instance_id`,
      eventType: sql`excluded.event_type`,
      visitId: sql`excluded.visit_id`,
      engineEntityId: sql`excluded.engine_entity_id`,
      note: sql`excluded.note`,
      payloadJson: sql`excluded.payload_json`,
      createdBy: sql`excluded.created_by`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Детский и организационный модуль: карточки детей, мероприятия и журнал выдачи.
  // Реплика — server-write: ведёт серверная дверь, клиент читает.
  if (groups.erp_employee_children.length > 0) {
    emitApply(SyncTableName.ErpEmployeeChildren, groups.erp_employee_children.length);
    await upsertPulledRowsInChunks(db, erpEmployeeChildren, groups.erp_employee_children, erpEmployeeChildren.id, {
      employeeId: sql`excluded.employee_id`,
      fullName: sql`excluded.full_name`,
      birthDate: sql`excluded.birth_date`,
      gender: sql`excluded.gender`,
      tagsJson: sql`excluded.tags_json`,
      note: sql`excluded.note`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }
  if (groups.erp_org_events.length > 0) {
    emitApply(SyncTableName.ErpOrgEvents, groups.erp_org_events.length);
    await upsertPulledRowsInChunks(db, erpOrgEvents, groups.erp_org_events, erpOrgEvents.id, {
      title: sql`excluded.title`,
      kind: sql`excluded.kind`,
      eventDate: sql`excluded.event_date`,
      description: sql`excluded.description`,
      selectionsJson: sql`excluded.selections_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }
  if (groups.erp_gift_records.length > 0) {
    emitApply(SyncTableName.ErpGiftRecords, groups.erp_gift_records.length);
    await upsertPulledRowsInChunks(db, erpGiftRecords, groups.erp_gift_records, erpGiftRecords.id, {
      eventId: sql`excluded.event_id`,
      recipientKind: sql`excluded.recipient_kind`,
      recipientEmployeeId: sql`excluded.recipient_employee_id`,
      recipientChildId: sql`excluded.recipient_child_id`,
      kind: sql`excluded.kind`,
      title: sql`excluded.title`,
      place: sql`excluded.place`,
      givenAt: sql`excluded.given_at`,
      note: sql`excluded.note`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  // Строки списка деталей — после operations (родитель) — они применяются выше по файлу.
  if (groups.erp_engine_inventory_lines.length > 0) {
    emitApply(SyncTableName.ErpEngineInventoryLines, groups.erp_engine_inventory_lines.length);
    await upsertPulledRowsInChunks(db, erpEngineInventoryLines, groups.erp_engine_inventory_lines, erpEngineInventoryLines.id, {
      operationId: sql`excluded.operation_id`,
      engineEntityId: sql`excluded.engine_entity_id`,
      lineKey: sql`excluded.line_key`,
      sortOrder: sql`excluded.sort_order`,
      partId: sql`excluded.part_id`,
      brandManaged: sql`excluded.brand_managed`,
      partName: sql`excluded.part_name`,
      assemblyUnitNumber: sql`excluded.assembly_unit_number`,
      partNumber: sql`excluded.part_number`,
      stampedNumber: sql`excluded.stamped_number`,
      bomVariantGroup: sql`excluded.bom_variant_group`,
      quantity: sql`excluded.quantity`,
      present: sql`excluded.present`,
      actualQty: sql`excluded.actual_qty`,
      repairableQty: sql`excluded.repairable_qty`,
      scrapQty: sql`excluded.scrap_qty`,
      replaceQty: sql`excluded.replace_qty`,
      replenishmentBranch: sql`excluded.replenishment_branch`,
      scrapReason: sql`excluded.scrap_reason`,
      inCompletenessAct: sql`excluded.in_completeness_act`,
      inDefectAct: sql`excluded.in_defect_act`,
      inCompletenessActOverride: sql`excluded.in_completeness_act_override`,
      inDefectActOverride: sql`excluded.in_defect_act_override`,
      hasOwnNumber: sql`excluded.has_own_number`,
      hasOwnNumberOverride: sql`excluded.has_own_number_override`,
      selected: sql`excluded.selected`,
      photosJson: sql`excluded.photos_json`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups.user_presence.length > 0) {
    emitApply(SyncTableName.UserPresence, groups.user_presence.length);
    await upsertPulledRowsInChunks(db, userPresence, groups.user_presence, userPresence.id, {
      userId: sql`excluded.user_id`,
      lastActivityAt: sql`excluded.last_activity_at`,
      updatedAt: sql`excluded.updated_at`,
      lastServerSeq: sql`excluded.last_server_seq`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
    });
  }

  if (groups[SyncTableName.ErpEngineInstances].length > 0) {
    emitApply(SyncTableName.ErpEngineInstances, groups[SyncTableName.ErpEngineInstances].length);
    await upsertPulledRowsInChunks(
      db,
      erpEngineInstances,
      groups[SyncTableName.ErpEngineInstances],
      erpEngineInstances.id,
      {
        nomenclatureId: sql`excluded.nomenclature_id`,
        serialNumber: sql`excluded.serial_number`,
        contractId: sql`excluded.contract_id`,
        currentStatus: sql`excluded.current_status`,
        warehouseLocationId: sql`excluded.warehouse_location_id`,
        updatedAt: sql`excluded.updated_at`,
        lastServerSeq: sql`excluded.last_server_seq`,
        deletedAt: sql`excluded.deleted_at`,
        syncStatus: 'synced',
      },
    );
  }

  if (dedupWarehouseNomenclature.length > 0) {
    emitApplyRaw('erp_nomenclature', dedupWarehouseNomenclature.length);
    const nomSet: Record<string, unknown> = {
      code: sql`excluded.code`,
      sku: sql`excluded.sku`,
      name: sql`excluded.name`,
      itemType: sql`excluded.item_type`,
      category: sql`excluded.category`,
      directoryKind: sql`excluded.directory_kind`,
      directoryRefId: sql`excluded.directory_ref_id`,
      groupId: sql`excluded.group_id`,
      unitId: sql`excluded.unit_id`,
      barcode: sql`excluded.barcode`,
      minStock: sql`excluded.min_stock`,
      maxStock: sql`excluded.max_stock`,
      defaultBrandId: sql`excluded.default_brand_id`,
      isSerialTracked: sql`excluded.is_serial_tracked`,
      defaultWarehouseId: sql`excluded.default_warehouse_id`,
      specJson: sql`excluded.spec_json`,
      parentNomenclatureId: sql`excluded.parent_nomenclature_id`,
      isActive: sql`excluded.is_active`,
      lastServerSeq: sql`excluded.last_server_seq`,
      updatedAt: sql`excluded.updated_at`,
      deletedAt: sql`excluded.deleted_at`,
    };
    try {
      await upsertPulledRowsInChunks(db, erpNomenclature, dedupWarehouseNomenclature, erpNomenclature.id, nomSet);
    } catch (e) {
      if (/UNIQUE.*code|code.*UNIQUE/i.test(String(e))) {
        logSync(`pull erp_nomenclature code dedup fallback: batch upsert hit UNIQUE, retrying row-by-row count=${dedupWarehouseNomenclature.length}`);
        let ok = 0;
        for (const row of dedupWarehouseNomenclature) {
          try {
            await upsertPulledRowsInChunks(db, erpNomenclature, [row], erpNomenclature.id, nomSet);
            ok += 1;
          } catch (rowErr) {
            if (/UNIQUE.*code|code.*UNIQUE/i.test(String(rowErr))) {
              logSync(`pull erp_nomenclature skip duplicate code="${String(row.code ?? '')}" id=${String(row.id ?? '')}`);
            } else {
              throw rowErr;
            }
          }
        }
        logSync(`pull erp_nomenclature code dedup fallback done: ok=${ok} skipped=${dedupWarehouseNomenclature.length - ok}`);
      } else {
        throw e;
      }
    }
    await maybeYieldAfterBatch(dedupWarehouseNomenclature.length);
  }

  const bomRows = groups[SyncTableName.ErpEngineAssemblyBom];
  if (bomRows.length > 0) {
    emitApplyRaw(SyncTableName.ErpEngineAssemblyBom, bomRows.length);
    await upsertPulledRowsInChunks(db, erpEngineAssemblyBom, bomRows, erpEngineAssemblyBom.id, {
      name: sql`excluded.name`,
      engineNomenclatureId: sql`excluded.engine_nomenclature_id`,
      version: sql`excluded.version`,
      status: sql`excluded.status`,
      isDefault: sql`excluded.is_default`,
      defaultVariantKey: sql`excluded.default_variant_key`,
      executionProfileJson: sql`excluded.execution_profile_json`,
      notes: sql`excluded.notes`,
      updatedAt: sql`excluded.updated_at`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
      lastServerSeq: sql`excluded.last_server_seq`,
    });
    await maybeYieldAfterBatch(bomRows.length);
  }

  const bomLineRows = groups[SyncTableName.ErpEngineAssemblyBomLines];
  if (bomLineRows.length > 0) {
    emitApplyRaw(SyncTableName.ErpEngineAssemblyBomLines, bomLineRows.length);
    await upsertPulledRowsInChunks(db, erpEngineAssemblyBomLines, bomLineRows, erpEngineAssemblyBomLines.id, {
      bomId: sql`excluded.bom_id`,
      componentNomenclatureId: sql`excluded.component_nomenclature_id`,
      componentType: sql`excluded.component_type`,
      qtyPerUnit: sql`excluded.qty_per_unit`,
      variantGroup: sql`excluded.variant_group`,
      isRequired: sql`excluded.is_required`,
      priority: sql`excluded.priority`,
      notes: sql`excluded.notes`,
      positionKey: sql`excluded.position_key`,
      positionLabel: sql`excluded.position_label`,
      isDefaultOption: sql`excluded.is_default_option`,
      updatedAt: sql`excluded.updated_at`,
      deletedAt: sql`excluded.deleted_at`,
      syncStatus: 'synced',
      lastServerSeq: sql`excluded.last_server_seq`,
    });
    await maybeYieldAfterBatch(bomLineRows.length);
  }

  const bomBrandLinkRows = groups[SyncTableName.ErpEngineAssemblyBomBrandLinks];
  if (bomBrandLinkRows.length > 0) {
    emitApplyRaw(SyncTableName.ErpEngineAssemblyBomBrandLinks, bomBrandLinkRows.length);
    await upsertPulledRowsInChunks(
      db,
      erpEngineAssemblyBomBrandLinks,
      bomBrandLinkRows,
      erpEngineAssemblyBomBrandLinks.id,
      {
        bomId: sql`excluded.bom_id`,
        engineBrandId: sql`excluded.engine_brand_id`,
        isPrimary: sql`excluded.is_primary`,
        isDefaultForBrand: sql`excluded.is_default_for_brand`,
        updatedAt: sql`excluded.updated_at`,
        deletedAt: sql`excluded.deleted_at`,
        syncStatus: 'synced',
        lastServerSeq: sql`excluded.last_server_seq`,
      },
    );
    await maybeYieldAfterBatch(bomBrandLinkRows.length);
  }

  if (dedupWarehouseBalances.length > 0) {
    emitApplyRaw('erp_reg_stock_balance', dedupWarehouseBalances.length);
    await upsertPulledRowsInChunks(db, erpRegStockBalance, dedupWarehouseBalances, erpRegStockBalance.id, {
      nomenclatureId: sql`excluded.nomenclature_id`,
      partCardId: sql`excluded.part_card_id`,
      warehouseId: sql`excluded.warehouse_id`,
      warehouseLocationId: sql`excluded.warehouse_location_id`,
      qty: sql`excluded.qty`,
      reservedQty: sql`excluded.reserved_qty`,
      updatedAt: sql`excluded.updated_at`,
    });
    await maybeYieldAfterBatch(dedupWarehouseBalances.length);
  }

  if (dedupWarehouseMovements.length > 0) {
    emitApplyRaw('erp_reg_stock_movements', dedupWarehouseMovements.length);
    await upsertPulledRowsInChunks(db, erpRegStockMovements, dedupWarehouseMovements, erpRegStockMovements.id, {
      nomenclatureId: sql`excluded.nomenclature_id`,
      warehouseId: sql`excluded.warehouse_id`,
      warehouseLocationId: sql`excluded.warehouse_location_id`,
      documentHeaderId: sql`excluded.document_header_id`,
      movementType: sql`excluded.movement_type`,
      qty: sql`excluded.qty`,
      direction: sql`excluded.direction`,
      counterpartyId: sql`excluded.counterparty_id`,
      reason: sql`excluded.reason`,
      performedAt: sql`excluded.performed_at`,
      performedBy: sql`excluded.performed_by`,
      createdAt: sql`excluded.created_at`,
    });
    await maybeYieldAfterBatch(dedupWarehouseMovements.length);
  }

  // Обновим время локального состояния (для диагностики) один раз на пачку.
  await setSyncStateNumber(db, SettingsKey.LastAppliedAt, ts);

  if (changes.length >= 500) {
    const doneAt = nowMs();
    logSync(
      `apply breakdown rows=${changes.length} totalMs=${doneAt - applyStartedAt} parseMs=${parseDoneAt - applyStartedAt} remapMs=${remapDoneAt - parseDoneAt} dedupLookupMs=${dedupDoneAt - remapDoneAt} upsertMs=${doneAt - dedupDoneAt}`,
    );
  }

  return { unknownTables: Array.from(unknownTables.keys()), changedTables };
}

function normalizeApiBaseUrl(raw: string): string {
  return String(raw ?? '').trim().replace(/\/+$/, '');
}

// isNotFoundSyncError: Moved to sync/errorRecovery.ts

async function probeServerHealth(baseUrl: string): Promise<boolean> {
  const safeBase = normalizeApiBaseUrl(baseUrl);
  if (!safeBase) return false;
  const healthUrl = `${safeBase}/health`;
  try {
    const res = await fetchWithRetry(
      healthUrl,
      { method: 'GET' },
      { attempts: 2, timeoutMs: 6000, backoffMs: 400, maxBackoffMs: 1500, jitterMs: 150, allowOffline: true },
    );
    if (!res.ok) return false;
    const json = (await res.json().catch(() => null)) as any;
    if (json && (json.ok === true || json.version || json.buildDate)) return true;
    return res.ok;
  } catch {
    return false;
  }
}

function apiBaseCandidates(baseUrl: string): string[] {
  const base = normalizeApiBaseUrl(baseUrl);
  if (!base) return [];
  const candidates = new Set<string>();
  candidates.add(base);
  if (base.endsWith('/api')) {
    candidates.add(base.replace(/\/api$/, ''));
  } else {
    candidates.add(`${base}/api`);
  }
  if (base.endsWith('/api/v1')) {
    candidates.add(base.replace(/\/api\/v1$/, ''));
  } else {
    candidates.add(`${base}/api/v1`);
  }
  return Array.from(candidates);
}

async function tryRecoverApiBaseUrl(db: BetterSQLite3Database, current: string): Promise<string | null> {
  const candidates = apiBaseCandidates(current);
  for (const candidate of candidates) {
    if (candidate === current) continue;
    const ok = await probeServerHealth(candidate);
    if (!ok) continue;
    await settingsSetString(db, SettingsKey.ApiBaseUrl, candidate).catch(() => {});
    logSync(`sync auto-fix apiBaseUrl=${candidate}`);
    return candidate;
  }
  return null;
}

// Android-порт (у него нет ни файловой БД в userData, ни app.relaunch-семантики
// Electron) подменяет весь reset-флоу целиком; десктопная ветка ниже не меняется.
let resetLocalDatabaseOverride:
  | ((db: BetterSQLite3Database, reason: string) => Promise<{ ok: true } | { ok: false; error: string }>)
  | null = null;

export function setResetLocalDatabaseImpl(impl: typeof resetLocalDatabaseOverride): void {
  resetLocalDatabaseOverride = impl;
}

// ===== Pending export / replay =====
// A local DB reset (rebuild, deep repair) used to silently destroy rows the
// operator had written but not yet pushed. Before deleting anything we dump the
// pending packs (already in wire/sync-row shape via collectPending) to a JSON
// file OUTSIDE the DB; after the next successful sync on the fresh DB the rows
// are replayed as sync_status='pending' (LWW by updated_at) and pushed normally.

const PENDING_EXPORT_KEEP = 5;

function pendingExportDir(): string {
  return getSyncHost().userDataPath();
}

async function listPendingExportFiles(): Promise<string[]> {
  try {
    const names = await readdir(pendingExportDir());
    return names.filter((n) => n.startsWith(PENDING_EXPORT_PREFIX) && n.endsWith(PENDING_EXPORT_SUFFIX)).sort();
  } catch {
    return [];
  }
}

export async function exportPendingRowsToDisk(
  db: BetterSQLite3Database,
  reason?: string,
): Promise<{ ok: boolean; file: string | null; rows: number }> {
  try {
    const packs = await collectPending(db);
    // Ответы локального звена в обычный push не берутся (они уходят отдельной
    // операцией — sync/clientAnswer.ts), но в выгрузку перед полным pull
    // ОБЯЗАНЫ попасть: пересборка реплики чистит таблицы, и неотправленный
    // ответ оператора иначе исчезнет вместе с ними.
    const pendingAnswerRows = await db
      .select()
      .from(aiChatRequests)
      .where(eq(aiChatRequests.syncStatus, 'pending'))
      .limit(CLIENT_ANSWER_BATCH_LIMIT);
    const answerPackRows = selectClientAnswerRows(pendingAnswerRows as any[]).map((row) =>
      toSyncRow(SyncTableName.AiChatRequests, row),
    );
    if (answerPackRows.length > 0) {
      packs.push({ table: SyncTableName.AiChatRequests, rows: answerPackRows as any });
    }
    const total = packs.reduce((acc, p) => acc + (p.rows as unknown[]).length, 0);
    if (total === 0) return { ok: true, file: null, rows: 0 };
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(pendingExportDir(), `${PENDING_EXPORT_PREFIX}${ts}.json`);
    // Причина выгрузки едет в сам файл: без неё по остатку непонятно, что вызвало
    // пересборку базы, а оператор с администратором смотрят файл именно из-за этого.
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        exportedAt: nowMs(),
        appVersion: getSyncHost().appVersion(),
        ...(reason ? { reason } : {}),
        packs,
      }),
      'utf8',
    );
    const names = await listPendingExportFiles();
    // Чистка не трогает выгрузки, которые реплей не смог вернуть в базу: в них лежат
    // неотправленные данные оператора, которых больше нигде нет.
    const kept = await readKeptExportFiles(pendingExportDir());
    const stale = names.filter((n) => !kept.includes(n)).slice(0, Math.max(0, names.length - PENDING_EXPORT_KEEP));
    for (const name of stale) {
      await rm(join(pendingExportDir(), name), { force: true }).catch(() => {});
    }
    logSync(`pending export saved rows=${total} file=${file}`);
    return { ok: true, file, rows: total };
  } catch (e) {
    logSync(`pending export failed: ${String(e)}`);
    return { ok: false, file: null, rows: 0 };
  }
}

function toSqlValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
}

export async function replayPendingExports(db: BetterSQLite3Database, apiBaseUrl?: string): Promise<void> {
  const names = await listPendingExportFiles();
  if (names.length === 0) return;
  const sqlite = getSqlExecutor();
  if (!sqlite) return;
  const knownTables = new Set<string>(Object.values(SyncTableName));
  for (const name of names) {
    const file = join(pendingExportDir(), name);
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as {
        packs?: Array<{ table: string; rows: Array<Record<string, unknown>> }>;
      } | null;
      const packs = Array.isArray(parsed?.packs) ? parsed.packs : [];
      let restored = 0;
      let skippedOlder = 0;
      let failed = 0;
      for (const pack of packs) {
        const table = String(pack?.table ?? '');
        const rows = Array.isArray(pack?.rows) ? pack.rows : [];
        if (!knownTables.has(table)) {
          failed += rows.length;
          continue;
        }
        const info = await getLocalTableInfo(sqlite, table);
        const localCols = new Set((info ?? []).map((c) => c.name));
        if (localCols.size === 0) {
          failed += rows.length;
          continue;
        }
        for (const row of rows) {
          const id = String((row as { id?: unknown })?.id ?? '').trim();
          if (!id) {
            failed += 1;
            continue;
          }
          try {
            const existing = await sqlite.get<{ updated_at?: number }>(
              `SELECT updated_at FROM ${quoteIdent(table)} WHERE id = ?`,
              [id],
            );
            const rowUpdated = Number((row as { updated_at?: unknown }).updated_at ?? 0);
            if (existing && Number(existing.updated_at ?? 0) >= rowUpdated) {
              // LWW: the local/server copy is at least as new — the export is stale.
              skippedOlder += 1;
              continue;
            }
            const cols = Object.keys(row).filter((k) => k !== 'sync_status' && localCols.has(k));
            if (!cols.includes('id')) {
              failed += 1;
              continue;
            }
            const withStatus = localCols.has('sync_status') ? [...cols, 'sync_status'] : cols;
            const values = cols.map((k) => toSqlValue((row as Record<string, unknown>)[k]));
            if (withStatus.length > cols.length) values.push('pending');
            await sqlite.run(
              `INSERT OR REPLACE INTO ${quoteIdent(table)} (${withStatus.map(quoteIdent).join(', ')}) VALUES (${withStatus
                .map(() => '?')
                .join(', ')})`,
              values,
            );
            restored += 1;
          } catch {
            failed += 1;
          }
        }
      }
      if (failed === 0) {
        await rm(file, { force: true }).catch(() => {});
        await unmarkExportFileKept(pendingExportDir(), name).catch(() => {});
        logSync(`pending replay done restored=${restored} skippedOlder=${skippedOlder} file=${name}`);
      } else {
        // Keep the file: rows that no longer fit the schema wait for a client
        // version that can replay them; the admin sees it in diagnostics.
        // Файл помечается «непригодным»: чистка по числу файлов его не удалит —
        // в нём единственная копия неотправленных данных оператора.
        await markExportFileKept(pendingExportDir(), name).catch(() => {});
        logSync(`pending replay partial restored=${restored} skippedOlder=${skippedOlder} failed=${failed} file kept: ${name}`);
        if (apiBaseUrl) {
          void logMessage(db, apiBaseUrl, 'error', `pending replay partial: ${failed} rows not restored (${name})`, {
            component: 'sync',
            action: 'pending_replay',
            critical: true,
          }).catch(() => {});
        }
      }
    } catch (e) {
      logSync(`pending replay failed file=${name}: ${String(e)}`);
    }
  }
}

/**
 * Сообщить администратору: неотправленные строки оператора после пересборки БД
 * остались ТОЛЬКО в файле экспорта.
 *
 * Почему это нужно отдельно: пересборка локальной базы удаляет и базу, и её копию в
 * очереди — на сервере этих строк тоже нет (они туда не доехали). Единственная копия —
 * `pending-export-*.json` в userData. Если про это не сказать, файл quietly лежит, а
 * оператор смотрит на пустую программу и думает, что данные пропали.
 *
 * В сообщение идут ТОЛЬКО цифры и имя файла — значений строк (персональные данные) там
 * нет: по тем же правилам, что и в остальных диагностических сообщениях синка.
 */
async function reportUnsentRowsMovedToExport(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  reason: string,
): Promise<void> {
  try {
    const names = await listPendingExportFiles();
    const latest = names[names.length - 1] ?? null;
    let rows = 0;
    if (latest) {
      const parsed = JSON.parse(await readFile(join(pendingExportDir(), latest), 'utf8')) as {
        packs?: Array<{ rows?: unknown[] }>;
      } | null;
      rows = (parsed?.packs ?? []).reduce((acc, p) => acc + (Array.isArray(p?.rows) ? p.rows.length : 0), 0);
    }
    logSync(`local db rebuilt: unsent rows moved to export file rows=${rows} file=${latest ?? 'none'} reason=${reason}`);
    if (!apiBaseUrl) return;
    await logMessage(
      db,
      apiBaseUrl,
      'error',
      `local database rebuilt (${reason}): ${rows} unsent row(s) now live only in the export file — the administrator must collect it`,
      {
        component: 'sync',
        action: 'local_db_rebuild',
        critical: true,
        rows,
        file: latest,
        reason,
      },
    );
  } catch (e) {
    logSync(`unsent rows export report failed: ${formatError(e)}`);
  }
}

export async function resetLocalDatabase(db: BetterSQLite3Database, reason = 'ui') {
  if (resetLocalDatabaseOverride) return resetLocalDatabaseOverride(db, reason);
  try {
    logSync(`local db reset requested reason=${reason}`);
    // Dump unpushed rows BEFORE anything is deleted — they are replayed into the
    // fresh DB after its first successful sync. The reason travels with the file:
    // it tells the operator (and the admin) what caused the rebuild.
    await exportPendingRowsToDisk(db, reason).catch(() => ({ file: null, rows: 0 }));
    // The DB copy of the session dies with the file, but the sidecar survives:
    // a local rebuild is not a logout — the server-side tokens are still valid.
    await clearSyncSession(db, { includeSidecar: false }).catch(() => {});

    const sqlite = getSqliteHandle();
    if (sqlite) {
      try {
        sqlite.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // ignore
      }
      try {
        sqlite.close();
      } catch {
        // ignore
      }
    }

    const userData = getSyncHost().userDataPath();
    const dbPath = join(userData, 'matricarmz.sqlite');
    await rm(dbPath, { force: true });
    await rm(`${dbPath}-wal`, { force: true });
    await rm(`${dbPath}-shm`, { force: true });
    await rm(join(userData, 'ledger'), { recursive: true, force: true });
    await rm(join(userData, 'ledger-client-key.json'), { force: true });
    return { ok: true as const };
  } catch (e) {
    logSync(`local db reset failed: ${String(e)}`);
    return { ok: false as const, error: String(e) };
  }
}

export type SyncProgressEvent = {
  mode: 'incremental' | 'force_full_pull';
  state: 'start' | 'progress' | 'done' | 'error';
  startedAt: number;
  elapsedMs: number;
  estimateMs: number | null;
  etaMs: number | null;
  progress: number | null;
  stage?: 'prepare' | 'push' | 'pull' | 'apply' | 'ledger' | 'finalize';
  coreReady?: boolean;
  service?: 'schema' | 'diagnostics' | 'ledger' | 'sync';
  detail?: string;
  table?: string;
  counts?: {
    total?: number;
    batch?: number;
  };
  breakdown?: {
    entityTypes?: Record<string, number>;
  };
  pulled?: number;
  error?: string;
};

export type ServerWakeResult =
  | { ok: true; changed: boolean; serverLastSeq: number }
  | { ok: false; unsupported: boolean; status: number | null; error: string };

/** Запас к таймауту запроса поверх окна ожидания: ответ должен прийти раньше обрыва. */
const WAKE_SLACK_MS = 10_000;

/**
 * Ждущий запрос к серверу: «разбуди меня, когда журнал уйдёт выше моего курсора».
 *
 * Возвращается либо сразу (новости есть), либо по истечении окна с `changed: false` —
 * оба исхода штатные. `unsupported` означает сервер без этого маршрута (парк обновляется
 * не разом): вызывающий переходит на обычный интервал и больше не спрашивает.
 */
export async function waitForServerChanges(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  since: number,
  holdMs: number,
): Promise<ServerWakeResult> {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const sinceSeq = Math.max(0, Math.floor(Number(since) || 0));
  const url = `${base}/ledger/state/wait?since=${sinceSeq}&timeout_ms=${Math.floor(holdMs)}`;
  try {
    const res = await fetchAuthed(
      db,
      base,
      url,
      { method: 'GET' },
      { attempts: 1, timeoutMs: holdMs + WAKE_SLACK_MS, label: 'wake', quiet: true },
    );
    // 404 — сервер старее клиента: маршрута нет. 401/403 — не наше дело решать,
    // вернём как обычную ошибку: сессию чинит тот же fetchAuthed.
    if (res.status === 404 || res.status === 405) {
      return { ok: false, unsupported: true, status: res.status, error: `HTTP ${res.status}` };
    }
    if (!res.ok) return { ok: false, unsupported: false, status: res.status, error: `HTTP ${res.status}` };
    const json = (await res.json()) as { changed?: boolean; server_last_seq?: number };
    return { ok: true, changed: Boolean(json?.changed), serverLastSeq: Number(json?.server_last_seq ?? 0) || 0 };
  } catch (e) {
    return { ok: false, unsupported: false, status: null, error: formatError(e) };
  }
}

/**
 * Есть ли действующая сессия. Пробуждение спрашивает это ПЕРЕД тем, как идти в сеть:
 * пока оператор стоит на экране входа, ждущий запрос всё равно получит отказ, а стоить
 * будет запроса и паузы — после которой первая правка приезжала бы уже с задержкой
 * (поймано живым прогоном 18.09.2026: после входа доставка молчала до минуты).
 */
export async function hasActiveSession(db: BetterSQLite3Database): Promise<boolean> {
  const session = await readSyncSession(db).catch(() => null);
  return Boolean(session?.accessToken);
}

/** Курсор реплики: номер журнала, до которого клиент уже дочитал. */
export async function readLastPulledServerSeq(db: BetterSQLite3Database): Promise<number> {
  return await settingsGetNumber(db, SettingsKey.LastPulledServerSeq, 0);
}

/** Сколько локальных строк ждут отправки (`-1` — проба не выполнилась). */
export async function countPendingLocalChanges(): Promise<number> {
  const exec = getSqlExecutor();
  if (!exec) return -1;
  return await countPendingLocalRows(exec);
}

/** Потабличная разбивка пробы — только для диагностики медленного COUNT. */
export async function countPendingLocalChangesByTable(): Promise<Array<{ table: string; ms: number; n: number }>> {
  const exec = getSqlExecutor();
  if (!exec) return [];
  return await countPendingLocalRowsByTable(exec);
}

/**
 * Неотправленные строки, которые висят дольше порога («застряли»).
 *
 * `null` — проба не выполнилась (нет доступа к локальной БД): это «не знаю», а не «нет».
 */
export async function countStuckPendingLocalChanges(): Promise<StuckPendingProbe | null> {
  const exec = getSqlExecutor();
  if (!exec) return null;
  // Пока идёт пересборка реплики, push не идёт: строки, которые к её началу ещё были
  // «в пути» (не дожили до порога), ждут конца пересборки, а не застряли (инцидент
  // 02.12.2026, PC78 — промт КАРМАНА #675; PC79 — промт #687: правило «висела до
  // пересборки» было слишком грубым). Просроченные к началу пересборки остаются
  // застрявшими.
  const rebuildStartedAt = await readRebuildStartedAtExec(exec);
  return await countStuckPendingLocalRows(exec, { rebuildStartedAt });
}

export type RunSyncOptions = {
  fullPull?: {
    reason: 'force_full_pull';
    startedAt: number;
    estimateMs: number;
    onProgress?: (event: SyncProgressEvent) => void;
  };
  progress?: {
    mode: 'incremental';
    startedAt?: number;
    onProgress?: (event: SyncProgressEvent) => void;
  };
};

/**
 * Отправить снимок диагностики — «вне прогона синка».
 *
 * Снимок уходит и из локального сторожа (когда очередь застряла, а прогон
 * синка висит или упал) — иначе парк, который не проходит цикл синка, для
 * сервера выглядит здоровым: android-парк не прислал ни одного снимка
 * `scope='client'`, и автолечение очередь не видело (инцидент 25.11.2026).
 *
 * Троттлинг — внутри отправки (раз в 10 минут), отказ логируется на сервер.
 */
export async function sendDiagnosticsSnapshotNow(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  clientId: string,
  serverSeq?: number,
): Promise<void> {
  const seq = Number.isFinite(serverSeq) ? Number(serverSeq) : await readLastPulledServerSeq(db).catch(() => 0);
  await sendDiagnosticsSnapshotImpl(
    db,
    apiBaseUrl,
    clientId,
    seq,
    randomUUID(),
    async (dbArg, apiBaseUrlArg, urlArg, initArg, optsArg) =>
      fetchAuthed(dbArg, apiBaseUrlArg, urlArg, initArg, {
        attempts: Number(optsArg.attempts ?? 3),
        timeoutMs: Number(optsArg.timeoutMs ?? 60_000),
        label: optsArg.label === 'push' ? 'push' : 'pull',
      }),
    // Исполнитель сырого SQL: снимок должен видеть ВСЮ очередь машины, а не семь
    // перечисленных таблиц (промт КАРМАНА #1164, машина `COMPUTER`: застрявшие
    // строки `erp_contract_payment_slots` сервер не видел вообще).
    getSqlExecutor(),
  ).catch((e) => {
    logSync(`diagnostics snapshot failed err=${formatError(e)}`);
  });
}

export async function runSync(
  db: BetterSQLite3Database,
  clientId: string,
  apiBaseUrl: string,
  opts?: RunSyncOptions,
): Promise<SyncRunResult> {
  const syncRunId = randomUUID();
  const startedAt = nowMs();
  let currentApiBaseUrl = normalizeApiBaseUrl(apiBaseUrl);
  lastKnownApiBaseUrl = currentApiBaseUrl;
  let attemptedFix = false;
  const fullPull = opts?.fullPull ?? null;
  const progressMode: SyncProgressEvent['mode'] = fullPull ? 'force_full_pull' : 'incremental';
  const progressStartedAt = fullPull?.startedAt ?? opts?.progress?.startedAt ?? startedAt;
  const progressEstimateMs = fullPull ? fullPull.estimateMs : null;
  const progressEmitter = fullPull?.onProgress ?? opts?.progress?.onProgress;
  const emitSyncProgress = (state: SyncProgressEvent['state'], extra?: Partial<SyncProgressEvent>) => {
    if (!progressEmitter) return;
    const now = nowMs();
    const elapsedMs = Math.max(0, now - progressStartedAt);
    const estimateMs = Number.isFinite(progressEstimateMs) ? Math.max(0, Number(progressEstimateMs)) : null;
    const timedProgress = estimateMs && estimateMs > 0 ? Math.min(0.99, elapsedMs / estimateMs) : null;
    const progress = extra?.progress != null ? extra.progress : timedProgress;
    const etaMs = estimateMs && estimateMs > 0 ? Math.max(0, estimateMs - elapsedMs) : null;
    progressEmitter({
      mode: progressMode,
      state,
      startedAt: progressStartedAt,
      elapsedMs,
      estimateMs,
      etaMs,
      progress,
      ...extra,
    });
  };
  const emitStage = (
    stage: NonNullable<SyncProgressEvent['stage']>,
    detail?: string,
    extra?: Partial<SyncProgressEvent> & { service?: SyncProgressEvent['service'] },
  ) => {
    emitSyncProgress('progress', { ...(extra ?? {}), stage, ...(detail != null ? { detail } : {}) });
  };
  emitSyncProgress('start', {
    stage: 'prepare',
    service: 'sync',
    detail: fullPull ? 'подготовка полной синхронизации' : 'подготовка инкрементальной синхронизации',
    progress: fullPull ? 0 : null,
  });
  const logRecovery = (reason: string, extra?: Record<string, unknown>) => {
    const suffix = extra
      ? ` ${Object.entries(extra)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(' ')}`
      : '';
    logSync(`sync.recovery id=${syncRunId} reason=${reason}${suffix}`);
  };
  const summarizePackRowsDebug = (rows: unknown[]) => {
    const signatureCount = new Map<string, number>();
    const sample: string[] = [];
    let total = 0;
    for (const row of rows ?? []) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      total += 1;
      const candidates = [
        'operation_type',
        'code',
        'table_name',
        'entity_type_id',
        'type_id',
        'message_type',
        'status',
        'actor',
        'user_id',
        'owner_user_id',
        'note_id',
      ];
      let signature = 'unknown';
      for (const key of candidates) {
        const text = String(r[key] ?? '').trim();
        if (text) {
          signature = `${key}=${text}`;
          break;
        }
      }
      signatureCount.set(signature, (signatureCount.get(signature) ?? 0) + 1);
      if (sample.length < 12) {
        const id = String(r.id ?? '').trim() || '?';
        const fallback = String(r.code ?? r.status ?? r.table_name ?? '').trim();
        sample.push(`${id}:${signature}${fallback ? `:${fallback}` : ''}`);
      }
    }
    const top = Array.from(signatureCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([type, count]) => `${type}=${count}`)
      .join('|');
    return {
      total,
      signatures: top || 'n/a',
      sample: sample.join(','),
    };
  };
  const logInvalidPack = (
    reason: string,
    table: SyncTableName,
    packs: Array<{ table: SyncTableName; rows: unknown[] }>,
    useOperationsSummary = false,
  ) => {
    const pack = packs.find((p) => p.table === table);
    const rows = (pack?.rows ?? []) as Record<string, unknown>[];
    const summary = table === SyncTableName.Operations ? summarizeOperationsDebug(rows) : summarizePackRowsDebug(rows);
    logRecovery(reason, {
      total: summary.total,
    ...(useOperationsSummary && 'typeCount' in summary
      ? { operationTypes: (summary as { typeCount: string }).typeCount, sampleRows: summary.sample }
      : { signatures: (summary as { signatures: string }).signatures, sampleRows: summary.sample }),
    });
  };
  const summarizeOperationsDebug = (rows: unknown[]) => {
    const typeCount = new Map<string, number>();
    const sample: string[] = [];
    let total = 0;
    for (const row of rows ?? []) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      total += 1;
      const operationType = String(r.operation_type ?? '').trim() || 'unknown';
      typeCount.set(operationType, (typeCount.get(operationType) ?? 0) + 1);
      if (sample.length < 12) {
        const id = String(r.id ?? '').trim() || '?';
        const status = String(r.status ?? '').trim() || '?';
        sample.push(`${id}:${operationType}:${status}`);
      }
    }
    const top = Array.from(typeCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([type, count]) => `${type}=${count}`)
      .join('|');
    return {
      total,
      typeCount: top || 'n/a',
      sample: sample.join(','),
    };
  };
  logSync(`sync.run.start id=${syncRunId} clientId=${clientId} mode=${progressMode}`);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // База пересобрана в этом прогоне: файлы экспорта только что записаны, реплеить
    // их нельзя (базы уже нет) — и не надо (это те же самые строки, что только что
    // выгрузили).
    let dbRebuilt = false;
    // Реплей уже отработал в этом прогоне (успешный путь) — тогда в finally повторять
    // не нужно: файл экспорта удалён, а повторный реплей всё равно ничего не найдёт.
    let replayDone = false;
    let replayMs = 0;
    try {
      const session = await readSyncSession(db).catch(() => null);
      if (!session?.accessToken) {
        void logMessage(db, currentApiBaseUrl, 'warn', 'sync blocked: auth required', {
          component: 'sync',
          action: 'run',
          critical: true,
          clientId,
        });
        return { ok: false, pushed: 0, pulled: 0, serverCursor: 0, error: 'auth required: please login' };
      }

      emitStage('prepare', 'загрузка схемы синхронизации', { service: 'schema' });
      const schema = await fetchSyncSchemaSnapshot(db, currentApiBaseUrl).catch(() => null);
      const compatibility = await ensureClientSchemaCompatibleImpl(db, schema ?? null, { log: logSync }).catch((e) => ({
        // A thrown compat check is a transient condition (sqlite hiccup, IO) —
        // it must never destroy the local DB. Log and let the sync proceed.
        action: 'check_failed' as const,
        reason: `compat check failed: ${String(e)}`,
      }));
      if (compatibility.action === 'check_failed') {
        logSync(`schema compat check failed (transient), continuing: ${compatibility.reason ?? 'unknown'}`);
      } else if (compatibility.action === 'server_schema_changed') {
        // Server-side DDL changed. Absorb: alignSchemaWithServer + repair below
        // handle additive drift; a wipe would recreate the same client schema
        // while destroying unpushed work (pre-v3.5.0 fleet-wipe behaviour).
        logSync(`server schema changed, continuing without rebuild: ${compatibility.reason ?? ''}`);
      } else if (compatibility.action === 'rebuild') {
        // Rebuild remains only for a genuinely unusable local DB (version
        // downgrade, broken migration chain, failed migration step).
        logSync(`schema rebuild: ${compatibility.reason ?? 'unknown'}`);
        dbRebuilt = true;
        await resetLocalDatabase(db, 'schema_mismatch');
        // Неотправленные строки оператора после пересборки лежат ТОЛЬКО в файле
        // экспорта: базы больше нет, а на сервере их тоже нет. Администратор должен
        // узнать об этом сразу и с цифрами — иначе файл quietly лежит, пока машина
        // не приедет за ним сама (а она может не приехать никогда).
        await reportUnsentRowsMovedToExport(db, currentApiBaseUrl, compatibility.reason ?? 'unknown');
        scheduleAppRestartAfterDbReset('schema_mismatch');
        return {
          ok: false,
          pushed: 0,
          pulled: 0,
          serverCursor: 0,
          error: 'local database rebuilt for schema compatibility',
        };
      }
      emitStage('prepare', 'выравнивание справочников schema с сервером', { service: 'schema' });
      const alignResult = await alignSchemaWithServer(db, currentApiBaseUrl, { allowUnauthenticated: false });
      if (!alignResult.ok && alignResult.reason !== 'auth_required') {
        logSync(`schema align skipped reason=${alignResult.reason}`);
      }
      emitStage('prepare', 'проверка локальной базы', { service: 'schema' });
      const lastRepairAt = await settingsGetNumber(db, SettingsKey.SyncRepairLastRunAt, 0);
      const lastPulledSeq = await settingsGetNumber(db, SettingsKey.LastPulledServerSeq, 0);
      const shouldRepair =
        !!fullPull ||
        lastPulledSeq === 0 ||
        nowMs() - Number(lastRepairAt || 0) > 6 * 60 * 60_000;
      if (shouldRepair) {
        await repairLocalSyncTables(db, schema ?? null, currentApiBaseUrl).catch(() => {});
        await settingsSetNumber(db, SettingsKey.SyncRepairLastRunAt, nowMs()).catch(() => {});
      }

      logSync(`start clientId=${clientId} apiBaseUrl=${currentApiBaseUrl}`);
      emitStage('prepare', 'подготовка синхронизации', { service: 'sync' });
      const pullStatePage = async (table: string, cursorId: string | null, pageSize = FULL_STATE_PAGE_SIZE) => {
        // include_deleted=true — обязателен: полный pull в конце ставит курсор на
        // голову журнала, поэтому тумбстоун, не попавший в snapshot, становится
        // недостижим навсегда, а в реплике остаётся живая устаревшая строка.
        // См. sync/stateSnapshotQuery.ts (замер на стенде lane1, 25.11.2026).
        const query = buildStateSnapshotQueryParams(table, cursorId);
        query.set('limit', String(pageSize));
        const url = `${currentApiBaseUrl}/ledger/state/snapshot?${query.toString()}`;
        const res = await fetchAuthed(
          db,
          currentApiBaseUrl,
          url,
          { method: 'GET' },
          { attempts: 5, timeoutMs: PULL_TIMEOUT_MS, label: 'pull', retryOnStatuses: [502, 503, 504] },
        );
        if (!res.ok) {
          const body = await safeBodyText(res);
          // No clearSession here: authRefresh (via fetchAuthed) already cleared it
          // if the refresh token was definitively rejected; a 401 from transient
          // causes or a 403 permission verdict must not log the operator out.
          throw new Error(`state snapshot HTTP ${res.status}: ${body || 'no body'}`);
        }
        return (await res.json()) as {
          ok: boolean;
          table: string;
          rows: Array<Record<string, unknown>>;
          has_more: boolean;
          next_cursor_id: string | null;
          server_last_seq: number;
        };
      };
      const pullFullStateImpl = async () => {
        let totalPulled = 0;
        let serverSeq = 0;
        const changedTables = new Map<string, number>();
        const tableCount = FULL_STATE_SYNC_TABLES_PRIORITIZED.length;
        for (let tableIdx = 0; tableIdx < tableCount; tableIdx += 1) {
          const table = FULL_STATE_SYNC_TABLES_PRIORITIZED[tableIdx];
          if (!table) continue;
          // Progress 0.05..0.80 spread across tables
          const tableBaseProgress = 0.05 + (tableIdx / tableCount) * 0.75;
          const tableNextProgress = 0.05 + ((tableIdx + 1) / tableCount) * 0.75;
          let cursorId: string | null = null;
          const tableStartedAt = nowMs();
          let tableRows = 0;
          let tablePages = 0;
          for (let page = 0; page < 20_000; page += 1) {
            const statePage = await pullStatePage(table, cursorId);
            serverSeq = Math.max(serverSeq, Number(statePage.server_last_seq ?? 0));
            const rows = Array.isArray(statePage.rows) ? statePage.rows : [];
            if (rows.length > 0) {
              const pageProgress = statePage.has_more
                ? tableBaseProgress + ((page + 1) / Math.max(page + 2, 10)) * (tableNextProgress - tableBaseProgress)
                : tableNextProgress;
              emitStage('pull', `state ${table}: ${rows.length}`, {
                counts: { batch: rows.length },
                service: 'sync',
                progress: pageProgress,
              });
              const changes = rows.map((row) => {
                const payload = { ...row, last_server_seq: serverSeq };
                const rowId = String((payload as any).id ?? '');
                return {
                  table: table as SyncPullResponse['changes'][number]['table'],
                  row_id: rowId,
                  op: ((payload as any).deleted_at != null ? 'delete' : 'upsert') as 'upsert' | 'delete',
                  payload_json: JSON.stringify(payload),
                  server_seq: serverSeq,
                };
              });
              const applied = await applyPulledChanges(db, changes, {
                ...(progressEmitter ? { onProgress: (info: any) => emitSyncProgress('progress', info) } : {}),
              });
              for (const [t, n] of Object.entries(applied.changedTables)) {
                changedTables.set(t, (changedTables.get(t) ?? 0) + n);
              }
              totalPulled += changes.length;
              tableRows += changes.length;
              emitSyncProgress('progress', { pulled: totalPulled, progress: pageProgress });
            }
            tablePages += 1;
            if (!statePage.has_more || !statePage.next_cursor_id) break;
            cursorId = statePage.next_cursor_id;
          }
          logSync(`state ${table} done rows=${tableRows} pages=${tablePages} durMs=${nowMs() - tableStartedAt}`);
          const nextTable = FULL_STATE_SYNC_TABLES_PRIORITIZED[tableIdx + 1];
          if (table && !FULL_STATE_DEFERRED_TABLES.has(table) && (!nextTable || FULL_STATE_DEFERRED_TABLES.has(nextTable))) {
            logSync(`state core tables ready (progressive fill), deferred tail starts`);
            emitSyncProgress('progress', { pulled: totalPulled, coreReady: true, detail: 'основные данные загружены' });
          }
        }
        await setSyncStateNumber(db, SettingsKey.LastPulledServerSeq, serverSeq);
        await setSyncStateNumber(db, SettingsKey.LastSyncAt, startedAt);
        return {
          totalPulled,
          serverSeq,
          changedTables: Object.fromEntries(changedTables),
          pullJson: {
            sync_protocol_version: 2,
            sync_mode: 'incremental' as const,
            server_cursor: serverSeq,
            server_last_seq: serverSeq,
            has_more: false,
            changes: [],
          },
        };
      };
      /**
       * Полный снимок состояния = пересборка реплики: пока он идёт, push не идёт, и
       * строки оператора копятся в очереди. Метка «идёт пересборка» обязана стоять на
       * это время — иначе счётчик «застряло» считает их застрявшими и поднимает ложную
       * тревогу (промт КАРМАНА #687, PC79).
       *
       * Здесь помечается любой полный снимок: холодный старт, команда сервера и
       * пересборка реплики с чужой линии (`pullTimelineGuard`).
       */
      const pullFullState = async () => {
        await markRebuildStarted(db).catch(() => {});
        try {
          return await pullFullStateImpl();
        } finally {
          await markRebuildFinished(db).catch(() => {});
        }
      };
      const incrementalChangedTables = new Map<string, number>();
      const pullOnce = async (sinceValue: number) => {
        const pullUrl = `${currentApiBaseUrl}/ledger/state/changes?since=${sinceValue}&limit=${PULL_PAGE_SIZE}&client_id=${encodeURIComponent(
          clientId,
        )}${SYNC_V2_ENABLED ? '&sync_protocol_version=2' : ''}`;
        const pull = await fetchAuthed(
          db,
          currentApiBaseUrl,
          pullUrl,
          { method: 'GET' },
          { attempts: 5, timeoutMs: PULL_TIMEOUT_MS, label: 'pull', retryOnStatuses: [502, 503, 504] },
        );
        if (!pull.ok) {
          const body = await safeBodyText(pull);
          logSync(`pull failed status=${pull.status} url=${pullUrl} body=${body}`);
          // No clearSession: definitive token death is handled inside authRefresh.
          if (pull.status === 426) {
            // Постоянное состояние «требуется обновление» (решение владельца 31.12.2026):
            // плашка переживает перезапуск, офлайн-очередь не трогается.
            const required = (() => {
              try {
                const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : null;
                const raw = String(parsed?.required_client_version ?? '').trim();
                return raw || null;
              } catch {
                return null;
              }
            })();
            await markUpgradeRequired(db, {
              requiredVersion: required,
              clientVersion: getSyncHost().appVersion() || null,
              surface: 'pull',
              at: nowMs(),
            });
            throw new Error(`sync protocol upgrade required: ${body || 'upgrade client to latest version'}`);
          }
          throw new Error(`pull HTTP ${pull.status}: ${body || 'no body'}`);
        }
        const pullJson = (await pull.json()) as SyncPullResponse;
        if (progressEmitter) {
          const counts = new Map<string, number>();
          for (const ch of pullJson.changes) {
            const key = String(ch.table ?? '');
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          const top = Array.from(counts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 4)
            .map(([table, count]) => `${table}=${count}`);
          const suffix = counts.size > 4 ? ', ...' : '';
          const detail =
            pullJson.changes.length === 0
              ? 'изменений нет'
              : `получено ${pullJson.changes.length}${top.length ? ` (${top.join(', ')}${suffix})` : ''}`;
          emitStage('pull', detail, { counts: { batch: pullJson.changes.length }, service: 'sync' });
        }
        const applied = await applyPulledChanges(db, pullJson.changes, {
          ...(progressEmitter ? { onProgress: (info: any) => emitSyncProgress('progress', info) } : {}),
        });
        for (const [t, n] of Object.entries(applied.changedTables)) {
          incrementalChangedTables.set(t, (incrementalChangedTables.get(t) ?? 0) + n);
        }
        await setSyncStateNumber(db, SettingsKey.LastPulledServerSeq, pullJson.server_cursor);
        await setSyncStateNumber(db, SettingsKey.LastSyncAt, startedAt);
        return pullJson;
      };
      const pullAll = async (sinceValue: number) => {
        // Курсор клиента ВЫШЕ головы журнала = реплика собрана по чужой линии
        // (сервер пересоздали / клиент перевели на другой сервер). Инкрементальный
        // pull тогда доставит только хвост, а начало линии — строку аккаунта в том
        // числе — уже никогда: условие доезда строгое `last_server_seq > since`.
        // Строка доступа без строки аккаунта бесполезна (membership = users ⋈
        // user_section_access), поэтому член не доедет никогда, а источник будет
        // врать «реплика» («раздел не выдан» вместо «данные не обновлены»).
        // Лечение — пересобрать реплику целиком (см. sync/pullTimelineGuard.ts).
        let lastPullPage: SyncPullResponse | null = null;
        const loop = await runPullLoopWithTimelineGuard<SyncPullResponse>({
          pullOnce: async (since: number) => {
            const page = await pullOnce(since);
            lastPullPage = page;
            return page;
          },
          repairReplica: async (info) => {
            logSync(
              `pull: курсор ${info.clientCursor} выше головы журнала ${info.serverLastSeq} — реплика с чужой линии, пересобираем целиком`,
            );
            // Неотправленное — на диск, ДО чистки: чистка не должна съесть чужую работу.
            const exported = await exportPendingRowsToDisk(db, 'cross_timeline_repair');
            if (!exported.ok) {
              logSync('pull replica rebuild skipped: pending export failed');
              return {
                totalPulled: 0,
                changedTables: {},
                last: lastPullPage ?? ({ server_cursor: 0, server_last_seq: 0, has_more: false, changes: [] } as unknown as SyncPullResponse),
              };
            }
            await clearLocalSyncTablesForFullPull(db).catch((e) => {
              logSync(`pull replica rebuild pre-clean failed err=${formatError(e)}`);
            });
            const full = await pullFullState();
            return { totalPulled: full.totalPulled, changedTables: full.changedTables, last: full.pullJson };
          },
          since: sinceValue,
          onProgress: ({ cursor, serverLastSeq, pulled }) => {
            const progressBySeq =
              progressMode === 'incremental' && serverLastSeq > 0 ? Math.max(0, Math.min(0.999, cursor / serverLastSeq)) : null;
            emitSyncProgress('progress', { pulled, progress: progressBySeq });
          },
        });
        return {
          last: loop.last,
          totalPulled: loop.totalPulled,
          changedTables: { ...Object.fromEntries(incrementalChangedTables), ...loop.changedTables },
        };
      };
      const prepareMs = nowMs() - startedAt;
      const collectStartedAt = nowMs();
      let upserts = await collectPending(db);
      const collectMs = nowMs() - collectStartedAt;
      const pushStartedAt = nowMs();
      let pushed = 0;
      let pushError: string | null = null;
      // ОТДЕЛЬНАЯ ОПЕРАЦИЯ (до обычного push): ответы, посчитанные локальным
      // звеном. Идёт первым, чтобы полный pull при восстановлении не успел
      // пересобрать реплику и съесть неотправленный ответ оператора.
      let clientAnswerPushed = 0;
      try {
        clientAnswerPushed = await pushClientAnswerOperation(db, currentApiBaseUrl, clientId);
      } catch (e) {
        logSync(`push ai-answer crashed err=${formatError(e)}`);
      }
      // Ф2: строки, отбитые чужим резервом двигателя. Причина ВРЕМЕННАЯ — строка
      // остаётся pending и уедет сама, когда замок снимут или он истечёт; нового
      // sync_status не заводим (режим отказа «строки не уедут никогда»).
      let reservedSkippedCount = 0;
      const reservedSkippedHolders = new Set<string>();
      let dependencySkippedCount = 0;
      // Постоянно отбитые строки (09.10.2026): для баннера с разбором и кнопкой «Отбросить».
      const rejectedRows: Array<{ table: string; rowId: string; reason: string }> = [];
      // Отбитые как устаревшие (`lww_rejected`): серверная копия новее, клиент снимает
      // `pending`. Правка оператора при этом ТИХО пропадает — показываем её (совет
      // веб-паритета, п. 6: «отказ должен быть виден»), иначе браузер-писатель
      // затрёт офлайн-правку цеха, а оператор об этом не узнает.
      const supersededRows: Array<{ table: string; rowId: string; reason: string }> = [];

      if (upserts.length > 0) {
        try {
        let attemptedChatReadsFix = false;
        let attemptedDependencyRecovery = false;
        let attemptedConflictRecovery = false;
        let attemptedInvalidEntityTypes = false;
        let attemptedInvalidAttrDefs = false;
        let attemptedInvalidEntities = false;
        let attemptedInvalidChatMessages = false;
        let attemptedInvalidChatReads = false;
        let attemptedInvalidAttributeValues = false;
        let attemptedInvalidNotes = false;
        let attemptedInvalidOperations = false;
        let attemptedInvalidNoteShares = false;
        let pushedPacks = upserts;

        while (pushedPacks.length > 0) {
          const summary = pushedPacks.map((p) => `${p.table}=${(p.rows as any[]).length}`).join(', ');
          const total = pushedPacks.reduce((acc, p) => acc + (p.rows as any[]).length, 0);
          logSync(`push pending total=${total} packs=[${summary}]`);
          if (fullPull) {
            emitStage('push', `отправка ${total}${summary ? ` (${summary})` : ''}`, {
              counts: { batch: total },
              service: 'sync',
            });
          }
          const ledgerTxs = pushedPacks.flatMap((pack) => (pack.rows as any[]).map((row) => toLedgerTx(pack.table, row)));
          const idempotencyKey = randomUUID();
          const schemaFingerprint = await settingsGetString(db, SettingsKey.SyncSchemaFingerprint).catch(() => null);
          const pushBody = {
            txs: ledgerTxs,
            idempotency_key: idempotencyKey,
            // Машина, а не аккаунт: иначе сервер кладёт heartbeat в строку аккаунта
            // (M102 — у машин last_pushed_at всегда NULL, а «аккаунты» выглядят
            // машинами-призраками). Старые сборки поле не шлют — сервер откатывается на id.
            client_id: clientId,
            // Версия сборки: версионный барьер двери записи (решение владельца 31.12.2026).
            // Сервер отказывает только при включённом пороге; отказ оставляет строки `pending`.
            client_version: getSyncHost().appVersion(),
            ...(schemaFingerprint ? { schema_fingerprint: schemaFingerprint } : {}),
          };
          const pushUrl = `${currentApiBaseUrl}/ledger/tx/submit`;
          const r = await fetchAuthed(
            db,
            currentApiBaseUrl,
            pushUrl,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pushBody) },
            { attempts: 5, timeoutMs: PUSH_TIMEOUT_MS, label: 'push', retryOnStatuses: [502, 503, 504] },
          );
          if (!r.ok) {
            const body = await safeBodyText(r);
            logSync(`push failed status=${r.status} url=${pushUrl} body=${body}`);
            // No clearSession: definitive token death is handled inside authRefresh.
            const bodyJson = (() => {
              try {
                return body ? (JSON.parse(body) as Record<string, unknown>) : null;
              } catch {
                return null;
              }
            })();
            if (r.status === 426) {
              // Версионный барьер двери записи (решение владельца 31.12.2026): батч НЕ
              // применён, строки остаются `pending` — ни `markPendingError`, ни карантин
              // не зовём (карантин живёт в разборе `json.skipped`). Ставим постоянное
              // состояние и выходим: после обновления строки уедут сами.
              await markUpgradeRequired(db, {
                requiredVersion: String(bodyJson?.required_client_version ?? '').trim() || null,
                clientVersion: getSyncHost().appVersion() || null,
                surface: 'push',
                at: nowMs(),
              });
              logSync(`push blocked by version gate client=${getSyncHost().appVersion()}`);
              throw new Error(`push HTTP 426: ${body || 'upgrade client to latest version'}`);
            }
            if (bodyJson?.error === 'schema_outdated' || bodyJson?.action === 'pull_schema') {
              const serverFingerprint = String(bodyJson?.server_fingerprint ?? '').trim().toLowerCase();
              if (/^[a-f0-9]{64}$/.test(serverFingerprint)) {
                await settingsSetString(db, SettingsKey.SyncSchemaFingerprint, serverFingerprint).catch(() => {});
              }
              const aligned = await alignSchemaWithServer(db, currentApiBaseUrl, { allowUnauthenticated: false });
              logRecovery('schema_outdated_align', { status: r.status, ok: aligned.ok ? 1 : 0, reason: aligned.reason ?? 'ok' });
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedChatReadsFix && r.status >= 500 && isChatReadsDuplicateError(body)) {
              const chatReadsPack = pushedPacks.find((p) => p.table === SyncTableName.ChatReads);
              const messageIds = (chatReadsPack?.rows as any[] | undefined)
                ?.map((row) => String((row as any).message_id ?? (row as any).messageId ?? ''))
                .filter(Boolean);
              const session = await readSyncSession(db).catch(() => null);
              // Отметку НЕ удаляем: сервер сказал «дубликат», значит отметка у него
              // уже есть. Удаление строки означало бы «я это не читал» — и
              // сообщение снова попадало в непрочитанные, колокольчик не гас.
              const settled = await settlePendingChatReadsRecovery(db, messageIds ?? [], session?.userId ?? null);
              logRecovery('duplicate_chat_reads', { settled, status: r.status });
              attemptedChatReadsFix = true;
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidEntityTypes && isInvalidRowError(body, 'entity_types')) {
              attemptedInvalidEntityTypes = true;
              logInvalidPack('invalid_entity_types_mark_error', SyncTableName.EntityTypes, pushedPacks);
              await markPendingError(db, SyncTableName.EntityTypes);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidAttrDefs && isInvalidRowError(body, 'attribute_defs')) {
              attemptedInvalidAttrDefs = true;
              logInvalidPack('invalid_attribute_defs_mark_error', SyncTableName.AttributeDefs, pushedPacks);
              await markPendingError(db, SyncTableName.AttributeDefs);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidEntities && isInvalidRowError(body, 'entities')) {
              attemptedInvalidEntities = true;
              logInvalidPack('invalid_entities_mark_error', SyncTableName.Entities, pushedPacks);
              await markPendingError(db, SyncTableName.Entities);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidChatMessages && isInvalidRowError(body, 'chat_messages')) {
              attemptedInvalidChatMessages = true;
              logInvalidPack('invalid_chat_messages_mark_error', SyncTableName.ChatMessages, pushedPacks);
              await markPendingError(db, SyncTableName.ChatMessages);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidChatReads && isInvalidRowError(body, 'chat_reads')) {
              attemptedInvalidChatReads = true;
              logInvalidPack('invalid_chat_reads_mark_error', SyncTableName.ChatReads, pushedPacks);
              await markPendingError(db, SyncTableName.ChatReads);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidAttributeValues && isInvalidRowError(body, 'attribute_values')) {
              attemptedInvalidAttributeValues = true;
              logInvalidPack('invalid_attribute_values_mark_error', SyncTableName.AttributeValues, pushedPacks);
              await markPendingError(db, SyncTableName.AttributeValues);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidNotes && isInvalidRowError(body, 'notes')) {
              attemptedInvalidNotes = true;
              logInvalidPack('invalid_notes_mark_error', SyncTableName.Notes, pushedPacks);
              await markPendingError(db, SyncTableName.Notes);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidNoteShares && isInvalidRowError(body, 'note_shares')) {
              attemptedInvalidNoteShares = true;
              logInvalidPack('invalid_note_shares_mark_error', SyncTableName.NoteShares, pushedPacks);
              await markPendingError(db, SyncTableName.NoteShares);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedInvalidOperations && isInvalidRowError(body, 'operations')) {
              attemptedInvalidOperations = true;
              logInvalidPack('invalid_operations_mark_error', SyncTableName.Operations, pushedPacks, true);
              await markPendingError(db, SyncTableName.Operations);
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedConflictRecovery && isConflictError(body)) {
              attemptedConflictRecovery = true;
              logRecovery('push_conflict_force_full_pull');
              // Собственный авто-ремонт машины — это ТОЖЕ пересборка реплики: курсор
              // в ноль и полный pull журнала. Пока он идёт, push не идёт ⇒ строки
              // оператора копятся в очереди и ждут конца пересборки, а не застревают
              // (промт КАРМАНА #687, PC79: тревога «строки не уходят — их не видит
              // никто» была ложной — очередь обнулилась сама в 10:52).
              // Без метки счётчик «застряло» считал их застрявшими и уводил владельца
              // чинить очередь, которая едет сама.
              await markRebuildStarted(db).catch(() => {});
              try {
                await resetSyncState(db);
                await pullAll(0);
                await markAllEntityTypesPending(db);
                await markAllAttributeDefsPending(db);
              } finally {
                await markRebuildFinished(db).catch(() => {});
              }
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            if (!attemptedDependencyRecovery && isDependencyMissingError(body)) {
              attemptedDependencyRecovery = true;
              logRecovery('dependency_missing_force_full_pull');
              // Тот же случай, что и выше: полный pull = пересборка реплики, метка
              // обязана стоять (промт КАРМАНА #687).
              await markRebuildStarted(db).catch(() => {});
              try {
                await resetSyncState(db);
                await pullAll(0);
                await markAllEntityTypesPending(db);
                await markAllAttributeDefsPending(db);
              } finally {
                await markRebuildFinished(db).catch(() => {});
              }
              pushedPacks = await collectPending(db);
              if (pushedPacks.length === 0) {
                pushed = 0;
                break;
              }
              continue;
            }
            throw new Error(`push HTTP ${r.status}: ${body || 'no body'}`);
          }
          const json = (await r.json()) as LedgerPushSubmitResponse;
          pushed = json.applied ?? 0;
          await applyServerIdRemaps(db, json.id_remaps ?? null).catch((e) => {
            logSync(`push id_remaps apply failed err=${formatError(e)}`);
          });
          if (Array.isArray(json.skipped) && json.skipped.length > 0) {
            const sample = json.skipped
              .slice(0, 5)
              .map((row: NonNullable<LedgerPushSubmitResponse['skipped']>[number]) => `${row.table}:${row.row_id}:${row.reason}`)
              .join(', ');
            logSync(`push skipped rows count=${json.skipped.length} sample=${sample}`);
            // Отказ — в `client-*.log` на сервере, а не только в локальный лог машины:
            // до 02.12.2026 в клиентских логах не было НИ ОДНОЙ строки про
            // синхронизацию, и провал на машине не видел ни оператор, ни дежурный —
            // пока тот не зайдёт на серверные инструменты (промт КАРМАНА #883, п.10).
            // Строка несёт МАШИНУ, ТАБЛИЦУ, СТРОКУ и ПРИЧИНУ словами: по ней видно,
            // что именно не уехало, без разбора JSON.
            const refusalDetails: string[] = [];
            for (const row of json.skipped.slice(0, 10)) {
              const reason = String(row?.reason ?? '');
              const described = describeSyncSkipReason(reason) || reason.slice(0, 120);
              refusalDetails.push(`${row.table}:${row.row_id} — ${described}`);
            }
            void logMessage(
              db,
              lastKnownApiBaseUrl,
              'warn',
              `sync push refused ${json.skipped.length} row(s): ${refusalDetails.join('; ')}`,
              {
                component: 'sync',
                action: 'push_refused',
                critical: false,
                clientId,
                count: json.skipped.length,
                rows: refusalDetails,
              },
            ).catch(() => {});
            const engineGateIds: string[] = [];
            const permanentByTable = new Map<SyncTableName, string[]>();
            // Причина постоянного отказа по каждой строке (`таблица:строка` → причина):
            // она идёт в карантин и в доклад оператору — чтобы тот знал, что делать.
            const permanentReasonByKey = new Map<string, string>();
            // Отказ «серверная копия строки новее присланной»: ретрай не поможет, но
            // и в карантин такую строку нельзя — данные не потеряны, серверная версия
            // приедет pull'ом. Клиент снимает `pending` (план #114, шаг 28; класс
            // «строка создана локально, а на сервер не уехала»).
            //
            // Сюда же — безымянный отказ сервера `conflict` (сервер 3.152.0 и раньше):
            // по смыслу это тот же «серверная копия новее», а клиент, который его не
            // понимает, держит строку в очереди ВЕЧНО (инцидент 02.12.2026, PC76 и
            // PC78: 46 `entity_types` + 317 `attribute_defs` на каждой машине висели
            // сутки, а работа оператора лежала в очереди, хотя сервер её принял).
            const superseded = supersededRowsByTable(json.skipped as SkippedRowLike[]);
            let supersededCount = 0;
            for (const row of json.skipped) {
              const table = String(row?.table ?? '');
              const rowId = String(row?.row_id ?? '');
              const reason = String(row?.reason ?? '');
              const action = skippedRowAction(row as SkippedRowLike);
              const reserved = parseEngineReservationSkipReason(reason);
              if (action === 'reserved' && reserved) {
                reservedSkippedCount += 1;
                if (reserved.holderLogin) reservedSkippedHolders.add(reserved.holderLogin);
              } else if (action === 'superseded') {
                supersededCount += 1;
                // Правку оператора видно: она не уехала (серверная копия новее),
                // и без этого она бы тихо пропала под серверной версией.
                if (table && rowId && supersededRows.length < 10) {
                  supersededRows.push({ table, rowId, reason: reason.slice(0, 300) });
                }
              } else if (action === 'permanent' && table && rowId) {
                // Постоянный отказ (09.10.2026): ретрай не поможет — в error и карантин,
                // оператор решает (баннер): чинить данные или отбросить строку.
                const arr = permanentByTable.get(table as SyncTableName) ?? [];
                arr.push(rowId);
                permanentByTable.set(table as SyncTableName, arr);
                // Причина отказа — рядом со строкой: без неё баннер карантина говорил
                // «строка не принята» и молчал, что оператору делать (промт #883, п.6).
                permanentReasonByKey.set(`${table}:${rowId}`, reason);
              } else {
                dependencySkippedCount += 1;
              }
              // В баннер оператору — только то, что требует ЕГО действия. Отказ
              // «серверная копия новее» решается сам (pull привезёт серверную
              // версию), и в список «не принято, исправьте данные» он не годится:
              // баннер звал бы впустую.
              if (action === 'permanent' && table && rowId && rejectedRows.length < 10) {
                rejectedRows.push({ table, rowId, reason: reason.slice(0, 300) });
              }
              // Гейты карточек двигателей (engine_number_dup / engine_pair_dup):
              // повтор слать бессмысленно — номер не освободится сам. Гасим в error,
              // карточка покажет баннер при открытии, оператор правит и сохраняет.
              if (
                String(row?.table ?? '') === SyncTableName.ErpEngineCards &&
                String(row?.reason ?? '').startsWith('engine_') &&
                String(row?.row_id ?? '')
              ) {
                engineGateIds.push(String(row.row_id));
              }
            }
            if (engineGateIds.length > 0) {
              await markPendingError(db, SyncTableName.ErpEngineCards, engineGateIds);
              logSync(`push engine card gate rejections marked error count=${engineGateIds.length}`);
            }
            if (superseded.size > 0) {
              const validTables = new Set<string>(Object.values(SyncTableName));
              for (const [table, ids] of superseded) {
                if (!validTables.has(table) || ids.length === 0) continue;
                // П3 (общие правила черновиков): съём черновика отказом НЕ снимается с
                // очереди. Общее правило клиента («серверная копия новее — приедет
                // pull'ом») для съёма неверно: серверная копия живая, pull привёз бы
                // её обратно — и черновик воскрес бы в панели «Черновики» (инцидент
                // 03.12.2026, PC76: `server.sync.conflict_resolved` по `card_drafts`).
                let keepPending: string[] = [];
                if (table === SyncTableName.CardDrafts) {
                  const localRows = await db
                    .select({ id: cardDrafts.id, deletedAt: cardDrafts.deletedAt })
                    .from(cardDrafts)
                    .where(inArray(cardDrafts.id, ids))
                    .limit(ids.length);
                  keepPending = draftTombstonesToKeepPending(table, ids, localRows);
                }
                const settled = ids.filter((id) => !keepPending.includes(id));
                if (settled.length > 0) {
                  // Снимаем `pending`: серверная копия новее, её привезёт pull. Строка
                  // больше не уходит в push — иначе она уходила бы снова и снова с
                  // неизменным payload (письмо проекта в Мозг 24.11.2026, п.2).
                  await markAllSynced(db, table as SyncTableName, settled);
                  // И запоминаем, что сервер строку РАЗОБРАЛ: без этого самолечение
                  // вернёт её в очередь через 30 минут, и строка пойдёт по кругу
                  // (промт КАРМАНА #1033, машина PC76).
                  await rememberSettledRows(db, table as SyncTableName, settled);
                }
                if (keepPending.length > 0) {
                  logSync(
                    `push card draft tombstones kept pending count=${keepPending.length} ids=${keepPending.slice(0, 5).join(',')}`,
                  );
                }
              }
              logSync(`push superseded rows cleared from pending count=${supersededCount}`);
            }
            // Зависимости, которые сервер ТОЛЬКО ЧТО отверг как устаревшие: их нельзя
            // возвращать в очередь — серверная копия приедет pull'ом, а повторный push
            // её только снова отвергнет (круг). Строка, ждущая такую зависимость,
            // просто ждёт pull — данные не теряются.
            const refusedDependencies = new Set<string>();
            for (const [table, ids] of superseded) {
              for (const id of ids) refusedDependencies.add(`${table}:${id}`);
            }
            if (permanentByTable.size > 0) {
              const validTables = new Set<string>(Object.values(SyncTableName));
              const blockedInputs: BlockedRowInput[] = [];
              for (const [table, ids] of permanentByTable) {
                if (!validTables.has(table)) continue;
                await markPendingError(db, table, ids);
                for (const id of ids) {
                  const rawReason = permanentReasonByKey.get(`${table}:${id}`);
                  blockedInputs.push({
                    table,
                    id,
                    dependency: '',
                    missingId: '',
                    // Причина словами; если её нет в наборе — сырым текстом:
                    // «неизвестно» обманчиво, лучше показать как есть.
                    ...(rawReason ? { reason: describeSyncSkipReason(rawReason) || rawReason.slice(0, 120) } : {}),
                  });
                }
              }
              if (blockedInputs.length > 0) {
                const { added, total } = await quarantineRows(db, blockedInputs);
                logSync(`push permanent rejections quarantined added=${added.length} total=${total}`);
                if (added.length > 0 && lastKnownApiBaseUrl) {
                  // Причина — словами: оператор должен знать, ЧТО делать со строкой.
                  // «Занят номер» — поправить номер; «запрет по правам» — нельзя;
                  // «удалено» — ссылка на удалённое, поправить или удалить строку.
                  const described = added.slice(0, 10).map((r) => {
                    const reason = String(r.reason ?? '');
                    return `${r.table}:${r.id} — ${describeSyncSkipReason(reason) || reason.slice(0, 120)}`;
                  });
                  void logMessage(db, lastKnownApiBaseUrl, 'error', `sync permanent rejections: ${added.length} row(s) will never be accepted, operator action needed: ${described.join('; ')}`, {
                    component: 'sync',
                    action: 'blocked_rows',
                    critical: true,
                    clientId,
                    added: added.length,
                    total,
                    rows: described,
                  }).catch(() => {});
                }
              }
            }
            await healSkippedDependencies(db, json.skipped as SkippedRowLike[], refusedDependencies).catch((e) => {
              logSync(`push dependency heal failed err=${formatError(e)}`);
            });
          }

          const appliedRows = Array.isArray(json.applied_rows) ? json.applied_rows : null;
          if (appliedRows) {
            const byTable = new Map<SyncTableName, string[]>();
            for (const row of appliedRows) {
              const table = row?.table;
              const id = row?.rowId ?? row?.row_id ?? '';
              if (!table || !id) continue;
              const arr = byTable.get(table) ?? [];
              arr.push(String(id));
              byTable.set(table, arr);
            }
            for (const [table, ids] of byTable.entries()) {
              await markAllSynced(db, table, ids);
              // Сервер подтвердил строки — они на сервере есть. Помним это, чтобы
              // самолечение (`requeueUnconfirmedRows`) не вернуло их в очередь: у
              // no-op строки сервер не меняет номер, и pull её не привезёт.
              confirmedRows.remember(table, ids);
            }
            // Номер своей строки после успешного push'а (промт КАРМАНА #1080, п. F.4):
            // без него база клиента протухает (сервер принял правку и поставил строке
            // свежий номер журнала, а клиент узнаёт его только с pull'а) ⇒ следующая
            // правка той же строки уходит в отказ «серверная копия новее», и клиент
            // роняет её с очереди — правка оператора теряется.
            const seqByTable = collectAppliedSeqs(appliedRows as AppliedSeqRow[]);
            for (const [table, seqs] of seqByTable.entries()) {
              if (seqs.size === 0) continue;
              const written = await writeAppliedSeqs(db, table, seqs);
              if (written > 0) logSync(`push applied server seq written table=${table} rows=${written}`);
            }
            // Строка, которую сервер принял, «разобранной» больше не считается.
            await forgetSettledRows(db, byTable);
          } else {
            // После успешного push помечаем отправленные строки как synced.
            for (const pack of pushedPacks) {
              const ids = (pack.rows as any[]).map((x) => x.id).filter(Boolean);
              await markAllSynced(db, pack.table, ids);
              confirmedRows.remember(pack.table, ids);
            }
          }
          break;
        }
        } catch (e) {
          pushError = formatError(e);
          logSync(`push failed but pull will continue: ${pushError}`);
        }
      }
      // Ответы локального звена — тоже отправленные строки: они входят в счётчик
      // push, чтобы в логе было видно `pushed > 0` там, где ответ уехал.
      pushed += clientAnswerPushed;
      if (fullPull && upserts.length === 0) {
        emitStage('push', 'локальных изменений нет', { counts: { batch: 0 }, service: 'sync', progress: 0.03 });
      }

      if (fullPull) {
        // The pre-clean deletes 11 local tables. Rows the push did not deliver
        // (failed push, leftover pending/error rows) are exported to disk first
        // and replayed after the pull — the clear must never destroy unpushed
        // work. Only when even the export failed is the full pull aborted; the
        // admin sees the error in the sync-request ack and can re-trigger.
        const exported = await exportPendingRowsToDisk(db, 'full_pull');
        if (!exported.ok) {
          logSync(`full pull aborted: pending export failed (pushError=${pushError ?? 'none'})`);
          return {
            ok: false,
            pushed,
            pulled: 0,
            serverCursor: 0,
            error: 'full pull aborted: unpushed rows could not be preserved',
          };
        }
        emitStage('prepare', 'очистка локальной базы перед полной синхронизацией', {
          service: 'sync',
          progress: 0.04,
        });
        await clearLocalSyncTablesForFullPull(db).catch((e) => {
          logSync(`full pull pre-clean failed err=${formatError(e)}`);
        });
      }

      let since = await getSyncStateNumber(db, SettingsKey.LastPulledServerSeq, 0);
      // Fresh client (never pulled): state snapshot is strictly cheaper than replaying the
      // whole changelog from seq=0 — it skips superseded row versions (history churn grows
      // unboundedly) and gives per-table progress. Local tables are empty, so the missing
      // delete-ops of the snapshot path cannot leave zombies. Recovery paths below that
      // reset `since` mid-run keep the changelog walk: their local DB may hold stale rows
      // that only changelog delete-ops would remove.
      const coldStart = since === 0;
      // Self-heal: if cursor is advanced but local DB looks empty/corrupted, force a full pull.
      // This can happen if a previous client version updated cursor but failed to apply pulled rows.
      if (since > 0) {
        const requiredTypes = [
          EntityTypeCode.Engine,
          EntityTypeCode.EngineBrand,
          EntityTypeCode.Part,
          EntityTypeCode.Employee,
          EntityTypeCode.Contract,
          EntityTypeCode.Customer,
        ];
        for (const code of requiredTypes) {
          const t = await db.select({ id: entityTypes.id }).from(entityTypes).where(eq(entityTypes.code, code)).limit(1);
          if (!t[0]?.id) {
            logRecovery('force_full_pull_missing_entity_type', { code, since });
            since = 0;
            break;
          }
        }
        if (since > 0) {
          const engineBrandType = await db
            .select({ id: entityTypes.id })
            .from(entityTypes)
            .where(eq(entityTypes.code, EntityTypeCode.EngineBrand))
            .limit(1);
          const engineBrandTypeId = engineBrandType[0]?.id ? String(engineBrandType[0].id) : null;
          if (!engineBrandTypeId) {
            logRecovery('force_full_pull_missing_engine_brand_type', { since });
            since = 0;
          } else {
            const nameDef = await db
              .select({ id: attributeDefs.id })
              .from(attributeDefs)
              .where(and(eq(attributeDefs.entityTypeId, engineBrandTypeId), eq(attributeDefs.code, 'name')))
              .limit(1);
            if (!nameDef[0]?.id) {
              logRecovery('force_full_pull_missing_engine_brand_name_attr', { since });
              since = 0;
            }
          }
        }
      }

      if (coldStart && !fullPull) logSync('cold start: pulling full state snapshot instead of changelog walk');
      // Дырки pull: таблицы, чьи строки эта сборка когда-то выбросила (sync/pullGaps.ts).
      // Добираем полным состоянием и НЕ двигаем `LastPulledServerSeq` — строки приходят
      // мимо журнала, идемпотентно по id. Сборка, которая таблицу уже знает, вылечивается
      // сама; которая ещё не знает — остаётся в журнале (пробуем одну строку, а не всю таблицу).
      // На холодном старте не нужен: полный pull и так заберёт всё.
      if (since > 0) {
        for (const gap of gapsToRetry(await listPullGaps(db), nowMs())) {
          try {
            const probe = await pullStatePage(gap.table, null, 1);
            const probeRows = Array.isArray(probe.rows) ? probe.rows : [];
            if (probeRows.length === 0) {
              await clearPullGaps(db, [gap.table]).catch(() => {});
              logSync(`pull gap table=${gap.table} empty on server, dropped from journal`);
              continue;
            }
            const probeApplied = await applyPulledChanges(
              db,
              probeRows.map((row) => ({
                table: gap.table as SyncPullResponse['changes'][number]['table'],
                row_id: String((row as any).id ?? ''),
                op: 'upsert' as const,
                payload_json: JSON.stringify(row),
                server_seq: Number((row as any).last_server_seq ?? 0) || 0,
              })),
            );
            if (probeApplied.unknownTables.length > 0) {
              logSync(`pull gap table=${gap.table} still unknown to this build, will retry later`);
              continue;
            }
            let cursorId: string | null = null;
            let backfilled = 0;
            for (let page = 0; page < 20_000; page += 1) {
              const statePage = await pullStatePage(gap.table, cursorId);
              const rows = Array.isArray(statePage.rows) ? statePage.rows : [];
              if (rows.length > 0) {
                await applyPulledChanges(
                  db,
                  rows.map((row) => ({
                    table: gap.table as SyncPullResponse['changes'][number]['table'],
                    row_id: String((row as any).id ?? ''),
                    op: ((row as any).deleted_at != null ? 'delete' : 'upsert') as 'upsert' | 'delete',
                    payload_json: JSON.stringify(row),
                    server_seq: Number((row as any).last_server_seq ?? 0) || 0,
                  })),
                );
                backfilled += rows.length;
              }
              if (!statePage.has_more || !statePage.next_cursor_id) break;
              cursorId = statePage.next_cursor_id;
            }
            await clearPullGaps(db, [gap.table]).catch(() => {});
            logSync(`pull gap healed table=${gap.table} rows=${backfilled}`);
          } catch (e) {
            // Дырка не имеет права уронить синхронизацию: строки уже потеряны, а
            // упавший heal отнял бы у клиента и текущие изменения.
            logSync(`pull gap heal failed table=${gap.table} err=${formatError(e)}`);
          }
        }
      }
      const pushMs = nowMs() - pushStartedAt;
      const pullStartedAt = nowMs();
      const pullRes = fullPull || coldStart
        ? await pullFullState()
        : await pullAll(since).then((r) => ({
            totalPulled: r.totalPulled,
            serverSeq: Number((r.last as any)?.server_last_seq ?? r.last?.server_cursor ?? since),
            changedTables: r.changedTables,
            pullJson: r.last ?? { server_cursor: since, server_last_seq: since, has_more: false, changes: [] },
          }));
      const pullJson = pullRes.pullJson;
      const pulled = pullRes.totalPulled;
      const pullMs = nowMs() - pullStartedAt;
      const pulledTables = Object.keys(pullRes.changedTables ?? {}).length > 0 ? pullRes.changedTables : null;

      const finalError = pushError ? `push failed: ${pushError}` : null;
      logSync(
        `ok pushed=${pushed} pulled=${pulled} cursor=${pullJson.server_cursor}${finalError ? ` pushError=${finalError}` : ''}`,
      );
      emitStage('finalize', 'отправка диагностики', { service: 'diagnostics', progress: 0.85 });
      const diagStartedAt = nowMs();
      await sendDiagnosticsSnapshotNow(db, currentApiBaseUrl, clientId, Number(pullJson.server_cursor ?? 0));
      const diagMs = nowMs() - diagStartedAt;
      // Ledger block sync is skipped: blocks are never read on the client and
      // downloading ~44k blocks takes ~7 minutes of network time with no benefit.
      emitStage('finalize', 'завершение синхронизации', { service: 'sync', progress: 0.98 });
      // Реплей неотправленных строк из файла экспорта: на успешном пути — здесь,
      // на пути ошибки — в блоке finally (см. комментарий там). Один вызов:
      // реплей уже отработал — файл удалён, второй раз нечего делать.
      const replayStartedAt = nowMs();
      await replayPendingExports(db, currentApiBaseUrl).catch((e) => {
        logSync(`pending replay error: ${formatError(e)}`);
      });
      replayMs = nowMs() - replayStartedAt;
      replayDone = true;
      if (fullPull) {
        const durationMs = Math.max(0, nowMs() - fullPull.startedAt);
        await settingsSetNumber(db, SettingsKey.LastFullPullDurationMs, durationMs).catch(() => {});
      }
      const serverLastSeq = Number((pullJson as any).server_last_seq ?? pullJson.server_cursor ?? 0);
      // exactOptionalPropertyTypes: присваивать undefined опциональному полю нельзя — условный спред.
      const reservedSkippedField =
        reservedSkippedCount > 0
          ? { reservedSkipped: { count: reservedSkippedCount, holders: [...reservedSkippedHolders] } }
          : {};
      const dependencySkippedField =
        dependencySkippedCount > 0
          ? { dependencySkipped: dependencySkippedCount }
          : {};
      // exactOptionalPropertyTypes: присваивать undefined опциональному полю нельзя — условный спред.
      const rejectedRowsField = rejectedRows.length > 0 ? { rejectedRows } : {};
      // Правки, отбитые как устаревшие: серверная копия новее, клиент снимает
      // `pending`. Показываем оператору — иначе правка тихо пропадает.
      const supersededRowsField = supersededRows.length > 0 ? { supersededRows } : {};
      emitSyncProgress('done', { progress: 1, pulled, detail: 'синхронизация завершена', counts: { total: pulled, ...(pulledTables ? { tables: pulledTables } : {}) }, etaMs: 0 });
      logSync(`sync.run.done id=${syncRunId} ok=${finalError ? 0 : 1} pushed=${pushed} pulled=${pulled} cursor=${pullJson.server_cursor}`);
      const totalMs = nowMs() - startedAt;
      if (totalMs >= SYNC_SLOW_WARN_MS) {
        logPerfWarn(db, currentApiBaseUrl, 'sync-phases', `slow sync phases total=${totalMs}ms`, {
          action: 'run-phases',
          ms: totalMs,
          prepareMs,
          collectMs,
          pushMs,
          pullMs,
          diagMs,
          replayMs,
          pushed,
          pulled,
        });
      }
      if (finalError) {
        return {
          ok: false,
          pushed,
          pulled,
          serverCursor: pullJson.server_cursor,
          serverLastSeq,
          error: finalError,
          ...reservedSkippedField,
          ...dependencySkippedField,
          ...rejectedRowsField,
          ...supersededRowsField,
        };
      }
      return {
        ok: true,
        pushed,
        pulled,
        serverCursor: pullJson.server_cursor,
        serverLastSeq,
        ...reservedSkippedField,
        ...dependencySkippedField,
        ...rejectedRowsField,
        ...supersededRowsField,
      };
    } catch (e) {
      const err = formatError(e);
      const offline = isOfflineSyncError(e);
      if (!attemptedFix && isNotFoundSyncError(err)) {
        attemptedFix = true;
        const recovered = await tryRecoverApiBaseUrl(db, currentApiBaseUrl);
        if (recovered && recovered !== currentApiBaseUrl) {
          currentApiBaseUrl = recovered;
          continue;
        }
      }
      if (offline) {
        logSync(`sync.run.offline id=${syncRunId} err=${err}`);
      } else {
        logSync(`error ${err}`);
        logSync(`sync.run.error id=${syncRunId} err=${err}`);
      }
      emitSyncProgress('error', { error: offline ? 'offline: waiting for network recovery' : err, etaMs: null, progress: null });
      void logMessage(db, currentApiBaseUrl, offline ? 'warn' : 'error', offline ? 'sync deferred: offline' : `sync failed: ${err}`, {
        component: 'sync',
        action: 'run',
        critical: offline ? false : true,
        ...(offline ? { reason: 'offline' } : {}),
        clientId,
      });
      return { ok: false, pushed: 0, pulled: 0, serverCursor: 0, error: offline ? 'offline' : err };
    } finally {
      // Реплей неотправленных строк из файла экспорта — ВСЕГДА, даже если цикл упал.
      //
      // Инцидент 24.11.2026 (оператор, данные не уходят на сервер): после пересборки
      // локальной БД неотправленные строки лежат только в файле экспорта. Реплей стоял
      // в конце успешного пути — ПОСЛЕ pull. Любой сбой pull (у парка это сплошная
      // серия падений на реплике карточек СИЗ) выпрыгивал из прогона ДО реплея: файл
      // лежал, база была пустая, данные оператора не возвращались в базу никогда — и
      // повторялось это на каждом цикле. Теперь реплей не зависит от исхода pull.
      //
      // После пересборки БД реплей не нужен и невозможен: базы уже нет, а файл только
      // что записан (dbRebuilt).
      if (!replayDone && !dbRebuilt) {
        const startedAtReplay = nowMs();
        await replayPendingExports(db, currentApiBaseUrl).catch((e) => {
          logSync(`pending replay error (error path): ${formatError(e)}`);
        });
        replayMs = nowMs() - startedAtReplay;
      }
    }
  }
  const err = 'sync failed: apiBaseUrl auto-fix exhausted';
  logSync(`error ${err}`);
  logSync(`sync.run.error id=${syncRunId} err=${err}`);
  emitSyncProgress('error', { error: err, etaMs: null, progress: null });
  void logMessage(db, currentApiBaseUrl, 'error', `sync failed: ${err}`, {
    component: 'sync',
    action: 'run',
    critical: true,
    clientId,
  });
  return { ok: false, pushed: 0, pulled: 0, serverCursor: 0, error: err };
}
