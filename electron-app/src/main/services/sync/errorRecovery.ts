/**
 * Error classification and recovery strategies for sync push errors.
 */
import { SyncTableName } from '@matricarmz/shared';
import { eq, inArray, and, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  attributeDefs,
  attributeValues,
  auditLog,
  chatMessages,
  chatReads,
  chatRooms,
  entities,
  entityTypes,
  erpContractPaymentSlots,
  erpContractPayments,
  erpEngineCards,
  erpToolInstances,
  directoryToolProperties,
  uiScreens,
  erpProductCards,
  noteShares,
  notes,
  cardDrafts,
  aiChatRequests,
  operations,
  userPresence,
  erpEngineInventoryLines,
  erpEmployeeChildren,
  erpOrgEvents,
  erpGiftRecords,
} from '../../database/schema.js';

// ── Error classifiers ──────────────────────────────────────

export function isChatReadsDuplicateError(body: string): boolean {
  const text = String(body ?? '').toLowerCase();
  return text.includes('chat_reads_message_user_uq');
}

export function isDependencyMissingError(body: string): boolean {
  return String(body ?? '').toLowerCase().includes('sync_dependency_missing');
}

export function isConflictError(body: string): boolean {
  return String(body ?? '').toLowerCase().includes('sync_conflict');
}

export function isInvalidRowError(body: string, table: string): boolean {
  const text = String(body ?? '').toLowerCase();
  return text.includes('sync_invalid_row') && text.includes(table);
}

export function isNotFoundSyncError(err: string): boolean {
  const text = String(err ?? '');
  return text.includes('HTTP 404') || text.includes('status=404');
}

// ── Table -> drizzle mapping for error marking ─────────────

/**
 * Таблица синка → её drizzle-объект.
 *
 * `undefined` — таблица pull-only: клиент в неё не пишет (значит и чинить
 * нечего). Карта объявлена `Record<SyncTableName, any>`, поэтому пропуск не
 * собрался бы тихо — это решение, а не забывчивость.
 *
 * Экспортируется: тем же списком пользуется `sync/appliedSeq.ts` — он пишет в
 * реплику номер строки, под которым сервер её принял.
 */
export const DRIZZLE_TABLE_MAP: Record<SyncTableName, any> = {
  [SyncTableName.EntityTypes]: entityTypes,
  [SyncTableName.Entities]: entities,
  [SyncTableName.AttributeDefs]: attributeDefs,
  [SyncTableName.AttributeValues]: attributeValues,
  [SyncTableName.Operations]: operations,
  [SyncTableName.AuditLog]: auditLog,
  [SyncTableName.ChatMessages]: chatMessages,
  [SyncTableName.ChatReads]: chatReads,
  [SyncTableName.ChatRooms]: chatRooms,
  [SyncTableName.UserPresence]: userPresence,
  [SyncTableName.Notes]: notes,
  [SyncTableName.NoteShares]: noteShares,
  [SyncTableName.CardDrafts]: cardDrafts,
  [SyncTableName.AiChatRequests]: aiChatRequests,
  // pull-only: клиент в них не пишет, значит и чинить нечего (recovery помечает
  // ошибочные pending-строки собственного пуша). undefined здесь — решение, а не
  // забывчивость: карта объявлена Record<SyncTableName, …>, пропуск не собрался бы.
  [SyncTableName.WarehouseLocations]: undefined,
  [SyncTableName.ErpCounterparties]: undefined,
  [SyncTableName.ErpContracts]: undefined,
  [SyncTableName.DirectoryEngineBrands]: undefined,
  [SyncTableName.DirectoryServices]: undefined,
  [SyncTableName.DirectoryNomenclatureGroups]: undefined,
  [SyncTableName.DirectoryUnits]: undefined,
  [SyncTableName.DirectoryStockWriteOffReasons]: undefined,
  [SyncTableName.DirectoryCategories]: undefined,
  [SyncTableName.DirectoryPositions]: undefined,
  [SyncTableName.DirectoryDepartments]: undefined,
  [SyncTableName.UiScreens]: uiScreens,
  // B5c-2: инструмент и справочник свойств пишут клиенты push-ом — ошибки чинятся.
  [SyncTableName.DirectoryToolProperties]: directoryToolProperties,
  [SyncTableName.ErpToolInstances]: erpToolInstances,
  [SyncTableName.Users]: undefined,
  [SyncTableName.UserSectionAccess]: undefined,
  [SyncTableName.ErpNomenclature]: undefined,
  [SyncTableName.ErpEngineAssemblyBom]: undefined,
  [SyncTableName.ErpEngineAssemblyBomLines]: undefined,
  [SyncTableName.ErpEngineAssemblyBomBrandLinks]: undefined,
  [SyncTableName.ErpEngineInstances]: undefined,
  [SyncTableName.ErpRegStockBalance]: undefined,
  [SyncTableName.ErpRegStockMovements]: undefined,
  // E2.3 (21.09): клиент пишет строки списка деталей сам — ошибочные pending-строки чинятся.
  [SyncTableName.ErpEngineInventoryLines]: erpEngineInventoryLines,
  // Платежи договоров (contract-payments-strict-2026-10): клиент пишет сам — чинятся так же.
  [SyncTableName.ErpContractPaymentSlots]: erpContractPaymentSlots,
  [SyncTableName.ErpContractPaymentPayments]: erpContractPayments,
  // Карточки двигателей (план engine-cards-strict-2026-10, E3): клиент пишет сам
  // push-ом с E3b — ошибочные pending-строки чинятся так же. В E3a пуша ещё нет,
  // запись здесь — только чтобы карта была полной к моменту E3b.
  [SyncTableName.ErpEngineCards]: erpEngineCards,
  // Реестр номеров РМЗ — pull-only: клиент в него не пишет, чинить нечего.
  [SyncTableName.ErpEngineNumbers]: undefined,
  // Карточки изделий (заказ владельца 09.12.2026): клиент пишет их push-ом, как
  // карточки двигателей, — ошибочные pending-строки чинятся так же.
  [SyncTableName.ErpProductCards]: erpProductCards,
  // Реестр номеров изделий — pull-only: клиент в него не пишет, чинить нечего.
  [SyncTableName.ErpProductCardNumbers]: undefined,
  // Кладовщик (СИЗ), MVP — pull-only: клиент в них не пишет, чинить нечего.
  [SyncTableName.PpeNormSets]: undefined,
  [SyncTableName.PpeNormLines]: undefined,
  [SyncTableName.PpeIssueCards]: undefined,
  [SyncTableName.PpeCardNorms]: undefined,
  [SyncTableName.PpeIssueEntries]: undefined,
  // Кладовщик (СИЗ), фаза 2 — pull-only: клиент в них не пишет, чинить нечего.
  [SyncTableName.PpeAbsences]: undefined,
  [SyncTableName.PpeGroups]: undefined,
  [SyncTableName.PpeGroupMembers]: undefined,
  [SyncTableName.PpeGroupNorms]: undefined,
  [SyncTableName.PpeCollectives]: undefined,
  [SyncTableName.PpeCollectiveLines]: undefined,
  // Умолчания подписей (PR-5) — pull-only: клиент в них не пишет, чинить нечего.
  [SyncTableName.SignatureDefaults]: undefined,
  // Производственная программа (ПП) — pull-only: план ведёт серверная дверь, клиент читает.
  [SyncTableName.ErpProductionPrograms]: undefined,
  [SyncTableName.ErpProductionProgramRows]: undefined,
  // Рекламации двигателя — pull-only: очередь заездов ведёт серверная дверь, клиент читает.
  [SyncTableName.ErpEngineReclamations]: undefined,
  // Реестр заездов двигателя — pull-only: строки ведут триггеры и публикатор, клиент читает.
  [SyncTableName.ErpEngineVisits]: undefined,
  // Экземпляры деталей (этап B) — pull-only: пишет серверная дверь и публикатор.
  [SyncTableName.ErpPartInstances]: undefined,
  [SyncTableName.ErpPartInstanceEvents]: undefined,
  // Детский и организационный модуль — pull-only: ведёт серверная дверь, клиент читает.
  [SyncTableName.ErpEmployeeChildren]: erpEmployeeChildren,
  [SyncTableName.ErpOrgEvents]: erpOrgEvents,
  [SyncTableName.ErpGiftRecords]: erpGiftRecords,
  // Сотрудники СИЗ (PR-6) — pull-only зеркало двери импорта ЗУП.
  [SyncTableName.ErpEmployeeCards]: undefined,
  [SyncTableName.Employees]: undefined,
  // Приказ о СИЗ (Минтруд 767н) — pull-only: сервер ведёт двери, клиент читает.
  [SyncTableName.PpeOccupationRef]: undefined,
  [SyncTableName.PpeNormLineSpecs]: undefined,
  [SyncTableName.PpeEmployeeCards]: undefined,
  [SyncTableName.PpePrintTemplates]: undefined,
};
const IN_ARRAY_CHUNK = 400;

/**
 * Mark pending rows for a specific table as 'error'.
 * If ids are provided, only those rows are marked; otherwise all pending rows.
 */
export async function markPendingError(db: BetterSQLite3Database, table: SyncTableName, ids?: string[]) {
  const drizzleTable = DRIZZLE_TABLE_MAP[table];
  if (!drizzleTable) return;
  if (ids && ids.length > 0) {
    for (let i = 0; i < ids.length; i += IN_ARRAY_CHUNK) {
      const chunk = ids.slice(i, i + IN_ARRAY_CHUNK);
      await db.update(drizzleTable).set({ syncStatus: 'error' }).where(inArray(drizzleTable.id, chunk));
    }
  } else {
    await db.update(drizzleTable).set({ syncStatus: 'error' }).where(eq(drizzleTable.syncStatus, 'pending'));
  }
}

/**
 * Отметка о прочтении: прекратить попытку отправить — НО НЕ ТЕРЯТЬ САМУ ОТМЕТКУ.
 *
 * Сервер отвечает «дубликат» (`chat_reads_message_user_uq`), когда отметка о
 * прочтении у него УЖЕ есть — по паре «сообщение + пользователь». Значит, её
 * не надо отправлять повторно: отметка на сервере есть.
 *
 * Раньше здесь строка УДАЛЯЛАСЬ, и это была потеря отметки: удалённая строка —
 * это «я этого не читал», и сообщение снова попадало в непрочитанные. Колокольчик
 * на вкладке «Верстак» загорался снова и больше не гас (промт КАРМАНА #1015).
 *
 * Теперь строка остаётся и переходит в `synced`: отметка «я это прочитал» —
 * достоверный факт, а не черновик. При следующем pull сервер пришлёт свою
 * копию той же отметки, и клиент сойдёт по паре «сообщение + пользователь»
 * (переподстановка по паре — `syncService.ts`, блок `chat_reads`).
 */
export async function settlePendingChatReads(db: BetterSQLite3Database, messageIds: string[], userId: string | null) {
  const ids = (messageIds ?? []).map((id) => String(id)).filter(Boolean);
  if (ids.length === 0) return 0;
  const pending = 'pending';
  const whereUser = userId ? eq(chatReads.userId, userId) : undefined;
  let totalChanges = 0;
  for (let i = 0; i < ids.length; i += IN_ARRAY_CHUNK) {
    const chunk = ids.slice(i, i + IN_ARRAY_CHUNK);
    const res = await db
      .update(chatReads)
      .set({ syncStatus: 'synced' })
      .where(and(eq(chatReads.syncStatus, pending), ...(whereUser ? [whereUser] : []), inArray(chatReads.messageId, chunk)));
    totalChanges += Number((res as any)?.changes ?? 0);
  }
  return totalChanges;
}

/**
 * Вернуть в очередь мастер-данные, которых сервер НЕ подтвердил.
 *
 * Что было (инцидент 02.12.2026, машины PC76 и PC34 — промт КАРМАНА #635):
 * после пересборки реплики клиент отправлял заново **все** строки `entity_types` и
 * `attribute_defs` — включая те, что сервер только что прислал и подтвердил
 * (`last_server_seq` стоит). Сервер отвергал их как устаревшие (безымянный отказ
 * `conflict`), клиент держал их в `pending` вечно, они съедали бюджет push'а каждый
 * тик — и таблицы за ними (`erp_engine_inventory_lines`, `audit_log`) не уезжали
 * вовсе. Из-за этого дрейф с машины уходил в `critical`, сервер заказывал ей ещё
 * одну пересборку — и так по кругу (у PC76 за сутки вышло одиннадцать пересборок
 * и одиннадцать тревог «очередь застряла»).
 *
 * Что здесь: в очередь возвращаются только строки, которых сервер не знает
 * (`last_server_seq` пуст) — их правда надо отправить. Подтверждённые сервером
 * остаются `synced`: слать их снова бессмысленно, сервер их не примет.
 */
export async function markAllEntityTypesPending(db: BetterSQLite3Database) {
  await db
    .update(entityTypes)
    .set({ syncStatus: 'pending' })
    .where(and(eq(entityTypes.syncStatus, 'synced'), isNull(entityTypes.lastServerSeq)));
}

/**
 * Вернуть в очередь справочники атрибутов, которых сервер НЕ подтвердил.
 * См. `markAllEntityTypesPending` — почему подтверждённые сервером строки в очередь
 * не возвращаются.
 */
export async function markAllAttributeDefsPending(db: BetterSQLite3Database) {
  await db
    .update(attributeDefs)
    .set({ syncStatus: 'pending' })
    .where(and(eq(attributeDefs.syncStatus, 'synced'), isNull(attributeDefs.lastServerSeq)));
}
