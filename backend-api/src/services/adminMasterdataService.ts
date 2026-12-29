import { and, asc, desc, eq, inArray, isNull, like, or } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import {
  CONTRACT_ENTITY_TYPE_CODE,
  CONTRACT_INTERNAL_NUMBER_CODE,
  ENGINE_INTERNAL_NUMBER_CODE,
  ENGINE_INTERNAL_NUMBER_YEAR_CODE,
  STATUS_CODES,
  STATUS_LABELS,
  SyncTableName,
  WorkOrderKind,
  attributeDefRowSchema,
  attributeValueRowSchema,
  collectContractEntityReferences,
  collectSupplyRequestEntityReferences,
  collectWorkOrderEntityReferences,
  contractInternalNumberDuplicateMessage,
  contractInternalNumberKey,
  deriveWorkOrderStatusCode,
  engineInternalNumberDuplicateMessage,
  entityRowSchema,
  entityTypeRowSchema,
  isAssemblyWorkOrderBlocking,
  isFrozenEavAttr,
  isFrozenEavAttrCode,
  isScrapResolvedFor,
  isServerOnlyAttrCode,
  isServerOwnedAttrDef,
  isSuperadminOnlyAttrCode,
  resolveAssemblyEngineId,
  workOrderWithdrawnAt,
  type AssemblyEngineWorkOrderRef,
  type StatusCode,
  type WorkOrderPayload,
} from '@matricarmz/shared';
import { db } from '../database/db.js';
import { attributeDefs, attributeValues, directoryParts, entities, entityTypes, erpContractPaymentSlots, erpContracts, erpCounterparties, erpEngineAssemblyBomBrandLinks, erpEngineCards, operations, rowOwners } from '../database/schema.js';
import { findContractInternalNumberDuplicate } from './contractNumberGuard.js';
import { hasUsersRow, revokeAccount } from './employeeAuthService.js';
import {
  engineHasDuplicateBypassFlag,
  findEngineDuplicateByNumber,
  findEngineInternalNumberDuplicate,
  readEngineInternalNumberValue,
  readEngineInternalNumberYear,
} from './engineNumberGuard.js';
import { recordSyncChanges } from './sync/syncChangeService.js';

const ENGINE_STATUS_CODE_SET: ReadonlySet<string> = new Set(STATUS_CODES);

function parseBooleanJson(raw: string | null | undefined): boolean {
  if (raw == null) return false;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed === true || parsed === 1 || parsed === '1' || parsed === 'true';
  } catch {
    return false;
  }
}

type Actor = { id: string; username: string; role?: string };

function nowMs() {
  return Date.now();
}

function normalizeOpFromDeletedAt(deletedAt: number | null | undefined) {
  return deletedAt ? 'delete' : 'upsert';
}

const syncRowValidators: Record<string, (payload: unknown) => boolean> = {
  [SyncTableName.EntityTypes]: (payload) => entityTypeRowSchema.safeParse(payload).success,
  [SyncTableName.Entities]: (payload) => entityRowSchema.safeParse(payload).success,
  [SyncTableName.AttributeDefs]: (payload) => attributeDefRowSchema.safeParse(payload).success,
  [SyncTableName.AttributeValues]: (payload) => attributeValueRowSchema.safeParse(payload).success,
};

function assertSyncPayload(tableName: SyncTableName, payload: unknown) {
  const validator = syncRowValidators[String(tableName)];
  if (!validator) return;
  if (!validator(payload)) {
    throw new Error(`sync_invalid_row: ${String(tableName)}`);
  }
}

function entityTypePayload(row: {
  id: string;
  code: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

function entityPayload(row: {
  id: string;
  typeId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    type_id: String(row.typeId),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

function attributeDefPayload(row: {
  id: string;
  entityTypeId: string;
  code: string;
  name: string;
  dataType: string;
  isRequired: boolean;
  sortOrder: number;
  metaJson: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    entity_type_id: String(row.entityTypeId),
    code: String(row.code),
    name: String(row.name),
    data_type: String(row.dataType),
    is_required: Boolean(row.isRequired),
    sort_order: Number(row.sortOrder ?? 0),
    meta_json: row.metaJson == null ? null : String(row.metaJson),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

function attributeValuePayload(row: {
  id: string;
  entityId: string;
  attributeDefId: string;
  valueJson: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    entity_id: String(row.entityId),
    attribute_def_id: String(row.attributeDefId),
    value_json: row.valueJson == null ? null : String(row.valueJson),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

async function insertChangeLog(
  tableName: SyncTableName,
  rowId: string,
  payload: unknown,
  actor: Actor,
  opts: { allowSyncConflicts?: boolean } = {},
) {
  assertSyncPayload(tableName, payload);
  await recordSyncChanges(
    { id: actor.id, username: actor.username, role: actor.role ?? 'admin' },
    [
      {
        tableName,
        rowId,
        op: normalizeOpFromDeletedAt((payload as any)?.deleted_at ?? null),
        payload: payload as Record<string, unknown>,
        ts: nowMs(),
      },
    ],
    opts,
  );
}

async function ensureOwner(tableName: SyncTableName, rowId: string, actor: Actor) {
  if (!actor.id) return;
  await db
    .insert(rowOwners)
    .values({
      id: randomUUID(),
      tableName,
      rowId: rowId as any,
      ownerUserId: actor.id as any,
      ownerUsername: actor.username ?? null,
      createdAt: nowMs(),
    })
    .onConflictDoNothing();
}

async function getOwnerForEntity(entityId: string): Promise<{ ownerUserId: string | null; ownerUsername: string | null } | null> {
  const rows = await db
    .select({ ownerUserId: rowOwners.ownerUserId, ownerUsername: rowOwners.ownerUsername })
    .from(rowOwners)
    .where(and(eq(rowOwners.tableName, SyncTableName.Entities), eq(rowOwners.rowId, entityId as any)))
    .limit(1);
  if (!rows[0]) return null;
  return {
    ownerUserId: rows[0].ownerUserId ? String(rows[0].ownerUserId) : null,
    ownerUsername: rows[0].ownerUsername ? String(rows[0].ownerUsername) : null,
  };
}

async function getDefsByType(entityTypeId: string) {
  const defs = await db
    .select()
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), isNull(attributeDefs.deletedAt)))
    .orderBy(asc(attributeDefs.sortOrder), asc(attributeDefs.code))
    .limit(5000);
  const byCode: Record<string, string> = {};
  for (const d of defs) byCode[String(d.code)] = String(d.id);
  return { defs, byCode };
}

async function validateLinkValue(def: typeof attributeDefs.$inferSelect, value: unknown): Promise<string | null> {
  if (String(def.dataType) !== 'link') return null;
  const ids = (Array.isArray(value) ? value : [value]).map((item) => String(item ?? '').trim()).filter(Boolean);
  if (ids.length === 0) return null;
  const meta = def.metaJson ? safeJsonParse(String(def.metaJson)) : null;
  const expectedType =
    meta && typeof meta === 'object' && !Array.isArray(meta)
      ? String((meta as Record<string, unknown>).linkTargetTypeCode ?? '').trim()
      : '';
  const rows = await db
    .select({ id: entities.id, typeCode: entityTypes.code })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .where(and(inArray(entities.id, [...new Set(ids)] as any), isNull(entities.deletedAt), isNull(entityTypes.deletedAt)));
  const typeById = new Map(rows.map((row) => [String(row.id), String(row.typeCode)]));
  for (const id of ids) {
    const actualType = typeById.get(id);
    if (!actualType) return `${def.code}: связанный элемент ${id} не найден`;
    if (expectedType && actualType !== expectedType) return `${def.code}: ожидался тип ${expectedType}, получен ${actualType}`;
  }
  return null;
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function toBooleanValue(value: unknown): boolean {
  if (value === true || value === 1 || value === 'true' || value === '1') return true;
  return false;
}

function toBooleanJson(valueJson: string | null | undefined): boolean {
  if (valueJson == null) return false;
  return toBooleanValue(safeJsonParse(String(valueJson)));
}

function toInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && Number.isInteger(parsed)) return parsed;
  }
  return null;
}

function isDefectItemsFullyScrapped(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const answers = (payload as { answers?: unknown }).answers;
  if (!answers || typeof answers !== 'object') return false;
  const defectItems = (answers as { defect_items?: unknown }).defect_items;
  if (!defectItems || typeof defectItems !== 'object') return false;
  const defectItemsObj = defectItems as { kind?: unknown; rows?: unknown[] };
  if (defectItemsObj.kind !== 'table') return false;
  if (!Array.isArray(defectItemsObj.rows)) return false;

  let hasRows = false;
  for (const rawRow of defectItemsObj.rows) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    const row = rawRow as Record<string, unknown>;
    const quantity = toInteger(row.quantity);
    if (quantity == null || quantity <= 0) continue;
    hasRows = true;

    const repairableQty = toInteger(row.repairable_qty);
    if (repairableQty == null) {
      const scrapQty = toInteger(row.scrap_qty);
      if (scrapQty == null || scrapQty < quantity) return false;
      continue;
    }
    if (repairableQty !== 0) return false;
  }

  return hasRows;
}

/**
 * Утиль из последней проведённой/черновой дефектовки: ВСЕ строки листа с
 * количеством имеют repairable_qty === 0 (или scrap_qty >= quantity) — американский
 * «весь двигатель в утиле». Возвращает признак И момент операции: снятие утиля
 * сравнивается с ним (10.10.2026).
 */
async function getDefectChecklistScrapMap(engineIds: string[]): Promise<Map<string, { scrapped: boolean; at: number }>> {
  const out = new Map<string, { scrapped: boolean; at: number }>();
  if (engineIds.length === 0) return out;
  const rows = await db
    .select({ engineEntityId: operations.engineEntityId, metaJson: operations.metaJson, updatedAt: operations.updatedAt })
    .from(operations)
    .where(
      and(
        inArray(operations.engineEntityId, engineIds as any),
        eq(operations.operationType, 'defect'),
        isNull(operations.deletedAt),
      ),
    )
    .orderBy(desc(operations.updatedAt));
  const seen = new Set<string>();
  for (const row of rows as any[]) {
    const engineId = String(row?.engineEntityId ?? '').trim();
    if (!engineId || seen.has(engineId)) continue;
    seen.add(engineId);
    const payload = row.metaJson ? safeJsonParse(String(row.metaJson)) : null;
    out.set(engineId, { scrapped: isDefectItemsFullyScrapped(payload), at: Number(row?.updatedAt ?? 0) });
  }
  return out;
}

/**
 * Отметка боковой ветки единого списка (шаг 8/2: её с 8/1 ставит рука вместо
 * галочки «Признан утильным»). Замороженные флаги читает вызывающий — здесь
 * только свежий след. Значение — момент строки: снятие утиля сравнивается с ним.
 */
async function getStageScrapBranchMap(engineIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (engineIds.length === 0) return out;
  const rows = await db
    .select({ engineEntityId: operations.engineEntityId, updatedAt: operations.updatedAt })
    .from(operations)
    .where(
      and(
        inArray(operations.engineEntityId, engineIds as any),
        eq(operations.operationType, 'repair_history_entry'),
        isNull(operations.deletedAt),
        like(operations.metaJson, '%"stage":{"code":"scrap_branch"%'),
      ),
    )
    .limit(20000);
  for (const row of rows as any[]) {
    const engineId = String(row?.engineEntityId ?? '').trim();
    if (!engineId) continue;
    const raw = Number(row?.updatedAt ?? 0);
    const at = Number.isFinite(raw) && raw > 0 ? raw : 0;
    if (at >= (out.get(engineId) ?? 0)) out.set(engineId, at);
  }
  return out;
}

/**
 * Момент последнего снятия утиля («Картер отремонтирован/заменён», 10.10.2026):
 * максимум `atMs` по метам истории. Сравнение по моменту события, не записи —
 * запись задним числом не должна побеждать утиль, внесённый позже по факту.
 */
async function getScrapResolvedAtMap(engineIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (engineIds.length === 0) return out;
  const rows = await db
    .select({ engineEntityId: operations.engineEntityId, metaJson: operations.metaJson })
    .from(operations)
    .where(
      and(
        inArray(operations.engineEntityId, engineIds as any),
        eq(operations.operationType, 'repair_history_entry'),
        isNull(operations.deletedAt),
        like(operations.metaJson, '%"scrapResolved"%'),
      ),
    )
    .limit(20000);
  for (const row of rows as any[]) {
    const engineId = String(row?.engineEntityId ?? '').trim();
    if (!engineId) continue;
    const payload = safeJsonParse(String(row?.metaJson ?? ''));
    const resolved = (payload as { scrapResolved?: { atMs?: unknown } } | null)?.scrapResolved;
    const at = Number(resolved?.atMs ?? 0);
    if (!Number.isFinite(at) || at <= 0) continue;
    if (at > (out.get(engineId) ?? 0)) out.set(engineId, at);
  }
  return out;
}

function toValueJson(value: unknown): string | null {
  const json = JSON.stringify(value);
  if (json === undefined) return null;
  return json;
}

function normalizeValueForCompare(valueJson: string | null | undefined): string | null {
  if (valueJson == null) return null;
  const parsed = safeJsonParse(String(valueJson));
  if (parsed == null) return null;
  if (typeof parsed === 'string') {
    if (parsed.trim() === '') return null;
    return JSON.stringify(parsed);
  }
  if (Array.isArray(parsed) && parsed.length === 0) return null;
  return JSON.stringify(parsed);
}

async function findDuplicateEntityId(args: {
  entityId: string;
  entityTypeId: string;
  nextAttrDefId: string;
  nextValueJson: string | null;
}): Promise<string | null> {
  const { entityId, entityTypeId, nextAttrDefId, nextValueJson } = args;
  const { defs, byCode } = await getDefsByType(entityTypeId);
  const labelKeys = ['name', 'number', 'engine_number', 'full_name'];
  const labelDefId = labelKeys.map((k) => byCode[k]).find(Boolean) ?? null;
  if (!labelDefId) return null;

  const defIds = defs.map((d) => String(d.id));
  if (defIds.length === 0) return null;

  const currentValues = await db
    .select({ attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, entityId as any), inArray(attributeValues.attributeDefId, defIds as any), isNull(attributeValues.deletedAt)))
    .limit(50_000);
  const valueByDefId = new Map<string, string | null>();
  for (const row of currentValues as any[]) {
    valueByDefId.set(String(row.attributeDefId), row.valueJson == null ? null : String(row.valueJson));
  }
  valueByDefId.set(nextAttrDefId, nextValueJson);

  const labelValueJson = valueByDefId.get(labelDefId) ?? null;
  if (!normalizeValueForCompare(labelValueJson)) return null;
  const labelValueCondition =
    labelValueJson == null ? isNull(attributeValues.valueJson) : eq(attributeValues.valueJson, labelValueJson);

  const candidates = await db
    .select({ entityId: attributeValues.entityId })
    .from(attributeValues)
    .innerJoin(entities, eq(attributeValues.entityId, entities.id))
    .where(
      and(
        eq(attributeValues.attributeDefId, labelDefId as any),
        labelValueCondition,
        isNull(attributeValues.deletedAt),
        isNull(entities.deletedAt),
        eq(entities.typeId, entityTypeId as any),
      ),
    )
    .limit(5000);
  const candidateIds = candidates.map((r) => String(r.entityId)).filter((id) => id !== entityId);
  if (candidateIds.length === 0) return null;

  const candidateValues = await db
    .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(
      and(
        inArray(attributeValues.entityId, candidateIds as any),
        inArray(attributeValues.attributeDefId, defIds as any),
        isNull(attributeValues.deletedAt),
      ),
    )
    .limit(200_000);

  const currentNormalized = new Map<string, string | null>();
  for (const defId of defIds) {
    currentNormalized.set(defId, normalizeValueForCompare(valueByDefId.get(defId) ?? null));
  }

  const valuesByEntity = new Map<string, Map<string, string | null>>();
  for (const row of candidateValues as any[]) {
    const eid = String(row.entityId);
    const map = valuesByEntity.get(eid) ?? new Map<string, string | null>();
    map.set(String(row.attributeDefId), row.valueJson == null ? null : String(row.valueJson));
    valuesByEntity.set(eid, map);
  }

  for (const candidateId of candidateIds) {
    const map = valuesByEntity.get(candidateId) ?? new Map<string, string | null>();
    let matches = true;
    for (const defId of defIds) {
      const a = currentNormalized.get(defId) ?? null;
      const b = normalizeValueForCompare(map.get(defId) ?? null);
      if (a !== b) {
        matches = false;
        break;
      }
    }
    if (matches) return candidateId;
  }

  return null;
}

async function getEntityDisplayName(entityId: string, entityTypeId: string): Promise<string | null> {
  const { byCode } = await getDefsByType(entityTypeId);
  const labelKeys = ['name', 'number', 'engine_number', 'full_name'];
  const labelDefId = labelKeys.map((k) => byCode[k]).find(Boolean) ?? null;
  if (!labelDefId) return null;
  const v = await db
    .select()
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, entityId as any), eq(attributeValues.attributeDefId, labelDefId as any)))
    .limit(1);
  const val = v[0]?.valueJson ? safeJsonParse(String(v[0].valueJson)) : null;
  if (val == null || val === '') return null;
  return String(val);
}

async function findIncomingLinkRows(entityId: string): Promise<
  {
    valueId: string;
    fromEntityId: string;
    fromEntityTypeId: string;
    fromEntityTypeCode: string;
    fromEntityTypeName: string;
    attributeDefId: string;
    attributeCode: string;
    attributeName: string;
  }[]
> {
  const target = JSON.stringify(entityId);
  const rows = await db
    .select({
      valueId: attributeValues.id,
      fromEntityId: attributeValues.entityId,
      attributeDefId: attributeDefs.id,
      attributeCode: attributeDefs.code,
      attributeName: attributeDefs.name,
      fromEntityTypeId: entities.typeId,
      fromEntityTypeCode: entityTypes.code,
      fromEntityTypeName: entityTypes.name,
    })
    .from(attributeValues)
    .innerJoin(attributeDefs, eq(attributeValues.attributeDefId, attributeDefs.id))
    .innerJoin(entities, eq(attributeValues.entityId, entities.id))
    .innerJoin(entityTypes, eq(entities.typeId, entityTypes.id))
    .where(
      and(
        isNull(attributeValues.deletedAt),
        eq(attributeValues.valueJson, target),
        isNull(attributeDefs.deletedAt),
        eq(attributeDefs.dataType, 'link'),
        isNull(entities.deletedAt),
        isNull(entityTypes.deletedAt),
      ),
    )
    .limit(10_000);

  return rows.map((r) => ({
    valueId: String(r.valueId),
    fromEntityId: String(r.fromEntityId),
    fromEntityTypeId: String(r.fromEntityTypeId),
    fromEntityTypeCode: String(r.fromEntityTypeCode),
    fromEntityTypeName: String(r.fromEntityTypeName),
    attributeDefId: String(r.attributeDefId),
    attributeCode: String(r.attributeCode),
    attributeName: String(r.attributeName),
  }));
}

/**
 * Ф4 (референс-целостность): входящие ссылки по хранилищам, невидимым для
 * findIncomingLinkRows, — массивные EAV-линки, contract_sections JSON,
 * meta_json нарядов/заявок, junction BOM. Серверное зеркало клиентского
 * findAllIncomingReferences (advisory-реплика может быть неполной — сервер
 * авторитетен). Возвращает breakdown «тип источника → количество».
 */
async function countExtendedIncomingReferences(entityId: string): Promise<Map<string, number>> {
  const byType = new Map<string, number>();
  const bump = (label: string, n = 1) => byType.set(label, (byType.get(label) ?? 0) + n);
  const jsonId = JSON.stringify(entityId);

  // 1. Массивные EAV-линки (одиночные "id" покрывает findIncomingLinkRows — здесь только контейнеры).
  const arrayLinkRows = await db
    .select({ valueJson: attributeValues.valueJson, fromEntityTypeName: entityTypes.name })
    .from(attributeValues)
    .innerJoin(attributeDefs, eq(attributeValues.attributeDefId, attributeDefs.id))
    .innerJoin(entities, eq(attributeValues.entityId, entities.id))
    .innerJoin(entityTypes, eq(entities.typeId, entityTypes.id))
    .where(
      and(
        isNull(attributeValues.deletedAt),
        eq(attributeDefs.dataType, 'link'),
        isNull(attributeDefs.deletedAt),
        isNull(entities.deletedAt),
        isNull(entityTypes.deletedAt),
        like(attributeValues.valueJson, `%${jsonId}%`),
        or(like(attributeValues.valueJson, '[%'), like(attributeValues.valueJson, '{%')),
      ),
    )
    .limit(10_000);
  for (const r of arrayLinkRows) {
    const parsed = r.valueJson ? safeJsonParse(String(r.valueJson)) : null;
    if (Array.isArray(parsed) && parsed.map(String).includes(entityId)) bump(String(r.fromEntityTypeName));
  }

  // 2. Контракты (contract_sections JSON).
  const contractDefs = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.code, 'contract_sections'), isNull(attributeDefs.deletedAt)));
  const contractDefIds = contractDefs.map((d) => String(d.id));
  if (contractDefIds.length > 0) {
    const contractRows = await db
      .select({ valueJson: attributeValues.valueJson })
      .from(attributeValues)
      .innerJoin(entities, eq(attributeValues.entityId, entities.id))
      .where(
        and(
          inArray(attributeValues.attributeDefId, contractDefIds),
          isNull(attributeValues.deletedAt),
          isNull(entities.deletedAt),
          like(attributeValues.valueJson, `%${jsonId}%`),
        ),
      )
      .limit(10_000);
    for (const r of contractRows) {
      const sections = r.valueJson ? (safeJsonParse(String(r.valueJson)) as Record<string, unknown> | null) : null;
      if (!sections) continue;
      const hits = collectContractEntityReferences(sections as never).filter((c) => c.referenceId === entityId).length;
      if (hits > 0) bump('Контракты');
    }
  }

  // 2.5. Слоты платежей договоров (строгая таблица — engineId слота).
  // Зеркало EAV→strict синхронно (триггер в той же транзакции), поэтому EAV-фолбэк
  // не нужен: strict всегда свеж.
  {
    const slotRows = await db
      .select({ id: erpContractPaymentSlots.id })
      .from(erpContractPaymentSlots)
      .where(and(eq(erpContractPaymentSlots.engineId, entityId as any), isNull(erpContractPaymentSlots.deletedAt)))
      .limit(10_000);
    if (slotRows.length > 0) bump('Контракты (платежи)', slotRows.length);
  }

  // 2.6. Строгие договоры: заказчик в колонке customer_id и в sections_json.
  // Ядро договора живёт в erp_contracts (EAV заморожен), поэтому прежний проход
  // по EAV-атрибуту contract_sections контрагента не видел — и удаление
  // контрагента, на которого ссылается договор, проходило молча (29.12.2026,
  // ММЗ: договор 32/ГОЗ-26 остался без контрагента).
  {
    const contractRows = await db
      .select({ id: erpContracts.id })
      .from(erpContracts)
      .where(
        and(
          isNull(erpContracts.deletedAt),
          or(eq(erpContracts.customerId, entityId as any), like(erpContracts.sectionsJson, `%${jsonId}%`)),
        ),
      )
      .limit(10_000);
    if (contractRows.length > 0) bump('Контракты', contractRows.length);
  }

  // 2.7. Строгие карточки двигателей: contract_id / customer_id.
  {
    const engineRows = await db
      .select({ id: erpEngineCards.id })
      .from(erpEngineCards)
      .where(
        and(
          isNull(erpEngineCards.deletedAt),
          or(eq(erpEngineCards.contractId, entityId as any), eq(erpEngineCards.customerId, entityId as any)),
        ),
      )
      .limit(10_000);
    if (engineRows.length > 0) bump('Двигатели', engineRows.length);
  }

  // 3. Наряды + заявки (operations.meta_json).
  const opRows = await db
    .select({ operationType: operations.operationType, metaJson: operations.metaJson })
    .from(operations)
    .where(
      and(
        inArray(operations.operationType, ['work_order', 'supply_request']),
        isNull(operations.deletedAt),
        like(operations.metaJson, `%${jsonId}%`),
      ),
    )
    .limit(10_000);
  for (const r of opRows) {
    const meta = r.metaJson ? (safeJsonParse(String(r.metaJson)) as Record<string, unknown> | null) : null;
    if (!meta) continue;
    const isWorkOrder = String(r.operationType) === 'work_order';
    const hits = (isWorkOrder ? collectWorkOrderEntityReferences(meta) : collectSupplyRequestEntityReferences(meta as never))
      .filter((c) => c.referenceId === entityId).length;
    if (hits > 0) bump(isWorkOrder ? 'Наряды' : 'Заявки снабжения');
  }

  // 4. BOM-junction.
  const bomRows = await db
    .select({ id: erpEngineAssemblyBomBrandLinks.id })
    .from(erpEngineAssemblyBomBrandLinks)
    .where(and(eq(erpEngineAssemblyBomBrandLinks.engineBrandId, entityId), isNull(erpEngineAssemblyBomBrandLinks.deletedAt)))
    .limit(10_000);
  if (bomRows.length > 0) bump('Спецификации BOM', bomRows.length);

  // 5. Детали (directory_parts.brand_links_json) — связь «деталь ↔ марка двигателя» живёт
  // здесь с Phase 3; EAV-контейнеры из пункта 1 её больше не несут, поэтому без этого
  // прохода марку с тысячей привязанных деталей гейт отпускал как «без связанных записей».
  const partRows = await db
    .select({ brandLinksJson: directoryParts.brandLinksJson })
    .from(directoryParts)
    .where(and(isNull(directoryParts.deletedAt), like(directoryParts.brandLinksJson, `%${jsonId}%`)))
    .limit(10_000);
  let partHits = 0;
  for (const r of partRows) {
    const links = r.brandLinksJson ? safeJsonParse(String(r.brandLinksJson)) : null;
    if (!Array.isArray(links)) continue;
    // Одна деталь = одна ссылка, сколько бы строк марки в ней ни было: считаем карточки,
    // а не связи — в диалоге оператор увидит «сколько деталей придётся править».
    if (links.some((link) => String((link as { engineBrandId?: unknown } | null)?.engineBrandId ?? '') === entityId)) {
      partHits += 1;
    }
  }
  if (partHits > 0) bump('Детали (марки)', partHits);

  return byType;
}

export async function listEntityTypes() {
  return db.select().from(entityTypes).where(isNull(entityTypes.deletedAt)).orderBy(asc(entityTypes.code)).limit(2000);
}

export async function upsertEntityType(actor: Actor, args: { id?: string; code: string; name: string }) {
  const ts = nowMs();
  const code = args.code.trim();
  const name = args.name.trim();
  const existingByCodeAny = await db
    .select({ id: entityTypes.id, deletedAt: entityTypes.deletedAt })
    .from(entityTypes)
    .where(eq(entityTypes.code, code))
    .limit(1);
  if (existingByCodeAny[0] && String(existingByCodeAny[0].id) !== String(args.id ?? '')) {
    // Resurrect existing row instead of inserting a duplicate code.
    args.id = String(existingByCodeAny[0].id);
  }

  const id = args.id ?? randomUUID();
  const existing = await db.select().from(entityTypes).where(eq(entityTypes.id, id as any)).limit(1);
  const createdAt = existing[0]?.createdAt ? Number(existing[0].createdAt) : ts;

  await db
    .insert(entityTypes)
    .values({
      id,
      code,
      name,
      createdAt,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: entityTypes.id,
      set: { code, name, updatedAt: ts, deletedAt: null, syncStatus: 'synced' },
    });

  const row = { id, code, name, createdAt, updatedAt: ts, deletedAt: null, syncStatus: 'synced' };
  await insertChangeLog(SyncTableName.EntityTypes, id, entityTypePayload(row), actor);
  if (!existing[0]) await ensureOwner(SyncTableName.EntityTypes, id, actor);

  return { ok: true as const, id };
}

export async function getEntityTypeDeleteInfo(entityTypeId: string) {
  const t = await db.select().from(entityTypes).where(eq(entityTypes.id, entityTypeId as any)).limit(1);
  if (!t[0] || t[0].deletedAt != null) return { ok: false as const, error: 'Раздел не найден' };

  const defsCount = await db
    .select()
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), isNull(attributeDefs.deletedAt)))
    .then((rows) => rows.length);

  const entitiesCount = await db
    .select()
    .from(entities)
    .where(and(eq(entities.typeId, entityTypeId as any), isNull(entities.deletedAt)))
    .then((rows) => rows.length);

  return {
    ok: true as const,
    type: { id: String(t[0].id), code: String(t[0].code), name: String(t[0].name) },
    counts: { entities: entitiesCount, defs: defsCount },
  };
}

export async function deleteEntityType(
  actor: Actor,
  entityTypeId: string,
  opts: { deleteEntities: boolean; deleteDefs: boolean },
) {
  const ts = nowMs();
  const t = await db.select().from(entityTypes).where(eq(entityTypes.id, entityTypeId as any)).limit(1);
  if (!t[0] || t[0].deletedAt != null) return { ok: false as const, error: 'Раздел не найден' };

  let deletedEntities = 0;
  if (opts.deleteEntities) {
    const rows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.typeId, entityTypeId as any), isNull(entities.deletedAt)))
      .limit(50_000);
    for (const e of rows) {
      const r = await detachIncomingLinksAndSoftDeleteEntity(actor, String(e.id));
      if (!r.ok) return { ok: false as const, error: r.error ?? 'failed to delete entity' };
      deletedEntities += 1;
    }
  }

  if (opts.deleteDefs) {
    const defs = await db
      .select()
      .from(attributeDefs)
      .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), isNull(attributeDefs.deletedAt)))
      .limit(20_000);
    for (const d of defs as any[]) {
      await db
        .update(attributeDefs)
        .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' })
        .where(eq(attributeDefs.id, d.id));
      const payload = attributeDefPayload({
        id: String(d.id),
        entityTypeId: String(d.entityTypeId),
        code: String(d.code),
        name: String(d.name),
        dataType: String(d.dataType),
        isRequired: Boolean(d.isRequired),
        sortOrder: Number(d.sortOrder ?? 0),
        metaJson: d.metaJson ? String(d.metaJson) : null,
        createdAt: Number(d.createdAt),
        updatedAt: ts,
        deletedAt: ts,
        syncStatus: 'synced',
      });
      await insertChangeLog(SyncTableName.AttributeDefs, String(d.id), payload, actor);
    }
  }

  await db.update(entityTypes).set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' }).where(eq(entityTypes.id, entityTypeId as any));
  const payload = entityTypePayload({
    id: String(t[0].id),
    code: String(t[0].code),
    name: String(t[0].name),
    createdAt: Number(t[0].createdAt),
    updatedAt: ts,
    deletedAt: ts,
    syncStatus: 'synced',
  });
  await insertChangeLog(SyncTableName.EntityTypes, entityTypeId, payload, actor);

  return { ok: true as const, deletedEntities };
}

export async function listAttributeDefsByEntityType(entityTypeId: string) {
  return db
    .select()
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), isNull(attributeDefs.deletedAt)))
    .orderBy(asc(attributeDefs.sortOrder), asc(attributeDefs.code))
    .limit(5000);
}

/**
 * Правило записи определения атрибута из клиентского пути (REST).
 *
 * Определение под управлением сервера (server-only код ИЛИ флаг `serverOnly` в
 * meta_json) нельзя ни переименовать, ни переклассифицировать: снятый флаг
 * публикует значения (`password_hash`) в снапшот сотрудников — всем клиентам парка,
 * а переименование уводит определение из множества credential (набор строится по
 * ТЕКУЩЕМУ коду в БД). Отдельная чистая функция — правило проверяется без БД.
 * (аудит 2026-11-29, F-B01)
 */
export function resolveServerOwnedAttrDefWrite(
  existing: { code?: string | null; metaJson?: string | null } | undefined,
  incoming: { code: string; metaJson?: string | null | undefined },
): { ok: true; metaJson: string | null } | { ok: false; error: string } {
  if (existing && isServerOwnedAttrDef(existing.code, existing.metaJson)) {
    if (incoming.code !== String(existing.code)) {
      return { ok: false, error: `Код свойства «${existing.code}» закреплён за сервером и не меняется` };
    }
    if (incoming.metaJson !== undefined && (incoming.metaJson ?? null) !== (existing.metaJson ?? null)) {
      return { ok: false, error: `Свойство «${existing.code}» серверное — его настройки меняет сервер` };
    }
    // Флаг серверный: клиент его не снимает (иначе «не передал» стирало бы флаг).
    return { ok: true, metaJson: existing.metaJson ?? null };
  }
  if (!existing && isServerOnlyAttrCode(incoming.code)) {
    return { ok: false, error: `Код свойства «${incoming.code}» зарезервирован сервером` };
  }
  return { ok: true, metaJson: incoming.metaJson ?? null };
}

export async function upsertAttributeDef(
  actor: Actor,
  args: {
    id?: string;
    entityTypeId: string;
    code: string;
    name: string;
    dataType: string;
    isRequired?: boolean;
    sortOrder?: number;
    metaJson?: string | null;
  },
) {
  const ts = nowMs();
  const entityTypeId = String(args.entityTypeId);
  const code = args.code.trim();
  const name = args.name.trim();
  const dataType = args.dataType;

  const existingByKeyAny = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), eq(attributeDefs.code, code)))
    .limit(1);
  if (existingByKeyAny[0] && String(existingByKeyAny[0].id) !== String(args.id ?? '')) {
    // Resurrect existing row instead of inserting a duplicate key.
    args.id = String(existingByKeyAny[0].id);
  }

  const id = args.id ?? randomUUID();
  const existing = await db.select().from(attributeDefs).where(eq(attributeDefs.id, id as any)).limit(1);
  const existingDef = existing[0];
  const createdAt = existingDef?.createdAt ? Number(existingDef.createdAt) : ts;

  // Определение под управлением сервера: код и meta_json (флаг serverOnly) из
  // клиентского пути не меняются. Прежде путь правил определений правило НЕ спрашивал:
  // `metaJson` без поля обнулялся при каждом сохранении ⇒ снятый флаг публиковал
  // значения (password_hash) в снапшот сотрудников — всем клиентам парка. Код
  // менять тоже нельзя: набор credential/HR строится по текущему коду в БД, и
  // переименование уводило определение из множества. (аудит 2026-11-29, F-B01)
  const ownership = resolveServerOwnedAttrDefWrite(existingDef, { code, metaJson: args.metaJson });
  if (!ownership.ok) return { ok: false as const, error: ownership.error };
  const metaJson = ownership.metaJson;

  await db
    .insert(attributeDefs)
    .values({
      id,
      entityTypeId,
      code,
      name,
      dataType,
      isRequired: !!args.isRequired,
      sortOrder: args.sortOrder ?? 0,
      metaJson,
      createdAt,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    })
    .onConflictDoUpdate({
      target: attributeDefs.id,
      set: {
        entityTypeId,
        code,
        name,
        dataType,
        isRequired: !!args.isRequired,
        sortOrder: args.sortOrder ?? 0,
        metaJson,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
      },
    });

  const payload = attributeDefPayload({
    id,
    entityTypeId,
    code,
    name,
    dataType,
    isRequired: !!args.isRequired,
    sortOrder: args.sortOrder ?? 0,
    metaJson,
    createdAt,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  await insertChangeLog(SyncTableName.AttributeDefs, id, payload, actor);
  if (!existing[0]) await ensureOwner(SyncTableName.AttributeDefs, id, actor);

  return { ok: true as const, id };
}

export async function getAttributeDefDeleteInfo(attributeDefId: string) {
  const d = await db.select().from(attributeDefs).where(eq(attributeDefs.id, attributeDefId as any)).limit(1);
  if (!d[0] || d[0].deletedAt != null) return { ok: false as const, error: 'Свойство не найдено' };

  const valuesCount = await db
    .select()
    .from(attributeValues)
    .where(and(eq(attributeValues.attributeDefId, attributeDefId as any), isNull(attributeValues.deletedAt)))
    .then((rows) => rows.length);

  return {
    ok: true as const,
    def: {
      id: String(d[0].id),
      entityTypeId: String(d[0].entityTypeId),
      code: String(d[0].code),
      name: String(d[0].name),
      dataType: String(d[0].dataType),
      metaJson: d[0].metaJson ? String(d[0].metaJson) : null,
    },
    counts: { values: valuesCount },
  };
}

export async function deleteAttributeDef(actor: Actor, attributeDefId: string, opts: { deleteValues: boolean }) {
  const ts = nowMs();
  const d = await db.select().from(attributeDefs).where(eq(attributeDefs.id, attributeDefId as any)).limit(1);
  if (!d[0] || d[0].deletedAt != null) return { ok: false as const, error: 'Свойство не найдено' };

  if (opts.deleteValues) {
    const affected = await db
      .select()
      .from(attributeValues)
      .where(and(eq(attributeValues.attributeDefId, attributeDefId as any), isNull(attributeValues.deletedAt)))
      .limit(200_000);

    const affectedEntityIds = new Set<string>();
    for (const r of affected as any[]) {
      affectedEntityIds.add(String(r.entityId));
      await db
        .update(attributeValues)
        .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' })
        .where(eq(attributeValues.id, r.id));
      const payload = attributeValuePayload({
        id: String(r.id),
        entityId: String(r.entityId),
        attributeDefId: String(r.attributeDefId),
        valueJson: r.valueJson == null ? null : String(r.valueJson),
        createdAt: Number(r.createdAt),
        updatedAt: ts,
        deletedAt: ts,
        syncStatus: 'synced',
      });
      await insertChangeLog(SyncTableName.AttributeValues, String(r.id), payload, actor);
    }

    for (const entityId of affectedEntityIds) {
      const cur = await db.select().from(entities).where(eq(entities.id, entityId as any)).limit(1);
      if (!cur[0]) continue;
      await db.update(entities).set({ updatedAt: ts, syncStatus: 'synced' }).where(eq(entities.id, entityId as any));
      const payload = entityPayload({
        id: String(cur[0].id),
        typeId: String(cur[0].typeId),
        createdAt: Number(cur[0].createdAt),
        updatedAt: ts,
        deletedAt: cur[0].deletedAt == null ? null : Number(cur[0].deletedAt),
        syncStatus: 'synced',
      });
      await insertChangeLog(SyncTableName.Entities, entityId, payload, actor);
    }
  }

  await db.update(attributeDefs).set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' }).where(eq(attributeDefs.id, attributeDefId as any));
  const payload = attributeDefPayload({
    id: String(d[0].id),
    entityTypeId: String(d[0].entityTypeId),
    code: String(d[0].code),
    name: String(d[0].name),
    dataType: String(d[0].dataType),
    isRequired: Boolean(d[0].isRequired),
    sortOrder: Number(d[0].sortOrder ?? 0),
    metaJson: d[0].metaJson ? String(d[0].metaJson) : null,
    createdAt: Number(d[0].createdAt),
    updatedAt: ts,
    deletedAt: ts,
    syncStatus: 'synced',
  });
  await insertChangeLog(SyncTableName.AttributeDefs, attributeDefId, payload, actor);

  return { ok: true as const };
}

export async function listEntitiesByType(entityTypeId: string) {
  const rows = await db
    .select()
    .from(entities)
    .where(and(eq(entities.typeId, entityTypeId as any), isNull(entities.deletedAt)))
    .orderBy(desc(entities.updatedAt))
    .limit(2000);

  const { byCode } = await getDefsByType(entityTypeId);
  const typeRows = await db.select({ code: entityTypes.code }).from(entityTypes).where(eq(entityTypes.id, entityTypeId as any)).limit(1);
  const typeCode = String(typeRows[0]?.code ?? '').toLowerCase();
  const isEngineType = typeCode === 'engine';
  const isServiceType = typeCode === 'service';
  const scrapDefId = isEngineType ? byCode['is_scrap'] : null;
  const statusRejectedDefId = isEngineType ? byCode['status_rejected'] : null;
  const entityIds = rows.map((r) => String(r.id));
  const valuesByEntity = new Map<string, Map<string, string | null>>();
  const isScrapByEntity = new Map<string, boolean>();
  const isStatusRejectedByEntity = new Map<string, boolean>();
  const isDefectScrapByEntity = new Map<string, boolean>();
  const defectScrapAtByEntity = new Map<string, number>();
  const priceByEntity = new Map<string, number | null>();

  if (isEngineType && entityIds.length > 0) {
    const defIds = [scrapDefId, statusRejectedDefId].filter(Boolean) as string[];
    if (defIds.length > 0) {
      const attrRows = await db
        .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
        .from(attributeValues)
        .where(
          and(
            inArray(attributeValues.entityId, entityIds as any),
            inArray(attributeValues.attributeDefId, defIds as any),
            isNull(attributeValues.deletedAt),
          ),
        )
        .limit(20000);
      for (const row of attrRows as any[]) {
        const entityId = String(row.entityId);
        let map = valuesByEntity.get(entityId);
        if (!map) {
          map = new Map<string, string | null>();
          valuesByEntity.set(entityId, map);
        }
        map.set(String(row.attributeDefId), row.valueJson == null ? null : String(row.valueJson));
      }
    }

    const scrapRows = await getDefectChecklistScrapMap(entityIds);
    for (const [engineId, defectScrap] of scrapRows) {
      isDefectScrapByEntity.set(engineId, defectScrap.scrapped);
      defectScrapAtByEntity.set(engineId, defectScrap.at);
    }
    // Шаг 8/2: утиль из единого списка — в тот же гейт, что флаги.
    const stageScrap = await getStageScrapBranchMap(entityIds);
    // Снятие утиля (10.10.2026): «Картер отремонтирован/заменён» гасит источники
    // того же или более раннего момента — акт и след утиля не переписываются.
    const scrapResolved = await getScrapResolvedAtMap(entityIds);

    for (const row of rows) {
      const entityId = String(row.id);
      const attrs = valuesByEntity.get(entityId) ?? new Map<string, string | null>();
      const isScrapAttr = toBooleanJson(scrapDefId ? attrs.get(scrapDefId) : null);
      const isStatusRejected = toBooleanJson(statusRejectedDefId ? attrs.get(statusRejectedDefId) : null);
      const resolvedAt = scrapResolved.get(entityId) ?? null;
      const isDefectScrap =
        isDefectScrapByEntity.get(entityId) === true &&
        !isScrapResolvedFor(resolvedAt, defectScrapAtByEntity.get(entityId) ?? null);
      const isStageScrap = stageScrap.has(entityId) && !isScrapResolvedFor(resolvedAt, stageScrap.get(entityId) ?? null);
      isScrapByEntity.set(entityId, isScrapAttr || isStatusRejected || isDefectScrap || isStageScrap);
      isStatusRejectedByEntity.set(entityId, isStatusRejected);
      isDefectScrapByEntity.set(entityId, isDefectScrap);
    }
  }

  const priceDefId = isServiceType ? byCode['price'] : null;
  if (priceDefId && entityIds.length > 0) {
    const priceRows = await db
      .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
      .from(attributeValues)
      .where(and(inArray(attributeValues.entityId, entityIds as any), eq(attributeValues.attributeDefId, priceDefId as any), isNull(attributeValues.deletedAt)))
      .limit(50_000);
    for (const row of priceRows as any[]) {
      const rawValue = row.valueJson == null ? null : safeJsonParse(String(row.valueJson));
      const value = typeof rawValue === 'number' && Number.isFinite(rawValue)
        ? rawValue
        : typeof rawValue === 'string' ? Number(rawValue.trim().replace(',', '.'))
        : null;
      priceByEntity.set(String(row.entityId), Number.isFinite(value) ? value : null);
    }
  }

  const labelKeys = ['name', 'number', 'engine_number', 'full_name'];
  const labelDefId = labelKeys.map((k) => byCode[k]).find(Boolean) ?? null;

  const labelMap = new Map<string, string>();
  if (labelDefId && rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const vals = await db
      .select()
      .from(attributeValues)
      .where(and(inArray(attributeValues.entityId, ids as any), eq(attributeValues.attributeDefId, labelDefId as any), isNull(attributeValues.deletedAt)))
      .limit(50_000);
    for (const v of vals as any[]) {
      const val = v.valueJson ? safeJsonParse(String(v.valueJson)) : null;
      if (val != null && val !== '') labelMap.set(String(v.entityId), String(val));
    }
  }

  return rows.map((e) => ({
    id: String(e.id),
    typeId: String(e.typeId),
    updatedAt: Number(e.updatedAt),
    syncStatus: String(e.syncStatus),
    displayName: labelMap.get(String(e.id)),
    ...(isEngineType
      ? {
          isScrap: Boolean(isScrapByEntity.get(String(e.id))),
          isStatusRejected: Boolean(isStatusRejectedByEntity.get(String(e.id))),
          isDefectScrap: Boolean(isDefectScrapByEntity.get(String(e.id))),
        }
      : {}),
    ...(isServiceType ? { price: priceByEntity.get(String(e.id)) } : {}),
  }));
}

export async function createEntity(actor: Actor, entityTypeId: string) {
  const ts = nowMs();
  const id = randomUUID();
  await db.insert(entities).values({
    id,
    typeId: entityTypeId as any,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  const payload = entityPayload({
    id,
    typeId: entityTypeId,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  await insertChangeLog(SyncTableName.Entities, id, payload, actor);
  await ensureOwner(SyncTableName.Entities, id, actor);
  return { ok: true as const, id };
}

export async function getEntityDetails(entityId: string) {
  const e = await db.select().from(entities).where(eq(entities.id, entityId as any)).limit(1);
  if (!e[0]) throw new Error('Сущность не найдена');

  const { byCode } = await getDefsByType(String(e[0].typeId));
  const typeRows = await db.select({ code: entityTypes.code }).from(entityTypes).where(eq(entityTypes.id, String(e[0].typeId) as any)).limit(1);
  const isEngineType = String(typeRows[0]?.code ?? '').toLowerCase() === 'engine';
  const attrs: Record<string, unknown> = {};
  for (const [code, defId] of Object.entries(byCode)) {
    const v = await db
      .select()
      .from(attributeValues)
      .where(and(eq(attributeValues.entityId, entityId as any), eq(attributeValues.attributeDefId, defId as any)))
      .limit(1);
    if (v[0]?.valueJson) attrs[code] = safeJsonParse(String(v[0].valueJson));
  }
  let isScrap = false;
  let isStatusRejected = false;
  let isDefectScrap = false;
  if (isEngineType) {
    isScrap = toBooleanValue(attrs.is_scrap);
    isStatusRejected = toBooleanValue(attrs.status_rejected);
    const scrapRows = await getDefectChecklistScrapMap([String(e[0].id)]);
    const defectScrap = scrapRows.get(String(e[0].id));
    // Шаг 8/2: отметка боковой ветки — туда же, куда флаги.
    const stageScrap = await getStageScrapBranchMap([String(e[0].id)]);
    // Снятие утиля (10.10.2026) гасит оба живых источника по моменту события.
    const resolved = await getScrapResolvedAtMap([String(e[0].id)]);
    const resolvedAt = resolved.get(String(e[0].id)) ?? null;
    isDefectScrap = defectScrap?.scrapped === true && !isScrapResolvedFor(resolvedAt, defectScrap?.at ?? null);
    const isStageScrap = stageScrap.has(String(e[0].id)) && !isScrapResolvedFor(resolvedAt, stageScrap.get(String(e[0].id)) ?? null);
    isScrap = isScrap || isStatusRejected || isDefectScrap || isStageScrap;
  }

  return {
    id: String(e[0].id),
    typeId: String(e[0].typeId),
    createdAt: Number(e[0].createdAt),
    updatedAt: Number(e[0].updatedAt),
    deletedAt: e[0].deletedAt == null ? null : Number(e[0].deletedAt),
    syncStatus: String(e[0].syncStatus),
    attributes: attrs,
    ...(isEngineType ? { isScrap, isStatusRejected, isDefectScrap } : {}),
  };
}

async function isEngineEntityType(entityTypeId: string): Promise<boolean> {
  const rows = await db
    .select({ code: entityTypes.code })
    .from(entityTypes)
    .where(eq(entityTypes.id, entityTypeId as any))
    .limit(1);
  return String(rows[0]?.code ?? '').toLowerCase() === 'engine';
}

async function isContractEntityType(entityTypeId: string): Promise<boolean> {
  const rows = await db
    .select({ code: entityTypes.code })
    .from(entityTypes)
    .where(eq(entityTypes.id, entityTypeId as any))
    .limit(1);
  return String(rows[0]?.code ?? '').toLowerCase() === CONTRACT_ENTITY_TYPE_CODE;
}

async function entityTypeCodeById(entityTypeId: string): Promise<string> {
  const rows = await db
    .select({ code: entityTypes.code })
    .from(entityTypes)
    .where(eq(entityTypes.id, entityTypeId as any))
    .limit(1);
  return String(rows[0]?.code ?? '').toLowerCase();
}

async function recordEngineStatusAudit(args: {
  actor: Actor;
  entityId: string;
  code: StatusCode;
  fromRaw: string | null;
  toRaw: string | null;
  ts: number;
}): Promise<void> {
  const from = parseBooleanJson(args.fromRaw);
  const to = parseBooleanJson(args.toRaw);
  if (from === to) return;
  // Серверная запись sync-таблицы audit_log → единый ledger-путь (last_server_seq), иначе
  // запись не доезжает до клиентов инкрементальным pull'ом и висит pending без seq.
  const auditId = randomUUID();
  await insertChangeLog(
    SyncTableName.AuditLog,
    auditId,
    {
      id: auditId,
      actor: args.actor.username,
      action: 'engine_status_change',
      entity_id: args.entityId,
      table_name: SyncTableName.Entities,
      payload_json: JSON.stringify({
        engineId: args.entityId,
        code: args.code,
        label: STATUS_LABELS[args.code] ?? args.code,
        from,
        to,
      }),
      created_at: args.ts,
      updated_at: args.ts,
      deleted_at: null,
      sync_status: 'synced',
    },
    args.actor,
  );
}

/**
 * Действующие сборочные наряды двигателя (зеркало клиентского
 * `listAssemblyWorkOrdersForEngine`): блокируют только наряды в работе
 * (`issued`/`overdue`), выполненные и отозванные двигатель не держат.
 */
export async function listOpenAssemblyWorkOrdersForEngine(engineId: string): Promise<AssemblyEngineWorkOrderRef[]> {
  const target = String(engineId ?? '').trim();
  if (!target) return [];
  const now = nowMs();
  const rows = await db
    .select()
    .from(operations)
    .where(and(eq(operations.operationType, 'work_order'), isNull(operations.deletedAt)))
    .orderBy(desc(operations.updatedAt))
    .limit(5000);
  const out: AssemblyEngineWorkOrderRef[] = [];
  for (const row of rows as Array<Record<string, unknown>>) {
    const parsed = safeJsonParse(String(row.metaJson ?? '')) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || String(parsed.kind ?? '') !== 'work_order') continue;
    const payload = parsed as unknown as WorkOrderPayload;
    if (payload.workOrderKind !== WorkOrderKind.Assembly) continue;
    if (resolveAssemblyEngineId(payload) !== target) continue;
    const operationStatus = String(row.status ?? 'open');
    const statusCode = deriveWorkOrderStatusCode({
      operationStatus,
      dueDate: payload.dueDate ?? null,
      completedAt: operationStatus === 'closed' ? Number(row.updatedAt ?? 0) : null,
      completedDate: payload.completedDate ?? null,
      withdrawnAt: workOrderWithdrawnAt(payload as unknown as Record<string, unknown>),
      now,
    });
    const ref: AssemblyEngineWorkOrderRef = {
      id: String(row.id ?? ''),
      workOrderNumber: Number(payload.workOrderNumber) > 0 ? Math.trunc(Number(payload.workOrderNumber)) : 0,
      orderDate: Number(payload.orderDate) > 0 ? Number(payload.orderDate) : Number(row.createdAt ?? 0) || 0,
      statusCode,
    };
    if (isAssemblyWorkOrderBlocking(ref)) out.push(ref);
  }
  return out;
}

/**
 * Мягкий шаг гейта отгрузки: галку «Отправлен заказчику» ставят и не-UI пути
 * (sync-push старых клиентов, web-admin, скрипты), которые модалку закрытия
 * наряда не проходят. Жёсткий блок невозможен (offline-first уже закоммитил),
 * поэтому только warning-запись в журнал рядом с `recordEngineStatusAudit`.
 */
async function auditShipmentWithOpenAssemblyWorkOrders(args: { actor: Actor; entityId: string; ts: number }): Promise<void> {
  const open = await listOpenAssemblyWorkOrdersForEngine(args.entityId);
  if (open.length === 0) return;
  const auditId = randomUUID();
  await insertChangeLog(
    SyncTableName.AuditLog,
    auditId,
    {
      id: auditId,
      actor: args.actor.username,
      action: 'engine_shipment_with_open_assembly',
      entity_id: args.entityId,
      table_name: SyncTableName.Entities,
      payload_json: JSON.stringify({
        engineId: args.entityId,
        openWorkOrders: open.map((ref) => ({ id: ref.id, number: ref.workOrderNumber, status: ref.statusCode })),
      }),
      created_at: args.ts,
      updated_at: args.ts,
      deleted_at: null,
      sync_status: 'synced',
    },
    args.actor,
  );
}

/**
 * Аудит смены статусов двигателя для строгих путей (дверь карточки и push
 * `erp_engine_cards`). Раньше он висел на EAV-следе; с E5 EAV-запись двигателя
 * закрыта, и аудит зовут явно из strict-путей.
 */
export async function auditEngineStatusChanges(
  actor: Actor,
  entityId: string,
  changes: Array<{ code: string; from: unknown; to: unknown }>,
  ts: number = nowMs(),
): Promise<void> {
  for (const ch of changes) {
    if (!ENGINE_STATUS_CODE_SET.has(ch.code)) continue;
    const fromRaw = JSON.stringify(ch.from ?? null);
    const toRaw = JSON.stringify(ch.to ?? null);
    await recordEngineStatusAudit({
      actor,
      entityId,
      code: ch.code as StatusCode,
      fromRaw,
      toRaw,
      ts,
    });
    if (ch.code === 'status_customer_sent' && !parseBooleanJson(fromRaw) && parseBooleanJson(toRaw)) {
      await auditShipmentWithOpenAssemblyWorkOrders({ actor, entityId, ts });
    }
  }
}

export async function setEntityAttribute(
  actor: Actor,
  entityId: string,
  code: string,
  value: unknown,
  options: { touchEntity?: boolean; allowSyncConflicts?: boolean; allowProtectedAttrs?: boolean } = {},
) {
  const touchEntity = options.touchEntity !== false;
  // Auth/безопасность сотрудника этим путём не пишется. Роут
  // POST /admin/masterdata/entities/:id/set-attr пропускает ЛЮБОЙ код атрибута,
  // а закрыт лишь requireAdmin — значит обычный `admin` одним запросом ставил
  // себе system_role='superadmin' или переписывал чужой password_hash, минуя
  // isAssignableSystemRole и ensureManageAllowed. Роль назначается только через
  // /admin/users, где гейты есть. Серверные скрипты, которым сев доступов нужен
  // законно, передают allowProtectedAttrs явно; роут не передаёт никогда.
  // (аудит 2026-08-29)
  if (!options.allowProtectedAttrs && (isServerOnlyAttrCode(code) || isSuperadminOnlyAttrCode(code))) {
    return { ok: false as const, error: `Атрибут «${code}» не редактируется этим путём` };
  }
  const e = await db.select().from(entities).where(eq(entities.id, entityId as any)).limit(1);
  if (!e[0]) return { ok: false as const, error: 'Сущность не найдена' };

  // C5/E5/шаг 5 (D-281): ядро договора/контрагента/двигателя и платежи пишутся
  // только строгими путями; EAV-коды закрыты для всех путей, включая серверные
  // скрипты (они переводятся на двери).
  if (isFrozenEavAttrCode(code) && isFrozenEavAttr(await entityTypeCodeById(String(e[0].typeId)), code)) {
    return {
      ok: false as const,
      error: `Поле «${code}» закрыто в EAV — сохраняйте карточку через её строгую дверь`,
    };
  }

  const { defs, byCode } = await getDefsByType(String(e[0].typeId));
  const defId = byCode[code];
  if (!defId) return { ok: false as const, error: `Неизвестный атрибут: ${code}` };

  // Существующая строка ищется БЕЗ фильтра по deleted_at: уникальный индекс
  // (entity_id, attribute_def_id) один на пару, и «мёртвая» строка (tombstone) — тоже
  // строка. Если её не воскресить, новое значение запишется в МЁРТВУЮ строку: чтение
  // её не увидит (фильтр deleted_at IS NULL), и атрибут молча пропадёт — а при слиянии
  // карточек это и есть «данные одного из аккаунтов исчезли».
  const existing = await db
    .select()
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, entityId as any), eq(attributeValues.attributeDefId, defId as any)))
    .limit(1);
  const existingAttrUpdatedAt = existing[0] ? Number(existing[0].updatedAt) : null;
  const ts = existingAttrUpdatedAt == null || !Number.isFinite(existingAttrUpdatedAt) ? nowMs() : Math.max(nowMs(), existingAttrUpdatedAt + 1);
  // Мёртвую строку воскрешаем: значение должно быть видно читателям, иначе запись
  // «прошла», а атрибута нет (регрессия слияния саморегистрации, промты КАРМАНА #52/#53).
  const reviving = existing[0] !== undefined && existing[0].deletedAt != null;

  const payloadJson = toValueJson(value);
  if (String(existing[0]?.valueJson ?? '') !== payloadJson) {
    const def = defs.find((candidate) => String(candidate.id) === defId);
    if (def) {
      const referenceError = await validateLinkValue(def, value);
      if (referenceError) return { ok: false as const, error: referenceError };
    }
  }
  const duplicateId = await findDuplicateEntityId({
    entityId,
    entityTypeId: String(e[0].typeId),
    nextAttrDefId: defId,
    nextValueJson: payloadJson,
  });
  if (duplicateId) {
    return { ok: false as const, error: `Дубликат: уже существует объект ${duplicateId}` };
  }
  if (code === 'engine_number' && (await isEngineEntityType(String(e[0].typeId)))) {
    const dup = await findEngineDuplicateByNumber(String(value ?? ''), entityId);
    // Осознанный дубль (повторный заезд / коллизия номера, Ф2): флаг на пишущей
    // сущности снимает запрет. Клиент пишет флаги ДО номера, поэтому к моменту
    // проверки флаг уже на сущности; случайный дубль (без флага) блокируется как раньше.
    if (dup && !(await engineHasDuplicateBypassFlag(entityId))) {
      return {
        ok: false as const,
        error: `Двигатель с номером «${dup.engineNumber}» уже существует. Откройте его карточку вместо создания дубля.`,
      };
    }
  }
  // Гейт внутреннего номера: уникальна пара (номер, год) — журнальная нумерация ежегодно
  // сбрасывается. Сторожим обе записи пары; второй её элемент дочитываем из БД (клиент
  // пишет год ДО номера). Флаги осознанного дубля сюда НЕ распространяются: они про
  // совпадение заводского номера, а внутренний номер выдаёт завод и он обязан быть свой.
  if (
    (code === ENGINE_INTERNAL_NUMBER_CODE || code === ENGINE_INTERNAL_NUMBER_YEAR_CODE) &&
    (await isEngineEntityType(String(e[0].typeId)))
  ) {
    const isNumberWrite = code === ENGINE_INTERNAL_NUMBER_CODE;
    const number = isNumberWrite ? String(value ?? '') : await readEngineInternalNumberValue(entityId);
    const year = isNumberWrite ? await readEngineInternalNumberYear(entityId) : value;
    const dup = await findEngineInternalNumberDuplicate(number, year, entityId);
    if (dup) {
      return { ok: false as const, error: engineInternalNumberDuplicateMessage(dup) };
    }
  }
  // Внутренний номер договора («20/ГОЗ-25»): новые дубли блокируются, а пересохранение
  // неизменного номера разрешено. На проде живут три РАЗНЫХ договора с одним номером
  // (решение владельца 2026-10-03: так надо бухгалтерии, не дубли) — без этого послабления
  // их карточки вообще не сохранялись: гейт срабатывал на каждую запись того же значения.
  if (code === CONTRACT_INTERNAL_NUMBER_CODE && (await isContractEntityType(String(e[0].typeId)))) {
    const prevKey = contractInternalNumberKey(safeJsonParse(String(existing[0]?.valueJson ?? '')));
    const nextKey = contractInternalNumberKey(value);
    if (nextKey && nextKey !== prevKey) {
      const dup = await findContractInternalNumberDuplicate(value, entityId);
      if (dup) {
        return { ok: false as const, error: contractInternalNumberDuplicateMessage(dup) };
      }
    }
  }
  if (existing[0]) {
    await db
      .update(attributeValues)
      .set({
        valueJson: payloadJson,
        updatedAt: ts,
        syncStatus: 'synced',
        // Воскрешение tombstone: иначе значение легло бы в мёртвую строку и пропало бы
        // из чтения (см. комментарий про existing выше).
        ...(reviving ? { deletedAt: null } : {}),
      })
      .where(eq(attributeValues.id, existing[0].id));
    const payload = attributeValuePayload({
      id: String(existing[0].id),
      entityId,
      attributeDefId: defId,
      valueJson: payloadJson,
      createdAt: Number(existing[0].createdAt),
      updatedAt: ts,
      deletedAt: reviving ? null : existing[0].deletedAt == null ? null : Number(existing[0].deletedAt),
      syncStatus: 'synced',
    });
    const syncOptions = options.allowSyncConflicts ? { allowSyncConflicts: true } : {};
    await insertChangeLog(SyncTableName.AttributeValues, String(existing[0].id), payload, actor, syncOptions);
  } else {
    const id = randomUUID();
    await db.insert(attributeValues).values({
      id,
      entityId: entityId as any,
      attributeDefId: defId as any,
      valueJson: payloadJson,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    });
    const payload = attributeValuePayload({
      id,
      entityId,
      attributeDefId: defId,
      valueJson: payloadJson,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    });
    const syncOptions = options.allowSyncConflicts ? { allowSyncConflicts: true } : {};
    await insertChangeLog(SyncTableName.AttributeValues, id, payload, actor, syncOptions);

    const owner = (await getOwnerForEntity(entityId)) ?? { ownerUserId: actor.id ?? null, ownerUsername: actor.username ?? null };
    if (owner.ownerUserId) {
      await db
        .insert(rowOwners)
        .values({
          id: randomUUID(),
          tableName: SyncTableName.AttributeValues,
          rowId: id as any,
          ownerUserId: owner.ownerUserId as any,
          ownerUsername: owner.ownerUsername,
          createdAt: ts,
        })
        .onConflictDoNothing();
    }
  }

    if (touchEntity) {
    await db.update(entities).set({ updatedAt: ts, syncStatus: 'synced' }).where(eq(entities.id, entityId as any));
    const payload = entityPayload({
      id: String(e[0].id),
      typeId: String(e[0].typeId),
      createdAt: Number(e[0].createdAt),
      updatedAt: ts,
      deletedAt: e[0].deletedAt == null ? null : Number(e[0].deletedAt),
      syncStatus: 'synced',
    });
    await insertChangeLog(SyncTableName.Entities, entityId, payload, actor, options.allowSyncConflicts ? { allowSyncConflicts: true } : {});
  }

  return { ok: true as const };
}

export async function softDeleteEntity(
  actor: Actor,
  entityId: string,
  options: { allowSyncConflicts?: boolean; skipReferenceCheck?: boolean } = {},
) {
  const ts = nowMs();
  const e = await db.select().from(entities).where(eq(entities.id, entityId as any)).limit(1);
  if (!e[0]) return { ok: false as const, error: 'Сущность не найдена' };
  const typeRow = await db
    .select({ code: entityTypes.code })
    .from(entityTypes)
    .where(eq(entityTypes.id, e[0].typeId as any))
    .limit(1);
  const typeCode = String(typeRow[0]?.code ?? '');

  const incoming = options.skipReferenceCheck ? [] : await findIncomingLinkRows(entityId);
  // Ф4: гейт видит не только одиночные EAV-линки, но и JSON/junction-хранилища —
  // удаление в обход клиентского диалога не должно молча плодить висячие ссылки.
  // skipReferenceCheck — для осознанных merge-путей (engine dedupe): loser получает
  // tombstone merged_into, оставшиеся ссылки резолвятся по нему.
  const byType = options.skipReferenceCheck ? new Map<string, number>() : await countExtendedIncomingReferences(entityId);
  for (const link of incoming) {
    const key = link.fromEntityTypeName || link.fromEntityTypeCode || 'связанные записи';
    byType.set(key, (byType.get(key) ?? 0) + 1);
  }
  if (byType.size > 0) {
    const breakdown = [...byType.entries()]
      .map(([name, count]) => `${name}: ${count}`)
      .join(', ');
    return {
      ok: false as const,
      error:
        `Нельзя удалить: на запись ссылаются активные сущности (${breakdown}). ` +
        `Сначала отвяжите связи или используйте «Удалить вместе со ссылками».`,
    };
  }

  await db.update(entities).set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' }).where(eq(entities.id, entityId as any));
  // Ядро контрагента/договора живёт в строгой таблице, а общий softDelete бьёт
  // только entities. Без каскада список (читает strict) продолжал показывать
  // «удалённого» контрагента, а договор терял имя заказчика (29.12.2026, ММЗ).
  if (typeCode === 'customer') {
    await db
      .update(erpCounterparties)
      .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
      .where(and(eq(erpCounterparties.id, entityId as any), isNull(erpCounterparties.deletedAt)));
  } else if (typeCode === 'contract') {
    await db
      .update(erpContracts)
      .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
      .where(and(eq(erpContracts.id, entityId as any), isNull(erpContracts.deletedAt)));
  }
  const payload = entityPayload({
    id: String(e[0].id),
    typeId: String(e[0].typeId),
    createdAt: Number(e[0].createdAt),
    updatedAt: ts,
    deletedAt: ts,
    syncStatus: 'synced',
  });
  await insertChangeLog(SyncTableName.Entities, entityId, payload, actor, options.allowSyncConflicts ? { allowSyncConflicts: true } : {});
  return { ok: true as const };
}

export async function getIncomingLinksForEntity(entityId: string) {
  try {
    const rows = await findIncomingLinkRows(entityId);
    const cache = new Map<string, string | null>();
    const out: any[] = [];
    for (const r of rows) {
      const key = `${r.fromEntityTypeId}:${r.fromEntityId}`;
      let display = cache.get(key) ?? null;
      if (!cache.has(key)) {
        display = await getEntityDisplayName(r.fromEntityId, r.fromEntityTypeId);
        cache.set(key, display);
      }
      out.push({ ...r, fromEntityDisplayName: display });
    }
    const cleaned = out.sort((a, b) => {
      const t = String(a.fromEntityTypeName).localeCompare(String(b.fromEntityTypeName), 'ru');
      if (t !== 0) return t;
      const da = String(a.fromEntityDisplayName ?? '').toLowerCase();
      const dbb = String(b.fromEntityDisplayName ?? '').toLowerCase();
      if (da !== dbb) return da.localeCompare(dbb, 'ru');
      return String(a.fromEntityId).localeCompare(String(b.fromEntityId));
    });
    return { ok: true as const, links: cleaned };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function detachIncomingLinksAndSoftDeleteEntity(actor: Actor, entityId: string) {
  try {
    const ts = nowMs();
    // Ф4: web-admin умеет отвязывать только EAV-линки; ссылки в JSON/junction-хранилищах
    // разрешаются клиентским диалогом удаления — иначе получим висячие ссылки.
    const extended = await countExtendedIncomingReferences(entityId);
    if (extended.size > 0) {
      const breakdown = [...extended.entries()].map(([name, count]) => `${name}: ${count}`).join(', ');
      return {
        ok: false as const,
        error:
          `Нельзя удалить: ссылки в документах (${breakdown}) отсюда не отвязываются. ` +
          `Удалите объект из приложения — диалог удаления предложит снять или заменить связи.`,
      };
    }
    const rows = await findIncomingLinkRows(entityId);
    for (const r of rows) {
      const current = await db.select().from(attributeValues).where(eq(attributeValues.id, r.valueId as any)).limit(1);
      if (!current[0]) continue;
      await db
        .update(attributeValues)
        .set({ valueJson: JSON.stringify(null), updatedAt: ts, syncStatus: 'synced' })
        .where(eq(attributeValues.id, r.valueId as any));
      const payload = attributeValuePayload({
        id: String(current[0].id),
        entityId: String(current[0].entityId),
        attributeDefId: String(current[0].attributeDefId),
        valueJson: JSON.stringify(null),
        createdAt: Number(current[0].createdAt),
        updatedAt: ts,
        deletedAt: current[0].deletedAt == null ? null : Number(current[0].deletedAt),
        syncStatus: 'synced',
      });
      await insertChangeLog(SyncTableName.AttributeValues, String(current[0].id), payload, actor);

      const ent = await db.select().from(entities).where(eq(entities.id, r.fromEntityId as any)).limit(1);
      if (ent[0]) {
        await db.update(entities).set({ updatedAt: ts, syncStatus: 'synced' }).where(eq(entities.id, r.fromEntityId as any));
        const ePayload = entityPayload({
          id: String(ent[0].id),
          typeId: String(ent[0].typeId),
          createdAt: Number(ent[0].createdAt),
          updatedAt: ts,
          deletedAt: ent[0].deletedAt == null ? null : Number(ent[0].deletedAt),
          syncStatus: 'synced',
        });
        await insertChangeLog(SyncTableName.Entities, String(ent[0].id), ePayload, actor);
      }
    }

    const del = await softDeleteEntity(actor, entityId);
    if (!del.ok) return { ok: false as const, error: del.error ?? 'delete failed' };
    // B3/R4b: снос EAV-триггеров убрал автоматический отзыв входа при удалении
    // карточки сотрудника (раньше триггер гасил users.deleted_at сам). Без этой
    // связки удаление карточки любым общим путём оставляло бы живой логин.
    // Отзыв терминален: восстановление карточки вход не возвращает.
    try {
      const ent = await db
        .select({ typeId: entities.typeId })
        .from(entities)
        .where(eq(entities.id, entityId as any))
        .limit(1);
      const typeCode =
        ent[0] == null
          ? null
          : await db
              .select({ code: entityTypes.code })
              .from(entityTypes)
              .where(eq(entityTypes.id, ent[0].typeId as any))
              .limit(1)
              .then((r) => (r[0] ? String(r[0].code) : null));
      if (typeCode === 'employee' && (await hasUsersRow(entityId))) {
        const revoked = await revokeAccount(entityId);
        if (!revoked.ok) return { ok: false as const, error: revoked.error };
      }
    } catch (e) {
      return { ok: false as const, error: `карточка удалена, отзыв входа не удался: ${String(e)}` };
    }
    return { ok: true as const, detached: rows.length };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
