/**
 * SyncWriteService -- единый путь записи для всех sync-изменений.
 *
 * Поток данных: validate -> журнал в PG (seq + ledger_tx_index) -> PG tables.
 * Все серверные модификации sync-таблиц ОБЯЗАНЫ проходить через этот сервис.
 */
import { type LedgerTableName, type LedgerTxPayload } from '@matricarmz/ledger';
import { and, inArray, sql } from 'drizzle-orm';
import {
  ENGINE_INVENTORY_STAGE,
  INVALID_ROW_REASON,
  SyncTableName,
  SyncTableRegistry,
  clampClientTimestamp,
  syncRowSchemaByTable,
  toSyncRow,
} from '@matricarmz/shared';

import { db } from '../../database/db.js';
import { attributeValues, erpEngineInventoryLines, ledgerTxIndex } from '../../database/schema.js';
import { signAndAppendDetailed } from '../../ledger/ledgerService.js';
import { logWarn } from '../../utils/logger.js';
import type { InventoryOperationRow } from '../engineInventoryLinesService.js';
import { writeEngineCardEavTrail } from '../engineStrictService.js';
import { resolveWarehouseLocationIdsByCodes } from '../warehouseLocationsService.js';
import { applyPushBatch, type AppliedSyncChange, type SyncIdRemaps, type SyncSkippedRow } from './applyPushBatch.js';
import { reservePushRows, type PushBudgetPlan } from './pushBudgetService.js';

// ────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────

export type SyncWriteInput = {
  type: 'upsert' | 'delete';
  table: SyncTableName;
  row: Record<string, unknown>;
  row_id: string;
};

export type SyncWriteActor = {
  id: string;
  username: string;
  role?: string | undefined;
  /** Машина-отправитель (client_id из тела push). Нет у старых сборок и у
   * серверных писателей — тогда heartbeat идёт по id аккаунта, как раньше. */
  clientId?: string | undefined;
};

export type SyncWriteOptions = {
  /** Skip conflict checks (for replay from canonical ledger state). */
  allowSyncConflicts?: boolean | undefined;
  /**
   * Не запускать сверку номеров РМЗ после этого батча. Ставит сама сверка: её записи
   * идут штатным путём синхронизации, но поводом для нового прохода не служат —
   * иначе выдача номера вызывала бы саму себя.
   */
  skipEngineNumberReconcile?: boolean | undefined;
  /**
   * Бюджет строк клиентского push (промт КАРМАНА #429). Задан только для внешнего
   * push: серверные писатели (справочники, сверка номеров, выгрузки) бюджет не
   * расходуют — они пишут в журнал по своему существу, а не по воле клиента.
   */
  pushBudget?: PushBudgetPlan | undefined;
  /**
   * Базовая линия правила «содержимое не изменилось».
   *
   *  - `current-row` (по умолчанию) — серверная копия строки в БД. Это правило КЛИЕНТСКОГО
   *    push: клиент прислал ровно то, что сервер уже держит ⇒ это не изменение.
   *  - `published-row` — последняя ПУБЛИКАЦИЯ строки в журнале. Это правило СЕРВЕРНЫХ
   *    ДВЕРЕЙ: дверь сначала пишет строку в БД, а потом публикует payload, собранный из
   *    этой же строки, ⇒ сравнение с текущей строкой БД всегда совпадало бы ⇒ строка
   *    выпадала из журнала, номера не получала, и pull не привозил её машинам парка
   *    (промт КАРМАНА #503).
   */
  noopBaseline?: 'current-row' | 'published-row' | undefined;
};

export type SyncWriteResult = {
  /** Number of rows applied to PG tables. */
  dbApplied: number;
  /** Number of transactions written to ledger. */
  ledgerApplied: number;
  /** Last ledger seq assigned. */
  lastSeq: number;
  /** Block height after append. */
  blockHeight: number;
  /** Details of each applied change. */
  appliedRows: AppliedSyncChange[];
  /** Canonical id remaps discovered while applying push batch. */
  idRemaps: SyncIdRemaps;
  /** Rows accepted by ledger but skipped on DB apply with reason. */
  skipped: SyncSkippedRow[];
};

// ────────────────────────────────────────────────────────────
// Validation
// ────────────────────────────────────────────────────────────

const syncRowValidators: Record<string, (payload: unknown) => boolean> = Object.fromEntries(
  Object.entries(syncRowSchemaByTable).map(([table, schema]) => [
    table,
    (payload: unknown) => schema.safeParse(payload).success,
  ]),
);

function nowMs() {
  return Date.now();
}

/**
 * Phase 2.4 PR 3.5 — legacy push compat. Старые клиенты (< v1.30.0) push'ат
 * sync rows с `warehouse_id` (legacy text code) и без `warehouse_location_id`
 * (uuid FK). После DROP COLUMN warehouse_id в v1.31.0 backend `toDbRow`
 * registry больше не маппит warehouse_id, и Drizzle insert получает
 * warehouseLocationId=undefined → FK становится NULL → балансы и движения
 * с NULL location, reserve/post upstream падает на WHERE eq.
 *
 * Стратегия — server-side resolution: batch-резолвим все legacy text-коды
 * в одном SQL-запросе и проставляем `warehouse_location_id` поле в payload
 * перед dispatch в ledger / DB. Поле `warehouse_id` остаётся в payload, но
 * `toDbRow` его дропает (поля нет в Drizzle schema). Если location не
 * резолвится (typo, удалённая локация) — оставляем как есть, ниже по
 * pipeline валидация в Drizzle FK всё равно отклонит.
 *
 * Касается 3 sync-таблиц: ErpRegStockBalance, ErpRegStockMovements,
 * ErpEngineInstances.
 */
const LEGACY_WAREHOUSE_TARGETS: ReadonlySet<SyncTableName> = new Set([
  SyncTableName.ErpRegStockBalance,
  SyncTableName.ErpRegStockMovements,
  SyncTableName.ErpEngineInstances,
]);

async function fillLegacyWarehouseLocationId(inputs: SyncWriteInput[]): Promise<void> {
  const codesToResolve = new Set<string>();
  for (const input of inputs) {
    if (!LEGACY_WAREHOUSE_TARGETS.has(input.table)) continue;
    const r = input.row;
    const existingLoc = r['warehouse_location_id'];
    if (typeof existingLoc === 'string' && existingLoc.length > 0) continue;
    const legacy = r['warehouse_id'];
    if (typeof legacy === 'string' && legacy.length > 0) {
      codesToResolve.add(legacy);
    }
  }
  if (codesToResolve.size === 0) return;

  const map = await resolveWarehouseLocationIdsByCodes(Array.from(codesToResolve));
  if (map.size === 0) return;

  for (const input of inputs) {
    if (!LEGACY_WAREHOUSE_TARGETS.has(input.table)) continue;
    const r = input.row;
    const existingLoc = r['warehouse_location_id'];
    if (typeof existingLoc === 'string' && existingLoc.length > 0) continue;
    const legacy = r['warehouse_id'];
    if (typeof legacy !== 'string' || legacy.length === 0) continue;
    const uuid = map.get(legacy);
    if (uuid) r['warehouse_location_id'] = uuid;
  }
}

function normalizeRowTimestamps(
  row: Record<string, unknown>,
  ts: number,
  op: 'upsert' | 'delete',
): Record<string, unknown> {
  const next = { ...row };
  const createdAt = Number(next.created_at ?? NaN);
  const updatedAtRaw = Number(next.updated_at ?? NaN);
  // Клиентское время «из будущего» — не часы, а подделка: без потолка правка с
  // updated_at = «год 9999» замораживала поле (гейт LWW отвергал любую легитимную
  // более позднюю правку, и правка терялась). Отставание на годы — норма для
  // офлайн-машины, его НЕ трогаем. (аудит 2026-11-29, F-D03)
  const updatedAt = Number.isFinite(updatedAtRaw) ? clampClientTimestamp(updatedAtRaw, ts) : NaN;
  if (!Number.isFinite(createdAt)) {
    next.created_at = Number.isFinite(updatedAt) ? updatedAt : ts;
  } else {
    next.created_at = clampClientTimestamp(createdAt, ts);
  }
  if (!Number.isFinite(updatedAt)) {
    next.updated_at = Number.isFinite(createdAt) ? createdAt : ts;
  } else {
    next.updated_at = updatedAt;
  }
  if (op === 'delete') {
    const deletedAt = Number(next.deleted_at ?? NaN);
    next.deleted_at = Number.isFinite(deletedAt) ? deletedAt : ts;
    next.updated_at = Number.isFinite(updatedAt) ? updatedAt : ts;
  }
  if (next.sync_status == null) next.sync_status = 'synced';
  return next;
}

async function deriveLinesForAppliedOperations(collected: AppliedSyncChange[], actor: SyncWriteActor): Promise<void> {
  const directLineOps = new Set<string>();
  const ops: InventoryOperationRow[] = [];
  for (const ch of collected) {
    if (ch.table === SyncTableName.ErpEngineInventoryLines) {
      try {
        const opId = String((JSON.parse(ch.payloadJson) as { operation_id?: unknown }).operation_id ?? '');
        if (opId) directLineOps.add(opId);
      } catch {
        /* строка уже прошла zod при записи; здесь не судим */
      }
      continue;
    }
    if (ch.table !== SyncTableName.Operations) continue;
    try {
      const row = JSON.parse(ch.payloadJson) as Record<string, unknown>;
      if (String(row.operation_type ?? '') !== ENGINE_INVENTORY_STAGE) continue;
      ops.push({
        id: String(row.id ?? ch.rowId),
        engine_entity_id: String(row.engine_entity_id ?? ''),
        operation_type: ENGINE_INVENTORY_STAGE,
        meta_json: row.meta_json == null ? null : String(row.meta_json),
        deleted_at: row.deleted_at == null ? null : Number(row.deleted_at),
      });
    } catch {
      /* см. выше */
    }
  }
  const todo = ops.filter((o) => !directLineOps.has(o.id));
  if (todo.length === 0) return;
  const { deriveEngineInventoryLines } = await import('../engineInventoryLinesService.js');
  await deriveEngineInventoryLines(todo, actor);
}

// ────────────────────────────────────────────────────────────
// Core write pipeline
// ────────────────────────────────────────────────────────────

/**
 * The canonical write path for all sync data.
 *
 * 1. Validates and normalizes each row.
 * 2. Signs and appends to the immutable ledger.
 * 3. Projects to `ledgerTxIndex` (query-optimized).
 * 4. Applies to PostgreSQL tables via `applyPushBatch`.
 */
/**
 * Строка значения атрибута, содержимое которой не изменилось.
 *
 * Правило: журнал — лог ИЗМЕНЕНИЙ. Пока он писал каждый пришедший пуш подряд,
 * клиент с зависшим pending раздувал журнал на ровном месте: содержимое то
 * же, а запись новая (прод-инцидент 03.11.2026 — 3.6 млн записей от одной
 * машины за сутки, 89% журнала).
 *
 * Такая строка в журнал НЕ идёт, но подтверждение клиенту уходит как обычно
 * (applied_rows собирается из applyPushBatch) — pending снимается, правка не
 * теряется, а мусор в журнале не растёт.
 */
export function isUnchangedAttributeValueRow(
  current: { valueJson: string | null; updatedAt: number | null; deletedAt: number | null } | null | undefined,
  incoming: Record<string, unknown>,
): boolean {
  if (!current) return false;
  const norm = (v: unknown): string | null => {
    if (v == null) return null;
    const s = String(v);
    return s === 'null' ? null : s;
  };
  const sameValue = norm(current.valueJson) === norm(incoming.value_json);
  const sameUpdated = Number(current.updatedAt ?? 0) === Number(incoming.updated_at ?? 0);
  const sameDeleted = (current.deletedAt ?? null) === (incoming.deleted_at ?? null);
  return sameValue && sameUpdated && sameDeleted;
}

/**
 * Поля, которые НЕ являются содержимым строки: их различие не значит правку
 * (статус синка и номер журнала меняются сами по себе; `created_at` — служебная
 * метка времени, у клиентской копии она своя).
 */
const NON_CONTENT_SYNC_FIELDS = new Set(['sync_status', 'last_server_seq', 'created_at']);

/**
 * Правило «содержимое не изменилось» — по таблице.
 *
 * Само правило журнала (no-op ⇒ без seq и без записи журнала, но с подтверждением
 * клиенту) написано ОДИН раз — в `writeSyncChanges`. Здесь только различие между
 * таблицами: как найти серверную копию и что считать «не изменилось».
 */
type UnchangedRule = {
  /** Ключ пришедшей строки: по нему ищем серверную копию. */
  keyOf: (row: Record<string, unknown>) => string;
  /** Серверные копии по ключам пришедших строк. */
  load: (keys: string[]) => Promise<Map<string, Record<string, unknown>>>;
  /** Сравнение серверной копии с пришедшей строкой. */
  same: (current: Record<string, unknown>, incoming: Record<string, unknown>) => boolean;
};

/**
 * Содержимое строки совпало с серверным — по общему реестру полей.
 *
 * Сравниваются все поля контракта, кроме служебных (`sync_status`,
 * `last_server_seq`): они меняются сами по себе и правку не означают. Поля,
 * которых нет в серверной копии, считаются расхождением (строка идёт в журнал) —
 * лишняя запись в журнале лучше потерянной правки.
 */
function isUnchangedSyncContentRow(
  table: SyncTableName,
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  const currentDto = toSyncRow(table, current);
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'id' || NON_CONTENT_SYNC_FIELDS.has(key)) continue;
    if (!sameSyncScalar(currentDto[key], value)) return false;
  }
  return true;
}

/** Сравнение двух значений строки: null/undefined — одно и то же; число и его строка — тоже. */
function sameSyncScalar(a: unknown, b: unknown): boolean {
  const na = a == null ? null : a;
  const nb = b == null ? null : b;
  if (na === nb) return true;
  if (typeof na === 'number' && typeof nb === 'string') return String(na) === nb;
  if (typeof na === 'string' && typeof nb === 'number') return na === String(nb);
  if (typeof na === 'boolean' && typeof nb === 'string') return String(na) === nb;
  if (typeof na === 'string' && typeof nb === 'boolean') return na === String(nb);
  return false;
}

const UNCHANGED_RULES: Partial<Record<SyncTableName, UnchangedRule>> = {
  // Значения атрибутов опознаются по ПАРЕ (entity_id, attribute_def_id): клиент
  // может прислать другой id для той же пары (ремап по паре на сервере).
  [SyncTableName.AttributeValues]: {
    keyOf: (row) => `${String(row.entity_id ?? '')}:${String(row.attribute_def_id ?? '')}`,
    load: async (keys) => {
      const byPair = new Map<string, Record<string, unknown>>();
      const entityIds = Array.from(new Set(keys.map((k) => k.split(':')[0] ?? '').filter(Boolean)));
      const defIds = Array.from(new Set(keys.map((k) => k.split(':')[1] ?? '').filter(Boolean)));
      if (entityIds.length === 0 || defIds.length === 0) return byPair;
      const stored = await db
        .select({
          entityId: attributeValues.entityId,
          attributeDefId: attributeValues.attributeDefId,
          valueJson: attributeValues.valueJson,
          updatedAt: attributeValues.updatedAt,
          deletedAt: attributeValues.deletedAt,
        })
        .from(attributeValues)
        .where(
          and(
            inArray(attributeValues.entityId, entityIds as any),
            inArray(attributeValues.attributeDefId, defIds as any),
          ),
        )
        .limit(50_000);
      for (const s of stored) byPair.set(`${s.entityId}:${s.attributeDefId}`, s as unknown as Record<string, unknown>);
      return byPair;
    },
    same: (current, incoming) => isUnchangedAttributeValueRow(current as any, incoming),
  },
  // Строки списка деталей двигателя опознаются по id (контрактный ключ ['id']).
  // Повторный push неизменённой строки раньше создавал новый seq и новую запись
  // журнала (инцидент 25.11.2026: 1244 записи на 622 строки) ⇒ номер строки ехал,
  // и следующий push упирался в «серверная копия новее».
  [SyncTableName.ErpEngineInventoryLines]: {
    keyOf: (row) => String(row.id ?? ''),
    load: async (keys) => {
      const byId = new Map<string, Record<string, unknown>>();
      if (keys.length === 0) return byId;
      const stored = await db
        .select()
        .from(erpEngineInventoryLines)
        .where(inArray(erpEngineInventoryLines.id, keys as any))
        .limit(50_000);
      for (const s of stored as any[]) byId.set(String(s.id), s as Record<string, unknown>);
      return byId;
    },
    same: (current, incoming) => isUnchangedSyncContentRow(SyncTableName.ErpEngineInventoryLines, current, incoming),
  },
};

/**
 * Содержимое строки совпало с серверным — по правилу таблицы (без обращения к БД).
 *
 * Публичная точка правила «журнал — лог ИЗМЕНЕНИЙ»: серверная копия (`current`,
 * в форме БД) и пришедшая строка (`incoming`, в форме контракта). `current = null`
 * ⇒ строки на сервере ещё нет ⇒ это изменение.
 */
export function isUnchangedSyncRow(
  table: SyncTableName,
  current: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown>,
): boolean {
  const rule = UNCHANGED_RULES[table];
  if (!rule || !current) return false;
  return rule.same(current, incoming);
}

/** id строк таблицы, содержимое которых совпадает с серверным (см. правило выше). */
async function findUnchangedRows(table: SyncTableName, rows: Array<Record<string, unknown>>): Promise<Set<string>> {
  const unchanged = new Set<string>();
  const rule = UNCHANGED_RULES[table];
  if (!rule || rows.length === 0) return unchanged;
  const keys = Array.from(new Set(rows.map((r) => rule.keyOf(r)).filter(Boolean)));
  if (keys.length === 0) return unchanged;
  const stored = await rule.load(keys);
  for (const r of rows) {
    const current = stored.get(rule.keyOf(r));
    if (!current) continue;
    if (rule.same(current, r)) unchanged.add(String(r.id ?? ''));
  }
  return unchanged;
}

// ────────────────────────────────────────────────────────────
// Published baseline — серверные двери (промт КАРМАНА #503)
// ────────────────────────────────────────────────────────────

/** Формат id строк журнала (`ledger_tx_index.row_id` — uuid). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Последняя публикация каждой строки в журнале — по паре «таблица + строка».
 *
 * Журнал (`ledger_tx_index`) хранит payload публикации открытым текстом, а индекс по
 * паре «таблица, строка» уже есть ⇒ миграции не нужны. Приём — тот же, что в
 * `usersSyncPublisherService` («строка новее своей публикации»), только сравнивается не
 * время, а содержимое: публикация — это ровно то, что сервер уже отдал машинам.
 */
async function loadPublishedRows(
  table: SyncTableName,
  rowIds: string[],
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  const ids = Array.from(new Set(rowIds.filter((id) => UUID_RE.test(id))));
  if (ids.length === 0) return out;
  const ledgerTable = SyncTableRegistry.toLedgerName(table);
  const res = await db.execute(sql`
    select distinct on (row_id) row_id, payload_json, server_seq, created_at
      from ledger_tx_index
     where table_name = ${ledgerTable}
       and ${inArray(ledgerTxIndex.rowId, ids as any)}
     order by row_id, server_seq desc
  `);
  const rows = (res as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? [];
  for (const row of rows) {
    const key = String(row['row_id'] ?? '');
    if (!key || out.has(key)) continue;
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(row['payload_json'] ?? '{}')) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    out.set(key, {
      ...payload,
      published_at: Number(row['created_at'] ?? 0),
      published_seq: Number(row['server_seq'] ?? 0),
    });
  }
  return out;
}

/**
 * Содержимое пришедшей строки совпало с тем, что сервер УЖЕ ОПУБЛИКОВАЛ.
 *
 * Обе стороны — в форме контракта: публикация журнала хранит payload строки. Поля —
 * те же, что и у клиентского правила (значение, время правки, признак удаления):
 * меняется только БАЗОВАЯ ЛИНИЯ, а не набор полей.
 */
export function isUnchangedPublishedAttributeValueRow(
  published: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  const norm = (v: unknown): string | null => {
    if (v == null) return null;
    const s = String(v);
    return s === 'null' ? null : s;
  };
  const sameValue = norm(published['value_json']) === norm(incoming['value_json']);
  const sameUpdated = Number(published['updated_at'] ?? 0) === Number(incoming['updated_at'] ?? 0);
  const sameDeleted = (published['deleted_at'] ?? null) === (incoming['deleted_at'] ?? null);
  return sameValue && sameUpdated && sameDeleted;
}

/** То же для прочих таблиц: сравнение по общему реестру полей, обе стороны — контракт. */
function isUnchangedPublishedContentRow(
  published: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'id' || NON_CONTENT_SYNC_FIELDS.has(key)) continue;
    if (!sameSyncScalar(published[key], value)) return false;
  }
  return true;
}

/**
 * Строки, содержимое которых сервер УЖЕ публиковал (базовая линия «публикация»).
 *
 * Строку, которую сервер НИКОГДА не публиковал, «неизменной» считать нельзя: сравнивать
 * не с чем ⇒ она обязана попасть в журнал (иначе машины её не узнают никогда).
 */
async function findUnchangedPublishedRows(
  table: SyncTableName,
  rows: Array<Record<string, unknown>>,
): Promise<Set<string>> {
  const unchanged = new Set<string>();
  const rule = UNCHANGED_RULES[table];
  if (!rule || rows.length === 0) return unchanged;
  const rowIds = Array.from(new Set(rows.map((r) => String(r.id ?? '')).filter(Boolean)));
  if (rowIds.length === 0) return unchanged;
  const published = await loadPublishedRows(table, rowIds);
  for (const row of rows) {
    const lastPublished = published.get(String(row.id ?? ''));
    if (!lastPublished) continue;
    const same =
      table === SyncTableName.AttributeValues
        ? isUnchangedPublishedAttributeValueRow(lastPublished, row)
        : isUnchangedPublishedContentRow(lastPublished, row);
    if (same) unchanged.add(String(row.id ?? ''));
  }
  return unchanged;
}

export async function writeSyncChanges(
  inputs: SyncWriteInput[],
  actor: SyncWriteActor,
  opts: SyncWriteOptions = {},
): Promise<SyncWriteResult> {
  // user_presence is an ephemeral online indicator: it lives ONLY in the
  // userPresence table (served to clients via chat/notes joins + /presence/me)
  // and must NEVER enter the durable, encrypted, fanned-out ledger. Heartbeats
  // otherwise dominate ledger churn and force every client to re-pull/re-decrypt
  // constantly (prod CPU incident 2026-07-07). The table stays fresh via the
  // presence routes and the applyPushBatch heartbeat, independently of this path.
  const ledgerInputs = inputs.filter((i) => i.table !== SyncTableName.UserPresence);
  if (ledgerInputs.length === 0) {
    return {
      dbApplied: 0,
      ledgerApplied: 0,
      lastSeq: 0,
      blockHeight: 0,
      appliedRows: [],
      idRemaps: { entity_types: {}, attribute_defs: {}, attribute_values: {} },
      skipped: [],
    };
  }

  const ts = nowMs();

  // Phase 2.4 PR 3.5: батч-резолв legacy warehouse_id text-кодов → uuid для
  // 3 sync-таблиц. Делается ДО валидации, чтобы payload, прошедший zod, уже
  // имел корректный warehouse_location_id FK.
  await fillLegacyWarehouseLocationId(ledgerInputs);

  // ── Step 0: Validate and normalize ───────────────────────
  const grouped = new Map<SyncTableName, Record<string, unknown>[]>();
  // Отказ по строке — ПОИМЁННО, а не падением всего батча (промт КАРМАНА #1033).
  //
  // Что было: одна строка, не прошедшая схему сервера, роняла ВЕСЬ push — клиент
  // получал 500, терял всю пачку и держал её в `pending` вечно; следующий push
  // приносил ту же самую плохую строку и снова ронял батч. Одна проблемная строка
  // блокировала все остальные строки машины (промт КАРМАНА #1033, п.3: «строки
  // должны уходить независимо друг от друга»).
  //
  // Теперь такая строка отклоняется поимённо и с причиной из ЗАКРЫТОГО набора
  // (`shared/src/domain/syncSkipReasons.ts`): клиент её понимает, кладёт в карантин
  // и показывает оператору баннер с причиной, а остальные строки батча уезжают.
  const invalidRows: SyncSkippedRow[] = [];
  for (const input of ledgerInputs) {
    if (!SyncTableRegistry.isSyncTable(input.table)) {
      // Таблица незнакома серверу: её строку нечем назвать в закрытом наборе причин
      // (набор закрыт — `shared/src/domain/syncSkipReasons.ts`), и клиент её всё
      // равно не сможет снять с очереди поимённо. Но ронять ради неё весь батч
      // нельзя: остальные строки машины от неё не зависят.
      logWarn('sync push: unknown table in batch, row dropped', {
        table: String(input.table),
        actor: actor.username,
      });
      continue;
    }
    if (!input.row || typeof input.row !== 'object') {
      invalidRows.push({
        table: input.table,
        row_id: String(input.row_id ?? ''),
        reason: INVALID_ROW_REASON,
        permanent: true,
      });
      continue;
    }
    const normalized = normalizeRowTimestamps(input.row, ts, input.type);
    const validator = syncRowValidators[input.table];
    if (!validator || !validator(normalized)) {
      invalidRows.push({
        table: input.table,
        row_id: String(input.row_id ?? (input.row as Record<string, unknown>).id ?? ''),
        reason: INVALID_ROW_REASON,
        permanent: true,
      });
      continue;
    }
    const arr = grouped.get(input.table) ?? [];
    arr.push(normalized);
    grouped.set(input.table, arr);
  }

  // ── Step 0.5: no-op строки (содержимое не изменилось) ─────────────────
  // Их не должно быть в журнале: журнал — лог ИЗМЕНЕНИЙ. Подтверждение
  // (applied_rows) клиенту приходит отдельно и не пострадает.
  //
  // Базовая линия — по пути записи (промт КАРМАНА #503):
  //  - клиентский push (`/ledger/tx/submit`): текущая строка БД — клиент прислал ровно
  //    то, что сервер уже держит ⇒ это не изменение (правило 03.11.2026: журнал не пухнет);
  //  - серверные двери: последняя ПУБЛИКАЦИЯ строки в журнале — дверь пишет строку в БД
  //    ДО публикации, поэтому сравнение с текущей строкой БД всегда совпадало бы, строка
  //    выпадала из журнала, номера не получала, и pull не привозил правку машинам парка.
  const baseline = opts.noopBaseline ?? 'current-row';
  const noopIdsByTable = new Map<SyncTableName, Set<string>>();
  for (const table of [SyncTableName.AttributeValues, SyncTableName.ErpEngineInventoryLines]) {
    const rows = grouped.get(table) ?? [];
    noopIdsByTable.set(
      table,
      baseline === 'published-row'
        ? await findUnchangedPublishedRows(table, rows)
        : await findUnchangedRows(table, rows),
    );
  }

  // ── Step 1: Sign and append to ledger ────────────────────
  const upserts = Array.from(grouped.entries()).map(([table, rows]) => ({ table, rows }));

  const payloads: LedgerTxPayload[] = upserts.flatMap((pack) =>
    pack.rows
      .filter((row) => !noopIdsByTable.get(pack.table)?.has(String(row.id ?? '')))
      .map((row) => {
      const op = row.deleted_at ? 'delete' : 'upsert';
      const tsValue = Number(row.updated_at ?? ts);
      return {
        type: op as LedgerTxPayload['type'],
        table: SyncTableRegistry.toLedgerName(pack.table) as LedgerTableName,
        row,
        row_id: String(row.id ?? ''),
        actor: { userId: actor.id, username: actor.username, role: actor.role ?? 'user' },
        ts: Number.isFinite(tsValue) ? tsValue : ts,
      };
      }),
  );

  // ── Step 0.75: бюджет строк клиентского push (промт КАРМАНА #429) ──
  // Считаем РЕАЛЬНО записанные строки — ровно те, что сейчас получат свой `seq`.
  // No-op строки (Step 0.5) в счёт не попадают: в журнал они не идут, и клиент,
  // который честно шлёт пачки неизменяемых строк, в потолок упираться не должен.
  // Проверка ДО подписи: отказ = всё или ничего, ни одна строка батча не пишется.
  const budgetReservation = opts.pushBudget
    ? await reservePushRows(opts.pushBudget, payloads.length)
    : null;

  let ledgerResult: Awaited<ReturnType<typeof signAndAppendDetailed>>;
  try {
    // `stampRows: false` — номер на PG-строку ставит `applyPushBatch`, и только
    // реально применённой строке. Штамп журнала (`stampRowSeq`) ставил номер ДО
    // сверки конфликта, из-за чего номер серверной копии всегда оказывался свежее
    // базы клиента ⇒ отказ по устареванию срабатывал на каждом обновлении уже
    // отправленной строки, а отвергнутая строка всё равно двигала номер вперёд —
    // база клиента протухала навсегда (промт КАРМАНА #1087, разбор ветки
    // `fix/draft-seq-stamp-1080`; замер на проде 03.12.2026: строка черновика
    // `21a5915f-…` жива, а её `last_server_seq` равен номеру отвергнутого `delete`).
    //
    // Для ПРИНЯТОЙ строки поведение не меняется: `applyPushBatch` проставляет ей
    // тот же номер журнала (`updateSeqAndCollect` → `applyLastServerSeq`).
    ledgerResult = await signAndAppendDetailed(payloads, { stampRows: false });
  } catch (e) {
    // Подпись не состоялась — в журнале нет ни одной строки, бюджет за них не списываем.
    budgetReservation?.refund();
    throw e;
  }

  // Build seq map: table:rowId -> max seq
  const seqByKey = new Map<string, number>();
  for (const tx of ledgerResult.signed) {
    const rowId = String((tx.row as Record<string, unknown>)?.id ?? tx.row_id ?? '');
    if (!rowId) continue;
    const key = `${String(tx.table)}:${rowId}`;
    const prev = seqByKey.get(key) ?? 0;
    const next = Number(tx.seq ?? 0);
    if (next > prev) seqByKey.set(key, next);
  }

  // Базовый seq клиента (версия строки, которую он видел, когда правил) — снимаем ДО
  // штампования свежим номером журнала. Сверка конфликта идёт именно по нему: со
  // свежим номером отказ по устареванию был НЕДОСТИЖИМ (свежее всегда больше
  // текущего), и скомпрометированный клиент молча откатывал чужие правки по всему
  // парку. Карта едет в гейт вне строки — контракт DTO не меняем. (аудит 2026-11-29, F-D01)
  const clientBaseSeqByKey = new Map<string, number | null>();
  for (const pack of upserts) {
    for (const row of pack.rows) {
      const rowId = String(row.id ?? '');
      if (!rowId) continue;
      const base = Number(row.last_server_seq ?? NaN);
      clientBaseSeqByKey.set(`${pack.table}:${rowId}`, Number.isFinite(base) ? base : null);
    }
  }

  // Stamp last_server_seq on each row
  const upsertsWithSeq = upserts.map((pack) => ({
    table: pack.table,
    rows: pack.rows.map((row) => {
      const rowId = String(row.id ?? '');
      const key = `${SyncTableRegistry.toLedgerName(pack.table)}:${rowId}`;
      const seq = seqByKey.get(key);
      if (!seq) return row;
      return { ...row, last_server_seq: seq };
    }),
  }));

  // ── Step 2: Apply to PG tables ───────────────────────────
  const collected: AppliedSyncChange[] = [];
  const pushActor = { id: actor.id, username: actor.username, role: actor.role ?? 'user' };
  const pushOpts: { collectChanges: AppliedSyncChange[]; allowSyncConflicts?: boolean; clientBaseSeqByKey?: Map<string, number | null> } = {
    collectChanges: collected,
    clientBaseSeqByKey,
  };
  if (opts.allowSyncConflicts !== undefined) {
    pushOpts.allowSyncConflicts = opts.allowSyncConflicts;
  }
  const dbResult = await applyPushBatch(
    { client_id: actor.clientId || actor.id || actor.username || 'server', upserts: upsertsWithSeq },
    pushActor,
    pushOpts,
  );

  // EAV-след карточек двигателей (E3a): исполняется ПОСЛЕ коммита apply-транзакции.
  // След идёт отдельным коннектом через setEntityAttribute и дёргает триггер
  // зеркала на тех же strict-строках — внутри транзакции это кросс-коннект
  // deadlock с ней самой (поймано вживую на стенде). Отказ следа — warn: канон
  // (strict) уже записан, EAV догонит следующим проходом.
  for (const trail of dbResult.engineTrails ?? []) {
    await writeEngineCardEavTrail(pushActor, trail.id, trail.entries);
  }

  // (Прежний шаг 3 — проекция в ledger_tx_index — не нужен: журнал в PG пишет сам
  // signAndAppendDetailed, со штампом seq и актором.)

  // ── Step 3: Derived rows ─────────────────────────────────
  // Список деталей двигателя: листы без маркера E3 выводятся сервером из JSON — из ТЕХ
  // листов, что реально легли в PG (collected), а не из входа: строку, отброшенную как
  // устаревшую, выводить нельзя. Лист, для которого в этом же батче пришли строки
  // таблицы напрямую (клиент E2+), не трогаем: у него источник — сами строки. E3:
  // помеченный лист (`rowsIn`, пустой rows) пропускается (`skippedMarked`), пустой JSON
  // без маркера при живых строках строк не гасит (`skippedEmptyGuard` — сторож отставших
  // сборок; осознанное удаление — тумстоунами строк). Рекурсия конечна: производный батч
  // состоит из строк таблицы, листов в нём нет.
  await deriveLinesForAppliedOperations(collected, actor);

  // Номера РМЗ (план engine-rmz-numbers-2026-10): батч мог создать или удалить карточку
  // двигателя — догоняем реестр сразу, не дожидаясь следующей двери. Динамический импорт:
  // сверка пишет обратно этим же путём, и статический импорт замкнул бы модули.

  if (!opts.skipEngineNumberReconcile) {
    const touchedEngines = collected.some(
      (ch) => ch.table === SyncTableName.Entities || ch.table === SyncTableName.ErpEngineCards,
    );
    if (touchedEngines) {
      const { kickEngineNumberReconcile } = await import('../engineNumbersService.js');
      await kickEngineNumberReconcile();
      // Номер карточки ИЗДЕЛИЯ — из своего реестра (`erp_product_card_numbers`).
      // Карточка изделия — та же карточка двигателя (вид различает `product_type`),
      // поэтому тот же батч может привезти её — и номер изделия должен выдать сервер.
      const { kickProductCardNumberReconcile } = await import('../productCardNumbersService.js');
      await kickProductCardNumberReconcile();
    }
  }

  return {
    dbApplied: dbResult.applied,
    ledgerApplied: ledgerResult.applied,
    lastSeq: ledgerResult.lastSeq,
    blockHeight: ledgerResult.blockHeight,
    appliedRows: collected,
    idRemaps: dbResult.idRemaps,
    // Отказы по строкам (одна плохая строка не должна ронять весь батч).
    skipped: [...invalidRows, ...dbResult.skipped],
  };
}
