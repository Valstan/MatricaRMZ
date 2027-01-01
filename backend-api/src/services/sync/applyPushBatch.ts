import {
  accessSectionMeta,
  SyncTableName,
  SystemIds,
  attributeDefRowSchema,
  attributeValueRowSchema,
  auditLogRowSchema,
  canSeeChatRoom,
  chatMessageRowSchema,
  chatReadRowSchema,
  chatRoomRowSchema,
  noteRowSchema,
  noteShareRowSchema,
  cardDraftRowSchema,
  cardDraftTombstoneWins,
  cardDraftFreshLiveBeatsTombstone,
  aiChatRequestRowSchema,
  entityRowSchema,
  entityTypeRowSchema,
  erpContractRowSchema,
  erpCounterpartyRowSchema,
  erpContractPaymentSlotRowSchema,
  erpContractPaymentRowSchema,
  erpEngineCardRowSchema,
  erpToolInstanceRowSchema,
  directoryToolPropertyRowSchema,
  uiScreenRowSchema,
  erpEngineNumberRowSchema,
  erpProductCardNumberRowSchema,
  erpProductCardRowSchema,
  directoryEngineBrandRowSchema,
  directoryServiceRowSchema,
  erpEngineInventoryLineRowSchema,
  operationRowSchema,
  userRowSchema,
  warehouseLocationRowSchema,
  userSectionAccessRowSchema,
  sectionLevelFor,
  SyncTableRegistry,
  toSyncRow,
  LWW_REJECTED_REASON,
  type SyncPushRequest,
  type AccessSection,
} from '@matricarmz/shared';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { db } from '../../database/db.js';
import { applyAiChatPushPolicy } from './aiChatPushPolicy.js';
import { PG_SYNC_TABLES } from './pgSyncTables.js';
import { getSectionMembershipForLogin } from './restrictedWorkOrders.js';
import { diffEngineCardPushTrail } from '../engineStrictService.js';
import { logInfo, logWarn } from '../../utils/logger.js';
import { listEmployeesAuth } from '../employeeAuthService.js';
import { formatTelegramMessage, sendTelegramMessage } from '../telegramBotService.js';
import {
  attributeDefs,
  attributeValues,
  auditLog,
  chatMessages,
  chatReads,
  chatRooms,
  diagnosticsSnapshots,
  entities,
  entityTypes,
  erpContracts,
  erpCounterparties,
  erpContractPaymentSlots,
  erpContractPayments,
  erpEngineCards,
  erpToolInstances,
  directoryToolProperties,
  erpNomenclature,
  erpEngineNumbers,
  erpProductCardNumbers,
  erpProductCards,
  directoryEngineBrands,
  directoryServices,
  erpEngineInventoryLines,
  notes,
  noteShares,
  cardDrafts,
  aiChatRequests,
  operations,
  rowOwners,
  syncState,
  userPresence,
  users,
  userSectionAccess,
  warehouseLocations,
  uiScreens,
} from '../../database/schema.js';

// Потолок id в снимке пропусков: снимок пишется на КАЖДЫЙ push с пропуском, а
// здоровье конвейера считает различные строки за сутки. Реальные значения —
// единицы; потолок нужен, чтобы разовый мусорный батч не раздул payload.
const SKIPPED_ROW_IDS_CAP = 200;

/**
 * Таблицы-зеркала серверных дверей: Кладовщик (СИЗ), умолчания подписей, сотрудники СИЗ.
 *
 * Строки этих таблиц ведут серверные двери обычными insert/update, а публикаторы зеркал
 * доводят их до журнала через `writeSyncChanges` — то есть через этот же путь применения.
 * Обработчик им нужен ровно ради двух вещей: снять `sync_status='pending'` и собрать seq.
 * Без первого публикатор переотправляет те же строки каждый тик (журнал пухнет: 29 записей
 * на одну строку за полчаса — поймано смоуком PR-6, 2026-10-17), без второго инкрементальный
 * pull (`last_server_seq > since`) не отдаёт строку вовсе.
 *
 * Вторая половина механизма — эти же таблицы в карте `PG_SYNC_TABLES` (штамп `stampRowSeq`
 * в журнале + холодный снапшот). Новую таблицу зеркала заводить сразу в двух местах:
 * здесь и в pgSyncTables.ts (сторож — mirrorTables.guard.test.ts).
 */
export const SERVER_MIRROR_TABLES = [
  SyncTableName.ErpEmployeeCards,
  SyncTableName.Employees,
  SyncTableName.PpeNormSets,
  SyncTableName.PpeNormLines,
  SyncTableName.PpeIssueCards,
  SyncTableName.PpeCardNorms,
  SyncTableName.PpeIssueEntries,
  SyncTableName.PpeAbsences,
  SyncTableName.PpeGroups,
  SyncTableName.PpeGroupMembers,
  SyncTableName.PpeGroupNorms,
  SyncTableName.PpeCollectives,
  SyncTableName.PpeCollectiveLines,
  // Приказ о СИЗ (Минтруд 767н): профессии с пунктами приложений, «приказные» строки
  // норм, личная карточка по форме приложения №3, шаблоны печатных форм. Без них
  // издатель переотправляет строки каждый тик (журнал пухнет), а инкрементальный
  // pull их не отдаёт — ровно тот случай, что описан в комментарии выше.
  SyncTableName.PpeOccupationRef,
  SyncTableName.PpeNormLineSpecs,
  SyncTableName.PpeEmployeeCards,
  SyncTableName.PpePrintTemplates,
  SyncTableName.SignatureDefaults,
  // Производственная программа (ПП): шапка плана и его строки. Ведёт серверная
  // дверь (productionProgramService), издатель зеркала доводит их до журнала.
  // Без записи здесь `sync_status='pending'` не снимался — издатель переотправлял
  // те же строки каждый тик (журнал пухнет), а инкрементальный pull их не отдавал.
  SyncTableName.ErpProductionPrograms,
  SyncTableName.ErpProductionProgramRows,
  // Рекламации двигателя: очередь заездов ведёт серверная дверь, издатель зеркала
  // доводит их до журнала. Без записи здесь `sync_status='pending'` не снимался —
  // издатель переотправлял те же строки каждый тик (журнал пухнет), а
  // инкрементальный pull их не отдавал.
  SyncTableName.ErpEngineReclamations,
  // B5b: складские справочники — строгие зеркала EAV + публикатор словарей.
  SyncTableName.DirectoryNomenclatureGroups,
  SyncTableName.DirectoryUnits,
  SyncTableName.DirectoryStockWriteOffReasons,
  // B5d: категории — строгая таблица, publisher + дверь /categories.
  SyncTableName.DirectoryCategories,
  // B5d: должности — строгая таблица, publisher + дверь /positions.
  SyncTableName.DirectoryPositions,
  // B5d: подразделения — строгая таблица, publisher + дверь /departments.
  SyncTableName.DirectoryDepartments,
  // Реестр заездов двигателя: строки ведут триггеры и публикатор зеркала; без этой
  // записи pending не снимался бы, а pull не отдавал бы заезды.
  SyncTableName.ErpEngineVisits,
  // Реестр экземпляров деталей: журнал ведёт серверная дверь и публикатор; без записи
  // здесь pending не снимался бы, а pull не отдавал бы экземпляры.
  SyncTableName.ErpPartInstances,
  SyncTableName.ErpPartInstanceEvents,
  // Детский и организационный модуль: карточки детей, мероприятия и журнал выдачи ведут
  // серверные двери, издатель зеркала доводит их до журнала. Без записи здесь
  // `sync_status='pending'` не снимался бы — издатель переотправлял бы те же строки
  // каждый тик (журнал пухнет), а инкрементальный pull их не отдал бы.
  SyncTableName.ErpEmployeeChildren,
  SyncTableName.ErpOrgEvents,
  SyncTableName.ErpGiftRecords,
] as const;

// Специальный “контейнер” для операций заявок в снабжение.
// Клиент использует этот UUID как operations.engine_entity_id для supply_request.
const SUPPLY_REQUESTS_CONTAINER_ENTITY_ID = SystemIds.SupplyRequestsContainerEntityId;
const SUPPLY_REQUESTS_CONTAINER_TYPE_ID = SystemIds.SupplyRequestsContainerEntityTypeId;
const SUPPLY_REQUESTS_CONTAINER_TYPE_CODE = SystemIds.SupplyRequestsContainerEntityTypeCode;
const WORK_ORDERS_CONTAINER_ENTITY_ID = SystemIds.WorkOrdersContainerEntityId;
const WORK_ORDERS_CONTAINER_TYPE_ID = SystemIds.WorkOrdersContainerEntityTypeId;
const WORK_ORDERS_CONTAINER_TYPE_CODE = SystemIds.WorkOrdersContainerEntityTypeCode;

function nowMs() {
  return Date.now();
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function isLikelyDebugClientId(value: string) {
  const v = String(value || '').trim();
  // Typical ad-hoc/debug ids used in local probes (e.g. "c1", "u1").
  // Real workstation ids are much longer (hostname + uuid) and should keep warn-level visibility.
  return /^[a-z]\d{1,4}$/i.test(v);
}

function normalizeOpFromRow(row: { deleted_at?: number | null | undefined }): 'upsert' | 'delete' {
  return row.deleted_at ? 'delete' : 'upsert';
}

type SyncActor = { id: string; username: string; role?: string };

export type AppliedSyncChange = {
  table: SyncTableName;
  rowId: string;
  op: 'upsert' | 'delete';
  payloadJson: string;
  /**
   * Номер журнала, под которым строка лежит на сервере.
   *
   * Клиенту он нужен, чтобы знать версию своей строки: база правки — это
   * `last_server_seq` строки (версия, которую клиент видел, когда правил), и
   * сервер сверяет по ней («база старше серверной копии ⇒ отказ»). Без номера
   * клиент знает свою строку только по pull'у, а до pull'а база протухает: сервер
   * принял правку и поставил строке свежий номер журнала, а клиент об этом
   * номере ещё не знает ⇒ следующая правка той же строки уходит в отказ
   * «серверная копия новее», и клиент роняет её с очереди (правка оператора
   * теряется).
   *
   * Номер приходит ТОЛЬКО для реально применённой строки: отвергнутая строка
   * номер не двигает (промт КАРМАНА #1080) — иначе клиент записал бы себе
   * номер, которого сервер ему не давал.
   */
  serverSeq?: number;
};

export type SyncIdRemaps = {
  entity_types: Record<string, string>;
  attribute_defs: Record<string, string>;
  /**
   * Строка значения атрибута: id клиента → id серверной строки.
   *
   * Сервер хранит значение по паре «сущность+поле», и если такая строка уже
   * есть, id пришедшей от клиента строки ЗАМЕНЯЕТСЯ на серверный. Клиент об
   * этом не знал (в отчёте были только entity_types/attribute_defs) — его строка
   * навсегда оставалась с чужим id, подтверждение приходило с серверным id,
   * pending не снимался, и клиент слал ту же строку снова и снова (прод-инцидент
   * 03.11.2026: 3.6 млн записей в журнале за сутки от одной машины).
   */
  attribute_values: Record<string, string>;
};

export type SyncSkippedRow = {
  table: SyncTableName;
  row_id: string;
  reason: string;
  dependency?: string;
  missing_id?: string;
  permanent?: boolean;
};

type ApplyPushOptions = {
  collectChanges?: AppliedSyncChange[];
  /** Recovery mode for server-side replay from canonical ledger state.
   * In this mode stale/older rows are dropped, but batch does not fail. */
  allowSyncConflicts?: boolean;
  /**
   * Базовый seq каждой строки — версия, которую клиент видел, когда правил.
   *
   * Ключ: `${SyncTableName}:${rowId}`. Заполняет сервер (writeSyncService) ДО того,
   * как в строку вписывается свежий номер журнала: сверка конфликта идёт по базе
   * клиента, иначе отказ по устареванию недостижим (серверный номер всегда свежее
   * текущего) и скомпрометированный клиент молча откатывает чужие правки по всему
   * парку. (аудит 2026-11-29, F-D01)
   */
  clientBaseSeqByKey?: Map<string, number | null>;
};

type TelegramNotification = {
  senderUserId: string;
  recipientUserId: string | null;
  bodyText: string;
};

function safeActor(a: SyncActor): SyncActor {
  return {
    id: String(a?.id ?? ''),
    username: String(a?.username ?? '').trim() || 'unknown',
    role: String(a?.role ?? ''),
  };
}

function isBulkEntityTypeRow(r: { code?: unknown; name?: unknown }): boolean {
  const code = String(r?.code ?? '');
  const name = String(r?.name ?? '');
  return code.startsWith('t_bulk_') || name.startsWith('Type Bulk ');
}

export async function applyPushBatch(
  req: SyncPushRequest,
  actorRaw: SyncActor,
  applyOpts: ApplyPushOptions = {},
): Promise<{
  applied: number;
  changes?: AppliedSyncChange[];
  idRemaps: SyncIdRemaps;
  skipped: SyncSkippedRow[];
  engineChanges: Array<{
    id: string;
    entries: Array<[code: string, value: unknown]>;
    prev: Record<string, unknown> | null;
  }>;
}> {
  const appliedAt = nowMs();
  const actor = safeActor(actorRaw);
  const actorId = isUuid(actor.id) ? actor.id : '';
  if (!actorId && actor.id) {
    logInfo('sync actor id is not uuid, using anonymous actor id', {
      actor_id: actor.id,
      actor: actor.username,
      client_id: req.client_id,
    });
  }
  const actorRole = String(actor.role ?? '').toLowerCase();
  const actorIsAdmin = actorRole === 'admin' || actorRole === 'superadmin';
  const collected = applyOpts.collectChanges ?? null;
  /** id строки значения атрибута: id клиента → id серверной строки (пара «сущность+поле»). */
  const attributeValueIdRemap: Record<string, string> = {};
  const telegramNotifications: TelegramNotification[] = [];
  const skipCounters = new Map<string, number>();
  const skippedRows: SyncSkippedRow[] = [];
  const isReplayClient = req.client_id === 'ledger-replay';
  const isDebugClient = isLikelyDebugClientId(req.client_id);
  const logSkip = isReplayClient || isDebugClient ? logInfo : logWarn;

  function addSkipMetric(kind: 'dependency' | 'conflict', table: SyncTableName, count: number, dependency?: string) {
    if (!Number.isFinite(count) || count <= 0) return;
    const key = `${kind}|${table}|${dependency ?? ''}`;
    skipCounters.set(key, (skipCounters.get(key) ?? 0) + Math.floor(count));
  }

  function addSkippedRow(entry: SyncSkippedRow) {
    if (!entry.row_id) return;
    skippedRows.push(entry);
  }

  /**
   * Строки, отброшенные LWW-гейтом внутри upsert'а (`setWhere`).
   *
   * `ON CONFLICT DO UPDATE ... WHERE` выбрасывает строку МОЛЧА: она не пишется и
   * не возвращается в `RETURNING` ⇒ о ней не узнаёт ни клиент, ни счётчик
   * «применено». Клиент о таком отказе не знает ⇒ строка остаётся `pending` и
   * уходит в следующий push снова и снова — ровно тот класс «очередь отправки
   * застряла» (инцидент 02.12.2026, машина PC54: строки `erp_engine_inventory_lines`
   * отправлялись, а счётчик очереди на клиенте не падал).
   *
   * Отсев по LWW значит одно: серверная копия строки новее присланной ⇒ клиент
   * по причине `lww_rejected` снимает `pending` (политика `skipReasonPolicy`).
   *
   * Зеркала серверных дверей (см. `SERVER_MIRROR_TABLES`) сюда НЕ входят: там
   * отказ означает «устаревший снимок публикатора» — строка обязана остаться в
   * очереди и уехать следующим тиком, уже свежим содержимым.
   */
  function reportLwwRefusedRows(tableName: SyncTableName, rows: any[], writtenIds: Set<string>): number {
    const refused = rows.filter((r) => !writtenIds.has(String(r?.id ?? '')));
    if (refused.length === 0) return 0;
    addSkipMetric('conflict', tableName, refused.length);
    for (const r of refused) {
      addSkippedRow({ table: tableName, row_id: String(r?.id ?? ''), reason: LWW_REJECTED_REASON });
    }
    logSkip('sync rows rejected by LWW guard in upsert', {
      table: tableName,
      count: refused.length,
      client_id: req.client_id,
      user: actor.username,
    });
    return refused.length;
  }

  // Первые несколько недостающих id — в журнал: без них диагноз «какой двигатель не доехал»
  // требовал доступа к машине оператора (04.09.2026: PC19 неделю пушил 8 нарядов на
  // двигатель, которого нет на сервере, а сервер писал только «missing: 8»).
  function missingIdSample(rows: Array<Record<string, unknown>>, missingIdField: string, limit = 5): string[] {
    return Array.from(new Set(rows.map((r) => String(r[missingIdField] ?? '')).filter(Boolean))).slice(0, limit);
  }

  function addDependencySkippedRows(
    table: SyncTableName,
    rows: Array<Record<string, unknown>>,
    dependency: string,
    missingIdField: string,
  ) {
    for (const row of rows) {
      addSkippedRow({
        table,
        row_id: String(row.id ?? ''),
        reason: 'missing_dependency',
        dependency,
        missing_id: String(row[missingIdField] ?? ''),
      });
    }
  }

  function parseRows<T>(
    table: SyncTableName,
    raw: unknown[],
    schema: { safeParse: (input: unknown) => { success: boolean; data?: T } },
  ): T[] {
    const parsed: T[] = [];
    let invalid = 0;
    const sampleIds: string[] = [];
    for (const row of raw) {
      const res = schema.safeParse(row);
      if (res.success) {
        parsed.push(res.data as T);
        continue;
      }
      invalid += 1;
      const id = (row as any)?.id;
      if (sampleIds.length < 5 && id) sampleIds.push(String(id));
      if (id) {
        // Отказ НАЗВАН и ПОСТОЯНЕН: строка не проходит схему сервера, повтор её не
        // починит — клиент кладёт её в `error` + карантин и показывает оператору.
        addSkippedRow({
          table,
          row_id: String(id),
          reason: 'invalid_row',
          permanent: true,
        });
      }
    }
    if (invalid > 0) {
      logWarn('sync invalid rows dropped', {
        table,
        invalid,
        sample_ids: sampleIds,
        client_id: req.client_id,
        user: actor.username,
      });
    }
    return parsed;
  }

  // В батче шли карточки (двигателя или изделия) — тогда после коммита надо дёрнуть
  // сверку номера карточки изделия. Флаг объявлен ДО транзакции (внутри её он не виден
  // после закрытия), а выставляется только при фактически применённых строках.
  let sawCards = false;
  // Карточки ИЗДЕЛИЙ из этого батча: для них после коммита заводится складская позиция
  // (зеркало карточки, Э6.1). Собираем здесь, применяем после транзакции.
  const productCardsForMirror: Array<{ id: string; name: string }> = [];

  const result = await db.transaction(async (tx) => {
    // Обновляем/создаем sync_state строку (последнее время push).
    await tx
      .insert(syncState)
      .values({
        clientId: req.client_id,
        lastPushedAt: appliedAt,
        lastPulledAt: null,
        lastPulledServerSeq: 0,
      })
      .onConflictDoUpdate({
        target: syncState.clientId,
        set: { lastPushedAt: appliedAt },
      });

    let applied = 0;

    // Заявки EAV-следа карточек двигателей (E3a): копятся в ветке erp_engine_cards,
    // исполняются ПОСЛЕ коммита транзакции (writeSyncChanges) — след идёт отдельным
    // коннектом через триггер зеркала и внутри транзакции встал бы в deadlock с ней.
    const engineChanges: Array<{
      id: string;
      entries: Array<[code: string, value: unknown]>;
      prev: Record<string, unknown> | null;
    }> = [];

    // Presence heartbeat: treat every push as "user is active now".
    // We do it server-side (do not trust client-provided presence payloads).
    if (actorId) {
      const presencePayload = {
        id: actorId,
        user_id: actorId,
        last_activity_at: appliedAt,
        created_at: appliedAt,
        updated_at: appliedAt,
        deleted_at: null,
        sync_status: 'synced',
      };
      await tx
        .insert(userPresence)
        .values({
          id: actorId as any,
          userId: actorId as any,
          lastActivityAt: appliedAt,
          createdAt: appliedAt,
          updatedAt: appliedAt,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoUpdate({
          target: userPresence.id,
          set: {
            userId: sql`excluded.user_id`,
            lastActivityAt: sql`excluded.last_activity_at`,
            updatedAt: sql`excluded.updated_at`,
            deletedAt: sql`excluded.deleted_at`,
            syncStatus: 'synced',
          },
        });
      await updateSeqAndCollect(userPresence, SyncTableName.UserPresence, [presencePayload]);
      applied += 1;
    }

    // Deferred ownership records -- collected during the transaction, flushed in one bulk INSERT.
    const pendingOwners: Array<{
      tableName: string;
      rowId: string;
      ownerUserId: string | null;
      ownerUsername: string | null;
    }> = [];

    function queueOwner(tableName: string, rowId: string, owner: { userId: string | null; username: string | null }) {
      pendingOwners.push({
        tableName,
        rowId,
        ownerUserId: owner.userId || null,
        ownerUsername: owner.username ?? null,
      });
    }

    async function flushOwners() {
      if (pendingOwners.length === 0) return;
      // Chunk to avoid exceeding PG parameter limits (~65535 params, 6 params per row -> max ~10000 per chunk)
      const CHUNK = 5000;
      for (let i = 0; i < pendingOwners.length; i += CHUNK) {
        const chunk = pendingOwners.slice(i, i + CHUNK);
        await tx
          .insert(rowOwners)
          .values(
            chunk.map((o) => ({
              id: randomUUID(),
              tableName: o.tableName,
              rowId: o.rowId as any,
              ownerUserId: o.ownerUserId ? (o.ownerUserId as any) : null,
              ownerUsername: o.ownerUsername,
              createdAt: appliedAt,
            })),
          )
          .onConflictDoNothing();
      }
    }

    async function ensureSupplyRequestsContainer() {
      // 1) entity_type (idempotent)
      const insertedType = await tx
        .insert(entityTypes)
        .values({
          id: SUPPLY_REQUESTS_CONTAINER_TYPE_ID as any,
          code: SUPPLY_REQUESTS_CONTAINER_TYPE_CODE,
          name: 'System container',
          createdAt: appliedAt,
          updatedAt: appliedAt,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoNothing()
        .returning({ id: entityTypes.id });
      if (insertedType.length > 0) {
        const payload = {
          id: SUPPLY_REQUESTS_CONTAINER_TYPE_ID,
          code: SUPPLY_REQUESTS_CONTAINER_TYPE_CODE,
          name: 'System container',
          created_at: appliedAt,
          updated_at: appliedAt,
          deleted_at: null,
          sync_status: 'synced',
        };
        await updateSeqAndCollect(entityTypes, SyncTableName.EntityTypes, [payload]);
      }

      // 2) entity (idempotent)
      const insertedEntity = await tx
        .insert(entities)
        .values({
          id: SUPPLY_REQUESTS_CONTAINER_ENTITY_ID as any,
          typeId: SUPPLY_REQUESTS_CONTAINER_TYPE_ID as any,
          createdAt: appliedAt,
          updatedAt: appliedAt,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoNothing()
        .returning({ id: entities.id });
      if (insertedEntity.length > 0) {
        const payload = {
          id: SUPPLY_REQUESTS_CONTAINER_ENTITY_ID,
          type_id: SUPPLY_REQUESTS_CONTAINER_TYPE_ID,
          created_at: appliedAt,
          updated_at: appliedAt,
          deleted_at: null,
          sync_status: 'synced',
        };
        await updateSeqAndCollect(entities, SyncTableName.Entities, [payload]);
      }
    }

    async function ensureWorkOrdersContainer() {
      const insertedType = await tx
        .insert(entityTypes)
        .values({
          id: WORK_ORDERS_CONTAINER_TYPE_ID as any,
          code: WORK_ORDERS_CONTAINER_TYPE_CODE,
          name: 'System container (work orders)',
          createdAt: appliedAt,
          updatedAt: appliedAt,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoNothing()
        .returning({ id: entityTypes.id });
      if (insertedType.length > 0) {
        const payload = {
          id: WORK_ORDERS_CONTAINER_TYPE_ID,
          code: WORK_ORDERS_CONTAINER_TYPE_CODE,
          name: 'System container (work orders)',
          created_at: appliedAt,
          updated_at: appliedAt,
          deleted_at: null,
          sync_status: 'synced',
        };
        await updateSeqAndCollect(entityTypes, SyncTableName.EntityTypes, [payload]);
      }

      const insertedEntity = await tx
        .insert(entities)
        .values({
          id: WORK_ORDERS_CONTAINER_ENTITY_ID as any,
          typeId: WORK_ORDERS_CONTAINER_TYPE_ID as any,
          createdAt: appliedAt,
          updatedAt: appliedAt,
          deletedAt: null,
          syncStatus: 'synced',
        })
        .onConflictDoNothing()
        .returning({ id: entities.id });
      if (insertedEntity.length > 0) {
        const payload = {
          id: WORK_ORDERS_CONTAINER_ENTITY_ID,
          type_id: WORK_ORDERS_CONTAINER_TYPE_ID,
          created_at: appliedAt,
          updated_at: appliedAt,
          deleted_at: null,
          sync_status: 'synced',
        };
        await updateSeqAndCollect(entities, SyncTableName.Entities, [payload]);
      }
    }

    /**
     * Отсев устаревших строк перед применением.
     *
     * Отказ по устареванию (`lww_rejected`) — серверная копия строки новее
     * присланной. Раньше он был МОЛЧАЛИВЫМ: строка просто выпадала из батча, и
     * клиент об этом не узнавал — она навсегда оставалась `pending` и уходила в
     * каждый push снова и снова (класс «строка создана локально, а на сервер не
     * уехала», письмо проекта в Мозг 24.11.2026). Теперь отказ назван, и клиент
     * по нему снимает `pending`: серверная копия новее, её привезёт pull.
     *
     * `staleReason` — как называть такой отказ для этой таблицы. Умолчание —
     * `lww_rejected`: отсев по seq означает ровно одно — серверная копия строки
     * новее присланной, клиенту её привезёт pull, и клиент ДОЛЖЕН снять `pending`
     * (политика `skipReasonPolicy`). Прежнее умолчание `conflict` читалось
     * клиентом как «ждёт зависимости» ⇒ строка оставалась `pending` навсегда и
     * уходила в каждый push снова и снова (инцидент 02.12.2026, PC54: 46
     * `entity_types` + 317 `attribute_defs` сервер отвергал с причиной `conflict`
     * без малого сутки подряд — счётчик очереди не падал, а бюджет push'а эти
     * строки съедали каждый тик, и таблицы за ними в очереди (`erp_engine_inventory_lines`)
     * не уезжали вовсе: 1667 строк в очереди при 129 отправленных).
     *
     * Таблица, которой имя отказа нужно оставить своим, передаёт `staleReason`
     * явно (зеркала серверных дверей — их поведение не меняем).
     */
    async function filterStaleBySeqOrUpdatedAt(
      table: any,
      rows: any[],
      tableName: SyncTableName,
      opts?: { allowConflicts?: boolean; allowSyncConflicts?: boolean; staleReason?: string },
    ): Promise<any[]> {
      if (rows.length === 0) return rows;
      const ids = rows.map((r) => r.id);
      const existing = await tx
        .select({ id: table.id, updatedAt: table.updatedAt, deletedAt: table.deletedAt, lastServerSeq: table.lastServerSeq })
        .from(table)
        .where(inArray(table.id, ids as any));
      const map = new Map<string, { updatedAt: number; deletedAt: number | null; lastServerSeq: number | null }>();
      for (const r of existing as any[]) {
        if (r?.id) {
          map.set(String(r.id), {
            updatedAt: Number(r.updatedAt),
            deletedAt: r.deletedAt ?? null,
            lastServerSeq: r.lastServerSeq == null ? null : Number(r.lastServerSeq),
          });
        }
      }
      let conflicts = 0;
      const conflictIds: string[] = [];
      /**
       * Базовый seq для сверки конфликта: клиентский (версия строки, которую клиент
       * видел) — если сервер его сохранил; иначе `last_server_seq` из строки, как было
       * (серверные пути пишут прямо в него).
       *
       * Раньше сервер перетирал клиентский seq свежим номером журнала ДО сверки, и
       * отказ по устареванию был недостижим: строка с ЧУЖИМ (старым) содержимым
       * проходила как обычная правка и откатывала чужую работу по всему парку.
       * (аудит 2026-11-29, F-D01)
       */
      const conflictBaseSeq = (row: any): number | null => {
        const base = applyOpts.clientBaseSeqByKey?.get(`${tableName}:${String(row?.id ?? '')}`);
        if (base !== undefined) return base;
        return row?.last_server_seq == null ? null : Number(row.last_server_seq);
      };
      // Seq-less «воскрешение» поверх серверного тумбстоуна — всегда per-row отказ,
      // НЕ общий throw: это ретрай оффлайн-очереди (напр. self-heal requeue клиента),
      // и одна такая строка не имеет права блокировать push всей машины (правило M49).
      const undeleteSkippedIds: string[] = [];
      // Отказ по устареванию (серверная копия новее) — раньше молчаливый.
      const lwwSkippedIds: string[] = [];
      const filtered = rows.filter((r) => {
        const cur = map.get(String(r.id));
        if (!cur || !Number.isFinite(cur.updatedAt)) return true;
        // П1 (общие правила черновиков, `shared/src/domain/cardDraftSyncRules.ts`):
        // СЪЁМ черновика — не правка содержимого, и гейт устаревания его не отбивает.
        // Съём приходит от карточки, которую оператор уже сохранил: содержимое
        // черновика после этого всё равно выбрасывается, а второй писатель у строки
        // черновика не бывает (id — детерминированный uuid v5 от владельца+машины+
        // карточки). Без этого правила съём отбивался как «устаревшая строка»,
        // серверная копия оставалась живой, клиент ронял съём с очереди, а pull
        // привозил живую копию обратно — черновик висел в панели (инцидент
        // 03.12.2026, PC76: `server.sync.conflict_resolved` по `card_drafts`).
        if (cardDraftTombstoneWins(tableName, r)) return true;
        // П4 (общие правила черновиков, `shared/src/domain/cardDraftSyncRules.ts`):
        // СВЕЖАЯ живая правка черновика переживает СТАРЫЙ тумстоун. Оператор
        // сохранил карточку (черновик снят), потом снова её правил — это новая
        // работа, и она должна доехать. Без этого правила сервер отбивал такую
        // правку как «воскрешение поверх тумстоуна», а pull затем затирал её
        // серверным тумстоуном — правка оператора пропадала молча.
        //
        // Правило живёт в общем модуле и работает симметрично: на сервере
        // `r` — приехавшая правка, `cur` — текущая (снятая) строка сервера.
        if (cardDraftFreshLiveBeatsTombstone(tableName, r, cur)) return true;
        const incomingSeq = conflictBaseSeq(r);
        const currentSeq = cur.lastServerSeq;
        if (incomingSeq != null && currentSeq != null) {
          if (incomingSeq < currentSeq) {
            conflicts += 1;
            conflictIds.push(String(r.id));
            return false;
          }
          return incomingSeq >= currentSeq;
        }
        if (incomingSeq != null && currentSeq == null) return true;
        if (incomingSeq == null && currentSeq != null) {
          const incomingDeleted = r.deleted_at != null;
          // If server already has a tombstone with a known seq, do not allow seq-less undelete.
          if (!incomingDeleted && cur.deletedAt != null) {
            undeleteSkippedIds.push(String(r.id));
            return false;
          }
          if (incomingDeleted && cur.deletedAt == null) return true;
          if (cur.updatedAt > r.updated_at) {
            lwwSkippedIds.push(String(r.id));
            return false;
          }
          return true;
        }
        if (r.deleted_at && cur.deletedAt == null) return true;
        if (cur.updatedAt > r.updated_at) {
          lwwSkippedIds.push(String(r.id));
          return false;
        }
        return true;
      });
      if (lwwSkippedIds.length > 0) {
        addSkipMetric('conflict', tableName, lwwSkippedIds.length, 'lww');
        logSkip('sync stale rows rejected (LWW guard)', {
          table: tableName,
          conflicts: lwwSkippedIds.length,
          client_id: req.client_id,
          user: actor.username,
        });
        for (const rowId of lwwSkippedIds) {
          addSkippedRow({ table: tableName, row_id: rowId, reason: opts?.staleReason ?? LWW_REJECTED_REASON });
        }
      }
      if (undeleteSkippedIds.length > 0) {
        addSkipMetric('conflict', tableName, undeleteSkippedIds.length, 'tombstone_undelete');
        logSkip('sync tombstone undelete rows skipped', {
          table: tableName,
          conflicts: undeleteSkippedIds.length,
          client_id: req.client_id,
          user: actor.username,
        });
        for (const rowId of undeleteSkippedIds) {
          // Отказ НАЗВАН: серверная копия (тумстоун — строка удалена) новее присланного
          // воскрешения ⇒ клиент снимает `pending` и берёт серверную копию pull'ом.
          //
          // Раньше причина была безымянной (`conflict`), а клиент читал её как «ждёт
          // зависимости» ⇒ строка висела в `pending` вечно, уходила в каждый push
          // снова и снова и поднимала тревогу «очередь застряла» (набор причин
          // закрыт — `shared/src/domain/syncSkipReasons.ts`).
          addSkippedRow({ table: tableName, row_id: rowId, reason: LWW_REJECTED_REASON });
        }
      }
      if (conflicts > 0) {
        addSkipMetric('conflict', tableName, conflicts);
        // Правило M49: одна устаревшая строка не имеет права блокировать push ВСЕЙ
        // машины. Отказ по устареванию — всегда per-row с ИМЕНЕМ (`lww_rejected`):
        // серверная копия строки новее, клиент по этой причине снимает `pending`
        // (политика `skipReasonPolicy`) и едет дальше.
        //
        // Раньше отсев без `allowSyncConflicts` ронял ВЕСЬ батч (`sync_conflict`):
        // клиент получал ошибку, терял всю пачку и держал её в `pending` — очередь
        // не уменьшалась никогда. Для `operations` и `erp_engine_inventory_lines` это
        // починили ещё в плане #114 (шаг 29), а остальные таблицы остались на старом
        // правиле: инцидент 02.12.2026, машина PC54 — 46 `entity_types` + 317
        // `attribute_defs` отвергались безымянно сутки подряд, а таблицы за ними в
        // очереди (`erp_engine_inventory_lines`) не уезжали вовсе.
        //
        // Явный запрет (`allowSyncConflicts: false`) остаётся для импортных скриптов,
        // которые сами ловят `sync_conflict`.
        const perRowRefusal = opts?.allowSyncConflicts ?? applyOpts.allowSyncConflicts ?? true;
        if (perRowRefusal) {
          logSkip('sync conflict rows skipped', {
            table: tableName,
            conflicts,
            client_id: req.client_id,
            user: actor.username,
          });
          for (const rowId of conflictIds) {
            addSkippedRow({
              table: tableName,
              row_id: rowId,
              reason: opts?.staleReason ?? LWW_REJECTED_REASON,
            });
          }
        } else if (!opts?.allowConflicts) {
          throw new Error(`sync_conflict: ${tableName} (${conflicts})`);
        }
      }
      return filtered;
    }

    async function applyLastServerSeq(table: any, pairs: Array<{ rowId: string; serverSeq: number }>) {
      if (pairs.length === 0) return;
      const ids = pairs.map((p) => p.rowId);
      const cases = sql.join(
        pairs.map((p) => sql`when ${table.id} = ${p.rowId} then ${Number(p.serverSeq)}::bigint`),
        sql.raw(' '),
      );
      const caseExpr = sql`case ${cases} end`;
      await tx.update(table).set({ lastServerSeq: caseExpr }).where(inArray(table.id, ids as any));
    }

    async function updateSeqAndCollect(table: any, tableName: SyncTableName, rows: any[]) {
      if (rows.length === 0) return;
      const pairs = rows
        .map((r) => ({
          rowId: String(r.id),
          serverSeq: Number(r.last_server_seq ?? r.lastServerSeq ?? NaN),
        }))
        .filter((p) => Number.isFinite(p.serverSeq));
      if (pairs.length > 0) await applyLastServerSeq(table, pairs);
      if (collected) {
        for (const r of rows) {
          // Номер, под которым строка лежит на сервере, — клиенту нужен, чтобы
          // знать версию своей строки (см. `AppliedSyncChange.serverSeq`).
          const seq = Number(r.last_server_seq ?? r.lastServerSeq ?? NaN);
          collected.push({
            table: tableName,
            rowId: String(r.id),
            op: normalizeOpFromRow(r),
            payloadJson: JSON.stringify(r),
            ...(Number.isFinite(seq) ? { serverSeq: seq } : {}),
          });
        }
      }
    }

    // Group incoming rows by table (so we can do bulk ops even if the client sent multiple packs).
    let grouped = new Map<SyncTableName, unknown[]>();
    for (const upsert of req.upserts) {
      const arr = grouped.get(upsert.table) ?? [];
      arr.push(...upsert.rows);
      grouped.set(upsert.table, arr);
    }

    // Important: `entity_types.code` is globally unique on server.
    // Some clients might have generated entity_type rows with different UUIDs but the same `code`,
    // which would break sync on insert with a unique constraint violation.
    // We remap incoming entity_type IDs to the server's existing IDs by matching `code`,
    // and then apply this remap to dependent tables (entities.type_id, attribute_defs.entity_type_id).
    const entityTypeIdRemap = new Map<string, string>(); // clientId -> serverId
    // Important: (attribute_defs.entity_type_id, attribute_defs.code) is unique on server.
    // Clients may generate attribute_defs with different UUIDs but same (entity_type_id, code),
    // which would break sync with unique constraint violations.
    // We remap incoming attribute_def IDs to the server's existing IDs by matching (entity_type_id, code),
    // and then apply this remap to dependent rows (attribute_values.attribute_def_id).
    const attributeDefIdRemap = new Map<string, string>(); // clientId -> serverId

    // EntityTypes
    {
      const raw = grouped.get(SyncTableName.EntityTypes) ?? [];
      // Parse + filter out historical bulk/test artifacts so they never pollute production again.
      // These were created by bench/debug clients (e.g. "bulkbench") and should not sync.
      const parsedAll = parseRows(SyncTableName.EntityTypes, raw, entityTypeRowSchema);
      const parsed = parsedAll.filter((r) => !isBulkEntityTypeRow(r));

      // Build remap by code -> existing server ID (if any).
      const codes = Array.from(new Set(parsed.map((r) => String(r.code))));
      if (codes.length > 0) {
        const existingByCode = await tx
          .select({ id: entityTypes.id, code: entityTypes.code })
          .from(entityTypes)
          .where(inArray(entityTypes.code, codes as any))
          .limit(50_000);
        const byCode = new Map<string, string>();
        for (const r of existingByCode as any[]) {
          byCode.set(String(r.code), String(r.id));
        }
        for (const r of parsed) {
          const serverId = byCode.get(String(r.code));
          if (serverId && serverId !== String(r.id)) entityTypeIdRemap.set(String(r.id), serverId);
        }
      }

      // Apply remap and de-duplicate by ID (keep the newest updated_at).
      const mapped = parsed.map((r) => {
        const mappedId = entityTypeIdRemap.get(String(r.id));
        return mappedId ? { ...r, id: mappedId } : r;
      });
      const dedupMap = new Map<string, (typeof mapped)[number]>();
      for (const r of mapped) {
        const prev = dedupMap.get(String(r.id));
        if (!prev || prev.updated_at < r.updated_at) dedupMap.set(String(r.id), r);
      }
      const deduped = Array.from(dedupMap.values());

      const rows = await filterStaleBySeqOrUpdatedAt(entityTypes, deduped, SyncTableName.EntityTypes, {
        allowConflicts: true,
      });
      const ids = rows.map((r) => r.id);
      const existing = await tx
        .select()
        .from(entityTypes)
        .where(inArray(entityTypes.id, ids as any))
        .limit(50_000);
      const existingMap = new Map<string, any>();
      for (const e of existing as any[]) existingMap.set(String(e.id), e);

      const allowed: typeof rows = rows;
      if (allowed.length > 0) {
        await tx
          .insert(entityTypes)
          .values(
            allowed.map((r) => ({
              id: r.id,
              code: r.code,
              name: r.name,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: entityTypes.id,
            set: {
              code: sql`excluded.code`,
              name: sql`excluded.name`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          });
        await updateSeqAndCollect(entityTypes, SyncTableName.EntityTypes, allowed);
        applied += allowed.length;

        // Ownership for newly created rows (deferred batch insert)
        for (const r of allowed) {
          if (!existingMap.get(String(r.id))) {
            queueOwner(SyncTableName.EntityTypes, String(r.id), { userId: actorId || null, username: actor.username });
          }
        }
      }
    }

    // Entities
    {
      const raw = grouped.get(SyncTableName.Entities) ?? [];
      const parsed = parseRows(SyncTableName.Entities, raw, entityRowSchema);
      const remapped = parsed.map((r) => {
        const mappedTypeId = entityTypeIdRemap.get(String(r.type_id));
        return mappedTypeId ? { ...r, type_id: mappedTypeId } : r;
      });
      let rows = await filterStaleBySeqOrUpdatedAt(entities, remapped, SyncTableName.Entities);
      const rowTypeIds = Array.from(new Set(rows.map((r) => String(r.type_id))));
      if (rowTypeIds.length > 0) {
        const existingTypes = await tx
          .select({ id: entityTypes.id })
          .from(entityTypes)
          .where(inArray(entityTypes.id, rowTypeIds as any))
          .limit(50_000);
        const existingTypeIds = new Set<string>((existingTypes as any[]).map((r) => String(r.id)));
        const missingRows = rows.filter((r) => !existingTypeIds.has(String(r.type_id)));
        if (missingRows.length > 0) {
          addSkipMetric('dependency', SyncTableName.Entities, missingRows.length, 'entity_type');
          addDependencySkippedRows(SyncTableName.Entities, missingRows as Array<Record<string, unknown>>, 'entity_type', 'type_id');
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.Entities,
            dependency: 'entity_type',
            missing: missingRows.length,
            missing_ids: missingIdSample(missingRows as Array<Record<string, unknown>>, 'type_id'),
            row_ids: missingIdSample(missingRows as Array<Record<string, unknown>>, 'id'),
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missingRows.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }

      const ids = rows.map((r) => r.id);
      const existing = await tx
        .select()
        .from(entities)
        .where(inArray(entities.id, ids as any))
        .limit(50_000);
      const existingMap = new Map<string, any>();
      for (const e of existing as any[]) existingMap.set(String(e.id), e);

      const allowed: typeof rows = rows;

      if (allowed.length > 0) {
        await tx
          .insert(entities)
          .values(
            allowed.map((r) => ({
              id: r.id,
              typeId: r.type_id,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: entities.id,
            set: {
              typeId: sql`excluded.type_id`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          });
        await updateSeqAndCollect(entities, SyncTableName.Entities, allowed);
        applied += allowed.length;

        for (const r of allowed) {
          if (!existingMap.get(String(r.id))) {
            queueOwner(SyncTableName.Entities, String(r.id), { userId: actorId || null, username: actor.username });
          }
        }
      }
    }

    // AttributeDefs
    {
      const raw = grouped.get(SyncTableName.AttributeDefs) ?? [];
      const parsed = parseRows(SyncTableName.AttributeDefs, raw, attributeDefRowSchema);
      const withTypeRemap = parsed.map((r) => {
        const mappedTypeId = entityTypeIdRemap.get(String(r.entity_type_id));
        return mappedTypeId ? { ...r, entity_type_id: mappedTypeId } : r;
      });

      // Remap by (entity_type_id, code) -> existing server ID (if any).
      const typeIds = Array.from(new Set(withTypeRemap.map((r) => String(r.entity_type_id))));
      const codes = Array.from(new Set(withTypeRemap.map((r) => String(r.code))));
      let keyToServerId = new Map<string, string>();
      if (typeIds.length > 0 && codes.length > 0) {
        const existingByKey = await tx
          .select({ id: attributeDefs.id, entityTypeId: attributeDefs.entityTypeId, code: attributeDefs.code })
          .from(attributeDefs)
          .where(and(inArray(attributeDefs.entityTypeId, typeIds as any), inArray(attributeDefs.code, codes as any)))
          .limit(50_000);
        keyToServerId = new Map<string, string>();
        for (const r of existingByKey as any[]) {
          keyToServerId.set(`${String(r.entityTypeId)}::${String(r.code)}`, String(r.id));
        }
      }

      // Also dedupe incoming rows by (entity_type_id, code) to avoid intra-batch unique conflicts.
      const keyToLatest = new Map<string, (typeof withTypeRemap)[number]>();
      for (const r of withTypeRemap) {
        const key = `${String(r.entity_type_id)}::${String(r.code)}`;
        const prev = keyToLatest.get(key);
        if (!prev || prev.updated_at < r.updated_at) keyToLatest.set(key, r);
      }
      for (const r of withTypeRemap) {
        const key = `${String(r.entity_type_id)}::${String(r.code)}`;
        const serverId = keyToServerId.get(key);
        const canonicalId = serverId ?? String(keyToLatest.get(key)?.id ?? r.id);
        if (canonicalId && canonicalId !== String(r.id)) attributeDefIdRemap.set(String(r.id), canonicalId);
      }

      // Apply ID remap and de-duplicate by ID (keep the newest updated_at).
      const idRemapped = withTypeRemap.map((r) => {
        const mappedId = attributeDefIdRemap.get(String(r.id));
        return mappedId ? { ...r, id: mappedId } : r;
      });
      const dedupMap = new Map<string, (typeof idRemapped)[number]>();
      for (const r of idRemapped) {
        const prev = dedupMap.get(String(r.id));
        if (!prev || prev.updated_at < r.updated_at) dedupMap.set(String(r.id), r);
      }
      const deduped = Array.from(dedupMap.values());

      let rows = await filterStaleBySeqOrUpdatedAt(attributeDefs, deduped, SyncTableName.AttributeDefs, {
        allowConflicts: true,
      });
      // Extra safety: remap by (entity_type_id, code) using the *current* rows to avoid
      // unique violations if earlier remap missed a server match.
      if (rows.length > 0) {
        const rowTypeIds = Array.from(new Set(rows.map((r) => String(r.entity_type_id))));
        const rowCodes = Array.from(new Set(rows.map((r) => String(r.code))));
        if (rowTypeIds.length > 0 && rowCodes.length > 0) {
          const existingByKey = await tx
            .select({ id: attributeDefs.id, entityTypeId: attributeDefs.entityTypeId, code: attributeDefs.code })
            .from(attributeDefs)
            .where(and(inArray(attributeDefs.entityTypeId, rowTypeIds as any), inArray(attributeDefs.code, rowCodes as any)))
            .limit(50_000);
          const keyToExistingId = new Map<string, string>();
          for (const r of existingByKey as any[]) {
            keyToExistingId.set(`${String(r.entityTypeId)}::${String(r.code)}`, String(r.id));
          }
          rows = rows.map((r) => {
            const key = `${String(r.entity_type_id)}::${String(r.code)}`;
            const serverId = keyToExistingId.get(key);
            if (serverId && serverId !== String(r.id)) {
              attributeDefIdRemap.set(String(r.id), serverId);
              return { ...r, id: serverId };
            }
            return r;
          });
          // De-duplicate by ID again after remap.
          const dedupById = new Map<string, (typeof rows)[number]>();
          for (const r of rows) {
            const prev = dedupById.get(String(r.id));
            if (!prev || prev.updated_at < r.updated_at) dedupById.set(String(r.id), r);
          }
          rows = Array.from(dedupById.values());
        }
      }

      const rowTypeIds = Array.from(new Set(rows.map((r) => String(r.entity_type_id))));
      if (rowTypeIds.length > 0) {
        const existingTypes = await tx
          .select({ id: entityTypes.id })
          .from(entityTypes)
          .where(inArray(entityTypes.id, rowTypeIds as any))
          .limit(50_000);
        const existingTypeIds = new Set<string>((existingTypes as any[]).map((r) => String(r.id)));
        let missingRows = rows.filter((r) => !existingTypeIds.has(String(r.entity_type_id)));

        if (missingRows.length > 0) {
          const uniqueCodes = Array.from(new Set(missingRows.map((r) => String(r.code))));
          if (uniqueCodes.length > 0) {
            const existingByCode = await tx
              .select({ id: attributeDefs.id, entityTypeId: attributeDefs.entityTypeId, code: attributeDefs.code })
              .from(attributeDefs)
              .where(inArray(attributeDefs.code, uniqueCodes as any))
              .limit(50_000);
            const codeToExistingTypeId = new Map<string, string>();
            for (const r of existingByCode as any[]) {
              const c = String(r.code);
              if (!codeToExistingTypeId.has(c) && existingTypeIds.has(String(r.entityTypeId))) {
                codeToExistingTypeId.set(c, String(r.entityTypeId));
              }
            }
            let healed = 0;
            rows = rows.map((r) => {
              if (!existingTypeIds.has(String(r.entity_type_id))) {
                const resolvedTypeId = codeToExistingTypeId.get(String(r.code));
                if (resolvedTypeId) {
                  entityTypeIdRemap.set(String(r.entity_type_id), resolvedTypeId);
                  healed += 1;
                  return { ...r, entity_type_id: resolvedTypeId };
                }
              }
              return r;
            });
            if (healed > 0) {
              logInfo('sync attribute_defs healed by code-based entity_type remap', {
                healed,
                client_id: req.client_id,
                user: actor.username,
              });
              missingRows = rows.filter((r) => !existingTypeIds.has(String(r.entity_type_id)));
            }
          }
        }

        if (missingRows.length > 0) {
          addSkipMetric('dependency', SyncTableName.AttributeDefs, missingRows.length, 'entity_type');
          addDependencySkippedRows(
            SyncTableName.AttributeDefs,
            missingRows as Array<Record<string, unknown>>,
            'entity_type',
            'entity_type_id',
          );
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.AttributeDefs,
            dependency: 'entity_type',
            missing: missingRows.length,
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missingRows.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }

      const ids = rows.map((r) => r.id);
      const existing = await tx
        .select()
        .from(attributeDefs)
        .where(inArray(attributeDefs.id, ids as any))
        .limit(50_000);
      const existingMap = new Map<string, any>();
      for (const e of existing as any[]) existingMap.set(String(e.id), e);

      const allowed: typeof rows = rows;

      if (allowed.length > 0) {
        await tx
          .insert(attributeDefs)
          .values(
            allowed.map((r) => ({
              id: r.id,
              entityTypeId: r.entity_type_id,
              code: r.code,
              name: r.name,
              dataType: r.data_type,
              isRequired: r.is_required,
              sortOrder: r.sort_order,
              metaJson: r.meta_json ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: attributeDefs.id,
            set: {
              entityTypeId: sql`excluded.entity_type_id`,
              code: sql`excluded.code`,
              name: sql`excluded.name`,
              dataType: sql`excluded.data_type`,
              isRequired: sql`excluded.is_required`,
              sortOrder: sql`excluded.sort_order`,
              metaJson: sql`excluded.meta_json`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          });
        await updateSeqAndCollect(attributeDefs, SyncTableName.AttributeDefs, allowed);
        applied += allowed.length;

        for (const r of allowed) {
          if (!existingMap.get(String(r.id))) {
            queueOwner(SyncTableName.AttributeDefs, String(r.id), { userId: actorId || null, username: actor.username });
          }
        }
      }
    }

    // AttributeValues
    {
      const raw = grouped.get(SyncTableName.AttributeValues) ?? [];
      const parsed = parseRows(SyncTableName.AttributeValues, raw, attributeValueRowSchema);
      const remapped = parsed.map((r) => {
        const mappedDefId = attributeDefIdRemap.get(String(r.attribute_def_id));
        return mappedDefId ? { ...r, attribute_def_id: mappedDefId } : r;
      });
      let rows = await filterStaleBySeqOrUpdatedAt(attributeValues, remapped, SyncTableName.AttributeValues);
      const defIdsToCheck = Array.from(new Set(rows.map((r) => String(r.attribute_def_id))));
      if (defIdsToCheck.length > 0) {
        const existingDefs = await tx
          .select({ id: attributeDefs.id })
          .from(attributeDefs)
          .where(inArray(attributeDefs.id, defIdsToCheck as any))
          .limit(50_000);
        const existingDefIds = new Set<string>((existingDefs as any[]).map((r) => String(r.id)));
        const missingRows = rows.filter((r) => !existingDefIds.has(String(r.attribute_def_id)));
        if (missingRows.length > 0) {
          addSkipMetric('dependency', SyncTableName.AttributeValues, missingRows.length, 'attribute_def');
          addDependencySkippedRows(
            SyncTableName.AttributeValues,
            missingRows as Array<Record<string, unknown>>,
            'attribute_def',
            'attribute_def_id',
          );
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.AttributeValues,
            dependency: 'attribute_def',
            missing: missingRows.length,
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missingRows.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }
      const entityIdsToCheck = Array.from(new Set(rows.map((r) => String(r.entity_id))));
      if (entityIdsToCheck.length > 0) {
        const existingEntities = await tx
          .select({ id: entities.id })
          .from(entities)
          .where(inArray(entities.id, entityIdsToCheck as any))
          .limit(50_000);
        const existingEntityIds = new Set<string>((existingEntities as any[]).map((r) => String(r.id)));
        const missingRows = rows.filter((r) => !existingEntityIds.has(String(r.entity_id)));
        if (missingRows.length > 0) {
          addSkipMetric('dependency', SyncTableName.AttributeValues, missingRows.length, 'entity');
          addDependencySkippedRows(SyncTableName.AttributeValues, missingRows as Array<Record<string, unknown>>, 'entity', 'entity_id');
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.AttributeValues,
            dependency: 'entity',
            missing: missingRows.length,
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missingRows.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }
      const ids = rows.map((r) => r.id);
      const entityIds = rows.map((r) => r.entity_id);
      const defIds = rows.map((r) => r.attribute_def_id);
      const existing = await tx
        .select()
        .from(attributeValues)
        .where(inArray(attributeValues.id, ids as any))
        .limit(50_000);
      const existingMap = new Map<string, any>();
      for (const e of existing as any[]) existingMap.set(String(e.id), e);
      const existingByPair = new Map<string, any>();
      if (entityIds.length > 0 && defIds.length > 0) {
        const existingPairs = await tx
          .select()
          .from(attributeValues)
          .where(and(inArray(attributeValues.entityId, entityIds as any), inArray(attributeValues.attributeDefId, defIds as any)))
          .limit(50_000);
        for (const e of existingPairs as any[]) {
          const key = `${String(e.entityId)}:${String(e.attributeDefId)}`;
          if (!existingByPair.has(key)) existingByPair.set(key, e);
        }
      }

      const allowed: typeof rows = [];
      let pairLwwConflicts = 0;
      for (const r of rows) {
        const key = `${String(r.entity_id)}:${String(r.attribute_def_id)}`;
        const pairExisting = existingByPair.get(key);
        const resolvedId = pairExisting?.id ? String(pairExisting.id) : String(r.id);
        if (resolvedId !== String(r.id)) {
          // LWW-guard (A3, 2026-07-10): строка клиента маппится на ЧУЖУЮ существующую пару
          // (entity_id, attribute_def_id) — id-стейл-фильтр выше её не видел, и до этого
          // onConflictDoUpdate по паре перезаписывал значение БЕЗ сравнения времени: отставший
          // клиент со старой pending-очередью тихо затирал более свежую правку. Пропускаем
          // только записи не старше текущей.
          const curUpdated = Number(pairExisting?.updatedAt ?? 0);
          if (Number.isFinite(curUpdated) && curUpdated > 0 && Number(r.updated_at ?? 0) < curUpdated) {
            pairLwwConflicts += 1;
            // Отказ НАЗВАН — иначе клиент о строке не узнает и держал её в очереди
            // вечно (инцидент PC63 17–25.11.2026: 4 строки `attribute_values` висели
            // в pending неделю, хотя сервер их отверг как устаревшие). Клиент по
            // `lww_rejected` снимает `pending`: серверная копия новее, её привезёт pull.
            addSkippedRow({
              table: SyncTableName.AttributeValues,
              row_id: String(r.id),
              reason: LWW_REJECTED_REASON,
            });
            continue;
          }
          attributeValueIdRemap[String(r.id)] = resolvedId;
          allowed.push({ ...r, id: resolvedId });
        } else {
          allowed.push(r);
        }
      }
      if (pairLwwConflicts > 0) {
        addSkipMetric('conflict', SyncTableName.AttributeValues, pairLwwConflicts, 'pair_lww');
        logSkip('sync stale pair rows skipped (LWW guard)', {
          table: SyncTableName.AttributeValues,
          conflicts: pairLwwConflicts,
          client_id: req.client_id,
          user: actor.username,
        });
      }
      // Avoid duplicate conflict-target keys in one INSERT ... ON CONFLICT statement.
      // Keep the newest row for each (entity_id, attribute_def_id) pair.
      const dedupByPair = new Map<string, (typeof allowed)[number]>();
      for (const r of allowed) {
        const key = `${String(r.entity_id)}:${String(r.attribute_def_id)}`;
        const prev = dedupByPair.get(key);
        if (!prev || Number(prev.updated_at ?? 0) < Number(r.updated_at ?? 0)) {
          dedupByPair.set(key, r);
        }
      }
      const allowedDeduped = Array.from(dedupByPair.values());

      if (allowedDeduped.length > 0) {
        await tx
          .insert(attributeValues)
          .values(
            allowedDeduped.map((r) => ({
              id: r.id,
              entityId: r.entity_id,
              attributeDefId: r.attribute_def_id,
              valueJson: r.value_json ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: [attributeValues.entityId, attributeValues.attributeDefId],
            set: {
              valueJson: sql`excluded.value_json`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          });
        await updateSeqAndCollect(attributeValues, SyncTableName.AttributeValues, allowedDeduped);
        applied += allowedDeduped.length;

        // Ownership for newly created attribute_values is inherited from parent entity.
        for (const r of allowedDeduped) {
          if (!existingMap.get(String(r.id))) {
            queueOwner(SyncTableName.AttributeValues, String(r.id), { userId: actorId || null, username: actor.username });
          }
        }
      }
    }

    // Operations
    {
      const raw = grouped.get(SyncTableName.Operations) ?? [];
      const parsed = parseRows(SyncTableName.Operations, raw, operationRowSchema);
      // Конфликт по seq — per-row отказ, а не падение всего батча: одна конфликтная
      // строка (обычно история ремонта, которую правили на двух машинах) больше не
      // роняет push всей машины — остальные строки применяются как обычно.
      // Отказ называется `lww_rejected`: серверная копия новее, клиент снимает
      // `pending` и берёт серверную (её привезёт pull).
      let rows = await filterStaleBySeqOrUpdatedAt(operations, parsed, SyncTableName.Operations, {
        allowSyncConflicts: true,
        staleReason: LWW_REJECTED_REASON,
      });
      const ids = rows.map((r) => r.id);
      const existing = await tx
        .select()
        .from(operations)
        .where(inArray(operations.id, ids as any))
        .limit(50_000);
      const existingMap = new Map<string, any>();
      for (const e of existing as any[]) existingMap.set(String(e.id), e);

      const workOrderOps = rows.filter((r) => r.operation_type === 'work_order');
      const workOrderContainerOps = workOrderOps.filter((r) => String(r.engine_entity_id) === WORK_ORDERS_CONTAINER_ENTITY_ID);
      const workOrderPartOps = workOrderOps.filter((r) => String(r.engine_entity_id) !== WORK_ORDERS_CONTAINER_ENTITY_ID);
      const engineOps = rows.filter((r) => r.operation_type !== 'supply_request' && r.operation_type !== 'work_order');

      if (rows.some((r) => r.operation_type === 'supply_request' && r.engine_entity_id === SUPPLY_REQUESTS_CONTAINER_ENTITY_ID)) {
        await ensureSupplyRequestsContainer();
      }
      if (workOrderContainerOps.length > 0) {
        await ensureWorkOrdersContainer();
      }

      const engineScopedOps = [...engineOps, ...workOrderPartOps];
      if (engineScopedOps.length > 0) {
        const engineIds = Array.from(new Set(engineScopedOps.map((r) => String(r.engine_entity_id))));
        const existingEngines = await tx
          .select({ id: entities.id })
          .from(entities)
          .where(inArray(entities.id, engineIds as any))
          .limit(50_000);
        const existingEngineIds = new Set<string>((existingEngines as any[]).map((r) => String(r.id)));
        const missingOps = engineScopedOps.filter((r) => !existingEngineIds.has(String(r.engine_entity_id)));
        if (missingOps.length > 0) {
          addSkipMetric('dependency', SyncTableName.Operations, missingOps.length, 'engine_entity');
          addDependencySkippedRows(
            SyncTableName.Operations,
            missingOps as Array<Record<string, unknown>>,
            'engine_entity',
            'engine_entity_id',
          );
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.Operations,
            dependency: 'engine_entity',
            missing: missingOps.length,
            missing_ids: missingIdSample(missingOps as Array<Record<string, unknown>>, 'engine_entity_id'),
            row_ids: missingIdSample(missingOps as Array<Record<string, unknown>>, 'id'),
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missingOps.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }
      rows = [
        ...rows.filter((r) => r.operation_type === 'supply_request'),
        ...rows.filter((r) => r.operation_type === 'work_order'),
        ...rows.filter((r) => r.operation_type !== 'supply_request' && r.operation_type !== 'work_order'),
      ];
      const allowed: typeof rows = rows;

      if (allowed.length > 0) {
        await tx
          .insert(operations)
          .values(
            allowed.map((r) => ({
              id: r.id,
              engineEntityId: r.engine_entity_id,
              operationType: r.operation_type,
              status: r.status,
              note: r.note ?? null,
              performedAt: r.performed_at ?? null,
              performedBy: r.performed_by ?? null,
              metaJson: r.meta_json ?? null,
              // Заезд операции: если клиент прислал — берём; если пусто — триггер
              // BEFORE INSERT (миграция 0153) определит заезд по дате операции.
              visitId: r.visit_id ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: operations.id,
            set: {
              engineEntityId: sql`excluded.engine_entity_id`,
              operationType: sql`excluded.operation_type`,
              status: sql`excluded.status`,
              note: sql`excluded.note`,
              performedAt: sql`excluded.performed_at`,
              performedBy: sql`excluded.performed_by`,
              metaJson: sql`excluded.meta_json`,
              // Пустой visit_id из старой сборки не затирает уже проставленный заезд.
              visitId: sql`COALESCE(excluded.visit_id, ${operations.visitId})`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          });
        await updateSeqAndCollect(operations, SyncTableName.Operations, allowed);
        applied += allowed.length;

        for (const r of allowed) {
          if (!existingMap.get(String(r.id))) {
            queueOwner(SyncTableName.Operations, String(r.id), { userId: actorId || null, username: actor.username });
          }
        }

        // История — часть карточки двигателя (владелец 10.10.2026): двигаем updatedAt
        // сущностей, иначе «дата изменения» списка у машин, не видевших правку, стоит
        // на месте. Чинит и старье парка: push операций от сборки без клиентского touch
        // двигает дату здесь. Подписываем в журнал — иначе инкрементальный pull не увидит.
        const touchIds = Array.from(
          new Set(
            allowed
              .map((r) => String((r as any).engine_entity_id ?? ''))
              .filter(
                (id) =>
                  id !== '' &&
                  id !== WORK_ORDERS_CONTAINER_ENTITY_ID &&
                  id !== SUPPLY_REQUESTS_CONTAINER_ENTITY_ID,
              ),
          ),
        );
        if (touchIds.length > 0) {
          const touchRows = await tx
            .select({ id: entities.id, typeId: entities.typeId, createdAt: entities.createdAt, deletedAt: entities.deletedAt })
            .from(entities)
            .where(inArray(entities.id, touchIds as any))
            .limit(50_000);
          const live = (touchRows as any[]).filter((r) => r && r.deletedAt == null);
          if (live.length > 0) {
            await tx
              .update(entities)
              .set({ updatedAt: appliedAt, syncStatus: 'synced' })
              .where(inArray(entities.id, live.map((r) => String(r.id)) as any));
            await updateSeqAndCollect(
              entities,
              SyncTableName.Entities,
              live.map((r) => ({
                id: String(r.id),
                type_id: String(r.typeId),
                created_at: Number(r.createdAt),
                updated_at: appliedAt,
                deleted_at: null,
                sync_status: 'synced',
              })),
            );
          }
        }
      }
    }

    // ErpEngineInventoryLines — строго ПОСЛЕ operations (FK operation_id) и entities.
    // Первая строгая таблица с записью через push. Сегодня строки приходят от самого
    // сервера (вывод из листа в writeSyncChanges) и бэкфилла; с E2 плана — от клиентов.
    // LWW по updated_at через setWhere: строка, приехавшая старше лежащей, не откатывает её.
    {
      const raw = grouped.get(SyncTableName.ErpEngineInventoryLines) ?? [];
      const parsed = parseRows(SyncTableName.ErpEngineInventoryLines, raw, erpEngineInventoryLineRowSchema);
      let rows = await filterStaleBySeqOrUpdatedAt(erpEngineInventoryLines, parsed, SyncTableName.ErpEngineInventoryLines, {
        // Отказ НАЗВАН: серверная копия новее — клиент по `lww_rejected` снимает
        // `pending` (политика `skipReasonPolicy`), иначе строка висела бы в очереди
        // вечно (инцидент 25.11.2026: 622 строки списка деталей на Android-машине).
        staleReason: LWW_REJECTED_REASON,
        // Одна устаревшая строка не имеет права блокировать push всей машины
        // (правило M49) — иначе клиент не может уехать ни с одной правкой.
        allowSyncConflicts: true,
      });
      if (rows.length > 0) {
        const opIds = Array.from(new Set(rows.map((r) => String(r.operation_id))));
        const existingOps = await tx
          .select({ id: operations.id })
          .from(operations)
          .where(inArray(operations.id, opIds as any))
          .limit(50_000);
        const known = new Set<string>((existingOps as any[]).map((r) => String(r.id)));
        const missing = rows.filter((r) => !known.has(String(r.operation_id)));
        if (missing.length > 0) {
          addSkipMetric('dependency', SyncTableName.ErpEngineInventoryLines, missing.length, 'operation');
          addDependencySkippedRows(
            SyncTableName.ErpEngineInventoryLines,
            missing as Array<Record<string, unknown>>,
            'operation',
            'operation_id',
          );
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.ErpEngineInventoryLines,
            dependency: 'operation',
            missing: missing.length,
            missing_ids: missingIdSample(missing as Array<Record<string, unknown>>, 'operation_id'),
            row_ids: missingIdSample(missing as Array<Record<string, unknown>>, 'id'),
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missing.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }
      if (rows.length > 0) {
        const written = await tx
          .insert(erpEngineInventoryLines)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              operationId: r.operation_id as any,
              engineEntityId: r.engine_entity_id as any,
              lineKey: r.line_key,
              sortOrder: r.sort_order,
              partId: r.part_id ?? null,
              brandManaged: r.brand_managed,
              partName: r.part_name,
              assemblyUnitNumber: r.assembly_unit_number,
              partNumber: r.part_number,
              stampedNumber: r.stamped_number,
              bomVariantGroup: r.bom_variant_group ?? null,
              quantity: r.quantity,
              present: r.present,
              actualQty: r.actual_qty,
              repairableQty: r.repairable_qty,
              scrapQty: r.scrap_qty,
              replaceQty: r.replace_qty,
              replenishmentBranch: r.replenishment_branch ?? null,
              scrapReason: r.scrap_reason,
              inCompletenessAct: r.in_completeness_act ?? null,
              inDefectAct: r.in_defect_act ?? null,
              inCompletenessActOverride: r.in_completeness_act_override ?? null,
              inDefectActOverride: r.in_defect_act_override ?? null,
              hasOwnNumber: r.has_own_number ?? null,
              hasOwnNumberOverride: r.has_own_number_override ?? null,
              selected: r.selected,
              photosJson: r.photos_json ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpEngineInventoryLines.id,
            setWhere: sql`${erpEngineInventoryLines.updatedAt} <= excluded.updated_at`,
            set: {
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
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpEngineInventoryLines.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpEngineInventoryLines, rows, writtenIds);
        await updateSeqAndCollect(erpEngineInventoryLines, SyncTableName.ErpEngineInventoryLines, stamped);
        applied += stamped.length;
      }
    }

    // Слоты платежей контрактов (contract-payments-strict-2026-10). Клиент пишет push-ом
    // (бухгалтерия и планшет в цеху — офлайн как был у EAV). Строго ПОСЛЕ erp_contracts:
    // строка со ссылкой на несуществующий договор скипается как dependency (как листы
    // без operation выше). Soft-delete слотов каскадом не гасит строки платежей: клиент
    // шлёт и слот, и его строки одним пушем, и порядок применения — слоты раньше платежей.
    {
      const raw = grouped.get(SyncTableName.ErpContractPaymentSlots) ?? [];
      const parsed = parseRows(SyncTableName.ErpContractPaymentSlots, raw, erpContractPaymentSlotRowSchema);
      let rows = await filterStaleBySeqOrUpdatedAt(erpContractPaymentSlots, parsed, SyncTableName.ErpContractPaymentSlots);
      if (rows.length > 0) {
        const contractIds = Array.from(new Set(rows.map((r) => String(r.contract_id))));
        const existing = await tx
          .select({ id: erpContracts.id })
          .from(erpContracts)
          .where(inArray(erpContracts.id, contractIds as any))
          .limit(50_000);
        const known = new Set<string>((existing as any[]).map((r) => String(r.id)));
        const missing = rows.filter((r) => !known.has(String(r.contract_id)));
        if (missing.length > 0) {
          addSkipMetric('dependency', SyncTableName.ErpContractPaymentSlots, missing.length, 'contract');
          addDependencySkippedRows(
            SyncTableName.ErpContractPaymentSlots,
            missing as Array<Record<string, unknown>>,
            'contract',
            'contract_id',
          );
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.ErpContractPaymentSlots,
            dependency: 'contract',
            missing: missing.length,
            missing_ids: missingIdSample(missing as Array<Record<string, unknown>>, 'contract_id'),
            row_ids: missingIdSample(missing as Array<Record<string, unknown>>, 'id'),
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missing.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }
      if (rows.length > 0) {
        const written = await tx
          .insert(erpContractPaymentSlots)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              contractId: r.contract_id as any,
              sectionKey: r.section_key,
              engineBrandId: (r.engine_brand_id ?? null) as any,
              engineId: (r.engine_id ?? null) as any,
              contractPriceKop: r.contract_price_kop ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpContractPaymentSlots.id,
            setWhere: sql`${erpContractPaymentSlots.updatedAt} <= excluded.updated_at`,
            set: {
              contractId: sql`excluded.contract_id`,
              sectionKey: sql`excluded.section_key`,
              engineBrandId: sql`excluded.engine_brand_id`,
              engineId: sql`excluded.engine_id`,
              contractPriceKop: sql`excluded.contract_price_kop`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpContractPaymentSlots.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpContractPaymentSlots, rows, writtenIds);
        await updateSeqAndCollect(erpContractPaymentSlots, SyncTableName.ErpContractPaymentSlots, stamped);
        applied += stamped.length;
      }
    }

    // Строки платежей — строго ПОСЛЕ слотов (FK slot_id; слоты этого же пуша уже записаны
    // выше в той же транзакции и видны проверке). Удаление слота строк не гасит: клиент
    // шлёт delete и по слоту, и по его строкам.
    {
      const raw = grouped.get(SyncTableName.ErpContractPaymentPayments) ?? [];
      const parsed = parseRows(SyncTableName.ErpContractPaymentPayments, raw, erpContractPaymentRowSchema);
      let rows = await filterStaleBySeqOrUpdatedAt(erpContractPayments, parsed, SyncTableName.ErpContractPaymentPayments);
      if (rows.length > 0) {
        const slotIds = Array.from(new Set(rows.map((r) => String(r.slot_id))));
        const existing = await tx
          .select({ id: erpContractPaymentSlots.id })
          .from(erpContractPaymentSlots)
          .where(inArray(erpContractPaymentSlots.id, slotIds as any))
          .limit(50_000);
        const known = new Set<string>((existing as any[]).map((r) => String(r.id)));
        const missing = rows.filter((r) => !known.has(String(r.slot_id)));
        if (missing.length > 0) {
          addSkipMetric('dependency', SyncTableName.ErpContractPaymentPayments, missing.length, 'slot');
          addDependencySkippedRows(
            SyncTableName.ErpContractPaymentPayments,
            missing as Array<Record<string, unknown>>,
            'slot',
            'slot_id',
          );
          logSkip('sync dependency rows skipped', {
            table: SyncTableName.ErpContractPaymentPayments,
            dependency: 'slot',
            missing: missing.length,
            missing_ids: missingIdSample(missing as Array<Record<string, unknown>>, 'slot_id'),
            row_ids: missingIdSample(missing as Array<Record<string, unknown>>, 'id'),
            client_id: req.client_id,
            user: actor.username,
          });
          const missingIds = new Set(missing.map((r) => String(r.id)));
          rows = rows.filter((r) => !missingIds.has(String(r.id)));
        }
      }
      if (rows.length > 0) {
        const written = await tx
          .insert(erpContractPayments)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              slotId: r.slot_id as any,
              date: r.date,
              amountKop: r.amount_kop,
              kind: r.kind,
              note: r.note ?? null,
              countdownStart: r.countdown_start ?? false,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpContractPayments.id,
            setWhere: sql`${erpContractPayments.updatedAt} <= excluded.updated_at`,
            set: {
              slotId: sql`excluded.slot_id`,
              date: sql`excluded.date`,
              amountKop: sql`excluded.amount_kop`,
              kind: sql`excluded.kind`,
              note: sql`excluded.note`,
              countdownStart: sql`excluded.countdown_start`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpContractPayments.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpContractPaymentPayments, rows, writtenIds);
        await updateSeqAndCollect(erpContractPayments, SyncTableName.ErpContractPaymentPayments, stamped);
        applied += stamped.length;
      }
    }

    // Карточки двигателей (план engine-cards-strict-2026-10, E3a). Клиент пишет
    // push-ом (цех с планшета, офлайн). Гейты уникальности — pre-sign партицией
    // выше (сюда доезжают только разрешённые); ссылки хранятся как присланы
    // (справочная строка может не доехать раньше карточки — в UI прочерк).
    // Нормализация текстов (''→null) — здесь, в единственной точке choke point:
    // зеркало читает '' как NULL, и ненормализованная строка разъехалась бы с EAV.
    {
      const raw = grouped.get(SyncTableName.ErpEngineCards) ?? [];
      const parsed = parseRows(SyncTableName.ErpEngineCards, raw, erpEngineCardRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(erpEngineCards, parsed, SyncTableName.ErpEngineCards);
      const t = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
      // Ручной вид двигателя: '' и null здесь РАЗНЫЕ. '' — вид снят оператором (был, и
      // убрали), null — вида не было либо строка пришла без поля от клиента старой
      // версии. Различать надо только ради COALESCE в SET ниже: старый клиент не должен
      // затирать вид, поставленный оператором, а явное снятие — должно затирать.
      const kindT = (v: unknown): string | null => (v == null ? null : String(v));
      if (rows.length > 0) {
        const ids = Array.from(new Set(rows.map((r) => String(r.id))));
        const currentRows = await tx
          .select()
          .from(erpEngineCards)
          .where(inArray(erpEngineCards.id, ids as any))
          .limit(50_000);
        const currentById = new Map(
          (currentRows as Array<Record<string, unknown>>).map((r) => [
            String(r['id']),
            toSyncRow(SyncTableName.ErpEngineCards, r),
          ]),
        );
        const written = await tx
          .insert(erpEngineCards)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              engineNumber: t(r.engine_number),
              engineInternalNumber: t(r.engine_internal_number),
              engineInternalNumberYear: (r.engine_internal_number_year as number | null) ?? null,
              engineBrandId: (r.engine_brand_id ?? null) as any,
              engineBrand: t(r.engine_brand),
              arrivalDate: (r.arrival_date as number | null) ?? null,
              customerId: (r.customer_id ?? null) as any,
              contractId: (r.contract_id ?? null) as any,
              contractSectionNumber: t(r.contract_section_number),
              workshopId: (r.workshop_id ?? null) as any,
              statusReworkSent: (r.status_rework_sent as boolean | null) ?? false,
              statusReworkSentDate: (r.status_rework_sent_date as number | null) ?? null,
              statusScrapConfirmed: (r.status_scrap_confirmed as boolean | null) ?? false,
              statusScrapConfirmedDate: (r.status_scrap_confirmed_date as number | null) ?? null,
              statusRepairStarted: (r.status_repair_started as boolean | null) ?? false,
              statusRepairStartedDate: (r.status_repair_started_date as number | null) ?? null,
              statusRepaired: (r.status_repaired as boolean | null) ?? false,
              statusRepairedDate: (r.status_repaired_date as number | null) ?? null,
              statusCustomerSent: (r.status_customer_sent as boolean | null) ?? false,
              statusCustomerSentDate: (r.status_customer_sent_date as number | null) ?? null,
              statusCustomerAccepted: (r.status_customer_accepted as boolean | null) ?? false,
              statusCustomerAcceptedDate: (r.status_customer_accepted_date as number | null) ?? null,
              statusStorageReceived: (r.status_storage_received as boolean | null) ?? false,
              statusStorageReceivedDate: (r.status_storage_received_date as number | null) ?? null,
              statusRejected: (r.status_rejected as boolean | null) ?? false,
              statusRejectedDate: (r.status_rejected_date as number | null) ?? null,
              scrapReason: t(r.scrap_reason),
              reclamationFlag: (r.reclamation_flag as boolean | null) ?? false,
              reclamationAcceptedDate: (r.reclamation_accepted_date as number | null) ?? null,
              reclamationCustomerReason: t(r.reclamation_customer_reason),
              reclamationActualDefect: t(r.reclamation_actual_defect),
              reclamationDefectNature: t(r.reclamation_defect_nature),
              reclamationActNumber: t(r.reclamation_act_number),
              reclamationVerdictDate: (r.reclamation_verdict_date as number | null) ?? null,
              reclamationShippedDate: (r.reclamation_shipped_date as number | null) ?? null,
              reclamationComment: t(r.reclamation_comment),
              reclamationVerdict: t(r.reclamation_verdict),
              reclamationRepairStatus: t(r.reclamation_repair_status),
              repeatArrivalFlag: (r.repeat_arrival_flag as boolean | null) ?? false,
              numberCollisionFlag: (r.number_collision_flag as boolean | null) ?? false,
              previousArrivalId: (r.previous_arrival_id ?? null) as any,
              mergedInto: (r.merged_into ?? null) as any,
              arrivalInvoice: t(r.arrival_invoice),
              shipmentInvoice: t(r.shipment_invoice),
              engineNote: t(r.engine_note),
              docsState: t(r.docs_state),
              docsAspvrContractorDate: (r.docs_aspvr_contractor_date as number | null) ?? null,
              docsVpSentDate: (r.docs_vp_sent_date as number | null) ?? null,
              docsVpReturnedDate: (r.docs_vp_returned_date as number | null) ?? null,
              docsAspvrCustomerScanDate: (r.docs_aspvr_customer_scan_date as number | null) ?? null,
              docsAspvrCustomerOriginalDate: (r.docs_aspvr_customer_original_date as number | null) ?? null,
              docsTrackOrAct: t(r.docs_track_or_act),
              docsAspvrSignedCustomerDate: (r.docs_aspvr_signed_customer_date as number | null) ?? null,
              docsAspvrCustomerReceived: (r.docs_aspvr_customer_received as boolean | null) ?? false,
              docsReturnScanDate: (r.docs_return_scan_date as number | null) ?? null,
              docsReturnOriginalDate: (r.docs_return_original_date as number | null) ?? null,
              docsNote: t(r.docs_note),
              engineKind: kindT(r.engine_kind),
              // Карточка продукции (заказ владельца 17.12.2026): позиция
              // номенклатуры экземпляра, вид экземпляра, вид работ.
              nomenclatureId: (r.nomenclature_id ?? null) as any,
              productType: t(r.product_type),
              workKind: t(r.work_kind),
              // Имя изделия — как ручной вид двигателя: '' значит «имя снято
              // оператором» (и COALESCE ниже такое значение затирает), null —
              // «имени не было» либо строка пришла без поля от клиента старой
              // версии (её null не должен затирать имя, поставленное оператором).
              productName: kindT(r.product_name),
              // B6.2-1b: вложения карточки двигателя (JSON-текст списков FileRef).
              attachmentsJson: t(r.attachments_json),
              passportAttachmentsJson: t(r.passport_attachments_json),
              reclamationAttachmentsJson: t(r.reclamation_attachments_json),
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpEngineCards.id,
            // Строка без номера журнала — не автор: её завёл триггер зеркала
            // (`rebuild_erp_engine_card`) в этой же транзакции, и её `updated_at` —
            // часы сервера в момент push'а, а не время сохранения оператора.
            // Пускать такую строку впереди присланной значит молча потерять
            // заполненную карточку (20.10.2026, 0112_engine_cards_first_save_guard.sql).
            setWhere: sql`${erpEngineCards.lastServerSeq} IS NULL OR ${erpEngineCards.updatedAt} <= excluded.updated_at`,
            set: {
              engineNumber: sql`excluded.engine_number`,
              engineInternalNumber: sql`excluded.engine_internal_number`,
              engineInternalNumberYear: sql`excluded.engine_internal_number_year`,
              engineBrandId: sql`excluded.engine_brand_id`,
              engineBrand: sql`excluded.engine_brand`,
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
              // Ручной вид двигателя: COALESCE, потому что клиент старой версии присылает
              // строку карточки БЕЗ этого поля (null) — и не должен затирать вид, который
              // оператор поставил. Явное снятие вида приезжает пустой строкой ('') и
              // затирает как надо: COALESCE берёт не-NULL первый аргумент.
              engineKind: sql`COALESCE(excluded.engine_kind, ${erpEngineCards.engineKind})`,
              // Карточка продукции: те же COALESCE, что у ручного вида двигателя —
              // клиент старой версии шлёт null и не должен затирать серверное
              // значение. СПЕЦИАЛЬНО: снять позицию через push нельзя (null от
              // клиента не затирает) — снятие делает серверная дверь карточки
              // (`patchEngineCardStrict`), которая пишет в PG напрямую.
              nomenclatureId: sql`COALESCE(excluded.nomenclature_id, ${erpEngineCards.nomenclatureId})`,
              productType: sql`COALESCE(excluded.product_type, ${erpEngineCards.productType})`,
              workKind: sql`COALESCE(excluded.work_kind, ${erpEngineCards.workKind})`,
              productName: sql`COALESCE(excluded.product_name, ${erpEngineCards.productName})`,
              // B6.2-1b: вложения — те же COALESCE: старый клиент поля не шлёт (null)
              // и не должен затирать серверную колонку. Снятие всех файлов приезжает
              // пустым списком '[]' (не null) и колонку честно перезаписывает.
              attachmentsJson: sql`COALESCE(excluded.attachments_json, ${erpEngineCards.attachmentsJson})`,
              passportAttachmentsJson: sql`COALESCE(excluded.passport_attachments_json, ${erpEngineCards.passportAttachmentsJson})`,
              reclamationAttachmentsJson: sql`COALESCE(excluded.reclamation_attachments_json, ${erpEngineCards.reclamationAttachmentsJson})`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpEngineCards.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        // Применились карточки — после коммита транзакции надо дёрнуть сверку номера
        // карточки изделия (карточка пришла от клиента, серверный write-путь её не видит).
        if (stamped.length > 0) sawCards = true;
        // Карточки изделий из этого батча — для них после коммита заводится складская
        // позиция (зеркало карточки, Э6.1). Вид экземпляра — по домену (`product`).
        for (const r of stamped) {
          if (String(r.product_type ?? '').trim().toLowerCase() !== 'product') continue;
          productCardsForMirror.push({ id: String(r.id), name: String(r.product_name ?? '').trim() });
        }
        reportLwwRefusedRows(SyncTableName.ErpEngineCards, rows, writtenIds);
        await updateSeqAndCollect(erpEngineCards, SyncTableName.ErpEngineCards, stamped);
        applied += stamped.length;
        if (stamped.length < rows.length) {
          // Отказ LWW здесь раньше был молчаливым — и именно им 20.10.2026 потерялась
          // заполненная карточка: клиент считал строку отправленной, сервер её не взял.
          const dropped = rows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
          addSkipMetric('conflict', SyncTableName.ErpEngineCards, dropped.length);
          logSkip('engine card rows stale skipped (LWW guard)', {
            rows: dropped.length,
            sample: dropped.slice(0, 5).join(','),
            client_id: req.client_id,
            user: actor.username,
          });
        }
        // Изменившиеся коды для аудита смены статусов (E5: EAV-след убран,
        // статусный аудит исполняется после коммита в writeSyncChanges ниже).
        // Тумстоуны пропускаем — удаление едет tombstone entities.
        for (const r of stamped) {
          if (r.deleted_at != null) continue;
          const entries = diffEngineCardPushTrail(
            currentById.get(String(r.id)) ?? null,
            r as Record<string, unknown>,
          );
          if (entries.length > 0) {
            engineChanges.push({
              id: String(r.id),
              entries,
              prev: currentById.get(String(r.id)) ?? null,
            });
          }
        }
      }
    }

    // Карточки изделий (заказ владельца 09.12.2026). Клиент пишет их push-ом
    // (цех с планшета, офлайн) — ровно как карточки двигателей.
    //
    // Отдельная таблица от `erp_engine_cards` — изделие не двигатель; и правило
    // LWW-отказа здесь то же: строка без номера журнала — не автор, её завели
    // на сервере, и молча затирать её присланной нельзя.
    {
      const raw = grouped.get(SyncTableName.ErpProductCards) ?? [];
      const parsed = parseRows(SyncTableName.ErpProductCards, raw, erpProductCardRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(erpProductCards, parsed, SyncTableName.ErpProductCards);
      const t = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
      if (rows.length > 0) {
        const written = await tx
          .insert(erpProductCards)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              productNumber: t(r.product_number),
              productName: t(r.product_name),
              productKind: t(r.product_kind),
              nomenclatureId: (r.nomenclature_id ?? null) as any,
              contractId: (r.contract_id ?? null) as any,
              contractSectionNumber: t(r.contract_section_number),
              customerId: (r.customer_id ?? null) as any,
              workshopId: (r.workshop_id ?? null) as any,
              arrivalDate: (r.arrival_date as number | null) ?? null,
              shippingDate: (r.shipping_date as number | null) ?? null,
              currentStageCode: t(r.current_stage_code),
              currentStageAt: (r.current_stage_at as number | null) ?? null,
              productNote: t(r.product_note),
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpProductCards.id,
            setWhere: sql`${erpProductCards.lastServerSeq} IS NULL OR ${erpProductCards.updatedAt} <= excluded.updated_at`,
            set: {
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
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpProductCards.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpProductCards, rows, writtenIds);
        await updateSeqAndCollect(erpProductCards, SyncTableName.ErpProductCards, stamped);
        applied += stamped.length;
        if (stamped.length < rows.length) {
          const dropped = rows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
          addSkipMetric('conflict', SyncTableName.ErpProductCards, dropped.length);
          logSkip('product card rows stale skipped (LWW guard)', {
            rows: dropped.length,
            sample: dropped.slice(0, 5).join(','),
            client_id: req.client_id,
            user: actor.username,
          });
        }
      }
    }

    // B5c-2: инструмент — строгая erp_tool_instances, клиент пишет push-ом (офлайн).
    {
      const raw = grouped.get(SyncTableName.ErpToolInstances) ?? [];
      const parsed = parseRows(SyncTableName.ErpToolInstances, raw, erpToolInstanceRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(erpToolInstances, parsed, SyncTableName.ErpToolInstances);
      const t = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
      if (rows.length > 0) {
        const nomIds = Array.from(new Set(rows.map((r) => r.nomenclature_id).filter(Boolean).map(String)));
        const validNomenclatureIds = new Set(
          nomIds.length === 0
            ? []
            : (
                await tx
                  .select({ id: erpNomenclature.id })
                  .from(erpNomenclature)
                  .where(inArray(erpNomenclature.id, nomIds as any))
                  .limit(50_000)
              ).map((r: any) => String(r.id)),
        );
        const written = await tx
          .insert(erpToolInstances)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              name: t(r.name),
              toolNumber: t(r.tool_number),
              serialNumber: t(r.serial_number),
              description: t(r.description),
              nomenclatureId:
                r.nomenclature_id && validNomenclatureIds.has(String(r.nomenclature_id))
                  ? (r.nomenclature_id as any)
                  : null,
              departmentId: (r.department_id ?? null) as any,
              receivedAt: (r.received_at as number | null) ?? null,
              retiredAt: (r.retired_at as number | null) ?? null,
              retireReason: t(r.retire_reason),
              propertiesJson: t(r.properties_json),
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpToolInstances.id,
            setWhere: sql`${erpToolInstances.lastServerSeq} IS NULL OR ${erpToolInstances.updatedAt} <= excluded.updated_at`,
            set: {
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
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpToolInstances.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpToolInstances, rows, writtenIds);
        await updateSeqAndCollect(erpToolInstances, SyncTableName.ErpToolInstances, stamped);
        applied += stamped.length;
        if (stamped.length < rows.length) {
          const dropped = rows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
          addSkipMetric('conflict', SyncTableName.ErpToolInstances, dropped.length);
          logSkip('tool instance rows stale skipped (LWW guard)', {
            rows: dropped.length,
            sample: dropped.slice(0, 5).join(','),
            client_id: req.client_id,
            user: actor.username,
          });
        }
      }
    }

    // B5c-2: справочник свойств инструмента — строгая directory_tool_properties, push клиента.
    {
      const raw = grouped.get(SyncTableName.DirectoryToolProperties) ?? [];
      const parsed = parseRows(SyncTableName.DirectoryToolProperties, raw, directoryToolPropertyRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(
        directoryToolProperties,
        parsed,
        SyncTableName.DirectoryToolProperties,
      );
      const t = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
      if (rows.length > 0) {
        const written = await tx
          .insert(directoryToolProperties)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              name: t(r.name) ?? 'Без названия',
              params: t(r.params),
              isActive: r.is_active ?? true,
              metadataJson: t(r.metadata_json),
              deprecatedAt: (r.deprecated_at as number | null) ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: directoryToolProperties.id,
            setWhere: sql`${directoryToolProperties.lastServerSeq} IS NULL OR ${directoryToolProperties.updatedAt} <= excluded.updated_at`,
            set: {
              name: sql`excluded.name`,
              params: sql`excluded.params`,
              isActive: sql`excluded.is_active`,
              metadataJson: sql`excluded.metadata_json`,
              deprecatedAt: sql`excluded.deprecated_at`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: directoryToolProperties.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.DirectoryToolProperties, rows, writtenIds);
        await updateSeqAndCollect(directoryToolProperties, SyncTableName.DirectoryToolProperties, stamped);
        applied += stamped.length;
        if (stamped.length < rows.length) {
          const dropped = rows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
          addSkipMetric('conflict', SyncTableName.DirectoryToolProperties, dropped.length);
          logSkip('tool property rows stale skipped (LWW guard)', {
            rows: dropped.length,
            sample: dropped.slice(0, 5).join(','),
            client_id: req.client_id,
            user: actor.username,
          });
        }
      }
    }

    // B5d: экраны конструктора — строгая ui_screens, push клиента; владелец строки — section_id.
    {
      const raw = grouped.get(SyncTableName.UiScreens) ?? [];
      const parsed = parseRows(SyncTableName.UiScreens, raw, uiScreenRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(uiScreens, parsed, SyncTableName.UiScreens);
      const t = (v: unknown): string => (v == null ? '' : String(v));
      if (rows.length > 0) {
        const role = String(actor.role ?? '').toLowerCase();
        const membership = role === 'superadmin' ? null : await getSectionMembershipForLogin(actor.username);
        const allowedSection = (sectionId: string): boolean => {
          if (!sectionId || !accessSectionMeta(sectionId)) return false;
          if (membership == null) return true;
          return sectionLevelFor({ membership, role, sectionId: sectionId as AccessSection }) === 'editor';
        };
        const existingRows = await tx
          .select({ id: uiScreens.id, sectionId: uiScreens.sectionId })
          .from(uiScreens)
          .where(inArray(uiScreens.id, rows.map((r) => String(r.id)) as any))
          .limit(50_000);
        const oldSectionById = new Map((existingRows as Array<{ id: unknown; sectionId: unknown }>).map((r) => [String(r.id), String(r.sectionId ?? '')]));
        const allowedRows = rows.filter((r) => {
          if (role === 'superadmin') return true;
          const oldSection = oldSectionById.get(String(r.id)) ?? '';
          const newSection = t(r.section_id);
          if (oldSection && !allowedSection(oldSection)) return false;
          return allowedSection(newSection);
        });
        const allowedIds = new Set(allowedRows.map((r) => String(r.id)));
        for (const r of rows) {
          if (allowedIds.has(String(r.id))) continue;
          addSkippedRow({
            table: SyncTableName.UiScreens,
            row_id: String(r.id),
            reason: 'sync_policy_denied: ui_screen_section',
            permanent: true,
          });
        }
        if (allowedRows.length > 0) {
          const written = await tx
            .insert(uiScreens)
            .values(
              allowedRows.map((r) => ({
                id: r.id as any,
                name: t(r.name),
                sectionId: t(r.section_id),
                specJson: t(r.spec_json) || '{}',
                createdBy: t(r.created_by),
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: uiScreens.id,
              setWhere: sql`${uiScreens.lastServerSeq} IS NULL OR ${uiScreens.updatedAt} <= excluded.updated_at`,
              set: {
                name: sql`excluded.name`,
                sectionId: sql`excluded.section_id`,
                specJson: sql`excluded.spec_json`,
                createdBy: sql`excluded.created_by`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            })
            .returning({ id: uiScreens.id });
          const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
          const stamped = allowedRows.filter((r) => writtenIds.has(String(r.id)));
          reportLwwRefusedRows(SyncTableName.UiScreens, allowedRows, writtenIds);
          await updateSeqAndCollect(uiScreens, SyncTableName.UiScreens, stamped);
          applied += stamped.length;
          if (stamped.length < allowedRows.length) {
            const dropped = allowedRows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
            addSkipMetric('conflict', SyncTableName.UiScreens, dropped.length);
            logSkip('ui screen rows stale skipped (LWW guard)', {
              rows: dropped.length,
              sample: dropped.slice(0, 5).join(','),
              client_id: req.client_id,
              user: actor.username,
            });
          }
        }
      }
    }


    // Номера РМЗ (план engine-rmz-numbers-2026-10). Таблицу наполняет только сервер
    // (`engineNumbersService`), и пишет он её той же канонической дверью — `writeSyncChanges`,
    // то есть через этот файл. Обработчика не было: строка ложилась в журнал и до таблицы не
    // доезжала, сверка «выдавала» номер каждые 60 секунд, сжигая значения `engine_rmz_seq`,
    // а реестр оставался пустым (поймано смоуком 27.10.2026 после мержа #1494).
    // Содержимое переписывается целиком, в отличие от зёрен-зеркал: у одной и той же строки
    // меняются статус, причина и снимок удаления, а `seq` не меняется никогда — номер выдан
    // один раз, и это и есть инвариант реестра.
    {
      const raw = grouped.get(SyncTableName.ErpEngineNumbers) ?? [];
      const parsed = parseRows(SyncTableName.ErpEngineNumbers, raw, erpEngineNumberRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(erpEngineNumbers, parsed, SyncTableName.ErpEngineNumbers);
      if (rows.length > 0) {
        const written = await tx
          .insert(erpEngineNumbers)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              seq: r.seq,
              status: r.status,
              createdBy: r.created_by ?? null,
              cardDeletedAt: r.card_deleted_at ?? null,
              cardDeletedBy: r.card_deleted_by ?? null,
              deleteReason: r.delete_reason ?? null,
              snapshotJson: r.snapshot_json ?? null,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: r.deleted_at ?? null,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpEngineNumbers.id,
            setWhere: sql`${erpEngineNumbers.updatedAt} <= excluded.updated_at`,
            set: {
              status: sql`excluded.status`,
              createdBy: sql`excluded.created_by`,
              cardDeletedAt: sql`excluded.card_deleted_at`,
              cardDeletedBy: sql`excluded.card_deleted_by`,
              deleteReason: sql`excluded.delete_reason`,
              snapshotJson: sql`excluded.snapshot_json`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpEngineNumbers.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpEngineNumbers, rows, writtenIds);
        await updateSeqAndCollect(erpEngineNumbers, SyncTableName.ErpEngineNumbers, stamped);
        applied += stamped.length;
        if (stamped.length < rows.length) {
          // Отказ LWW молчаливым быть не должен: сверка считает номер выданным, а строка
          // осталась прежней — это разъехавшийся реестр, а не «нечего делать».
          const dropped = rows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
          addSkipMetric('conflict', SyncTableName.ErpEngineNumbers, dropped.length);
          logSkip('engine rmz number rows stale skipped (LWW guard)', {
            rows: dropped.length,
            sample: dropped.slice(0, 5).join(','),
            client_id: req.client_id,
            user: actor.username,
          });
        }
      }
    }

    // Реестр номеров ИЗДЕЛИЙ (`erp_product_card_numbers`, заказ владельца 17.12.2026, Э5.1).
    //
    // Пишет его ТОЛЬКО сервер: номер выдаёт сверка `productCardNumbersService` (номер
    // принадлежит созданию карточки, клиент его только читает репликой). Обработчика не
    // было — строка оставалась в журнале и не доезжала до таблицы, поэтому карточка
    // изделия оставалась без номера: сверка отчитывалась «выдано 1», а таблица была пуста
    // (поймано смоуком 21.12.2026 на локальном стенде).
    //
    // Клиент сюда не доходит: `erp_product_card_numbers` помечена владением `server`
    // (`shared/src/domain/ledgerAuthz.ts` → `SYNC_TABLE_OWNERSHIP`), и табличный backstop
    // в `ledgerAuthzGuard` отбивает клиентский push ещё ДО журнала — «выдать себе ИЗД…»
    // с клиента нельзя.
    //
    // Содержимое переписывается целиком, как у реестра номеров РМЗ: у строки реестра нет
    // «правок» — есть выданный номер, и `id` строки = `id` карточки (ключ «ровно один
    // номер у карточки» держит сам ключ записи).
    {
      const raw = grouped.get(SyncTableName.ErpProductCardNumbers) ?? [];
      const parsed = parseRows(SyncTableName.ErpProductCardNumbers, raw, erpProductCardNumberRowSchema);
      const rows = await filterStaleBySeqOrUpdatedAt(
        erpProductCardNumbers,
        parsed,
        SyncTableName.ErpProductCardNumbers,
      );
      // Применяем ТОЛЬКО доверенную серверную запись: сверка номера идёт через
      // `writeSyncChanges(..., { allowSyncConflicts: true })`, реплей журнала — свой путь.
      // Клиентская строка сюда не доходит (владение `server` + backstop в
      // `ledgerAuthzGuard`), но если она всё же пришла — не применяем: номер выдаёт
      // сервер, клиент не имеет права выдать себе `ИЗД…`.
      const trustedServerWrite = isReplayClient || applyOpts.allowSyncConflicts === true;
      if (!trustedServerWrite) {
        if (rows.length > 0) {
          addSkipMetric('conflict', SyncTableName.ErpProductCardNumbers, rows.length, 'server_managed_table');
          logWarn('sync server-managed table push rejected', {
            table: SyncTableName.ErpProductCardNumbers,
            rows: rows.length,
            client_id: req.client_id,
            user: actor.username,
          });
          for (const r of rows) {
            addSkippedRow({
              table: SyncTableName.ErpProductCardNumbers,
              row_id: String(r.id ?? ''),
              reason: 'forbidden:server_managed_table',
              permanent: true,
            });
          }
        }
      } else if (rows.length > 0) {
        const written = await tx
          .insert(erpProductCardNumbers)
          .values(
            rows.map((r) => ({
              id: r.id as any,
              productNumber: r.product_number,
              productId: (r.product_id ?? null) as any,
              issuedYear: (r.issued_year ?? null) as any,
              issuedBy: (r.issued_by ?? null) as any,
              issuedAt: r.issued_at as any,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              deletedAt: (r.deleted_at ?? null) as any,
              syncStatus: 'synced',
            })),
          )
          .onConflictDoUpdate({
            target: erpProductCardNumbers.id,
            setWhere: sql`${erpProductCardNumbers.updatedAt} <= excluded.updated_at`,
            set: {
              productNumber: sql`excluded.product_number`,
              productId: sql`excluded.product_id`,
              issuedYear: sql`excluded.issued_year`,
              issuedBy: sql`excluded.issued_by`,
              issuedAt: sql`excluded.issued_at`,
              updatedAt: sql`excluded.updated_at`,
              deletedAt: sql`excluded.deleted_at`,
              syncStatus: 'synced',
            },
          })
          .returning({ id: erpProductCardNumbers.id });
        const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
        const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
        reportLwwRefusedRows(SyncTableName.ErpProductCardNumbers, rows, writtenIds);
        await updateSeqAndCollect(erpProductCardNumbers, SyncTableName.ErpProductCardNumbers, stamped);
        applied += stamped.length;
        if (stamped.length < rows.length) {
          // Отказ LWW молчаливым быть не должен: сверка считает номер выданным, а строка
          // осталась прежней — это разъехавшийся реестр, а не «нечего делать».
          const dropped = rows.filter((r) => !writtenIds.has(String(r.id))).map((r) => String(r.id));
          addSkipMetric('conflict', SyncTableName.ErpProductCardNumbers, dropped.length);
          logSkip('product card number rows stale skipped (LWW guard)', {
            rows: dropped.length,
            sample: dropped.slice(0, 5).join(','),
            client_id: req.client_id,
            user: actor.username,
          });
        }
      }
    }

    // AuditLog — append-only (SYNC_TABLE_OWNERSHIP: owner 'append_only', brain #015, 21.09).
    // Журнал, по которому ловят злоупотребление, нельзя править той же дверью, что и данные:
    // до 21.09 клиент апсертил строку по id и мог принести `deleted_at` — запись гасилась.
    // Теперь: новая строка вставляется (актор — из сессии, `deleted_at` всегда null);
    // существующая НЕ перезаписывается, а повторный пуш (ретрай очереди) подтверждается
    // СЕРВЕРНОЙ копией строки — иначе клиент держал бы её pending и слал вечно, а фан-аут
    // из клиентского payload'а развёл бы реплики с PG.
    {
      const raw = grouped.get(SyncTableName.AuditLog) ?? [];
      const parsed = parseRows(SyncTableName.AuditLog, raw, auditLogRowSchema);
      if (parsed.length > 0) {
        const ids = parsed.map((r) => String(r.id));
        const existing = await tx.select().from(auditLog).where(inArray(auditLog.id, ids as any));
        const existingById = new Map<string, any>();
        for (const e of existing as any[]) existingById.set(String(e.id), e);
        const seqOf = (r: any): number | null =>
          r.last_server_seq == null ? null : Number(r.last_server_seq);

        const fresh = parsed.filter((r) => !existingById.has(String(r.id)));
        if (fresh.length > 0) {
          await tx
            .insert(auditLog)
            .values(
              fresh.map((r) => ({
                id: r.id,
                // Server-stamp the actor from the authenticated push session instead of
                // trusting the client-supplied value, otherwise any operator could forge
                // audit entries attributed to e.g. "superadmin".
                // (security-hardening-2026-06, Phase 3 — audit_log integrity)
                actor: actor.username,
                action: r.action,
                entityId: r.entity_id ?? null,
                tableName: r.table_name ?? null,
                payloadJson: r.payload_json ?? null,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoNothing({ target: auditLog.id });
          await updateSeqAndCollect(
            auditLog,
            SyncTableName.AuditLog,
            fresh.map((r) => ({ ...r, actor: actor.username, deleted_at: null })),
          );
          applied += fresh.length;
        }

        const replayed = parsed.filter((r) => existingById.has(String(r.id)));
        if (replayed.length > 0) {
          const stored = replayed.map((r) => {
            const row = SyncTableRegistry.toSyncRow(SyncTableName.AuditLog, existingById.get(String(r.id)));
            const seq = seqOf(r);
            return seq == null ? row : { ...row, last_server_seq: seq };
          });
          await updateSeqAndCollect(auditLog, SyncTableName.AuditLog, stored);
          logSkip('audit_log rows already stored — client copy ignored (append-only)', {
            table: SyncTableName.AuditLog,
            count: replayed.length,
            client_id: req.client_id,
            user: actor.username,
          });
        }
      }
    }

    // ChatRooms — правит только создатель. Комната приезжает ДО сообщений: сообщение
    // комнаты, чьей строки ещё нет, некому было бы показать.
    {
      const raw = grouped.get(SyncTableName.ChatRooms) ?? [];
      const parsedAll = parseRows(SyncTableName.ChatRooms, raw, chatRoomRowSchema);
      if (parsedAll.length > 0 && actorId) {
        const rows = await filterStaleBySeqOrUpdatedAt(chatRooms, parsedAll, SyncTableName.ChatRooms);
        const ids = Array.from(new Set(rows.map((r) => String(r.id))));
        const existing =
          ids.length === 0
            ? []
            : await tx
                .select({ id: chatRooms.id, ownerUserId: chatRooms.ownerUserId })
                .from(chatRooms)
                .where(inArray(chatRooms.id, ids as any))
                .limit(50_000);
        const ownerById = new Map(existing.map((r) => [String(r.id), String(r.ownerUserId ?? '')]));
        const allowed: typeof rows = [];
        for (const r of rows) {
          const currentOwner = ownerById.get(String(r.id));
          if (currentOwner === undefined) {
            // Новая комната: создателем становится тот, кто её прислал, что бы он ни написал
            // в поле. Иначе можно было бы завести комнату «от чужого имени» и получить над
            // ней права правки.
            allowed.push({ ...r, owner_user_id: actorId });
            continue;
          }
          if (currentOwner !== actorId && !actorIsAdmin) {
            throw new Error('sync_policy_denied: chat_room_owner');
          }
          allowed.push({ ...r, owner_user_id: currentOwner });
        }
        if (allowed.length > 0) {
          await tx
            .insert(chatRooms)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                ownerUserId: r.owner_user_id as any,
                title: r.title,
                membersJson: r.members_json ?? null,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: chatRooms.id,
              set: {
                title: sql`excluded.title`,
                membersJson: sql`excluded.members_json`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(chatRooms, SyncTableName.ChatRooms, allowed);
          applied += allowed.length;
        }
      }
    }

    // ChatMessages
    {
      const raw = grouped.get(SyncTableName.ChatMessages) ?? [];
      const parsedAll = parseRows(SyncTableName.ChatMessages, raw, chatMessageRowSchema);
      if (parsedAll.length > 0 && actorId) {
        // Never trust sender fields from client.
        const parsed = parsedAll.map((r) => ({
          ...r,
          sender_user_id: actorId,
          sender_username: actor.username,
        }));
        let rows = await filterStaleBySeqOrUpdatedAt(chatMessages, parsed, SyncTableName.ChatMessages);
        if (rows.length > 0) {
          const recipientIds = Array.from(
            new Set(rows.map((r) => (r.recipient_user_id ? String(r.recipient_user_id) : '')).filter((id) => id.length > 0)),
          );
          if (recipientIds.length > 0) {
            const existingRecipients = await tx
              .select({ id: entities.id })
              .from(entities)
              .where(inArray(entities.id, recipientIds as any))
              .limit(50_000);
            const existingSet = new Set(existingRecipients.map((r) => String(r.id)));
            const missing = recipientIds.filter((id) => !existingSet.has(String(id)));
            if (missing.length > 0) {
              addSkipMetric('dependency', SyncTableName.ChatMessages, missing.length, 'recipient_user');
              const missingSet = new Set(missing);
              const missingRows = rows.filter((r) => {
                const recipient = r.recipient_user_id ? String(r.recipient_user_id) : '';
                return recipient && missingSet.has(recipient);
              });
              addDependencySkippedRows(
                SyncTableName.ChatMessages,
                missingRows as Array<Record<string, unknown>>,
                'recipient_user',
                'recipient_user_id',
              );
              logSkip('sync dependency rows skipped', {
                table: SyncTableName.ChatMessages,
                dependency: 'recipient_user',
                missing: missingRows.length,
                missing_ids: missingIdSample(missingRows as Array<Record<string, unknown>>, 'recipient_user_id'),
                row_ids: missingIdSample(missingRows as Array<Record<string, unknown>>, 'id'),
                client_id: req.client_id,
                user: actor.username,
              });
              rows = rows.filter((r) => {
                const recipient = r.recipient_user_id ? String(r.recipient_user_id) : '';
                return !(recipient && missingSet.has(recipient));
              });
            }
          }
        }
        const ids = rows.map((r) => r.id);
        const existing = await tx
          .select()
          .from(chatMessages)
          .where(inArray(chatMessages.id, ids as any))
          .limit(50_000);
        const existingMap = new Map<string, any>();
        for (const e of existing as any[]) existingMap.set(String(e.id), e);

        const allowed: typeof rows = [];
        for (const r of rows) {
          const cur = existingMap.get(String(r.id));
          if (!cur) {
            allowed.push(r);
            continue;
          }
          const senderOk = String(cur.senderUserId ?? '') === actorId;
          if (!senderOk && !actorIsAdmin) {
            throw new Error('sync_policy_denied: chat_message_sender');
          }
          allowed.push(r);
        }

        // Писать в комнату может только её участник. Проверяем ЗДЕСЬ, а не на клиенте:
        // клиентская проверка защищает от ошибки, серверная — от намерения.
        const roomIds = Array.from(
          new Set(allowed.map((r) => (r.room_id ? String(r.room_id) : '')).filter((id) => id.length > 0)),
        );
        if (roomIds.length > 0 && !actorIsAdmin) {
          const roomRows = await tx
            .select({ id: chatRooms.id, ownerUserId: chatRooms.ownerUserId, membersJson: chatRooms.membersJson })
            .from(chatRooms)
            .where(inArray(chatRooms.id, roomIds as any))
            .limit(50_000);
          const roomById = new Map(roomRows.map((r) => [String(r.id), r]));
          for (const r of allowed) {
            const roomId = r.room_id ? String(r.room_id) : '';
            if (!roomId) continue;
            const room = roomById.get(roomId);
            if (!room || !canSeeChatRoom({ ownerUserId: String(room.ownerUserId ?? ''), membersJson: room.membersJson }, actorId)) {
              throw new Error('sync_policy_denied: chat_room_member');
            }
          }
        }

        if (allowed.length > 0) {
          await tx
            .insert(chatMessages)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                senderUserId: r.sender_user_id as any,
                senderUsername: r.sender_username,
                recipientUserId: r.recipient_user_id ? (r.recipient_user_id as any) : null,
                roomId: r.room_id ? (r.room_id as any) : null,
                messageType: r.message_type,
                bodyText: r.body_text ?? null,
                payloadJson: r.payload_json ?? null,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: chatMessages.id,
              set: {
                senderUserId: sql`excluded.sender_user_id`,
                senderUsername: sql`excluded.sender_username`,
                recipientUserId: sql`excluded.recipient_user_id`,
                roomId: sql`excluded.room_id`,
                messageType: sql`excluded.message_type`,
                bodyText: sql`excluded.body_text`,
                payloadJson: sql`excluded.payload_json`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(chatMessages, SyncTableName.ChatMessages, allowed);
          applied += allowed.length;

          for (const r of allowed) {
            if (existingMap.get(String(r.id))) continue;
            if (r.message_type !== 'text_notify') continue;
            const bodyText = String(r.body_text ?? '').trim();
            if (!bodyText) continue;
            telegramNotifications.push({
              senderUserId: String(r.sender_user_id),
              recipientUserId: r.recipient_user_id ? String(r.recipient_user_id) : null,
              bodyText,
            });
          }
        }
      }
    }

    // ChatReads
    {
      const raw = grouped.get(SyncTableName.ChatReads) ?? [];
      const parsedAll = parseRows(SyncTableName.ChatReads, raw, chatReadRowSchema);
      if (parsedAll.length > 0 && actorId) {
        const isReplay = !!applyOpts.allowSyncConflicts;
        const parsed = parsedAll.map((r) => ({
          ...r,
          user_id: isReplay && r.user_id ? r.user_id : actorId,
        }));
        const rows = await filterStaleBySeqOrUpdatedAt(chatReads, parsed, SyncTableName.ChatReads);
        const messageIds = Array.from(new Set(rows.map((r) => String(r.message_id))));
        const existingMessages =
          messageIds.length === 0
            ? []
            : await tx
                .select({ id: chatMessages.id })
                .from(chatMessages)
                .where(inArray(chatMessages.id, messageIds as any))
                .limit(50_000);
        const existingMessageIds = new Set(existingMessages.map((m) => String(m.id)));
        // Read receipts are derived data; if the message is missing on server,
        // skip those rows to avoid blocking sync for unrelated data.
        const filtered: typeof rows = rows.filter((r) => existingMessageIds.has(String(r.message_id)));

        const dedupById = new Map<string, (typeof filtered)[number]>();
        for (const r of filtered) {
          const prev = dedupById.get(String(r.id));
          if (!prev || Number(prev.updated_at ?? 0) < Number(r.updated_at ?? 0)) {
            dedupById.set(String(r.id), r);
          }
        }
        const dedupByPair = new Map<string, (typeof filtered)[number]>();
        for (const r of dedupById.values()) {
          const key = `${String(r.message_id)}:${String(r.user_id)}`;
          const prev = dedupByPair.get(key);
          if (!prev || Number(prev.updated_at ?? 0) < Number(r.updated_at ?? 0)) {
            dedupByPair.set(key, r);
          }
        }
        const allowed = Array.from(dedupByPair.values());

        if (allowed.length > 0) {
          await tx
            .insert(chatReads)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                messageId: r.message_id as any,
                userId: r.user_id as any,
                readAt: r.read_at,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: [chatReads.messageId, chatReads.userId],
              set: {
                messageId: sql`excluded.message_id`,
                userId: sql`excluded.user_id`,
                readAt: sql`GREATEST(excluded.read_at, ${chatReads.readAt})`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(chatReads, SyncTableName.ChatReads, allowed);
          applied += allowed.length;
        }
      }
    }

    // Notes
    {
      const raw = grouped.get(SyncTableName.Notes) ?? [];
      const parsedAll = parseRows(SyncTableName.Notes, raw, noteRowSchema);
      if (parsedAll.length > 0 && actorId) {
        const parsed = parsedAll;
        const rows = await filterStaleBySeqOrUpdatedAt(notes, parsed, SyncTableName.Notes);
        const ids = rows.map((r) => r.id);
        const existing =
          ids.length === 0
            ? []
            : await tx
                .select()
                .from(notes)
                .where(inArray(notes.id, ids as any))
                .limit(50_000);
        const existingMap = new Map<string, any>();
        for (const e of existing as any[]) existingMap.set(String(e.id), e);
        const editableShares =
          ids.length === 0
            ? []
            : await tx
                .select({ noteId: noteShares.noteId })
                .from(noteShares)
                .where(and(eq(noteShares.recipientUserId, actorId as any), inArray(noteShares.noteId, ids as any), isNull(noteShares.deletedAt)))
                .limit(50_000);
        const editableSharedNoteIds = new Set<string>(editableShares.map((s) => String(s.noteId)));

        const allowed: typeof rows = [];
        for (const r of rows) {
          const cur = existingMap.get(String(r.id));
          if (!cur) {
            // For new rows owner is always creator (actor), regardless of client payload.
            allowed.push({ ...r, owner_user_id: actorId });
            continue;
          }
          const ownerOk = String(cur.ownerUserId ?? '') === actorId;
          const shareOk = editableSharedNoteIds.has(String(r.id));
          if (!ownerOk && !shareOk && !actorIsAdmin) throw new Error('sync_policy_denied: note_owner');
          // Preserve original owner for existing notes.
          allowed.push({ ...r, owner_user_id: String(cur.ownerUserId ?? actorId) });
        }

        if (allowed.length > 0) {
          await tx
            .insert(notes)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                ownerUserId: r.owner_user_id as any,
                title: r.title,
                bodyJson: r.body_json ?? null,
                importance: r.importance,
                dueAt: r.due_at ?? null,
                remindersJson: r.reminders_json ?? null,
                sortOrder: r.sort_order ?? 0,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: notes.id,
              set: {
                ownerUserId: sql`excluded.owner_user_id`,
                title: sql`excluded.title`,
                bodyJson: sql`excluded.body_json`,
                importance: sql`excluded.importance`,
                dueAt: sql`excluded.due_at`,
                // null от клиента, который о поле не знает (старая версия), — это
                // «не менялось», а не «очистить»: иначе правка заметки на старом
                // клиенте стирала бы точки, выставленные новым. Явная очистка —
                // это '[]' (не null), поэтому здесь COALESCE, а не присвоение.
                remindersJson: sql`COALESCE(excluded.reminders_json, ${notes.remindersJson})`,
                sortOrder: sql`excluded.sort_order`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(notes, SyncTableName.Notes, allowed);
          applied += allowed.length;
        }
      }
    }

    // CardDrafts (owner-private working snapshots; no sharing — only the creator may write)
    {
      const raw = grouped.get(SyncTableName.CardDrafts) ?? [];
      const parsedAll = parseRows(SyncTableName.CardDrafts, raw, cardDraftRowSchema);
      if (parsedAll.length > 0 && actorId) {
        const rows = await filterStaleBySeqOrUpdatedAt(cardDrafts, parsedAll, SyncTableName.CardDrafts);
        const ids = rows.map((r) => r.id);
        const existing =
          ids.length === 0
            ? []
            : await tx.select().from(cardDrafts).where(inArray(cardDrafts.id, ids as any)).limit(50_000);
        const existingMap = new Map<string, any>();
        for (const e of existing as any[]) existingMap.set(String(e.id), e);

        const allowed: typeof rows = [];
        for (const r of rows) {
          const cur = existingMap.get(String(r.id));
          if (!cur) {
            // New draft: owner is always the creator (actor), regardless of client payload.
            allowed.push({ ...r, owner_user_id: actorId });
            continue;
          }
          const ownerOk = String(cur.ownerUserId ?? '') === actorId;
          if (!ownerOk && !actorIsAdmin) throw new Error('sync_policy_denied: card_draft_owner');
          allowed.push({ ...r, owner_user_id: String(cur.ownerUserId ?? actorId) });
        }

        if (allowed.length > 0) {
          await tx
            .insert(cardDrafts)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                ownerUserId: r.owner_user_id as any,
                cardType: r.card_type,
                cardId: r.card_id as any,
                kind: r.kind,
                title: r.title ?? null,
                payloadJson: r.payload_json ?? null,
                baseUpdatedAt: r.base_updated_at ?? null,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: cardDrafts.id,
              set: {
                ownerUserId: sql`excluded.owner_user_id`,
                cardType: sql`excluded.card_type`,
                cardId: sql`excluded.card_id`,
                kind: sql`excluded.kind`,
                title: sql`excluded.title`,
                payloadJson: sql`excluded.payload_json`,
                baseUpdatedAt: sql`excluded.base_updated_at`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(cardDrafts, SyncTableName.CardDrafts, allowed);
          applied += allowed.length;
        }
      }
    }

    // AiChatRequests (owner-private AI-чат): клиент пишет ТОЛЬКО вопрос.
    // Гейты: владелец = актор; ≤5 новых вопросов/час; правки/удаление только у
    // pending; ответ/статус/эскалацию клиент не авторит (серверные поля
    // затираются из текущей строки); исключение — суперадмин пишет verdict_text
    // в escalated-строки. Ответы пишет рутина через recordSyncChanges (мимо push).
    {
      const raw = grouped.get(SyncTableName.AiChatRequests) ?? [];
      const parsedAll = parseRows(SyncTableName.AiChatRequests, raw, aiChatRequestRowSchema);
      if (parsedAll.length > 0 && actorId) {
        const rows = await filterStaleBySeqOrUpdatedAt(aiChatRequests, parsedAll, SyncTableName.AiChatRequests);
        const ids = rows.map((r) => r.id);
        const existing =
          ids.length === 0
            ? []
            : await tx.select().from(aiChatRequests).where(inArray(aiChatRequests.id, ids as any)).limit(50_000);
        const existingMap = new Map<string, any>();
        for (const e of existing as any[]) existingMap.set(String(e.id), e);

        // Серверные записи (рутина через writeSyncChanges c allowSyncConflicts)
        // и ledger-replay — доверенные: поля ответа/статуса проходят как есть.
        // Клиентский push сюда не попадает (у него нет allowSyncConflicts).
        const trustedServerWrite = isReplayClient || applyOpts.allowSyncConflicts === true;
        const actorIsSuperadmin = actorRole === 'superadmin';
        const hourAgo = Date.now() - 60 * 60 * 1000;
        // Rate limit считаем в ТОЙ ЖЕ транзакции: существующие строки за час + новые в этом батче.
        const recentRows = await tx
          .select({ n: sql<number>`count(*)` })
          .from(aiChatRequests)
          .where(and(eq(aiChatRequests.userId, actorId as any), gt(aiChatRequests.createdAt, hourAgo), isNull(aiChatRequests.deletedAt)));
        const hourCount = Number((recentRows as any[])[0]?.n ?? 0);

        // Политика вынесена в aiChatPushPolicy.ts (unit-тесты: aiChatPushPolicy.test.ts).
        const allowed = applyAiChatPushPolicy(rows as any, existingMap, {
          actorId,
          trustedServerWrite,
          actorIsAdmin,
          actorIsSuperadmin,
          initialHourCount: hourCount,
        }) as typeof rows;

        if (allowed.length > 0) {
          await tx
            .insert(aiChatRequests)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                userId: r.user_id as any,
                username: r.username,
                questionText: r.question_text,
                questionFileJson: r.question_file_json ?? null,
                status: r.status,
                answerText: r.answer_text ?? null,
                answerFilesJson: r.answer_files_json ?? null,
                answeredAt: r.answered_at ?? null,
                escalationNote: r.escalation_note ?? null,
                verdictText: r.verdict_text ?? null,
                answerSource: r.answer_source ?? null,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: aiChatRequests.id,
              set: {
                username: sql`excluded.username`,
                questionText: sql`excluded.question_text`,
                questionFileJson: sql`excluded.question_file_json`,
                status: sql`excluded.status`,
                answerText: sql`excluded.answer_text`,
                answerFilesJson: sql`excluded.answer_files_json`,
                answeredAt: sql`excluded.answered_at`,
                escalationNote: sql`excluded.escalation_note`,
                verdictText: sql`excluded.verdict_text`,
                answerSource: sql`excluded.answer_source`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(aiChatRequests, SyncTableName.AiChatRequests, allowed);
          applied += allowed.length;
        }
      }
    }

    // NoteShares
    {
      const raw = grouped.get(SyncTableName.NoteShares) ?? [];
      const parsedAll = parseRows(SyncTableName.NoteShares, raw, noteShareRowSchema);
      if (parsedAll.length > 0 && actorId) {
        let rows = await filterStaleBySeqOrUpdatedAt(noteShares, parsedAll, SyncTableName.NoteShares);
        const noteIds = Array.from(new Set(rows.map((r) => String(r.note_id))));
        const notesRows =
          noteIds.length === 0
            ? []
            : await tx
                .select({ id: notes.id, ownerUserId: notes.ownerUserId })
                .from(notes)
                .where(inArray(notes.id, noteIds as any))
                .limit(50_000);
        const ownerByNote = new Map<string, string>();
        for (const r of notesRows) ownerByNote.set(String(r.id), String(r.ownerUserId));

        const recipientIds = Array.from(
          new Set(rows.map((r) => (r.recipient_user_id ? String(r.recipient_user_id) : '')).filter((id) => id.length > 0)),
        );
        if (recipientIds.length > 0) {
          const existingRecipients = await tx
            .select({ id: entities.id })
            .from(entities)
            .where(inArray(entities.id, recipientIds as any))
            .limit(50_000);
          const existingSet = new Set(existingRecipients.map((r) => String(r.id)));
          const missing = recipientIds.filter((id) => !existingSet.has(String(id)));
          if (missing.length > 0) {
            addSkipMetric('dependency', SyncTableName.NoteShares, missing.length, 'note_recipient');
            const missingSet = new Set(missing);
            const missingRows = rows.filter((r) => missingSet.has(String(r.recipient_user_id)));
            addDependencySkippedRows(
              SyncTableName.NoteShares,
              missingRows as Array<Record<string, unknown>>,
              'note_recipient',
              'recipient_user_id',
            );
            logSkip('sync dependency rows skipped', {
              table: SyncTableName.NoteShares,
              dependency: 'note_recipient',
              missing: missingRows.length,
              missing_ids: missingIdSample(missingRows as Array<Record<string, unknown>>, 'recipient_user_id'),
              row_ids: missingIdSample(missingRows as Array<Record<string, unknown>>, 'id'),
              client_id: req.client_id,
              user: actor.username,
            });
            rows = rows.filter((r) => !missingSet.has(String(r.recipient_user_id)));
          }
        }

        const shareKey = (noteId: string, recipientId: string) => `${noteId}::${recipientId}`;
        const existingShares =
          recipientIds.length === 0
            ? []
            : await tx
                .select()
                .from(noteShares)
                .where(inArray(noteShares.recipientUserId, recipientIds as any))
                .limit(50_000);
        const existingByKey = new Map<string, any>();
        for (const r of existingShares as any[]) {
          existingByKey.set(shareKey(String(r.noteId), String(r.recipientUserId)), r);
        }

        const allowed: typeof rows = [];
        for (const r of rows) {
          const noteId = String(r.note_id);
          const recipientId = String(r.recipient_user_id);
          const ownerId = ownerByNote.get(noteId);
          if (!ownerId) continue;
          const isOwner = ownerId === actorId;
          const isRecipient = recipientId === actorId;
          if (!isOwner && !isRecipient && !actorIsAdmin) throw new Error('sync_policy_denied: note_share');
          if (isRecipient && !isOwner) {
            const existing = existingByKey.get(shareKey(noteId, recipientId));
            if (!existing) throw new Error('sync_policy_denied: note_share_missing');
          }
          allowed.push(r);
        }

        if (allowed.length > 0) {
          await tx
            .insert(noteShares)
            .values(
              allowed.map((r) => ({
                id: r.id as any,
                noteId: r.note_id as any,
                recipientUserId: r.recipient_user_id as any,
                hidden: !!r.hidden,
                sortOrder: r.sort_order ?? 0,
                createdAt: r.created_at,
                updatedAt: r.updated_at,
                deletedAt: r.deleted_at ?? null,
                syncStatus: 'synced',
              })),
            )
            .onConflictDoUpdate({
              target: [noteShares.noteId, noteShares.recipientUserId],
              set: {
                id: sql`excluded.id`,
                hidden: sql`excluded.hidden`,
                sortOrder: sql`excluded.sort_order`,
                updatedAt: sql`excluded.updated_at`,
                deletedAt: sql`excluded.deleted_at`,
                syncStatus: 'synced',
              },
            });
          await updateSeqAndCollect(noteShares, SyncTableName.NoteShares, allowed);
          applied += allowed.length;
        }
      }
    }

    // ── B3/R3: аккаунты и доступы по разделам ──────────────────────────
    //
    // Эти две таблицы наполняет ПУБЛИКАТОР зеркала (usersSyncPublisher), а не
    // клиент. Обработчик нужен не ради push'а, а ради seq: updateSeqAndCollect
    // проставляет строке last_server_seq, а без него инкрементальный pull
    // (`last_server_seq > since`) не отдаёт строку НИКОГДА (в SQL `NULL > n` — не TRUE).
    // С 17.09.2026 тот же штамп ставит и сам журнал (`stampRowSeq` в ledgerService) —
    // для писателей, идущих мимо applyPushBatch; здесь номер ложится повторно тем же значением.
    //
    // Клиентский пуш сюда дойти не должен: его отбивает табличный backstop в
    // ledgerAuthzGuard ещё до ledger'а. Проверка ниже — вторая линия: строка,
    // пришедшая НЕ серверным путём, не применяется и попадает в skipped, то есть
    // отказ виден, а не проглочен молчаливым «нет обработчика — нет строки».
    {
      const trustedServerWrite = isReplayClient || applyOpts.allowSyncConflicts === true;

      for (const tableName of [SyncTableName.Users, SyncTableName.UserSectionAccess, SyncTableName.WarehouseLocations, SyncTableName.ErpCounterparties, SyncTableName.ErpContracts, SyncTableName.DirectoryEngineBrands, SyncTableName.DirectoryServices, SyncTableName.ErpEngineNumbers, ...SERVER_MIRROR_TABLES] as const) {
        const raw = grouped.get(tableName) ?? [];
        if (raw.length === 0 || trustedServerWrite) continue;
        addSkipMetric('conflict', tableName, raw.length, 'server_managed_table');
        logWarn('sync server-managed table push rejected', {
          table: tableName,
          rows: raw.length,
          client_id: req.client_id,
          user: actor.username,
        });
        for (const r of raw as Array<Record<string, unknown>>) {
          // Отказ НАЗВАН и ПОСТОЯНЕН: клиент не пишет серверные таблицы, ретрай не
          // поможет. Постоянный отказ клиент кладёт в `error` + карантин и показывает
          // оператору баннер (а не держит строку в очереди вечно — инцидент
          // 02.12.2026, PC76 и PC78).
          addSkippedRow({
            table: tableName,
            row_id: String(r?.['id'] ?? ''),
            reason: 'forbidden:server_managed_table',
            permanent: true,
          });
        }
      }

      // Зеркала серверных дверей (СИЗ/умолчания подписей/сотрудники). Строка уже лежит
      // в PG — её записала дверь; здесь только снимается `pending` и собирается seq.
      // Содержимое сознательно НЕ перезаписывается снимком публикатора: источник строки —
      // дверь, а `setWhere` защищает от гонки «публикатор прочитал, дверь переписала».
      // Устаревший снимок не гасит свежий `pending` — строка уедет следующим тиком,
      // уже верным составом; seq при этом штампуется только реально записанным строкам
      // (тем же правилом, что у users: номер журнала не должен ложиться на чужое содержимое).
      if (trustedServerWrite) {
        for (const tableName of SERVER_MIRROR_TABLES) {
          const raw = grouped.get(tableName) ?? [];
          if (raw.length === 0) continue;
          const entry = PG_SYNC_TABLES[tableName];
          if (!entry) continue;
          const rows = raw as Array<Record<string, unknown>>;
          const written = await tx
            .insert(entry.drizzle)
            .values(
              rows.map((r) => ({
                ...SyncTableRegistry.toDbRow(tableName, r),
                syncStatus: 'synced',
              })) as any,
            )
            .onConflictDoUpdate({
              target: entry.drizzle.id,
              setWhere: sql`${entry.drizzle.updatedAt} <= excluded.updated_at`,
              set: { syncStatus: 'synced' },
            })
            .returning({ id: entry.drizzle.id });
          const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
          const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
          await updateSeqAndCollect(entry.drizzle, tableName, stamped);
          applied += stamped.length;
        }
      }

      if (trustedServerWrite) {
        // Users
        {
          const raw = grouped.get(SyncTableName.Users) ?? [];
          const parsedAll = parseRows(SyncTableName.Users, raw, userRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(users, parsedAll, SyncTableName.Users, {
              allowSyncConflicts: true,
            });
            if (rows.length > 0) {
              // setWhere + RETURNING — защита от отката содержимого. Публикатор
              // читает строку вне транзакции записи, поэтому между чтением и
              // публикацией триггер мог собрать её заново (например, погасить
              // access_enabled). Без этого условия свежая строка была бы
              // перезаписана устаревшим снимком: фильтр устаревания её
              // пропускает, потому что ledger-seq у публикации всегда новее.
              // Заявка в outbox при этом остаётся (её ключ enqueued_at сменился),
              // так что строка доедет следующим проходом — уже верным составом.
              const written = await tx
                .insert(users)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    login: r.login,
                    systemRole: r.system_role,
                    accessEnabled: r.access_enabled,
                    deleteRequestedAt: r.delete_requested_at ?? null,
                    deleteRequestedBy: (r.delete_requested_by ?? null) as any,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                .onConflictDoUpdate({
                  target: users.id,
                  setWhere: sql`${users.updatedAt} <= excluded.updated_at`,
                  set: {
                    login: sql`excluded.login`,
                    systemRole: sql`excluded.system_role`,
                    accessEnabled: sql`excluded.access_enabled`,
                    deleteRequestedAt: sql`excluded.delete_requested_at`,
                    deleteRequestedBy: sql`excluded.delete_requested_by`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: users.id });
              // seq штампуется только тем строкам, которые ДЕЙСТВИТЕЛЬНО записаны:
              // иначе строка получила бы номер ledger-транзакции, несущей другое
              // содержимое, и ledger разошёлся бы с PG по составу.
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.Users, rows, writtenIds);
              await updateSeqAndCollect(users, SyncTableName.Users, stamped);
              applied += stamped.length;
            }
          }
        }

        // UserSectionAccess — строго ПОСЛЕ users: FK user_id -> users.
        {
          const raw = grouped.get(SyncTableName.UserSectionAccess) ?? [];
          const parsedAll = parseRows(SyncTableName.UserSectionAccess, raw, userSectionAccessRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(
              userSectionAccess,
              parsedAll,
              SyncTableName.UserSectionAccess,
              { allowSyncConflicts: true },
            );
            if (rows.length > 0) {
              const written = await tx
                .insert(userSectionAccess)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    userId: r.user_id as any,
                    sectionId: r.section_id,
                    level: r.level,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                // Конфликт по id, а не по паре (user_id, section_id): синк ключует
                // строку по row_id, а пара уже закрыта своим UNIQUE — публикатор
                // отдаёт ровно ту строку, что лежит в PG, с её собственным id.
                // setWhere — та же защита от отката содержимого, что у users.
                .onConflictDoUpdate({
                  target: userSectionAccess.id,
                  setWhere: sql`${userSectionAccess.updatedAt} <= excluded.updated_at`,
                  set: {
                    level: sql`excluded.level`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: userSectionAccess.id });
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.UserSectionAccess, rows, writtenIds);
              await updateSeqAndCollect(userSectionAccess, SyncTableName.UserSectionAccess, stamped);
              applied += stamped.length;
            }
          }
        }

        // Справочник складов и цехов (0093). Пишут его только серверные двери
        // (`warehouseLocationsService` через `writeSyncChanges`), клиент читает реплику.
        {
          const raw = grouped.get(SyncTableName.WarehouseLocations) ?? [];
          const parsedAll = parseRows(SyncTableName.WarehouseLocations, raw, warehouseLocationRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(warehouseLocations, parsedAll, SyncTableName.WarehouseLocations, {
              allowSyncConflicts: true,
            });
            if (rows.length > 0) {
              const written = await tx
                .insert(warehouseLocations)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    type: r.type,
                    code: r.code,
                    name: r.name,
                    workshopId: (r.workshop_id ?? null) as any,
                    isActive: r.is_active,
                    sortOrder: r.sort_order,
                    metadataJson: r.metadata_json ?? null,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                .onConflictDoUpdate({
                  target: warehouseLocations.id,
                  setWhere: sql`${warehouseLocations.updatedAt} <= excluded.updated_at`,
                  set: {
                    type: sql`excluded.type`,
                    code: sql`excluded.code`,
                    name: sql`excluded.name`,
                    workshopId: sql`excluded.workshop_id`,
                    isActive: sql`excluded.is_active`,
                    sortOrder: sql`excluded.sort_order`,
                    metadataJson: sql`excluded.metadata_json`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: warehouseLocations.id });
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.WarehouseLocations, rows, writtenIds);
              await updateSeqAndCollect(warehouseLocations, SyncTableName.WarehouseLocations, stamped);
              applied += stamped.length;
            }
          }
        }

        // Словарные зеркала pull-only (0102). Пишут их только триггеры EAV-зеркал,
        // сюда строки приводит публикатор словарей — та же форма, что у складов выше.
        // Порядок: контрагенты раньше договоров (FK customer_id).
        {
          const raw = grouped.get(SyncTableName.ErpCounterparties) ?? [];
          const parsedAll = parseRows(SyncTableName.ErpCounterparties, raw, erpCounterpartyRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(erpCounterparties, parsedAll, SyncTableName.ErpCounterparties, {
              allowSyncConflicts: true,
            });
            if (rows.length > 0) {
              const written = await tx
                .insert(erpCounterparties)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    name: r.name,
                    shortName: r.short_name ?? null,
                    inn: r.inn ?? null,
                    kpp: r.kpp ?? null,
                    address: r.address ?? null,
                    email: r.email ?? null,
                    phone: r.phone ?? null,
                    engineKind: r.engine_kind ?? null,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                .onConflictDoUpdate({
                  target: erpCounterparties.id,
                  setWhere: sql`${erpCounterparties.updatedAt} <= excluded.updated_at`,
                  set: {
                    name: sql`excluded.name`,
                    shortName: sql`excluded.short_name`,
                    inn: sql`excluded.inn`,
                    kpp: sql`excluded.kpp`,
                    address: sql`excluded.address`,
                    email: sql`excluded.email`,
                    phone: sql`excluded.phone`,
                    // Ручной вид двигателя по умолчанию для заказчика: пишет серверная
                    // дверь (`patchCounterpartyStrict`), клиент сюда не пишет — таблица
                    // под управлением сервера.
                    engineKind: sql`excluded.engine_kind`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: erpCounterparties.id });
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.ErpCounterparties, rows, writtenIds);
              await updateSeqAndCollect(erpCounterparties, SyncTableName.ErpCounterparties, stamped);
              applied += stamped.length;
            }
          }
        }
        {
          const raw = grouped.get(SyncTableName.ErpContracts) ?? [];
          const parsedAll = parseRows(SyncTableName.ErpContracts, raw, erpContractRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(erpContracts, parsedAll, SyncTableName.ErpContracts, {
              allowSyncConflicts: true,
            });
            if (rows.length > 0) {
              const written = await tx
                .insert(erpContracts)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    number: r.number ?? null,
                    internalNumber: r.internal_number ?? null,
                    gozName: r.goz_name ?? null,
                    gozIgk: r.goz_igk ?? null,
                    gozSeparateAccountNumber: r.goz_separate_account_number ?? null,
                    gozSeparateAccountBank: r.goz_separate_account_bank ?? null,
                    gozSeparateAccount: r.goz_separate_account ?? null,
                    signedAt: r.signed_at ?? null,
                    dueAt: r.due_at ?? null,
                    customerId: (r.customer_id ?? null) as any,
                    comment: r.comment ?? null,
                    sectionsJson: r.sections_json ?? null,
                    executionPartsJson: r.execution_parts_json ?? null,
                    paymentsJson: r.payments_json ?? null,
                    status: r.status ?? null,
                    engineCountTotal: (r.engine_count_total ?? null) as any,
                    contractAmountRub: (r.contract_amount_rub ?? null) as any,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                .onConflictDoUpdate({
                  target: erpContracts.id,
                  setWhere: sql`${erpContracts.updatedAt} <= excluded.updated_at`,
                  set: {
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
                    // B6.2-1b-iii: старый клиент поля не шлёт (null) и не должен
                    // затирать серверные колонки; снятие значения — через дверь.
                    status: sql`COALESCE(excluded.status, ${erpContracts.status})`,
                    engineCountTotal: sql`COALESCE(excluded.engine_count_total, ${erpContracts.engineCountTotal})`,
                    contractAmountRub: sql`COALESCE(excluded.contract_amount_rub, ${erpContracts.contractAmountRub})`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: erpContracts.id });
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.ErpContracts, rows, writtenIds);
              await updateSeqAndCollect(erpContracts, SyncTableName.ErpContracts, stamped);
              applied += stamped.length;
            }
          }
        }
        {
          const raw = grouped.get(SyncTableName.DirectoryEngineBrands) ?? [];
          const parsedAll = parseRows(SyncTableName.DirectoryEngineBrands, raw, directoryEngineBrandRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(directoryEngineBrands, parsedAll, SyncTableName.DirectoryEngineBrands, {
              allowSyncConflicts: true,
            });
            if (rows.length > 0) {
              const written = await tx
                .insert(directoryEngineBrands)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    name: r.name,
                    isActive: r.is_active,
                    metadataJson: r.metadata_json ?? null,
                    deprecatedAt: r.deprecated_at ?? null,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                .onConflictDoUpdate({
                  target: directoryEngineBrands.id,
                  setWhere: sql`${directoryEngineBrands.updatedAt} <= excluded.updated_at`,
                  set: {
                    name: sql`excluded.name`,
                    isActive: sql`excluded.is_active`,
                    metadataJson: sql`excluded.metadata_json`,
                    deprecatedAt: sql`excluded.deprecated_at`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: directoryEngineBrands.id });
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.DirectoryEngineBrands, rows, writtenIds);
              await updateSeqAndCollect(directoryEngineBrands, SyncTableName.DirectoryEngineBrands, stamped);
              applied += stamped.length;
            }
          }
        }
        {
          // B5a: зеркало услуг (триггеры EAV service + публикатор словарей). Push клиента
          // отбит табличным backstop'ом выше; сюда попадает только серверная запись
          // (публикатор/реплей) — штампуем seq и собираем строки в pull.
          const raw = grouped.get(SyncTableName.DirectoryServices) ?? [];
          const parsedAll = parseRows(SyncTableName.DirectoryServices, raw, directoryServiceRowSchema);
          if (parsedAll.length > 0) {
            const rows = await filterStaleBySeqOrUpdatedAt(directoryServices, parsedAll, SyncTableName.DirectoryServices, {
              allowSyncConflicts: true,
            });
            if (rows.length > 0) {
              const written = await tx
                .insert(directoryServices)
                .values(
                  rows.map((r) => ({
                    id: r.id as any,
                    name: r.name,
                    isActive: r.is_active,
                    metadataJson: r.metadata_json ?? null,
                    deprecatedAt: r.deprecated_at ?? null,
                    description: r.description ?? null,
                    unit: r.unit ?? null,
                    price: r.price ?? null,
                    engineBrandIdsJson: r.engine_brand_ids_json ?? null,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                    deletedAt: r.deleted_at ?? null,
                    syncStatus: 'synced',
                  })),
                )
                .onConflictDoUpdate({
                  target: directoryServices.id,
                  setWhere: sql`${directoryServices.updatedAt} <= excluded.updated_at`,
                  set: {
                    name: sql`excluded.name`,
                    isActive: sql`excluded.is_active`,
                    metadataJson: sql`excluded.metadata_json`,
                    deprecatedAt: sql`excluded.deprecated_at`,
                    description: sql`excluded.description`,
                    unit: sql`excluded.unit`,
                    price: sql`excluded.price`,
                    engineBrandIdsJson: sql`excluded.engine_brand_ids_json`,
                    updatedAt: sql`excluded.updated_at`,
                    deletedAt: sql`excluded.deleted_at`,
                    syncStatus: 'synced',
                  },
                })
                .returning({ id: directoryServices.id });
              const writtenIds = new Set((written as Array<{ id: string }>).map((w) => String(w.id)));
              const stamped = rows.filter((r) => writtenIds.has(String(r.id)));
              reportLwwRefusedRows(SyncTableName.DirectoryServices, rows, writtenIds);
              await updateSeqAndCollect(directoryServices, SyncTableName.DirectoryServices, stamped);
              applied += stamped.length;
            }
          }
        }
      }
    }

    // Flush all deferred ownership records in one batch INSERT.
    await flushOwners();

    if (skipCounters.size > 0) {
      // Вместе со счётчиком кладём и сами id (с потолком). Без них здоровье
      // конвейера считалось по числу ПОПЫТОК: один залипший клиент, повторяющий
      // 8 строк каждые 40 секунд, давал 6000+ «пропущенных строк» в сутки и
      // держал статус `critical` вечно, пряча за собой настоящие пропуски.
      const metrics = Array.from(skipCounters.entries()).map(([key, count]) => {
        const [kind, table, dependency] = key.split('|');
        const rowIds =
          kind === 'dependency'
            ? Array.from(
                new Set(
                  skippedRows
                    .filter(
                      (r) => r.reason === 'missing_dependency' && String(r.table) === table && String(r.dependency ?? '') === dependency,
                    )
                    .map((r) => String(r.row_id)),
                ),
              ).slice(0, SKIPPED_ROW_IDS_CAP)
            : [];
        return {
          kind,
          table,
          dependency: dependency || null,
          count,
          ...(rowIds.length > 0 ? { rowIds } : {}),
        };
      });
      await tx.insert(diagnosticsSnapshots).values({
        id: randomUUID(),
        scope: 'server',
        clientId: req.client_id,
        payloadJson: JSON.stringify({
          kind: 'sync_skipped_rows',
          at: appliedAt,
          actor: actor.username,
          clientId: req.client_id,
          metrics,
        }),
        createdAt: appliedAt,
      });
    }

    const idRemaps: SyncIdRemaps = {
      entity_types: Object.fromEntries(entityTypeIdRemap.entries()),
      attribute_defs: Object.fromEntries(attributeDefIdRemap.entries()),
      attribute_values: attributeValueIdRemap,
    };
    return {
      applied,
      ...(collected ? { changes: collected } : {}),
      idRemaps,
      skipped: skippedRows,
      engineChanges,
    };
  });

  // Номер карточки ИЗДЕЛИЯ (`ИЗД…`) — из своего реестра (`erp_product_card_numbers`).
  //
  // Карточка изделия приходит к нам push'ом от клиента (цех с планшета, офлайн), поэтому
  // серверный пинок выдачи (он живёт в `writeSyncChanges` — в серверных записях) её не
  // видел: номер изделия не выдавался, и карточка оставалась без номера до следующего
  // серверного прихода. Поэтому после коммита push-транзакции (номер выдаётся по committed
  // данным) пинкуем сверку явно — и только если в батче были карточки.
  //
  // Сверка сама выбирает карточки-продукты без номера (`productCardNumbersService`:
  // `PRODUCT_CARD_PRODUCT_TYPES`), поэтому лишних номеров она не выдаёт.
  if (sawCards) {
    const { kickProductCardNumberReconcileAfterPush } = await import(
      '../productCardNumbersService.js'
    );
    await kickProductCardNumberReconcileAfterPush(true);
  }

  // СКЛАДСКАЯ ПОЗИЦИЯ изделия (Э6.1) — зеркало карточки.
  //
  // Изделие — складская единица со своим остатком, а отдельной таблицы «изделия» нет:
  // позиция номенклатуры отражает карточку экземпляра (`directory_kind='product'`,
  // `directory_ref_id` = id карточки). Заводим её после коммита push-транзакции — тогда
  // карточка уже в БД, а позиция не потеряется при откате батча.
  //
  // Идемпотентность — по ссылке на карточку (`directory_ref_id`), не по имени: переименование
  // изделия не плодит вторую позицию. Зеркало пишется своей дверью (`upsertWarehouseNomenclature`):
  // строка уходит и в PG, и в журнал синка — клиент видит позицию обычным pull'ом.
  if (productCardsForMirror.length > 0) {
    const { ensureProductNomenclatureMirror } = await import('../warehouseService.js');
    for (const card of productCardsForMirror) {
      const mirror = await ensureProductNomenclatureMirror(card);
      if (!mirror.ok) {
        // Позиция — не «канон» карточки: карточка принята, номер выдан, а складская
        // единица не завелась. Это замечание в лог, а не отказ батча.
        logWarn('product nomenclature mirror failed', {
          cardId: card.id,
          error: mirror.error ?? 'unknown',
          client_id: req.client_id,
          user: actor.username,
        });
      }
    }
  }

  if (telegramNotifications.length > 0) {
    void (async () => {
      const list = await listEmployeesAuth().catch((e) => ({ ok: false as const, error: String(e) }));
      if (!list.ok) {
        logWarn('telegram notify: failed to load users', { error: list.error });
        return;
      }
      const users = list.rows;
      const byId = new Map<string, (typeof users)[number]>();
      for (const u of users) byId.set(String(u.id), u);

      for (const n of telegramNotifications) {
        const sender = byId.get(n.senderUserId);
        const senderName =
          String(sender?.fullName ?? '').trim() ||
          String(sender?.chatDisplayName ?? '').trim() ||
          String(sender?.login ?? '').trim() ||
          'Пользователь';
        const text = formatTelegramMessage(n.bodyText, senderName);

        if (n.recipientUserId) {
          const recipient = byId.get(n.recipientUserId);
          if (!recipient || recipient.accessEnabled !== true) continue;
          if (!recipient.telegramLogin) continue;
          const res = await sendTelegramMessage({ toLogin: recipient.telegramLogin, text });
          if (!res.ok) {
            logWarn('telegram notify failed', {
              recipientId: n.recipientUserId,
              error: res.error,
            });
          }
          continue;
        }

        for (const recipient of users) {
          if (String(recipient.id) === n.senderUserId) continue;
          if (recipient.accessEnabled !== true) continue;
          if (!recipient.telegramLogin) continue;
          const res = await sendTelegramMessage({ toLogin: recipient.telegramLogin, text });
          if (!res.ok) {
            logWarn('telegram notify failed', {
              recipientId: recipient.id,
              error: res.error,
            });
          }
        }
      }
    })();
  }

  return result;
}
