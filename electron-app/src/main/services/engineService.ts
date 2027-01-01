import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNull, max } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  ENGINE_INTERNAL_NUMBER_CODE,
  ENGINE_INTERNAL_NUMBER_YEAR_CODE,
  DEFECT_NATURE_SEED_LABELS,
  ENGINE_INVENTORY_STAGE,
  RECLAMATION_DEFECT_NATURE,
  ENGINE_RESERVATION_CODE,
  REPAIR_HISTORY_OPERATION_TYPE,
  lastSheetEntry,
  latestScrapResolvedAt,
  isScrapResolvedFor,
  parseRepairHistoryMeta,
  repairHistoryFromOperations,
  EntityTypeCode,
  formatEngineReservationHolder,
  isEngineReservationLive,
  parseEngineReservation,
  STATUS_CODES,
  DEFAULT_CONTRACT_KIND,
  DEFAULT_CONTRACT_REPAIR_DAYS,
  PRIMARY_CONTRACT_SECTION_KEY,
  countdownStatus,
  compareStageRecency,
  effectiveRepairDays,
  isEngineDoneForCountdown,
  isEavFlagSet,
  arrivalPlacements,
  actDatesFromAnswers,
  actStageBest,
  actStageCodes,
  actStageEntries,
  engineInternalNumberDuplicateMessage,
  engineInternalNumberKey,
  formatEngineInternalNumber,
  formatEngineRmzNumber,
  isScrapEngine,
  isLegacyCrankcaseName,
  inventoryRowPartId,
  isScrapCriterionEngineUtil,
  isServiceStageCode,
  isFrozenEavAttr,
  type ScrapCriterionPartRef,
  isValidEngineInternalNumberYear,
  normalizeLookupCompact,
  parseContractSections,
  PRODUCT_CARD_PRODUCT_TYPES,
  resolveEngineCustomer,
  resolveEngineKind,
  shortContractSuffixLabel,
  searchLookupOptionsTiered,
  statusDateCode,
  resolveEngineTruthDates,
  type StatusCode,
  type EngineStageEntry,
} from '@matricarmz/shared';

import { attributeDefs, attributeValues, entities, entityTypes, erpContracts, erpCounterparties, erpEngineCards, erpEngineNumbers, erpProductCardNumbers, operations } from '../database/schema.js';
import { collectChunked } from '../utils/sqlChunks.js';
import { mergeStrictCardAttrs, readEngineCardStrict, strictRowToSnake, type EavCardAttr } from './engineCardsReplica.js';
import { listReclamationDefectNaturesFromQueue, loadEngineReclamationFactsMap } from './engineReclamationReplica.js';
import { readInventoryFlagRowsForOperations, readInventoryLinesVersions, type InventoryFlagRow } from './engineInventoryLinesReplica.js';
import { listEntitiesByType, listEntitiesByTypeWithAttrs } from './entityService.js';
import { loadScrapCriterionIndex } from './scrapCriterionService.js';
import { ensureRepairStageRow, listRepairStageRows, stageRank, syncCardDateStageRow } from './repairStageService.js';
import type {
  RepairHistorySourceRow,
  EngineDetails,
  EngineDuplicateCandidate,
  EngineDuplicateMatches,
  EngineInternalNumberDuplicate,
  EngineListItem,
  ActDates,
} from '@matricarmz/shared';

function nowMs() {
  return Date.now();
}

const DAY_MS = 86_400_000;

/**
 * Дата → ключ суток «yyyy-mm-dd», как ждёт `countdownStatus`. Геттеры локальные, а не
 * UTC-срез: `arrival_date` карточка пишет локальной полночью, и `toISOString()` сдвинул бы
 * дату поступления на сутки назад.
 */
function isoDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Заглушка обязательного слота `countdownStatus`: срок ремонта считается от даты поступления
 * двигателя и срока контракта, платежи слота в нём больше не участвуют (владелец 22.09.2026).
 * Правило отсчёта одно на проект — список его зовёт, а не повторяет арифметикой.
 */
const COUNTDOWN_SLOT_STUB = { id: '', sectionKey: PRIMARY_CONTRACT_SECTION_KEY, payments: [] };

async function getEngineTypeId(db: BetterSQLite3Database): Promise<string> {
  const rows = await db.select().from(entityTypes).where(eq(entityTypes.code, EntityTypeCode.Engine)).limit(1);
  if (!rows[0]) throw new Error('Не найден entity_type "engine". Запустите seed.');
  return rows[0].id;
}

export async function getEngineAttrDefs(db: BetterSQLite3Database): Promise<Record<string, string>> {
  const engineTypeId = await getEngineTypeId(db);
  const defs = await db.select().from(attributeDefs).where(eq(attributeDefs.entityTypeId, engineTypeId));
  const byCode: Record<string, string> = {};
  for (const d of defs) byCode[d.code] = d.id;
  return byCode;
}

async function getEntityTypeIdByCode(db: BetterSQLite3Database, code: string): Promise<string | null> {
  const rows = await db.select().from(entityTypes).where(eq(entityTypes.code, code)).limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Имена справочников: EAV плюс строгая реплика для договоров и контрагентов.
 *
 * Ядро договоров и контрагентов живёт в строгих таблицах (`erp_contracts`,
 * `erp_counterparties`), EAV заморожен — поэтому у карточки, заведённой через строгую
 * дверь, EAV-названия нет вовсе. Раньше карта отдавала вместо имени id, и в
 * производственной программе вместо контрагента печатался UUID (29.12.2026, клиент
 * sapegin). Теперь строгая реплика главнее EAV, а идентификатор именем не отдаётся:
 * имени нет — подписи нет.
 *
 * Запись в карте остаётся и без имени (пустая строка): по `has()` снаружи решается,
 * существует ли справочник вообще, и это нельзя ломать сменой семантики.
 */
export async function getDisplayNameMap(db: BetterSQLite3Database, typeCode: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  // Договоры и контрагенты — именем не отдаём id (это и есть дефект: в ПП вместо
  // контрагента печатался UUID). Остальным справочникам поведение не меняем — там
  // вызывающий проверяет «найдено или нет», и пустая подпись вместо id заблокировала бы
  // импорт (например, марку без EAV-имени).
  const idAsNameFallback = typeCode !== EntityTypeCode.Customer && typeCode !== EntityTypeCode.Contract;
  const typeId = await getEntityTypeIdByCode(db, typeCode);
  if (typeId) {
    const items = await listEntitiesByType(db, typeId);
    for (const item of items) {
      const name = String(item.displayName ?? '').trim();
      out.set(String(item.id), name || (idAsNameFallback ? String(item.id) : ''));
    }
  }
  if (typeCode === EntityTypeCode.Customer) {
    const rows = await db
      .select({ id: erpCounterparties.id, name: erpCounterparties.name })
      .from(erpCounterparties)
      .where(isNull(erpCounterparties.deletedAt));
    for (const row of rows) {
      const name = String(row.name ?? '').trim();
      if (name) out.set(String(row.id), name);
    }
  } else if (typeCode === EntityTypeCode.Contract) {
    const rows = await db
      .select({ id: erpContracts.id, number: erpContracts.number, internalNumber: erpContracts.internalNumber })
      .from(erpContracts)
      .where(isNull(erpContracts.deletedAt));
    for (const row of rows) {
      // Основной номер — первым: внутренним номером договор называть нельзя (та же
      // ошибка, что была в подписи поля выбора договора).
      const name = String(row.number ?? '').trim() || String(row.internalNumber ?? '').trim();
      if (name) out.set(String(row.id), name);
    }
  }
  return out;
}

async function getContractSignedAtMap(db: BetterSQLite3Database): Promise<Map<string, number>> {
  const typeId = await getEntityTypeIdByCode(db, EntityTypeCode.Contract);
  if (!typeId) return new Map();

  const contractRows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.typeId, typeId), isNull(entities.deletedAt)))
    .limit(20_000);
  const contractIds = contractRows.map((row) => String(row.id)).filter(Boolean);
  if (contractIds.length === 0) return new Map();

  const contractDefs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const contractSectionsDefId = contractDefs.find((row) => String(row.code) === 'contract_sections')?.id ?? null;
  const contractDateDefId = contractDefs.find((row) => String(row.code) === 'date')?.id ?? null;
  const defIds = [contractSectionsDefId, contractDateDefId].filter(Boolean) as string[];
  if (defIds.length === 0) return new Map();

  const valueRows = await db
    .select({
      entityId: attributeValues.entityId,
      attributeDefId: attributeValues.attributeDefId,
      valueJson: attributeValues.valueJson,
    })
    .from(attributeValues)
    .where(
      and(
        inArray(attributeValues.entityId, contractIds),
        inArray(attributeValues.attributeDefId, defIds),
        isNull(attributeValues.deletedAt),
      ),
    )
    .limit(200_000);

  const valuesByContract = new Map<string, Map<string, string | null>>();
  for (const row of valueRows) {
    const entityId = String(row.entityId);
    let map = valuesByContract.get(entityId);
    if (!map) {
      map = new Map<string, string | null>();
      valuesByContract.set(entityId, map);
    }
    map.set(String(row.attributeDefId), row.valueJson == null ? null : String(row.valueJson));
  }

  const out = new Map<string, number>();
  for (const contractId of contractIds) {
    const values = valuesByContract.get(contractId) ?? new Map<string, string | null>();
    let signedAt: number | null = null;

    if (contractSectionsDefId) {
      const sectionsRawValue = values.get(contractSectionsDefId);
      if (sectionsRawValue != null) {
        const sectionsRaw = safeJsonParse(sectionsRawValue);
        const sections = parseContractSections({ contract_sections: sectionsRaw });
        const fromSections = sections.primary.signedAt;
        if (typeof fromSections === 'number' && Number.isFinite(fromSections)) signedAt = fromSections;
      }
    }

    if (signedAt == null && contractDateDefId) {
      const dateRawValue = values.get(contractDateDefId);
      const dateRaw = dateRawValue != null ? safeJsonParse(dateRawValue) : null;
      const parsed = typeof dateRaw === 'number' ? dateRaw : dateRaw != null ? Number(dateRaw) : null;
      if (typeof parsed === 'number' && Number.isFinite(parsed)) signedAt = parsed;
    }

    if (signedAt != null) out.set(contractId, signedAt);
  }

  return out;
}

/**
 * Договор → его заказчик. Основной раздел (`contract_sections`), при пустом — легаси-атрибут
 * `customer_id` самого договора. Нужна списку двигателей: заказчик двигателя считается из
 * договора (`resolveEngineCustomer`), а не берётся из карточки — иначе перецепка двигателя на
 * другой договор не меняет ни колонку «Контрагент», ни отбор по нему.
 */
export async function getContractCustomerMap(db: BetterSQLite3Database): Promise<Map<string, string>> {
  const out = await getContractCustomerMapFromEav(db);
  // Строгая реплика главнее EAV: у договора, заведённого через строгую дверь, в EAV нет
  // ни секций, ни заказчика — и заказчик двигателя не считался вовсе (29.12.2026).
  const strictRows = await db
    .select({ id: erpContracts.id, customerId: erpContracts.customerId, sectionsJson: erpContracts.sectionsJson })
    .from(erpContracts)
    .where(isNull(erpContracts.deletedAt));
  for (const row of strictRows) {
    let customerId = '';
    if (row.sectionsJson) {
      const sections = parseContractSections({ contract_sections: safeJsonParse(String(row.sectionsJson)) });
      customerId = String(sections.primary.customerId ?? '').trim();
    }
    if (!customerId) customerId = String(row.customerId ?? '').trim();
    if (customerId) out.set(String(row.id), customerId);
  }
  return out;
}

async function getContractCustomerMapFromEav(db: BetterSQLite3Database): Promise<Map<string, string>> {
  const typeId = await getEntityTypeIdByCode(db, EntityTypeCode.Contract);
  if (!typeId) return new Map();

  const contractRows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.typeId, typeId), isNull(entities.deletedAt)))
    .limit(20_000);
  const contractIds = contractRows.map((row) => String(row.id)).filter(Boolean);
  if (contractIds.length === 0) return new Map();

  const contractDefs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const sectionsDefId = contractDefs.find((row) => String(row.code) === 'contract_sections')?.id ?? null;
  const customerDefId = contractDefs.find((row) => String(row.code) === 'customer_id')?.id ?? null;
  const defIds = [sectionsDefId, customerDefId].filter(Boolean) as string[];
  if (defIds.length === 0) return new Map();

  const valueRows = await db
    .select({
      entityId: attributeValues.entityId,
      attributeDefId: attributeValues.attributeDefId,
      valueJson: attributeValues.valueJson,
    })
    .from(attributeValues)
    .where(
      and(
        inArray(attributeValues.entityId, contractIds),
        inArray(attributeValues.attributeDefId, defIds),
        isNull(attributeValues.deletedAt),
      ),
    )
    .limit(200_000);

  const valuesByContract = new Map<string, Map<string, string | null>>();
  for (const row of valueRows) {
    const entityId = String(row.entityId);
    let map = valuesByContract.get(entityId);
    if (!map) {
      map = new Map<string, string | null>();
      valuesByContract.set(entityId, map);
    }
    map.set(String(row.attributeDefId), row.valueJson == null ? null : String(row.valueJson));
  }

  const out = new Map<string, string>();
  for (const contractId of contractIds) {
    const values = valuesByContract.get(contractId) ?? new Map<string, string | null>();
    let customerId = '';

    if (sectionsDefId) {
      const raw = values.get(sectionsDefId);
      if (raw != null) {
        const sections = parseContractSections({ contract_sections: safeJsonParse(raw) });
        customerId = String(sections.primary.customerId ?? '').trim();
      }
    }
    if (!customerId && customerDefId) {
      const raw = values.get(customerDefId);
      if (raw != null) customerId = String(safeStringFromJson(raw) ?? '').trim();
    }

    if (customerId) out.set(contractId, customerId);
  }

  return out;
}

/**
 * Договор → срок ремонта в днях (`effectiveRepairDays`): по нему список считает крайний день
 * ремонта каждого двигателя. ОДНИМ запросом на все договоры, а не по договору на двигатель:
 * список строится в том числе на каждую букву в поиске (см. кэш актов выше). Список сущностей
 * не читаем — строки значений `contract_sections` и так есть только у договоров.
 */
async function getContractRepairDaysMap(db: BetterSQLite3Database): Promise<Map<string, number>> {
  const typeId = await getEntityTypeIdByCode(db, EntityTypeCode.Contract);
  if (!typeId) return new Map();

  const contractDefs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const sectionsDefId = contractDefs.find((row) => String(row.code) === 'contract_sections')?.id ?? null;
  if (!sectionsDefId) return new Map();

  const valueRows = await db
    .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(eq(attributeValues.attributeDefId, sectionsDefId), isNull(attributeValues.deletedAt)))
    .limit(200_000);

  const out = new Map<string, number>();
  for (const row of valueRows) {
    const raw = row.valueJson == null ? null : safeJsonParse(String(row.valueJson));
    out.set(String(row.entityId), effectiveRepairDays(parseContractSections({ contract_sections: raw })));
  }
  return out;
}

/**
 * Вид договора (`contract_sections.primary.kind`) — ОДНИМ запросом на все договоры.
 * Считает `listEngines`: вид двигателя берётся из договора прежде всего (общее правило
 * `resolveEngineKind`), а сам вид договора из строки списка не видно — он лежит в
 * секциях договора, и каждый потребитель добирал бы его сам.
 *
 * Договора без секций в карте нет: у них вид считается умолчанием (ГОЗ) — ровно так же,
 * как в списке договоров (`contractListFacets`).
 */
async function getContractKindMap(db: BetterSQLite3Database): Promise<Map<string, string>> {
  const typeId = await getEntityTypeIdByCode(db, EntityTypeCode.Contract);
  if (!typeId) return new Map();

  const contractDefs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const sectionsDefId = contractDefs.find((row) => String(row.code) === 'contract_sections')?.id ?? null;
  if (!sectionsDefId) return new Map();

  const valueRows = await db
    .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(eq(attributeValues.attributeDefId, sectionsDefId), isNull(attributeValues.deletedAt)))
    .limit(200_000);

  const out = new Map<string, string>();
  for (const row of valueRows) {
    const raw = row.valueJson == null ? null : safeJsonParse(String(row.valueJson));
    out.set(String(row.entityId), parseContractSections({ contract_sections: raw }).primary.kind);
  }
  return out;
}

/**
 * Вид ОДНОГО договора — для гейта заведения карточки двигателя (промты КАРМАНА #36/#37).
 *
 * Правила ровно как у `getContractKindMap` (списка), только для одного договора:
 * договора нет — вида нет (`null`); договор есть, но секций у него нет — вид по умолчанию
 * (ГОЗ), как и в списке договоров; секции есть — вид из них.
 */
export async function getContractKindById(db: BetterSQLite3Database, contractId: string): Promise<string | null> {
  const id = String(contractId ?? '').trim();
  if (!id) return null;
  const typeId = await getEntityTypeIdByCode(db, EntityTypeCode.Contract);
  if (!typeId) return null;
  const contract = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, id), eq(entities.typeId, typeId), isNull(entities.deletedAt)))
    .limit(1);
  if (!contract[0]) return null;
  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const sectionsDefId = defs.find((row) => String(row.code) === 'contract_sections')?.id ?? null;
  if (!sectionsDefId) return DEFAULT_CONTRACT_KIND;
  const values = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, id),
        eq(attributeValues.attributeDefId, sectionsDefId),
        isNull(attributeValues.deletedAt),
      ),
    )
    .limit(1);
  const row = values[0];
  if (!row) return DEFAULT_CONTRACT_KIND;
  const raw = row.valueJson == null ? null : safeJsonParse(String(row.valueJson));
  return parseContractSections({ contract_sections: raw }).primary.kind;
}

/**
 * Заведена ли уже сущность двигателя. Deferred-create (двигатель появляется на первой
 * реальной записи) — по этой проверке дверь отличает «новый двигатель» от «правки
 * старой карточки»: строгость гейта вида нужна только при заведении, иначе программа
 * была бы непригодна для карточек, заведённых до появления вида.
 */
export async function engineEntityExists(db: BetterSQLite3Database, engineId: string): Promise<boolean> {
  const id = String(engineId ?? '').trim();
  if (!id) return false;
  const rows = await db.select({ id: entities.id }).from(entities).where(eq(entities.id, id)).limit(1);
  return Boolean(rows[0]);
}

/**
 * Ручной вид двигателя по умолчанию для заказчика — из реплики `erp_counterparties`
 * (третий источник приоритета: договор → карточка двигателя → контрагент).
 * Одним запросом на всех заказчиков: список двигателей спрашивает вид у каждой строки.
 */
async function getCounterpartyKindMap(db: BetterSQLite3Database): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: erpCounterparties.id, engineKind: erpCounterparties.engineKind })
    .from(erpCounterparties)
    .where(isNull(erpCounterparties.deletedAt))
    .limit(20_000);
  const out = new Map<string, string>();
  for (const row of rows) {
    const kind = String(row.engineKind ?? '').trim();
    if (kind) out.set(String(row.id), kind);
  }
  return out;
}

function safeNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function toNonNegativeInteger(value: unknown): number | null {
  const n = safeNumber(value);
  if (n == null) return null;
  const next = Math.floor(n);
  return next >= 0 ? next : null;
}

// D-#9: авто-брак двигателя — деталь-картер ушла в утиль (scrap_qty>0) в списке деталей.
// Историческое правило: имя картера узнаём по вхождению «картер» (без регистра) в
// part_name строки. С 02.11.2026 критерий утиля задаётся МЕТКОЙ НА ДЕТАЛИ
// (`scrap_criterion` на карточке детали, решение владельца): «Блок цилиндров» в утиле
// уводит двигатель в утиль так же, как картер. Источник — стадия `engine_inventory`
// (таблица engine_inventory_items): checklist-unify (migrateChecklistToEngineInventory)
// объединил defect+completeness в неё и soft-delete'нул прежние defect-акты, поэтому
// читать надо именно её, иначе флаг всегда пуст (G: метка не снималась — читался
// опустевший defect-акт, а карточка пишет engine_inventory).
type EngineInventoryFlags = {
  /** Детали, ушедшие в утиль по акту: по ним узнаём критерий утиля двигателя. */
  scrapParts: ScrapCriterionPartRef[];
  /** Старое правило D-#9: в утиль ушла деталь с «картер» в имени. */
  crankcaseScrapped: boolean;
  actStarted: boolean;
  defectStarted: boolean;
  /** Дата осмотра из акта комплектности — ею датируется этап «Комплектовка сделана». */
  completenessInspectionAt: number | null;
  /** Даты акта для вывода этапов (унификация актов, 10.10.2026) — читаются тем же проходом. */
  actDates: ActDates;
};

function inventoryRowsOf(payload: unknown): Array<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object') return [];
  const answers = (payload as Record<string, unknown>).answers;
  if (!answers || typeof answers !== 'object') return [];

  const inventoryItems = (answers as Record<string, unknown>).engine_inventory_items;
  if (!inventoryItems || typeof inventoryItems !== 'object') return [];
  const inventoryItemsObj = inventoryItems as { kind?: unknown; rows?: unknown[] };
  if (inventoryItemsObj.kind !== 'table') return [];
  if (!Array.isArray(inventoryItemsObj.rows)) return [];
  return inventoryItemsObj.rows.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
}

/** Дата осмотра из ответов листа: только настоящее положительное число, иначе «нет даты». */
function completenessInspectionAtOf(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const answers = (payload as Record<string, unknown>).answers;
  if (!answers || typeof answers !== 'object') return null;
  const a = (answers as Record<string, unknown>).completeness_inspection_date as { kind?: unknown; value?: unknown } | undefined;
  if (!a || a.kind !== 'date') return null;
  // Именно число, а не всё, что к нему приводится: числовая строка в поле даты — признак
  // чужой записи, и молча принимать её значило бы датировать этап по мусору.
  if (typeof a.value !== 'number') return null;
  return Number.isFinite(a.value) && a.value > 0 ? a.value : null;
}

function isPresentValue(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

/** Ровно те поля строки, по которым считаются флаги: см. `InventoryFlagRow`. */
function flagRowsFromPayloadRows(rows: ReadonlyArray<Record<string, unknown>>): InventoryFlagRow[] {
  return rows.map((r) => ({
    partId: inventoryRowPartId(r),
    partName: r.part_name,
    present: r.present,
    scrapQty: r.scrap_qty,
    replaceQty: r.replace_qty,
  }));
}

/**
 * Флаги акта по строкам списка. Строки приходят либо из реплики (пять колонок), либо из
 * `meta_json` — форма одна, поэтому правила читаются в одном месте и не расходятся между
 * источниками (см. `readInventoryFlagRowsForOperations`).
 */
function flagsFromInventoryRows(payload: unknown, rows: ReadonlyArray<InventoryFlagRow>): EngineInventoryFlags {
  const completenessInspectionAt = completenessInspectionAtOf(payload);
  const scrapParts: ScrapCriterionPartRef[] = [];
  let crankcaseScrapped = false;
  let actStarted = false;
  let defectStarted = false;
  for (const row of rows) {
    // Акт комплектности «заполнен», как только хотя бы одна деталь отмечена «на месте»
    // (решение владельца 2026-07-15): работник начал заполнять акт.
    if (!actStarted && isPresentValue(row.present)) actStarted = true;
    // Акт дефектовки «заполнен» по первому же вердикту о детали — утиль или замена.
    // «На месте» тут не считается: это приёмка, дефектовку по ней ещё не делали.
    if (!defectStarted) {
      const scrapQty = toNonNegativeInteger(row.scrapQty) ?? 0;
      const replaceQty = toNonNegativeInteger(row.replaceQty) ?? 0;
      if (scrapQty > 0 || replaceQty > 0) defectStarted = true;
    }
    const scrapQty = toNonNegativeInteger(row.scrapQty);
    if (scrapQty != null && scrapQty > 0) {
      // Деталь ушла в утиль: она и есть кандидат на признак «двигатель утильный».
      // Список деталей нужен целиком — по нему решается, уводит ли эта деталь
      // двигатель в утиль (метка на карточке детали) или это обычный утиль.
      const partId = String(row.partId ?? '').trim();
      const partName = String(row.partName ?? '').trim();
      // Строка без названия и без id (агрегат акта из реплики) деталью не является:
      // в признак утиля она не идёт — иначе реплика и meta_json разошлись бы.
      if (partId || partName) scrapParts.push({ partId: partId || null, partName: partName || null });
      if (!crankcaseScrapped && isLegacyCrankcaseName(partName)) crankcaseScrapped = true;
    }
  }
  const answers = payload && typeof payload === 'object' ? (payload as { answers?: unknown }).answers : null;
  return {
    scrapParts,
    crankcaseScrapped,
    actStarted,
    defectStarted,
    completenessInspectionAt,
    actDates: actDatesFromAnswers(answers),
  };
}

export function computeEngineInventoryFlags(payload: unknown): EngineInventoryFlags {
  return flagsFromInventoryRows(payload, flagRowsFromPayloadRows(inventoryRowsOf(payload)));
}

/** Флаги по строкам из реплики: тот же расчёт, источник строк — строгая таблица. */
export function computeEngineInventoryFlagsFromRows(payload: unknown, rows: ReadonlyArray<InventoryFlagRow>): EngineInventoryFlags {
  return flagsFromInventoryRows(payload, rows);
}

/**
 * Разобранные флаги последнего акта, ключ — id строки акта, версия — её `updated_at`.
 *
 * Акты дефектовки — самые тяжёлые записи в базе (на проде 2026-07: 2086 строк, 79 МБ `meta_json`
 * при 96 МБ всей таблицы). Разбор всех актов занимает ~1.2 с синхронной работы, а карта строится
 * на каждый вызов `listEngines` — в том числе из списка нарядов, то есть на каждую букву в поиске.
 * Флаги зависят только от содержимого акта, поэтому разбор кэшируется до следующей правки строки.
 */
const inventoryFlagsCache = new Map<string, { version: string; flags: EngineInventoryFlags }>();

/**
 * Флаги строятся по ПОСЛЕДНЕМУ акту каждого двигателя, поэтому `meta_json` остальных читать не за чем.
 * Сначала берём «головы» строк (id + updated_at, без blob), выбираем нужные, и только по ним лезем
 * за содержимым — и то лишь если акт изменился с прошлого раза. E3: версия кэша включает и
 * строки таблицы (`count:maxUpdatedAt` живых строк листа) — строки меняются, не трогая
 * `operations.updated_at`, и ключ по одному штампу листа после E3 врал бы.
 */
async function getEngineInventoryFlagsMap(
  db: BetterSQLite3Database,
  engineIds: string[],
  opts?: { onPhase?: (phase: string, ms: number) => void },
): Promise<Map<string, EngineInventoryFlags>> {
  const result = new Map<string, EngineInventoryFlags>();
  if (engineIds.length === 0) return result;

  // Под-фазы нужны потому, что `maps.inventoryFlags` на проде стоит от 0.6 до 23 с —
  // без разбивки не видно, что из четырёх дешёвых шагов оказался дорогим (29.10.2026).
  let markAt = Date.now();
  const mark = (phase: string) => {
    const now = Date.now();
    try {
      opts?.onPhase?.(`maps.inventoryFlags.${phase}`, Math.max(0, now - markAt));
    } catch {
      // ignore
    }
    markAt = now;
  };

  // engineIds на проде ~1600 — чанкуем под 999-парамный кап Android SQLite. Per-engine
  // порядок «новые первыми» сохраняется: все акты одного двигателя живут в одном чанке.
  const heads = await collectChunked(engineIds, (idsChunk) =>
    db
      .select({ id: operations.id, engineEntityId: operations.engineEntityId, updatedAt: operations.updatedAt })
      .from(operations)
      .where(
        and(
          inArray(operations.engineEntityId, idsChunk),
          eq(operations.operationType, ENGINE_INVENTORY_STAGE),
          isNull(operations.deletedAt),
        ),
      )
      .orderBy(desc(operations.updatedAt)),
  );
  mark('heads');

  const seen = new Set<string>();
  const stale: Array<{ id: string; engineId: string; updatedAt: number }> = [];
  for (const head of heads) {
    const engineId = String(head.engineEntityId ?? '').trim();
    if (!engineId || seen.has(engineId)) continue;
    seen.add(engineId);
    const id = String(head.id);
    const updatedAt = Number(head.updatedAt ?? 0);
    stale.push({ id, engineId, updatedAt });
  }

  if (stale.length > 0) {
    // Версия строк — одним батчем по всем головам, до чтения тел: чей ключ сошёлся —
    // тот свежий, тела не читаем. Покрывающий индекс (operation_id, deleted_at, updated_at)
    // держит этот шаг на 0.1 с вместо 0.8 с: замер 29.10.2026, 382 тыс. строк линий.
    const versions = await readInventoryLinesVersions(
      db,
      stale.map((s) => s.id),
    );
    mark('versions');
    const versionOf = (id: string, updatedAt: number) => {
      const v = versions.get(id);
      return `${updatedAt}:${v ? `${v.count}:${v.maxUpdatedAt}` : 'x'}`;
    };
    const fresh = stale.filter((s) => {
      const hit = inventoryFlagsCache.get(s.id);
      if (hit && hit.version === versionOf(s.id, s.updatedAt)) {
        result.set(s.engineId, hit.flags);
        return false;
      }
      return true;
    });
    mark('cache');

    if (fresh.length > 0) {
      const bodies = await collectChunked(fresh.map((s) => s.id), (idsChunk) =>
        db
          .select({ id: operations.id, metaJson: operations.metaJson })
          .from(operations)
          .where(inArray(operations.id, idsChunk)),
      );
      const metaById = new Map(bodies.map((b) => [String(b.id), b.metaJson == null ? null : String(b.metaJson)]));
      const payloadById = new Map(fresh.map((s) => [s.id, safeJsonParse(metaById.get(s.id) ?? '')]));
      mark('bodies');
      // E2.2: строки списка — из реплики строгой таблицы, где она знает лист. Флаги считает
      // свёртка по акту (агрегат + имена утильных деталей), поэтому под-фазы `rows.agg` и
      // `rows.crank` остаются в логе: по ним видно, что чтение строк перестало быть остатком.
      const rowsById = await readInventoryFlagRowsForOperations(
        db,
        fresh.map((s) => ({ id: s.id, payload: payloadById.get(s.id) })),
        { onPhase: (phase) => mark(`rows.${phase}`) },
      );
      for (const item of fresh) {
        const flags = computeEngineInventoryFlagsFromRows(payloadById.get(item.id), rowsById.get(item.id) ?? []);
        inventoryFlagsCache.set(item.id, { version: versionOf(item.id, item.updatedAt), flags });
        result.set(item.engineId, flags);
      }
      mark('compute');
    }
  }

  // Кэш живёт весь сеанс: подрезаем, когда актов стало заметно больше, чем двигателей в выборке —
  // иначе удалённые/пересозданные акты копились бы вечно.
  if (inventoryFlagsCache.size > heads.length + 512) inventoryFlagsCache.clear();

  return result;
}

export async function warmEngineListCaches(db: BetterSQLite3Database): Promise<void> {
  const engineTypeId = await getEngineTypeId(db);
  const engineIds = (
    await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.typeId, engineTypeId), isNull(entities.deletedAt)))
  ).map((r) => r.id);
  if (engineIds.length === 0) return;
  await getEngineInventoryFlagsMap(db, engineIds);
  await getEngineRepairHistoryMap(db, engineIds);
}

export type EngineRepairHistorySummary = {
  lastAction: string;
  lastAt: number | null;
  workshopId: string;
  /** Снимок имени цеха из той же записи истории (fallback, когда справочник недоступен). */
  workshopName?: string;
  lastSheetNode: string;
  lastSheetAt: number | null;
  lastSheetTypeCode: string;
  /** Все коды этапов двигателя по порядку линейки (ступень «История»). */
  stageCodes: string[];
  /** Дата последнего прохождения КАЖДОГО этапа: колонка «Дата этапа» при выбранном в фильтре. */
  stageDates?: Record<string, number>;
  /** B5: все прохождения этапов (повторы допустимы) для отчёта «История». */
  stageEntries?: EngineStageEntry[];
  lastStageCode: string;
  lastStageName: string;
  lastStageAt: number | null;
  /** Проход последнего этапа; нет — первый (возвраты в отчёте считаются отдельной строкой). */
  lastStagePass?: number;
  /**
   * Момент последнего снятия утиля («Картер отремонтирован/заменён», 10.10.2026):
   * след из истории гасит утильные источники того же или более раннего момента —
   * акт дефектовки не переписываем, история утиля остаётся в нём.
   */
  scrapResolvedAt?: number;
};

/**
 * Последнее событие истории ремонта по каждому двигателю — для ступеней списка «что с ним
 * происходило» и «в каком он цехе».
 *
 * Берём только строки истории и межцеховые передачи: остальные операции (акты, наряды,
 * движения склада) к этому вопросу отношения не имеют, а их у двигателя больше всего.
 */
// История ремонта — самая тяжёлая из карт списка (читает и разбирает meta_json всех
// операций истории), а меняется редко. Кэш версионируется по count+max(updated_at)
// строк истории: новое событие в истории → новый штамп → пересчёт; иначе пересчёт не нужен.
/**
 * Двигатели, утильные ПО ДЕТАЛЯМ: в списке их деталей есть деталь-критерий,
 * ушедшая в утиль (метка на карточке детали), и снятия утиля не было.
 *
 * Формула та же, что в списке двигателей (`isScrapCriterionEngineUtil`):
 * расходиться нельзя — иначе двигатель в списке утильный, а в гейте наряда
 * и в отчёте обычный.
 *
 * `defectDateByEngineId` — момент источника утиля (дата дефектовки). Без него
 * снятие считается побеждающим (как в `isScrapResolvedFor` при неизвестном
 * моменте источника): решение оператора молча игнорировать нельзя.
 */
export async function getScrapCriterionEngineMap(
  db: BetterSQLite3Database,
  engineIds: string[],
  opts?: { defectDateByEngineId?: ReadonlyMap<string, number | null> },
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  if (engineIds.length === 0) return result;
  try {
    const index = await loadScrapCriterionIndex(db);
    const flags = await getEngineInventoryFlagsMap(db, engineIds);
    const history = await getEngineRepairHistoryMap(db, engineIds);
    for (const engineId of engineIds) {
      const engineFlags = flags.get(engineId);
      if (!engineFlags) continue;
      const parts = engineFlags.scrapParts.map((part) => ({
        partId: index.nomenclatureToPart.get(String(part.partId ?? '')) ?? part.partId ?? null,
        partName: part.partName ?? null,
      }));
      const util = isScrapCriterionEngineUtil(parts, index.set, {
        scrapResolvedAt: history.get(engineId)?.scrapResolvedAt ?? null,
        sourceAt: opts?.defectDateByEngineId?.get(engineId) ?? null,
      });
      if (util) result.set(engineId, true);
    }
  } catch {
    // Признак по деталям — дополнение: нет таблиц (старая база, фикстура) — работаем как раньше.
  }
  return result;
}

let repairHistoryCache: { stamp: string; map: Map<string, EngineRepairHistorySummary> } | null = null;

/**
 * Дата дефектовки двигателя из карточки — момент источника утиля (ею же
 * датируется снятие утиля: «деталь отремонтировали раньше дефектовки» —
 * утиль стоит, «после» — снятие гасит).
 */
export function engineDefectDateFromAttrs(attrs: Record<string, unknown> | null | undefined): number | null {
  const raw = attrs?.['defect_date'];
  if (raw == null) return null;
  const parsed = typeof raw === 'number' ? raw : Number(safeJsonParse(String(raw)));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export async function getEngineRepairHistoryMap(
  db: BetterSQLite3Database,
  engineIds: string[],
): Promise<Map<string, EngineRepairHistorySummary>> {  const result = new Map<string, EngineRepairHistorySummary>();
  if (engineIds.length === 0) return result;

  const stampQuery = await db
    .select({ maxAt: max(operations.updatedAt), n: count() })
    .from(operations)
    .where(
      and(
        inArray(operations.operationType, [REPAIR_HISTORY_OPERATION_TYPE, 'workshop_transfer']),
        isNull(operations.deletedAt),
      ),
    );
  const stamp = `${stampQuery[0]?.maxAt ?? 0}:${stampQuery[0]?.n ?? 0}`;
  if (repairHistoryCache && repairHistoryCache.stamp === stamp) {
    for (const [k, v] of repairHistoryCache.map) result.set(k, v);
    return result;
  }

  const rows = await collectChunked(engineIds, (idsChunk) =>
    db
      .select({
        id: operations.id,
        engineEntityId: operations.engineEntityId,
        operationType: operations.operationType,
        note: operations.note,
        performedAt: operations.performedAt,
        performedBy: operations.performedBy,
        metaJson: operations.metaJson,
        createdAt: operations.createdAt,
        updatedAt: operations.updatedAt,
      })
      .from(operations)
      .where(
        and(
          inArray(operations.engineEntityId, idsChunk),
          inArray(operations.operationType, [REPAIR_HISTORY_OPERATION_TYPE, 'workshop_transfer']),
          isNull(operations.deletedAt),
        ),
      ),
  );

  const byEngine = new Map<string, RepairHistorySourceRow[]>();
  for (const row of rows) {
    const engineId = String(row.engineEntityId ?? '').trim();
    if (!engineId) continue;
    const bucket = byEngine.get(engineId) ?? [];
    bucket.push({
      id: String(row.id),
      operationType: String(row.operationType ?? ''),
      note: row.note == null ? null : String(row.note),
      performedAt: row.performedAt == null ? null : Number(row.performedAt),
      performedBy: row.performedBy == null ? null : String(row.performedBy),
      metaJson: row.metaJson == null ? null : String(row.metaJson),
      createdAt: Number(row.createdAt ?? 0),
      updatedAt: Number(row.updatedAt ?? 0),
    });
    byEngine.set(engineId, bucket);
  }

  for (const [engineId, bucket] of byEngine) {
    const entries = repairHistoryFromOperations(bucket);
    const last = entries[0];
    if (!last) continue;
    const sheet = lastSheetEntry(entries);
    // Снятие утиля: максимум моментов событий (atMs), а не момент записи — запись
    // задним числом не должна «побеждать» утиль, внесённый позже по факту.
    const scrapResolvedAt = latestScrapResolvedAt(
      bucket.map((r) => {
        const resolved = parseRepairHistoryMeta(r.metaJson)?.scrapResolved;
        return resolved ? { scrapResolved: resolved } : null;
      }),
    );
    // Все пройденные этапы по порядку линейки: ступени «История» нужен факт прохождения,
    // а не только последний (двигатель, дошедший до обкатки и вернувшийся на сборку, прошёл
    // оба). Порядок — по приоритету этапа, повторы кода схлопываются.
    // Рядом — дата последнего прохождения каждого этапа: колонка «Дата этапа» показывает,
    // КОГДА двигатель прошёл именно выбранный в фильтре этап (решение владельца 12.10.2026).
    const seenCodes = new Set<string>();
    const stageCodes: string[] = [];
    const stageDates: Record<string, number> = {};
    for (const entry of entries) {
      if (entry.entryType !== 'stage' || !entry.stage) continue;
      const code = String(entry.stage.code ?? '').trim().toLowerCase();
      if (!code || seenCodes.has(code)) continue;
      seenCodes.add(code);
      stageCodes.push(code);
    }
    for (const entry of entries) {
      if (entry.entryType !== 'stage' || !entry.stage) continue;
      const code = String(entry.stage.code ?? '').trim().toLowerCase();
      if (!code || typeof entry.at !== 'number' || !Number.isFinite(entry.at) || entry.at <= 0) continue;
      const prev = stageDates[code];
      // Поздний признак — тот же смысл, что у «последнего этапа»: запись задним числом
      // (ручная дата) не должна побеждать фактически более поздний проход того же этапа.
      if (prev === undefined || entry.at > prev) stageDates[code] = entry.at;
    }
    stageCodes.sort((a, b) => stageRank(a) - stageRank(b));
    // Последний этап — одна правда с карточкой и отчётами (09.10.2026): день,
    // внутри дня — приоритет (`compareStageRecency`), при равенстве — старший проход.
    // Раньше здесь был голый max ms с приоритетом прохода — полночь ручной даты
    // проигрывала моменту нажатия того же дня, и фильтры видели другое «где».
    let best: { at: number; pass: number; code: string; name: string } | null = null;
    for (const entry of entries) {
      if (entry.entryType !== 'stage' || !entry.stage) continue;
      if (typeof entry.at !== 'number' || !Number.isFinite(entry.at) || entry.at <= 0) continue;
      // Служебная отметка (заведение карточки) — не этап ремонта: последним этапом
      // двигателя она быть не может, иначе колонка «Этап» в списке и отчётах
      // показывала бы «Создание карточки двигателя» вместо места двигателя
      // (решение владельца 02.11.2026).
      if (isServiceStageCode(entry.stage.code)) continue;
      const candidate = { at: entry.at, pass: entry.pass, code: entry.stage.code, name: entry.stage.name };
      if (
        best === null ||
        compareStageRecency({ code: candidate.code, at: candidate.at }, { code: best.code, at: best.at }) > 0 ||
        (compareStageRecency({ code: candidate.code, at: candidate.at }, { code: best.code, at: best.at }) === 0 &&
          candidate.pass > best.pass)
      ) {
        best = candidate;
      }
    }
    const stageAt = best?.at ?? 0;
    const stagePass = best?.pass ?? 0;
    const stageCode = best?.code ?? '';
    const stageName = best?.name ?? '';
    // Цех последнего события истории + снимок его имени: справочник цехов живёт на
    // сервере, а строка списка обязана читаться без него (тот же приём, что typeName).
    const wsEntry = entries.find((e) => e.workshopId) ?? null;
    result.set(engineId, {
      lastAction: last.action,
      lastAt: last.at,
      workshopId: wsEntry?.workshopId ?? '',
      ...(wsEntry?.workshopName ? { workshopName: wsEntry.workshopName } : {}),
      lastSheetNode: sheet?.sheet?.typeName ?? '',
      lastSheetAt: sheet?.at ?? null,
      lastSheetTypeCode: sheet?.sheet?.typeCode ?? '',
      stageCodes,
      ...(Object.keys(stageDates).length ? { stageDates } : {}),
      lastStageCode: stageCode,
      lastStageName: stageName,
      lastStageAt: stageAt > 0 ? stageAt : null,
      // Проход последнего этапа: ≥2 — возврат назад по линейке. Отчёту нужна отдельная
      // строка «Возвраты» (решение владельца 05.10.2026), а по коду и дате повторный
      // заход от обычного прохода не отличить.
      ...(stagePass > 1 ? { lastStagePass: stagePass } : {}),
      ...(scrapResolvedAt != null ? { scrapResolvedAt } : {}),
      // B5: все прохождения этапов для отчёта «История» — каждая запись = один проход.
      // Дубликаты кода допустимы (повторные заходы); каждая запись несёт свою дату и проход.
      // Служебный проход (заведение карточки) — не этап ремонта: в проходы не попадает
      // (решение владельца 02.11.2026).
      ...(entries
        .filter(
          (e) =>
            e.entryType === 'stage' &&
            e.stage &&
            typeof e.at === 'number' &&
            e.at > 0 &&
            !isServiceStageCode(String(e.stage!.code ?? '')),
        )
        .map((e) => ({
          code: String(e.stage!.code ?? '').trim().toLowerCase(),
          name: String(e.stage!.name ?? '').trim(),
          at: e.at,
          pass: e.pass ?? 1,
        })) satisfies EngineStageEntry[]
        ? { stageEntries: entries
            .filter(
              (e) =>
                e.entryType === 'stage' &&
                e.stage &&
                typeof e.at === 'number' &&
                e.at > 0 &&
                !isServiceStageCode(String(e.stage!.code ?? '')),
            )
            .map((e) => ({
              code: String(e.stage!.code ?? '').trim().toLowerCase(),
              name: String(e.stage!.name ?? '').trim(),
              at: e.at,
              pass: e.pass ?? 1,
            }))
        }
        : {}),
    });
  }
  repairHistoryCache = { stamp, map: new Map(result) };
  return result;
}

/**
 * Дата последней ЛЮБОЙ операции по каждому двигателю — «по этой карточке ещё работают».
 *
 * Тип операции здесь НЕ фильтруем, в отличие от `getEngineRepairHistoryMap`: акт комплектности
 * и дефектовка — такая же работа, а по типам истории ремонта двигатель со вчерашней дефектовкой
 * выглядел бы брошенным. Одним сгруппированным запросом на всю пачку: на проде ~2500 двигателей
 * и ~100k операций, и запрос на каждый двигатель список бы не пережил.
 */
async function getEngineLastActivityMap(
  db: BetterSQLite3Database,
  engineIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (engineIds.length === 0) return result;

  // Чанкуем под 999-парамный кап Android SQLite, как соседние карты; группировка внутри чанка
  // целая — каждый engineId попадает ровно в один чанк.
  const rows = await collectChunked(engineIds, (idsChunk) =>
    db
      .select({ engineEntityId: operations.engineEntityId, lastAt: max(operations.updatedAt) })
      .from(operations)
      .where(and(inArray(operations.engineEntityId, idsChunk), isNull(operations.deletedAt)))
      .groupBy(operations.engineEntityId),
  );

  for (const row of rows) {
    const engineId = String(row.engineEntityId ?? '').trim();
    const lastAt = Number(row.lastAt ?? 0);
    if (!engineId || !Number.isFinite(lastAt) || lastAt <= 0) continue;
    result.set(engineId, lastAt);
  }
  return result;
}

export type EngineLabel = {
  engineNumber: string;
  /** Сквозной номер карточки (`RMZ451`) — основной номер, только когда документного нет. */
  rmzCode: string;
  engineBrand: string;
  internalNumberFull: string;
  /** Краткое имя заказчика (`short_name`, иначе полное) — оно влезает в строку и на бумагу. */
  customerName: string;
  /** Полное имя заказчика — для подсказки: краткое годится смотреть, а не сверять. */
  customerFullName: string;
  /** Полный номер договора. */
  contractNumber: string;
  /** Короткая метка договора: «*239» либо «*239 / ДС 2» — по ней договор узнают в цеху. */
  contractShortLabel: string;
};

/**
 * Номер / марка / внутренний номер по горстке двигателей — без построения каталога.
 *
 * Списку нарядов эти три поля нужны только для сборочных нарядов, где построчные штампы
 * могли быть стрижены нормализацией. Раньше он звал за ними `listEngines`, а тот тянет всех
 * двигателей со всеми атрибутами и картой флагов дефектовки (79 МБ актов) — ради двух строк.
 */
export async function resolveEngineLabels(
  db: BetterSQLite3Database,
  engineIds: string[],
  opts: { withCounterparty?: boolean } = {},
): Promise<Map<string, EngineLabel>> {
  const out = new Map<string, EngineLabel>();
  const ids = [...new Set(engineIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (ids.length === 0) return out;

  const defs = await getEngineAttrDefs(db);
  const defIdByCode = new Map<string, string>();
  // Заказчик и договор читаются ТОЛЬКО по просьбе: они тянут за собой справочники
  // контрагентов и договоров, а списку нарядов (второй читатель) нужны три поля.
  const codes = ['engine_number', 'engine_brand', ENGINE_INTERNAL_NUMBER_CODE, ENGINE_INTERNAL_NUMBER_YEAR_CODE];
  if (opts.withCounterparty) codes.push('customer_id', 'contract_id', 'contract_section_number');
  for (const code of codes) {
    const defId = defs[code];
    if (defId) defIdByCode.set(defId, code);
  }
  if (defIdByCode.size === 0) return out;

  // Чанкуем под 999-парамный кап SQLite на планшете: этапов работ за год может быть
  // больше тысячи, и одним `IN` этот запрос там просто упал бы.
  const rows = await collectChunked(ids, (idsChunk) =>
    db
      .select({
        entityId: attributeValues.entityId,
        attributeDefId: attributeValues.attributeDefId,
        valueJson: attributeValues.valueJson,
      })
      .from(attributeValues)
      .where(
        and(
          inArray(attributeValues.entityId, idsChunk),
          inArray(attributeValues.attributeDefId, [...defIdByCode.keys()]),
          isNull(attributeValues.deletedAt),
        ),
      )
      .orderBy(asc(attributeValues.updatedAt)),
  );

  const byEntity = new Map<string, Record<string, string | undefined>>();
  for (const row of rows) {
    const code = defIdByCode.get(String(row.attributeDefId));
    if (!code) continue;
    const entityId = String(row.entityId);
    let bag = byEntity.get(entityId);
    if (!bag) {
      bag = {};
      byEntity.set(entityId, bag);
    }
    bag[code] = row.valueJson == null ? undefined : safeStringFromJson(String(row.valueJson));
  }

  // Справочники — один раз на вызов, и только если заказчика вообще спрашивали.
  const contractCustomerById = opts.withCounterparty ? await getContractCustomerMap(db) : new Map<string, string>();
  const contractNameById = opts.withCounterparty ? await getDisplayNameMap(db, EntityTypeCode.Contract) : new Map<string, string>();
  const customerNames = opts.withCounterparty ? await getCustomerNameMap(db) : new Map<string, { short: string; full: string }>();

  // Сквозной номер карточки: списки нарядов и этапов зовут двигатель этим номером, когда
  // документного нет. Читается тем же пакетным приёмом, что и в `listEngines`; реплики нет —
  // списки остаются на документных номерах.
  const rmzByEngineId = new Map<string, string>();
  const numberRows = await collectChunked(ids, (idsChunk) =>
    db
      .select({ id: erpEngineNumbers.id, seq: erpEngineNumbers.seq })
      .from(erpEngineNumbers)
      .where(inArray(erpEngineNumbers.id, idsChunk)),
  ).catch(() => [] as Array<{ id: unknown; seq: unknown }>);
  for (const row of numberRows) {
    const code = formatEngineRmzNumber(Number(row.seq));
    if (code) rmzByEngineId.set(String(row.id), code);
  }

  for (const [entityId, bag] of byEntity) {
    // Год читается ровно как в listEngines: невалидный отбрасывается, иначе номер напечатался бы «41/NaN».
    const yearRaw = bag[ENGINE_INTERNAL_NUMBER_YEAR_CODE];
    const year = yearRaw != null ? Number(yearRaw) : Number.NaN;
    // Заказчик двигателя считается ЕДИНЫМ правилом проекта: заказчик договора важнее
    // поля карточки (`resolveEngineCustomer`) — иначе в этапе работ и в отчётах он разный.
    const contractId = (bag['contract_id'] ?? '').trim();
    const customer = opts.withCounterparty
      ? resolveEngineCustomer({ contractId, customerId: (bag['customer_id'] ?? '').trim() }, contractCustomerById)
      : { id: '', source: 'none' as const };
    const names = customer.id ? customerNames.get(customer.id) : undefined;
    const contractNumber = contractId ? (contractNameById.get(contractId) ?? '') : '';
    out.set(entityId, {
      engineNumber: (bag['engine_number'] ?? '').trim(),
      rmzCode: rmzByEngineId.get(entityId) ?? '',
      engineBrand: (bag['engine_brand'] ?? '').trim(),
      internalNumberFull: formatEngineInternalNumber(
        bag[ENGINE_INTERNAL_NUMBER_CODE] ?? '',
        isValidEngineInternalNumberYear(year) ? year : undefined,
      ),
      customerName: names?.short ?? '',
      customerFullName: names?.full ?? '',
      contractNumber,
      contractShortLabel: contractNumber
        ? shortContractSuffixLabel(contractNumber, bag['contract_section_number'] ?? null)
        : '',
    });
  }

  return out;
}

/**
 * Признак «рекламационный» по горстке двигателей — одним пакетным чтением ОЧЕРЕДИ
 * заездов (`erp_engine_reclamations`, локальная реплика). Список этапов спрашивает его
 * у каждой строки, поэтому построчные `getEngineDetails` не годятся: это был бы запрос
 * на строку.
 *
 * Раньше признак читался из EAV-флага `reclamation_flag`, а тот поддерживался только
 * при сохранении карточки: «Сохранить очередь» писал очередь и больше ничего, и в
 * ведомостях рекламационных двигателей не было. Правило разбора — то же, что в
 * `listEngines` (см. `loadEngineReclamationFactsMap`).
 */
export async function getEngineReclamationFlags(
  db: BetterSQLite3Database,
  engineIds: readonly string[],
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const facts = await loadEngineReclamationFactsMap(db, engineIds);
  for (const [engineId, fact] of facts) out.set(engineId, fact.isReclamation);
  return out;
}

/**
 * Имена контрагентов: краткое и полное. Краткое (`short_name`) — то, чем контрагента
 * называют в наряде и в цеху; полное остаётся для подсказки и бумаги. Без краткого
 * возвращается полное — пустой ячейки быть не должно.
 */
async function getCustomerNameMap(db: BetterSQLite3Database): Promise<Map<string, { short: string; full: string }>> {
  const out = new Map<string, { short: string; full: string }>();
  const typeId = await getEntityTypeIdByCode(db, EntityTypeCode.Customer);
  if (typeId) {
    const rows = await listEntitiesByTypeWithAttrs(db, typeId);
    for (const row of rows) {
      const attrs = row.attributes ?? {};
      const full = String(attrs.name ?? '').trim();
      const short = String(attrs.short_name ?? '').trim() || full;
      if (short || full) out.set(String(row.id), { short, full: full || short });
    }
  }
  // Строгая реплика главнее EAV: у контрагента, заведённого через строгую дверь,
  // EAV-названия нет, и карточка двигателя показывала бы пустого заказчика.
  const strictRows = await db
    .select({ id: erpCounterparties.id, name: erpCounterparties.name, shortName: erpCounterparties.shortName })
    .from(erpCounterparties)
    .where(isNull(erpCounterparties.deletedAt));
  for (const row of strictRows) {
    const full = String(row.name ?? '').trim();
    const short = String(row.shortName ?? '').trim() || full;
    if (short || full) out.set(String(row.id), { short, full: full || short });
  }
  return out;
}

export async function listEngines(
  db: BetterSQLite3Database,
  opts?: { onPhase?: (phase: string, ms: number) => void },
): Promise<EngineListItem[]> {
  // Фазовые метки для замера engine:list на границе IPC (02.10.2026: весь парк
  // стабильно дольше 1.5 с, p50 2.3 с — а где именно, общий замер не говорит).
  let lastMark = Date.now();
  const mark = (phase: string) => {
    const now = Date.now();
    try {
      opts?.onPhase?.(phase, Math.max(0, now - lastMark));
    } catch {
      // ignore
    }
    lastMark = now;
  };
  const engineTypeId = await getEngineTypeId(db);
  const engines = await db
    .select()
    .from(entities)
    .where(and(eq(entities.typeId, engineTypeId), isNull(entities.deletedAt)));

  const defs = await getEngineAttrDefs(db);
  const numberDefId = defs['engine_number'];
  const internalNumberDefId = defs[ENGINE_INTERNAL_NUMBER_CODE];
  const internalNumberYearDefId = defs[ENGINE_INTERNAL_NUMBER_YEAR_CODE];
  const brandDefId = defs['engine_brand'];
  const brandIdDefId = defs['engine_brand_id'];
  const customerIdDefId = defs['customer_id'];
  const contractIdDefId = defs['contract_id'];
  const contractSectionDefId = defs['contract_section_number'];
  const arrivalDateDefId = defs['arrival_date'];
  const shippingDateDefId = defs['shipping_date'];
  const defectDateDefId = defs['defect_date'];
  const workshopIdDefId = defs['workshop_id'];
  const scrapReasonDefId = defs['scrap_reason'];
  const engineNoteDefId = defs['engine_note'];
  const statusDateDefIds = STATUS_CODES.map((c) => defs[statusDateCode(c)]).filter(Boolean) as string[];
  const attachmentsDefId = defs['attachments'];
  const repeatArrivalDefId = defs['repeat_arrival_flag'];
  const numberCollisionDefId = defs['number_collision_flag'];
  const reservationDefId = defs[ENGINE_RESERVATION_CODE];
  const statusDefIds = STATUS_CODES.map((c) => defs[c]).filter(Boolean) as string[];

  const mapsStartedAt = Date.now();
  const customerNameById = await getDisplayNameMap(db, EntityTypeCode.Customer);
  mark('maps.customerNames');
  const contractNameById = await getDisplayNameMap(db, EntityTypeCode.Contract);
  mark('maps.contractNames');
  const contractSignedAtById = await getContractSignedAtMap(db);
  mark('maps.contractSignedAt');
  const contractCustomerById = await getContractCustomerMap(db);
  mark('maps.contractCustomer');
  const contractRepairDaysById = await getContractRepairDaysMap(db);
  mark('maps.contractRepairDays');
  // Вид двигателя (ГОЗ / гражданский): договор → карточка → контрагент. Карты нужны
  // списку целиком — по строке их собирать было бы запросом на каждый двигатель.
  const contractKindById = await getContractKindMap(db);
  mark('maps.contractKind');
  const counterpartyKindById = await getCounterpartyKindMap(db);
  mark('maps.counterpartyKind');
  const engineIds = engines.map((e) => e.id);
  const inventoryFlagsByEngineId = await getEngineInventoryFlagsMap(db, engineIds, opts?.onPhase ? { onPhase: opts.onPhase } : undefined);
  mark('maps.inventoryFlags');
  // Набор деталей-критериев утиля (метка на карточке детали). Читается на каждый
  // сбор списка: смена метки видна сразу, без перезапуска клиента.
  const scrapCriterionIndex = await loadScrapCriterionIndex(db);
  mark('maps.scrapCriterion');
  const historyByEngineId = await getEngineRepairHistoryMap(db, engineIds);
  mark('maps.repairHistory');
  const lastActivityByEngineId = await getEngineLastActivityMap(db, engineIds);
  mark('maps.lastActivity');
  // Рекламация — из ОЧЕРЕДИ заездов (`erp_engine_reclamations`), а не из EAV-зеркала.
  // Зеркало поддерживалось только при сохранении карточки, поэтому «Сохранить очередь»
  // двигал очередь и ни одного отчёта: признак и даты рекламации в списке, отчётах
  // и ведомостях оставались прежними.
  const reclamationFactsByEngineId = await loadEngineReclamationFactsMap(db, engineIds);
  mark('maps.reclamations');
  try {
    opts?.onPhase?.('maps', Date.now() - mapsStartedAt);
  } catch {
    // ignore
  }
  lastMark = Date.now();
  const baseDefIds = [
    numberDefId,
    internalNumberDefId,
    internalNumberYearDefId,
    brandDefId,
    brandIdDefId,
    customerIdDefId,
    contractIdDefId,
    contractSectionDefId,
    arrivalDateDefId,
    shippingDateDefId,
    defectDateDefId,
    workshopIdDefId,
    scrapReasonDefId,
    engineNoteDefId,
    attachmentsDefId,
    repeatArrivalDefId,
    numberCollisionDefId,
    reservationDefId,
  ].filter(Boolean) as string[];
  const attrDefIds = [...new Set([...baseDefIds, ...statusDefIds, ...statusDateDefIds])];

  // Чанкуем engineIds (весь каталог, ~1600) под 999-парамный кап Android SQLite;
  // per-entity порядок цел — двигатель целиком в одном чанке.
  const valueRows =
    engineIds.length > 0 && attrDefIds.length > 0
      ? await collectChunked(engineIds, (idsChunk) =>
          db
            .select({
              entityId: attributeValues.entityId,
              attributeDefId: attributeValues.attributeDefId,
              valueJson: attributeValues.valueJson,
              updatedAt: attributeValues.updatedAt,
            })
            .from(attributeValues)
            .where(
              and(
                inArray(attributeValues.entityId, idsChunk),
                inArray(attributeValues.attributeDefId, attrDefIds),
                isNull(attributeValues.deletedAt),
              ),
            )
            // Oldest→newest so the per-(entity,def) map keeps the NEWEST value if stray
            // duplicate rows exist (defensive; setEntityAttribute now collapses them).
            .orderBy(asc(attributeValues.updatedAt)),
        )
      : [];

  mark('eavScan');
  const valuesByEntity = new Map<string, Map<string, { json: string | null; updatedAt: number }>>();
  for (const row of valueRows) {
    const entityId = String(row.entityId);
    let map = valuesByEntity.get(entityId);
    if (!map) {
      map = new Map<string, { json: string | null; updatedAt: number }>();
      valuesByEntity.set(entityId, map);
    }
    map.set(String(row.attributeDefId), {
      json: row.valueJson == null ? null : String(row.valueJson),
      updatedAt: Number(row.updatedAt ?? 0),
    });
  }

  // A3: строгая реплика поверх EAV одним батчем. Запись карточки (E3b) идёт только
  // в реплику — без этого новая карточка в списке пустая до синк-круга.
  const strictByEngineId = new Map<string, typeof erpEngineCards.$inferSelect>();
  if (engineIds.length > 0) {
    const strictRows = await collectChunked(engineIds, (idsChunk) =>
      db.select().from(erpEngineCards).where(inArray(erpEngineCards.id, idsChunk)),
    );
    for (const r of strictRows) strictByEngineId.set(String(r.id), r);
  }
  mark('strictCards');

  // Номер карточки ИЗДЕЛИЯ (`ИЗД12`): его тоже выдаёт сервер, и лежит он в РЕЕСТРЕ
  // (`erp_product_card_numbers`), а не в строке карточки — колонки `product_number` у
  // `erp_engine_cards` нет ⇒ берём по `product_id` (= id карточки), как RMZ-номер берётся
  // по id. Реестр нужен только для карточек-продуктов: у двигателя номера изделия не бывает.
  const productNumberByEngineId = new Map<string, string>();
  const productCardIds = [...strictByEngineId.values()]
    .filter((card) =>
      // Вид экземпляра — по доменному набору (`domain/productCard.ts`): product/part ⇒
      // карточка изделия, пусто или 'engine' ⇒ двигатель (номера изделия у него нет).
      PRODUCT_CARD_PRODUCT_TYPES.some((t) => t === String(card.productType ?? '')),
    )
    .map((card) => String(card.id));
  if (productCardIds.length > 0) {
    const productNumberRows = await collectChunked(productCardIds, (idsChunk) =>
      db
        .select({
          productId: erpProductCardNumbers.productId,
          productNumber: erpProductCardNumbers.productNumber,
        })
        .from(erpProductCardNumbers)
        .where(inArray(erpProductCardNumbers.productId, idsChunk))
        // Best-effort: в неполной схеме (тесты, старая сборка) таблицы реестра нет ⇒
        // номера изделия просто нет, это не ошибка чтения списка.
        .catch(() => [] as Array<{ productId: string | null; productNumber: string | null }>),
    );
    for (const r of productNumberRows) {
      const cardId = String(r.productId ?? '').trim();
      const code = String(r.productNumber ?? '').trim();
      if (cardId && code) productNumberByEngineId.set(cardId, code);
    }
  }
  mark('productNumbers');

  // Сквозной номер карточки: реплика `erp_engine_numbers` приезжает обычным pull, выдаёт
  // номер сервер. Нет строки — карточка ещё не доехала до сервера; пусто и показываем.
  const rmzSeqByEngineId = new Map<string, number>();
  if (engineIds.length > 0) {
    const numberRows = await collectChunked(engineIds, (idsChunk) =>
      db.select().from(erpEngineNumbers).where(inArray(erpEngineNumbers.id, idsChunk)),
    );
    for (const r of numberRows) {
      const seq = Number(r.seq);
      if (Number.isFinite(seq)) rmzSeqByEngineId.set(String(r.id), seq);
    }
  }
  mark('rmzNumbers');

  const statusDefById: Record<string, string> = {};
  for (const c of STATUS_CODES) {
    const id = defs[c];
    if (id) statusDefById[id] = c;
  }
  const statusDateDefById: Record<string, StatusCode> = {};
  for (const c of STATUS_CODES) {
    const dateDefId = defs[statusDateCode(c)];
    if (dateDefId) statusDateDefById[dateDefId] = c;
  }

  const result: EngineListItem[] = [];
  const listNow = nowMs();
  const listTodayIso = isoDayKey(listNow);
  for (const e of engines) {
    const rowValues = valuesByEntity.get(e.id) ?? new Map<string, { json: string | null; updatedAt: number }>();
    // A3: identity-блок из строгой реплики (посвежее побеждает). Запись карточки
    // (E3b) идёт только в реплику — без этого новая карточка в списке пустая до
    // синк-круга. Значения возвращаем через JSON round-trip: нижележащий код
    // парсит ровно тот же формат, что кладёт EAV.
    {
      const strict = strictByEngineId.get(e.id);
      if (strict && strict.deletedAt == null) {
        const strictTs = Number(strict.updatedAt ?? 0);
        const snake = strictRowToSnake(strict);
        const pairs: Array<[string | undefined, string]> = [
          [numberDefId, 'engine_number'],
          [internalNumberDefId, 'engine_internal_number'],
          [internalNumberYearDefId, 'engine_internal_number_year'],
          [brandDefId, 'engine_brand'],
          [brandIdDefId, 'engine_brand_id'],
          [customerIdDefId, 'customer_id'],
          [contractIdDefId, 'contract_id'],
          [contractSectionDefId, 'contract_section_number'],
          [arrivalDateDefId, 'arrival_date'],
        ];
        for (const [defId, code] of pairs) {
          if (!defId) continue;
          const s = snake[code];
          if (s === undefined || s === null) continue;
          const cur = rowValues.get(defId);
          if (!cur || cur.json == null || strictTs >= cur.updatedAt) {
            rowValues.set(defId, { json: JSON.stringify(s), updatedAt: strictTs });
          }
        }
      }
    }
    let engineNumber: string | undefined;
    let internalNumber: string | undefined;
    let internalNumberYear: number | undefined;
    let engineBrand: string | undefined;
    let engineBrandId: string | undefined;
    let customerId: string | undefined;
    let contractId: string | undefined;
    let contractSectionNumber: string | undefined;
    let arrivalDate: number | null | undefined;
    let shippingDate: number | null | undefined;
    let attachmentPreviews: Array<{ id: string; name: string; mime: string | null }> = [];
    const statusDateByCode: Partial<Record<StatusCode, number | null>> = {};

    if (numberDefId) {
      const v = (rowValues.get(numberDefId)?.json ?? null);
      engineNumber = v != null ? safeStringFromJson(v) : undefined;
    }
    if (internalNumberDefId) {
      const v = (rowValues.get(internalNumberDefId)?.json ?? null);
      internalNumber = v != null ? safeStringFromJson(v) : undefined;
    }
    if (internalNumberYearDefId) {
      const v = (rowValues.get(internalNumberYearDefId)?.json ?? null);
      const parsed = v != null ? Number(safeStringFromJson(v)) : NaN;
      if (isValidEngineInternalNumberYear(parsed)) internalNumberYear = parsed;
    }
    if (brandDefId) {
      const v = (rowValues.get(brandDefId)?.json ?? null);
      engineBrand = v != null ? safeStringFromJson(v) : undefined;
    }
    if (brandIdDefId) {
      const v = (rowValues.get(brandIdDefId)?.json ?? null);
      engineBrandId = v != null ? safeStringFromJson(v) : undefined;
    }
    if (customerIdDefId) {
      const v = (rowValues.get(customerIdDefId)?.json ?? null);
      customerId = v != null ? safeStringFromJson(v) : undefined;
    }
    if (contractIdDefId) {
      const v = (rowValues.get(contractIdDefId)?.json ?? null);
      contractId = v != null ? safeStringFromJson(v) : undefined;
    }
    if (contractSectionDefId) {
      const v = (rowValues.get(contractSectionDefId)?.json ?? null);
      contractSectionNumber = v != null ? safeStringFromJson(v) : undefined;
    }
    if (arrivalDateDefId) {
      const v = (rowValues.get(arrivalDateDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      arrivalDate = typeof raw === 'number' ? raw : raw ? Number(raw) : null;
    }
    // Рекламация — текущий заезд из очереди заездов (источник правды). Отправка с
    // рекламации — вторая дата ветки рекламации; вместе с приёмкой она образует
    // поздний источник правды по датам (см. `resolveEngineTruthDates`).
    const reclamationFacts = reclamationFactsByEngineId.get(e.id) ?? null;
    const isReclamation = reclamationFacts?.isReclamation === true;
    const reclamationAcceptedDate = reclamationFacts?.acceptedAt ?? null;
    const reclamationShippedDate = reclamationFacts?.shippedAt ?? null;
    let legacyShippingDate: number | null = null;
    if (shippingDateDefId) {
      const v = (rowValues.get(shippingDateDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      legacyShippingDate = typeof raw === 'number' ? raw : raw ? Number(raw) : null;
    }
    let defectDate: number | null = null;
    if (defectDateDefId) {
      const v = (rowValues.get(defectDateDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      const parsed = typeof raw === 'number' ? raw : raw ? Number(raw) : null;
      defectDate = typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
    }
    let workshopId = '';
    if (workshopIdDefId) {
      const v = (rowValues.get(workshopIdDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      workshopId = String(raw ?? '').trim();
    }
    let scrapReason = '';
    if (scrapReasonDefId) {
      const v = (rowValues.get(scrapReasonDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      scrapReason = String(raw ?? '').trim();
    }
    // Примечание по двигателю («под восстановление» и т.п.) — доезжает и в список:
    // в сводке оплаты по двигателям примечание стоит рядом с деньгами.
    let engineNote = '';
    if (engineNoteDefId) {
      const v = (rowValues.get(engineNoteDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      engineNote = String(raw ?? '').trim();
    }
    for (const statusDateDefId of statusDateDefIds) {
      const code = (statusDateDefById as Record<string, StatusCode | undefined>)[statusDateDefId];
      if (!code) continue;
      const rawValue = (rowValues.get(statusDateDefId)?.json ?? null);
      const raw = rawValue != null ? safeJsonParse(rawValue) : null;
      const parsed = typeof raw === 'number' ? raw : raw ? Number(raw) : null;
      if (typeof parsed === 'number' && Number.isFinite(parsed)) statusDateByCode[code] = parsed;
      else statusDateByCode[code] = null;
    }
    if (attachmentsDefId) {
      const v = (rowValues.get(attachmentsDefId)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      attachmentPreviews = toAttachmentPreviews(raw);
    }
    const boolAttr = (defIdMaybe: string | undefined): boolean => {
      if (!defIdMaybe) return false;
      const v = (rowValues.get(defIdMaybe)?.json ?? null);
      const raw = v != null ? safeJsonParse(v) : null;
      return raw === true || raw === 'true' || raw === 1;
    };
    const isRepeatArrival = boolAttr(repeatArrivalDefId);
    const isNumberCollision = boolAttr(numberCollisionDefId);

    const statusFlags: Partial<Record<StatusCode, boolean>> = {};
    if (statusDefIds.length > 0) {
      for (const statusDefId of statusDefIds) {
        const code = (statusDefById as Record<string, StatusCode | undefined>)[statusDefId];
        if (code) {
          const rawValue = (rowValues.get(statusDefId)?.json ?? null);
          const raw = rawValue != null ? safeJsonParse(rawValue) : null;
          statusFlags[code] = isEavFlagSet(raw);
        }
      }
    }
    // Дата отгрузки в списке = статус-дата «Отправлен заказчику» (status_customer_sent) —
    // ровно то, что правила карточка. Прямой атрибут shipping_date — замороженный февральский
    // импорт-legacy (ни одной записи после 2026-02-26); читаем его ТОЛЬКО как исторический
    // фолбэк, когда статус-даты нет. Раньше список предпочитал legacy → навсегда показывал
    // импортное значение и игнорировал правки карточки (баг 2Ж03АТ0479; 172 расхождения на проде).
    // Шаг 8/3: галочки больше не ставятся — новые отгрузки датирует этап «Отправлен/Принят
    // заказчиком» из единого списка (его ставит рука вместо галки с 8/1).
    const history = historyByEngineId.get(e.id);
    const stageShippedAt =
      history?.lastStageAt != null && (history.lastStageCode === 'shipped' || history.lastStageCode === 'accepted')
        ? history.lastStageAt
        : null;
    if (statusDateByCode.status_customer_sent != null) {
      shippingDate = statusDateByCode.status_customer_sent;
    } else if (statusDateByCode.status_customer_accepted != null) {
      // Some historical cards have only the final customer acceptance date.
      shippingDate = statusDateByCode.status_customer_accepted;
    } else if (stageShippedAt != null) {
      shippingDate = stageShippedAt;
    } else {
      shippingDate = legacyShippingDate;
    }
    // ИСТОЧНИК ПРАВДЫ ПО ДАТАМ: рекламация выше основного цикла (владелец 09.11.2026).
    // Двигатель пришёл по рекламации — а в отчёте висели старые даты основного цикла
    // (приход и отправка заказчику) и перебивали рекламацию. Теперь при рекламации
    // приход = приёмка по рекламации, отгрузка = отправка с рекламации (а её нет —
    // значит двигатель сейчас на заводе, и старой отгрузки подставлять нельзя).
    const truthDates = resolveEngineTruthDates({
      isReclamation,
      reclamationAcceptedDate,
      reclamationShippedDate,
      mainArrivalDate: arrivalDate ?? null,
      mainShippingDate: shippingDate ?? null,
    });
    arrivalDate = truthDates.arrivalDate;
    shippingDate = truthDates.shippingDate;
    // В строку списка уезжают только проставленные даты стадий: «ремонт начат / отремонтирован /
    // утиль» нужны колонкам списка и отчёту «этапы на заводе» (владелец 16.09).
    const statusDates: Partial<Record<StatusCode, number>> = {};
    for (const [code, ms] of Object.entries(statusDateByCode) as Array<[StatusCode, number | null]>) {
      if (ms != null) statusDates[code] = ms;
    }
    const statusRejected = statusFlags.status_rejected === true;
    // «Признан утильным» / «Утиль — отправлен заказчику» — те же две метки, по которым утиль
    // определяет shared `isScrapEngine` (отчёты, гейт выдачи Assembly-наряда). Список их не читал:
    // подсветка и колонка «Утиль» видели только «Забракован» и картер в утиле, из-за чего двигатель,
    // помеченный «Признан утильным», в списке выглядел обычным, а в отчётах числился утилем.
    const statusScrapMarked = isScrapEngine(statusFlags);
    // Признак утиля по детали (источник — engine_inventory, см. выше). Критерий задаётся
    // меткой на карточке детали: «Блок цилиндров» в утиле уводит двигатель в утиль так же,
    // как картер (старое правило D-#9 живёт в `matchesScrapCriterion`).
    const inventoryFlags = inventoryFlagsByEngineId.get(e.id);
    const scrapParts = inventoryFlags?.scrapParts ?? [];
    // Этапы из акта (унификация актов, 10.10.2026): выведенные arrival/disassembly_defect
    // складываются с хранимыми без дублей; хранимый объект истории не трогаем (он в кэше).
    // Стоит после inventoryFlags: даты акта едут из того же прохода по листам.
    const actDerived = actStageEntries(inventoryFlags?.actDates ?? {});
    const mergedStageCodes = actStageCodes(history?.stageCodes ?? [], actDerived);
    // Даты: актовые этапы выведены из дат листа, поэтому свой момент known для обоих
    // источников; при коллизии побеждает более поздний (тот же «поздний признак»).
    const mergedStageDates: Record<string, number> = { ...(history?.stageDates ?? {}) };
    for (const stage of actDerived) {
      const code = String(stage.code ?? '').trim().toLowerCase();
      const at = Number(stage.atMs ?? 0);
      if (!code || !Number.isFinite(at) || at <= 0) continue;
      const prev = mergedStageDates[code];
      if (prev === undefined || at > prev) mergedStageDates[code] = at;
    }
    const mergedBest = actStageBest(
      history?.lastStageCode && history.lastStageAt != null
        ? {
            code: history.lastStageCode,
            name: history.lastStageName,
            at: history.lastStageAt,
            pass: history.lastStagePass ?? 1,
          }
        : null,
      actDerived,
    );
    const lastStageCode = mergedBest?.code ?? null;
    const lastStageAt = mergedBest?.at ?? null;
    // Максимум из операций и уже посчитанных дат истории/этапа: если операция почему-то не
    // попала в выборку (удалённая строка, рассинхрон реплики), строка не должна выглядеть
    // мертвее, чем есть — по индикатору срока это решает, гореть ей или числиться забытой.
    const lastActivityAt = Math.max(
      lastActivityByEngineId.get(e.id) ?? 0,
      history?.lastAt ?? 0,
      history?.lastSheetAt ?? 0,
    );

    // Заказчик считается из договора, а поле карточки — запасной путь (общее правило
    // `resolveEngineCustomer`): перецепили двигатель на другой договор — и колонка, и отбор
    // по контрагенту едут за ним сами, без ручной правки карточки.
    const resolvedCustomerId = resolveEngineCustomer({ contractId: contractId ?? '', customerId: customerId ?? '' }, contractCustomerById).id;
    const customerName = resolvedCustomerId ? customerNameById.get(resolvedCustomerId) : undefined;
    const contractName = contractId ? contractNameById.get(contractId) : undefined;
    const contractSignedAt = contractId ? contractSignedAtById.get(contractId) : undefined;
    // Вид двигателя — по общему правилу `resolveEngineKind`: договор → карточка → контрагент.
    // Договор перебивает всё: появился договор — вид переопределился сам, ручное значение
    // в карточке при этом НЕ переписывается (оно просто перестало быть первым источником).
    // Договора нет — вид из ручного значения карточки, а если и его нет, то из вида
    // заказчика по умолчанию. Источников нет вовсе — вида нет (null), а не «ГОЗ».
    const strictCard = strictByEngineId.get(e.id);
    const cardKind = strictCard && strictCard.deletedAt == null ? String(strictCard.engineKind ?? '') : '';
    const contractKind =
      contractId && contractNameById.has(contractId) ? (contractKindById.get(contractId) ?? DEFAULT_CONTRACT_KIND) : null;
    const counterpartyKind = resolvedCustomerId ? (counterpartyKindById.get(resolvedCustomerId) ?? null) : null;
    const kindResolution = resolveEngineKind({ contractKind, cardKind, counterpartyKind });
    // Срок ремонта — из контракта двигателя; у двигателя без договора остаётся общий срок по
    // умолчанию (договора нет, а обязательство по срокам у завода всё равно есть).
    const repairDays = (contractId ? contractRepairDaysById.get(contractId) : undefined) ?? DEFAULT_CONTRACT_REPAIR_DAYS;
    const arrivalMs = typeof arrivalDate === 'number' && Number.isFinite(arrivalDate) && arrivalDate > 0 ? arrivalDate : null;
    const repairDueDate = arrivalMs != null ? arrivalMs + repairDays * DAY_MS : null;
    // Остаток дней считает `countdownStatus`: он же гасит отсчёт по факту ремонта и он же
    // красит карточку — двух правил «сколько осталось» в проекте быть не должно.
    // Шаг 8/2: гашение смотрит и в единый список (история уже посчитана выше).
    const repairCountdown =
      arrivalMs != null
        ? countdownStatus(COUNTDOWN_SLOT_STUB, listTodayIso, isEngineDoneForCountdown({ statusFlags, lastStageCode, lastStageAt }), {
            arrivalIso: isoDayKey(arrivalMs),
            // На сам остаток дней это не влияет (у забытой карточки `daysLeft` тот же), но
            // передаём: иначе единственный вызов без даты работ стал бы образцом для следующего.
            lastActivityIso: lastActivityAt > 0 ? isoDayKey(lastActivityAt) : '',
            days: repairDays,
          })
        : null;
    // Ф2: бейдж «занят» в списке — стартовом экране планшетного режима. Без него
    // оператор узнаёт о замке, только открыв карточку и дойдя до неё по цеху.
    const reservation = reservationDefId ? parseEngineReservation((rowValues.get(reservationDefId)?.json ?? null)) : null;
    const liveReservation = isEngineReservationLive(reservation, listNow) ? (reservation as NonNullable<typeof reservation>) : null;
    // Снятие утиля (10.10.2026): «Картер отремонтирован/заменён» гасит источник
    // того же или более раннего момента — акт не переписываем, след живёт в истории.
    // Заключённым флагам решает само действие: чистит их дверью карточки.
    const scrapResolvedAt = history?.scrapResolvedAt ?? null;
    // Признак «утиль по детали» живёт тем же снятием: деталь отремонтировали или
    // заменили — двигатель перестаёт быть утильным (действие «Деталь отремонтирована»).
    // Формула одна и здесь, и в гейте наряда, и в отчётах (`isScrapCriterionEngineUtil`).
    const criterionScrappedLive = isScrapCriterionEngineUtil(
      scrapParts.map((part) => ({
        partId: scrapCriterionIndex.nomenclatureToPart.get(String(part.partId ?? '')) ?? part.partId ?? null,
        partName: part.partName ?? null,
      })),
      scrapCriterionIndex.set,
      { scrapResolvedAt, sourceAt: defectDate },
    );
    const scrapBranchLive =
      lastStageCode === 'scrap_branch' && !isScrapResolvedFor(scrapResolvedAt, lastStageAt);
    const rmzSeq = rmzSeqByEngineId.get(e.id);
    // Номер карточки изделия — из реестра (`erp_product_card_numbers`): пусто, пока
    // сервер его не выдал; номер не выдумываем (как и RMZ-номер).
    const productNumber = productNumberByEngineId.get(e.id);
    // Карточка продукции (Э4): вид экземпляра, имя и позиция номенклатуры живут
    // в строгой реплике, а НЕ в EAV (новых кодов атрибутов там нет) ⇒ берём их
    // прямо из строки реплики, минуя сборку EAV-значений выше.
    const strictCardLive = strictCard && strictCard.deletedAt == null ? strictCard : null;
    result.push({
      id: e.id,
      engineNumber: engineNumber ?? '',
      internalNumber: internalNumber ?? '',
      ...(internalNumberYear != null ? { internalNumberYear } : {}),
      internalNumberFull: formatEngineInternalNumber(internalNumber ?? '', internalNumberYear),
      ...(rmzSeq != null ? { rmzSeq, rmzCode: formatEngineRmzNumber(rmzSeq) } : {}),
      ...(productNumber ? { productNumber } : {}),
      engineBrand: engineBrand ?? '',
      engineBrandId: engineBrandId ?? '',
      // Вид экземпляра: пусто ⇒ двигатель (правило домена `productCard.ts`).
      productType: strictCardLive?.productType ?? null,
      ...(strictCardLive?.productName ? { productName: strictCardLive.productName } : {}),
      ...(strictCardLive?.nomenclatureId ? { nomenclatureId: strictCardLive.nomenclatureId } : {}),
      customerId: resolvedCustomerId,
      ...(customerName ? { customerName } : {}),
      contractId: contractId ?? '',
      ...(contractName ? { contractName } : {}),
      ...(contractSectionNumber ? { contractSectionNumber } : {}),
      // Вид двигателя и его источник — по общему правилу `resolveEngineKind`.
      kind: kindResolution.kind,
      kindSource: kindResolution.source,
      arrivalDate: arrivalDate ?? null,
      ...(repairDueDate != null ? { repairDueDate } : {}),
      ...(repairCountdown?.daysLeft != null ? { daysLeftForRepair: repairCountdown.daysLeft } : {}),
      shippingDate: shippingDate ?? null,
      // Утиль = живой флаг «Забракован» (status_rejected) ИЛИ картер в утиле (из engine_inventory).
      // Прямой legacy-атрибут is_scrap (замороженный февральский импорт, карточкой не правится)
      // намеренно НЕ читаем: его OR делал импортное true неисправимым из карточки — та же
      // dual-source-ловушка, что у shipping_date. На проде было лишь 2 таких, оба уже status_rejected.
      // Шаг 8/2: плюс отметка боковой ветки единого списка (её с 8/1 ставит рука вместо галочки).
      isScrap: statusRejected || statusScrapMarked || criterionScrappedLive || scrapBranchLive,
      ...(scrapReason ? { scrapReason } : {}),
      ...(engineNote ? { engineNote } : {}),
      ...(inventoryFlags?.actStarted === true ? { hasCompletenessAct: true } : {}),
      completenessActDate: inventoryFlags?.completenessInspectionAt ?? null,
      ...(inventoryFlags?.defectStarted === true ? { hasDefectAct: true } : {}),
      defectDate,
      // Цех истории важнее атрибута карточки: переезд фиксируется событием, и список должен
      // показывать то же, что вкладка «История ремонта». Имя — снимок из той же записи,
      // когда справочник недоступен (справочник подставляет свежее имя поверх — в списке).
      ...(history?.workshopId || workshopId ? { workshopId: history?.workshopId || workshopId } : {}),
      ...(history?.workshopName ? { workshopName: history.workshopName } : {}),
      ...(history?.lastAction ? { lastHistoryAction: history.lastAction } : {}),
      ...(history?.lastAt != null ? { lastHistoryAt: history.lastAt } : {}),
      ...(history?.lastSheetNode ? { lastSheetNode: history.lastSheetNode } : {}),
      ...(history?.lastSheetAt != null ? { lastSheetAt: history.lastSheetAt } : {}),
      ...(history?.lastSheetTypeCode ? { lastSheetTypeCode: history.lastSheetTypeCode } : {}),
      ...(mergedStageCodes.length ? { stageCodes: mergedStageCodes } : {}),
      // Даты прохождения актовых этапов складываются с датами истории: у двигателя без
      // истории, но с актом, колонка всё равно должна ответить «когда» (решение 12.10.2026).
      ...(mergedStageDates && Object.keys(mergedStageDates).length ? { stageDates: mergedStageDates } : {}),
      // B5: строки прохождений этапов для отчёта «История» — двигатель показывается в каждой
      // группе этапа, который он проходил (повторы допустимы, работа видна вся).
      ...(history?.stageEntries ? { stageEntries: history.stageEntries } : {}),
      ...(lastStageCode ? { lastStageCode } : {}),
      ...(mergedBest && mergedBest.name ? { lastStageName: mergedBest.name } : {}),
      ...(lastStageAt != null ? { lastStageAt } : {}),
      ...(mergedBest && mergedBest.pass > 1 ? { lastStagePass: mergedBest.pass } : {}),
      ...(lastActivityAt > 0 ? { lastActivityAt } : {}),
      ...(isReclamation ? { isReclamation: true } : {}),
      ...(reclamationAcceptedDate != null ? { reclamationAcceptedDate } : {}),
      ...(reclamationShippedDate != null ? { reclamationShippedDate } : {}),
      ...(isRepeatArrival ? { isRepeatArrival: true } : {}),
      ...(isNumberCollision ? { isNumberCollision: true } : {}),
      ...(liveReservation
        ? {
            reservedByLabel: formatEngineReservationHolder(liveReservation),
            reservedByUserId: liveReservation.holderUserId,
            reservedUntil: liveReservation.expiresAt,
          }
        : {}),
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
      syncStatus: e.syncStatus,
      ...(typeof contractSignedAt === 'number' ? { contractSignedAt } : {}),
      ...(Object.keys(statusFlags).length > 0 && { statusFlags }),
      ...(Object.keys(statusDates).length > 0 ? { statusDates } : {}),
      ...(attachmentPreviews.length > 0 ? { attachmentPreviews } : {}),
    });
  }
  // Роль заезда («свежий» / «архивный», N из M) считаем здесь, один раз и по ПОЛНОМУ списку:
  // правило групповое — из одной строки не видно, есть ли у номера заезд посвежее, а по
  // обрезанному набору «2 из 2» посчиталось бы враньём. Раньше её считал каждый потребитель
  // сам (список — по всем ~1600 двигателям на рендер), а выпадающий выбор не считал вовсе.
  const placements = arrivalPlacements(result);
  for (const row of result) {
    const placement = placements.get(row.id);
    if (placement) row.arrival = placement;
  }
  mark('assemble');
  return result.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function createEngine(_db: BetterSQLite3Database, _actor?: string): Promise<{ id: string }> {
  // Deferred create (no auto-empty cards, Phase 2): allocate the id but DO NOT insert a row.
  // The entity is materialized on the first setEngineAttribute, so an opened-then-abandoned
  // empty engine card never persists and never syncs. getEngineDetails synthesizes an empty
  // card for an id with no row yet. See docs/plans/_archive/drafts-no-empty-cards-recovery-2026-06.md.
  return { id: randomUUID() };
}

// Deferred create (Phase 2): the entity row is materialized on the first real write to the
// card — createEngine no longer inserts, so an empty card that's never edited leaves no ghost.
// Возвращает, создана ли строка сейчас: по ней пишется авто-этап №1 (ниже).
export async function ensureEngineRow(
  db: BetterSQLite3Database,
  engineId: string,
  ts = nowMs(),
  actor?: string,
): Promise<boolean> {
  const ent = await db.select({ id: entities.id }).from(entities).where(eq(entities.id, engineId)).limit(1);
  if (ent[0]) return false;
  await db.insert(entities).values({
    id: engineId,
    typeId: await getEngineTypeId(db),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'pending',
  });
  // Создание карточки — этап №1 «Создание карточки двигателя» (таблица 05.10.2026):
  // дата отметки = создание сущности. Best-effort, как остальные авто-метки, —
  // карточка обязана сохраниться, даже если отметка не ляжет. Субординация не
  // грозит (ранг 5 — нижний в линейке), дедуп — mark-if-absent.
  try {
    await ensureRepairStageRow(db, engineId, 'card_created', ts, actor?.trim() ? actor : 'local');
  } catch {
    /* авто-метка — не причина терять карточку */
  }
  return true;
}

/**
 * Номер карточки из реплики `erp_engine_numbers`. Пусто — сервер номер ещё не выдал
 * (карточка создана офлайн): подставлять вместо него чужой номер нельзя.
 */
async function readEngineRmzSeq(db: BetterSQLite3Database, id: string): Promise<number | null> {
  const rows = await db
    .select({ seq: erpEngineNumbers.seq })
    .from(erpEngineNumbers)
    .where(eq(erpEngineNumbers.id, id))
    .limit(1);
  const seq = Number(rows[0]?.seq);
  return Number.isFinite(seq) && seq > 0 ? seq : null;
}

/**
 * Номер карточки ИЗДЕЛИЯ (`ИЗД12`) из реестра выданных номеров.
 *
 * Номер лежит в реестре, а не в строке карточки (колонки `product_number` у
 * `erp_engine_cards` нет) ⇒ берём по `product_id` (= id карточки). Пусто — сервер номер
 * ещё не выдал (карточка создана офлайн): подставлять вместо него чужой номер нельзя.
 *
 * Best-effort: в неполной схеме (тесты, старая сборка) таблицы реестра нет ⇒ номера
 * просто нет, это не ошибка чтения карточки.
 */
async function readProductCardNumber(db: BetterSQLite3Database, id: string): Promise<string | null> {
  const rows = await db
    .select({ productNumber: erpProductCardNumbers.productNumber })
    .from(erpProductCardNumbers)
    .where(eq(erpProductCardNumbers.productId, id))
    .limit(1)
    .catch(() => [] as Array<{ productNumber: string | null }>);
  const code = String(rows[0]?.productNumber ?? '').trim();
  return code || null;
}

export async function getEngineDetails(db: BetterSQLite3Database, id: string): Promise<EngineDetails> {
  const e = await db.select().from(entities).where(eq(entities.id, id)).limit(1);
  if (!e[0]) {
    // Deferred create (Phase 2): no row yet for a freshly-created, not-yet-saved engine —
    // synthesize an empty card so it opens; the row is materialized on the first attribute write.
    // A3: строгая реплика могла уже лечь раньше entities-шелла — атрибуты добираем из неё,
    // иначе свеженаписанная карточка выглядит пустой до синк-круга.
    const strict = await readEngineCardStrict(db, id).catch(() => null);
    const attr = mergeStrictCardAttrs({}, strict, Number(strict?.updatedAt ?? 0));
    const ts = nowMs();
    const freshRmzSeq = await readEngineRmzSeq(db, id);
    const freshProductNumber = await readProductCardNumber(db, id);
    return {
      id,
      typeId: await getEngineTypeId(db),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      attributes: attr,
      ...(freshRmzSeq != null ? { rmzSeq: freshRmzSeq } : {}),
      ...(freshProductNumber ? { productNumber: freshProductNumber } : {}),
    };
  }

  const defs = await getEngineAttrDefs(db);
  const eav: Record<string, EavCardAttr> = {};
  for (const [code, defId] of Object.entries(defs)) {
    const v = await db
      .select()
      .from(attributeValues)
      .where(and(eq(attributeValues.entityId, id), eq(attributeValues.attributeDefId, defId)))
      .orderBy(desc(attributeValues.updatedAt))
      .limit(1);
    if (v[0]?.valueJson) {
      eav[code] = { value: safeJsonParse(v[0].valueJson), updatedAt: Number(v[0].updatedAt ?? 0) };
    }
  }
  // A3: запись карточки (E3b) идёт только в строгую реплику, а чтение — из EAV.
  // Свежесохранённое merge'им поверх (посвежее побеждает), иначе новая карточка
  // выглядит пустой до возвращения серверного EAV-следа pull'ом.
  const strict = await readEngineCardStrict(db, id).catch(() => null);
  const merged = mergeStrictCardAttrs(eav, strict, Number(strict?.updatedAt ?? 0));
  const rmzSeq = await readEngineRmzSeq(db, id);
  const productNumber = await readProductCardNumber(db, id);

  return {
    id: e[0].id,
    typeId: e[0].typeId,
    createdAt: e[0].createdAt,
    updatedAt: e[0].updatedAt,
    deletedAt: e[0].deletedAt ?? null,
    syncStatus: e[0].syncStatus,
    attributes: merged,
    ...(rmzSeq != null ? { rmzSeq } : {}),
    ...(productNumber ? { productNumber } : {}),
  };
}

/**
 * Мягко удалена ли сущность (проставлен `entities.deleted_at`).
 *
 * Строгая реплика карточки (`erp_engine_cards`) живёт дольше двигателя: удаление
 * двигателя гасит только строку `entities` (entityService.softDeleteEntity), а строка
 * реплики остаётся живой. Читатель, который смотрит только в реплику, поэтому видит
 * удалённый двигатель как живого — и, например, гейт дубля номера блокирует
 * переиспользование номера удалённой карточки (стенд 01.01.2027).
 *
 * EAV-ветки этих же читателей удалённого двигателя не видят (`isNull(entities.deletedAt)`),
 * поэтому строгие ветки обязаны вести себя так же. Карточка, чей сущности в базе нет
 * вовсе, остаётся источником правды: строка могла прийти раньше сущности.
 */
export async function isEntitySoftDeleted(db: BetterSQLite3Database, id: string): Promise<boolean> {
  const rows = (await db
    .select({ deletedAt: entities.deletedAt })
    .from(entities)
    .where(eq(entities.id, id))
    .limit(1)) as Array<{ deletedAt: unknown }>;
  const row = rows[0];
  // Сущности в базе нет вовсе — строка реплики остаётся источником правды
  // (строка могла прийти раньше сущности).
  if (!row) return false;
  return row.deletedAt != null;
}

/** Canonical uniqueness check: same compact engine number => same engine (see shared lookupNormalize). */
export async function findEngineDuplicateByNumber(
  db: BetterSQLite3Database,
  engineNumber: string,
  excludeEngineId?: string,
): Promise<{ id: string; engineNumber: string } | null> {
  const key = normalizeLookupCompact(String(engineNumber ?? ''));
  if (!key) return null;
  // B6.2-0: `engine_number` заморожен на всех слоях (shared/src/domain/eavFreeze.ts),
  // дверь карточки пишет только строгую реплику — значит дубль, заведённый после
  // заморозки, в EAV не попадает, и гейт на одном EAV его не видел. Ищем сначала в
  // реплике (источник правды), затем в EAV — там остаются легаси-карточки, которые
  // строгую строку ещё не получили.
  const strictRows = (await db
    .select({ id: erpEngineCards.id, engineNumber: erpEngineCards.engineNumber })
    .from(erpEngineCards)
    .where(isNull(erpEngineCards.deletedAt))
    .catch(() => [] as Array<{ id: unknown; engineNumber: unknown }>)) as Array<{
    id: unknown;
    engineNumber: unknown;
  }>;
  for (const r of strictRows) {
    const id = String(r.id);
    if (excludeEngineId && id === excludeEngineId) continue;
    const num = String(r.engineNumber ?? '').trim();
    if (!num || normalizeLookupCompact(num) !== key) continue;
    // Удалённый двигатель — не дубль: его номер снова можно завести (EAV-ветка ниже
    // удалённую сущность тоже не видит).
    if (await isEntitySoftDeleted(db, id)) continue;
    return { id, engineNumber: num };
  }
  const defs = await getEngineAttrDefs(db);
  const numberDefId = defs['engine_number'];
  if (!numberDefId) return null;
  const rows = await db
    .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .innerJoin(entities, eq(entities.id, attributeValues.entityId))
    .where(
      and(
        eq(attributeValues.attributeDefId, numberDefId),
        isNull(attributeValues.deletedAt),
        isNull(entities.deletedAt),
      ),
    );
  for (const r of rows) {
    const id = String(r.entityId);
    if (excludeEngineId && id === excludeEngineId) continue;
    const parsed = safeJsonParse(String(r.valueJson ?? ''));
    const num = typeof parsed === 'string' ? parsed.trim() : '';
    if (num && normalizeLookupCompact(num) === key) return { id, engineNumber: num };
  }
  return null;
}

/** Год внутреннего номера, лежащий у двигателя сейчас (гейт сверяет пару целиком). */
async function readEngineInternalNumberYear(
  db: BetterSQLite3Database,
  engineId: string,
  defs: Record<string, string>,
): Promise<number | null> {
  const yearDefId = defs[ENGINE_INTERNAL_NUMBER_YEAR_CODE];
  if (!yearDefId) return null;
  const rows = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, engineId),
        eq(attributeValues.attributeDefId, yearDefId),
        isNull(attributeValues.deletedAt),
      ),
    )
    .orderBy(desc(attributeValues.updatedAt))
    .limit(1);
  if (!rows[0]) return null;
  const parsed = safeJsonParse(String(rows[0].valueJson ?? ''));
  const year = Number(typeof parsed === 'string' || typeof parsed === 'number' ? parsed : NaN);
  return isValidEngineInternalNumberYear(year) ? year : null;
}

/** Внутренний номер, лежащий у двигателя сейчас (гейт при смене только года). */
async function readEngineInternalNumberValue(
  db: BetterSQLite3Database,
  engineId: string,
  defs: Record<string, string>,
): Promise<string> {
  const numberDefId = defs[ENGINE_INTERNAL_NUMBER_CODE];
  if (!numberDefId) return '';
  const rows = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, engineId),
        eq(attributeValues.attributeDefId, numberDefId),
        isNull(attributeValues.deletedAt),
      ),
    )
    .orderBy(desc(attributeValues.updatedAt))
    .limit(1);
  if (!rows[0]) return '';
  const parsed = safeJsonParse(String(rows[0].valueJson ?? ''));
  return typeof parsed === 'string' ? parsed.trim() : '';
}

/**
 * Дубль внутреннего номера: ключ — пара (номер, год), т.к. журнальная нумерация
 * ежегодно сбрасывается и «41» сам по себе не уникален. Без годного ключа дублей нет.
 */
export async function findEngineInternalNumberDuplicate(
  db: BetterSQLite3Database,
  internalNumber: string,
  internalNumberYear: unknown,
  excludeEngineId?: string,
): Promise<EngineInternalNumberDuplicate | null> {
  const key = engineInternalNumberKey(String(internalNumber ?? ''), internalNumberYear);
  if (!key) return null;

  const defs = await getEngineAttrDefs(db);
  const numberDefId = defs[ENGINE_INTERNAL_NUMBER_CODE];
  const yearDefId = defs[ENGINE_INTERNAL_NUMBER_YEAR_CODE];
  if (!numberDefId || !yearDefId) return null;

  const rows = await db
    .select({
      entityId: attributeValues.entityId,
      attributeDefId: attributeValues.attributeDefId,
      valueJson: attributeValues.valueJson,
    })
    .from(attributeValues)
    .innerJoin(entities, eq(entities.id, attributeValues.entityId))
    .where(
      and(
        inArray(attributeValues.attributeDefId, [numberDefId, yearDefId]),
        isNull(attributeValues.deletedAt),
        isNull(entities.deletedAt),
      ),
    );

  const byEngine = new Map<string, { number?: string; year?: string }>();
  for (const r of rows) {
    const id = String(r.entityId);
    if (excludeEngineId && id === excludeEngineId) continue;
    const parsed = safeJsonParse(String(r.valueJson ?? ''));
    const text = typeof parsed === 'string' || typeof parsed === 'number' ? String(parsed).trim() : '';
    if (!text) continue;
    const entry = byEngine.get(id) ?? {};
    if (String(r.attributeDefId) === numberDefId) entry.number = text;
    else entry.year = text;
    byEngine.set(id, entry);
  }

  for (const [id, entry] of byEngine) {
    if (!entry.number || !entry.year) continue;
    if (engineInternalNumberKey(entry.number, Number(entry.year)) !== key) continue;
    const details = await getEngineDetails(db, id).catch(() => null);
    const attrs = details?.attributes ?? {};
    return {
      id,
      internalNumber: entry.number,
      internalNumberYear: Number(entry.year),
      engineNumber: String(attrs.engine_number ?? ''),
      engineBrand: String(attrs.engine_brand ?? ''),
    };
  }
  return null;
}

/** Флаги осознанного дубля номера (Ф2): «повторный заезд» / «коллизия номера». */
export async function engineHasDuplicateBypassFlag(
  db: BetterSQLite3Database,
  engineId: string,
  defs: Record<string, string>,
): Promise<boolean> {
  const flagDefIds = ['repeat_arrival_flag', 'number_collision_flag'].map((c) => defs[c]).filter(Boolean) as string[];
  if (flagDefIds.length === 0) return false;
  const rows = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, engineId),
        inArray(attributeValues.attributeDefId, flagDefIds),
        isNull(attributeValues.deletedAt),
      ),
    );
  return rows.some((r) => {
    const parsed = safeJsonParse(String(r.valueJson ?? ''));
    return parsed === true || parsed === 'true' || parsed === 1;
  });
}

// Too-short numbers make substring search noise (every engine "matches" «1»).
const ENGINE_DUP_MIN_KEY_LEN = 3;
const ENGINE_DUP_SIMILAR_LIMIT = 6;

/**
 * Proactive duplicate hint for the engine card (#317): given the number being
 * typed, returns exact canonical-key matches (real duplicates) plus typo/near
 * matches via tiered search. The write-time gate (setEngineAttribute) blocks
 * exact dupes on save; this surfaces them earlier and adds the «похожие» tier.
 */
export async function findEngineDuplicateCandidates(
  db: BetterSQLite3Database,
  engineNumber: string,
  excludeEngineId?: string,
): Promise<EngineDuplicateMatches> {
  const raw = String(engineNumber ?? '').trim();
  const key = normalizeLookupCompact(raw);
  if (key.length < ENGINE_DUP_MIN_KEY_LEN) return { exact: [], similar: [] };

  const defs = await getEngineAttrDefs(db);
  const numberDefId = defs['engine_number'];
  const brandDefId = defs['engine_brand'];
  // Дата заезда и флаги едут тем же запросом: по ним карточка считает своё место в группе
  // заездов (arrivalPlacements). Отдельного запроса по всему парку у карточки быть не должно.
  const arrivalDateDefId = defs['arrival_date'];
  const repeatArrivalDefId = defs['repeat_arrival_flag'];
  const numberCollisionDefId = defs['number_collision_flag'];
  if (!numberDefId) return { exact: [], similar: [] };

  const engineTypeId = await getEngineTypeId(db);
  const engineRows = await db
    .select({ id: entities.id, createdAt: entities.createdAt })
    .from(entities)
    .where(and(eq(entities.typeId, engineTypeId), isNull(entities.deletedAt)))
    .limit(200_000);
  const createdById = new Map<string, number>();
  for (const r of engineRows) {
    const at = Number(r.createdAt);
    if (Number.isFinite(at)) createdById.set(String(r.id), at);
  }
  const engineIds = engineRows.map((r) => String(r.id)).filter((id) => id !== excludeEngineId);
  if (engineIds.length === 0) return { exact: [], similar: [] };

  const wantedDefIds = [numberDefId, brandDefId, arrivalDateDefId, repeatArrivalDefId, numberCollisionDefId].filter(
    Boolean,
  ) as string[];
  const valueRows = await collectChunked(engineIds, (idsChunk) =>
    db
      .select({
        entityId: attributeValues.entityId,
        attributeDefId: attributeValues.attributeDefId,
        valueJson: attributeValues.valueJson,
      })
      .from(attributeValues)
      .where(
        and(
          inArray(attributeValues.entityId, idsChunk),
          inArray(attributeValues.attributeDefId, wantedDefIds),
          isNull(attributeValues.deletedAt),
        ),
      )
      .limit(500_000),
  );

  const numberById = new Map<string, string>();
  const brandById = new Map<string, string>();
  const arrivalDateById = new Map<string, number>();
  const repeatArrivalIds = new Set<string>();
  const numberCollisionIds = new Set<string>();
  for (const r of valueRows) {
    const eid = String(r.entityId);
    const defId = String(r.attributeDefId);
    const rawJson = r.valueJson != null ? String(r.valueJson) : null;
    if (rawJson == null) continue;
    if (defId === arrivalDateDefId) {
      const parsed = Number(safeJsonParse(rawJson));
      if (Number.isFinite(parsed)) arrivalDateById.set(eid, parsed);
      continue;
    }
    if (defId === repeatArrivalDefId || defId === numberCollisionDefId) {
      const parsed = safeJsonParse(rawJson);
      if (parsed === true || parsed === 'true' || parsed === 1) {
        (defId === repeatArrivalDefId ? repeatArrivalIds : numberCollisionIds).add(eid);
      }
      continue;
    }
    const val = safeStringFromJson(rawJson);
    if (val == null) continue;
    if (defId === numberDefId) numberById.set(eid, val);
    else if (brandDefId && defId === brandDefId) brandById.set(eid, val);
  }

  const exact: EngineDuplicateCandidate[] = [];
  const options: Array<{ id: string; label: string; hintText: string; candidate: EngineDuplicateCandidate }> = [];
  for (const [eid, num] of numberById) {
    const trimmed = num.trim();
    if (!trimmed) continue;
    const candidate: EngineDuplicateCandidate = {
      id: eid,
      engineNumber: trimmed,
      engineBrand: (brandById.get(eid) ?? '').trim(),
      arrivalDate: arrivalDateById.get(eid) ?? null,
      ...(createdById.has(eid) ? { createdAt: createdById.get(eid)! } : {}),
      ...(repeatArrivalIds.has(eid) ? { isRepeatArrival: true } : {}),
      ...(numberCollisionIds.has(eid) ? { isNumberCollision: true } : {}),
    };
    if (normalizeLookupCompact(trimmed) === key) exact.push(candidate);
    options.push({ id: eid, label: trimmed, hintText: candidate.engineBrand, candidate });
  }

  const exactIds = new Set(exact.map((c) => c.id));
  const tiered = searchLookupOptionsTiered(
    options.filter((o) => !exactIds.has(o.id)),
    raw,
  );
  const ranked = tiered.primary.length > 0 ? tiered.primary : tiered.similar;
  const similar = ranked.slice(0, ENGINE_DUP_SIMILAR_LIMIT).map((o) => o.candidate);

  return { exact, similar };
}

export async function setEngineAttribute(
  db: BetterSQLite3Database,
  engineId: string,
  code: string,
  value: unknown,
  actor?: string,
) {
  // E5 (D-281): ядро карточки двигателя пишется только путём `engines.card.save`
  // (строгая строка + push); локальный EAV-путь закрыт для всех кодов карточки.
  if (isFrozenEavAttr('engine', code)) {
    throw new Error(`Поле «${code}» двигателя закрыто в EAV — сохраняйте карточку через engines.card.save`);
  }
  const ts = nowMs();
  const defs = await getEngineAttrDefs(db);
  const defId = defs[code];
  if (!defId) throw new Error(`Неизвестный атрибут двигателя: ${code}`);

  // Резерв — server-managed (Ф2): его пишет только сервер, с серверными часами.
  // Правка через карточку сломала бы монотонность updated_at и была бы отбита backstop'ом.
  if (code === ENGINE_RESERVATION_CODE) {
    throw new Error('Резерв меняется кнопками «Взять в работу» / «Вернуть», а не правкой карточки');
  }

  if (code === 'engine_number') {
    const dup = await findEngineDuplicateByNumber(db, String(value ?? ''), engineId);
    // Осознанный дубль (повторный заезд / коллизия номера, Ф2): флаг на этой сущности
    // снимает запрет. Карточка пишет флаги ДО номера (порядок в saveAllAndClose),
    // поэтому к моменту проверки флаг уже записан локально.
    if (dup && !(await engineHasDuplicateBypassFlag(db, engineId, defs))) {
      throw new Error(`Двигатель с номером «${dup.engineNumber}» уже существует. Откройте его карточку вместо создания дубля.`);
    }
  }

  // Гейт внутреннего номера: уникальна пара (номер, год), поэтому сторожим обе записи —
  // смена одного только года тоже способна наехать на чужую пару. Второй элемент пары
  // читается из базы: карточка пишет год ДО номера (порядок ключей в saveAllAndClose).
  if (code === ENGINE_INTERNAL_NUMBER_CODE || code === ENGINE_INTERNAL_NUMBER_YEAR_CODE) {
    const isNumberWrite = code === ENGINE_INTERNAL_NUMBER_CODE;
    const number = isNumberWrite ? String(value ?? '') : await readEngineInternalNumberValue(db, engineId, defs);
    const year = isNumberWrite ? await readEngineInternalNumberYear(db, engineId, defs) : value;
    const dup = await findEngineInternalNumberDuplicate(db, number, year, engineId);
    if (dup) {
      throw new Error(engineInternalNumberDuplicateMessage(dup));
    }
  }

  await ensureEngineRow(db, engineId, ts, actor);

  // Update the NEWEST non-deleted row and collapse any other active duplicates so a
  // single active value remains (mirrors setEntityAttribute). The old code matched by
  // (engine, attr) WITHOUT a deletedAt filter or ordering and took limit(1) — with
  // duplicate/soft-deleted rows it updated an arbitrary one, so the engines LIST (which
  // reads a non-deleted value) could keep showing a stale duplicate after a card edit.
  const active = await db
    .select()
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, engineId),
        eq(attributeValues.attributeDefId, defId),
        isNull(attributeValues.deletedAt),
      ),
    )
    .orderBy(desc(attributeValues.updatedAt));

  const payload = JSON.stringify(value);
  if (active[0]) {
    await db
      .update(attributeValues)
      .set({ valueJson: payload, updatedAt: ts, deletedAt: null, syncStatus: 'pending' })
      .where(eq(attributeValues.id, active[0].id));
    for (const dup of active.slice(1)) {
      await db
        .update(attributeValues)
        .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
        .where(eq(attributeValues.id, dup.id));
    }
  } else {
    await db.insert(attributeValues).values({
      id: randomUUID(),
      entityId: engineId,
      attributeDefId: defId,
      valueJson: payload,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    });
  }

  // Обновляем updated_at у сущности.
  await db.update(entities).set({ updatedAt: ts, syncStatus: 'pending' }).where(eq(entities.id, engineId));
  // Дата прихода — в этап «Приемка» (таблица 05.10.2026). Этап помнит СВОЙ ИСТОЧНИК
  // (промты КАРМАНА #133/#136): сняли дату — этап, ею порождённый, погас; поменяли — этап
  // пришёл к новой дате. Раньше было mark-if-absent: дата удалялась, а этап оставался.
  // Best-effort: правка поля уже легла выше, отметку её отсутствие не отменяет.
  //
  // Это EAV-путь (правка атрибута), а не путь карточки (`engineCardWrite.ts`): правило
  // обязано работать на обоих, иначе «дата снята, этап остался» вернётся с другой стороны.
  if (code === 'arrival_date') {
    const at = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
    try {
      await syncCardDateStageRow(db, engineId, 'arrival', 'arrival_date', at, actor?.trim() ? actor : 'local');
    } catch {
      /* авто-метка — не причина терять правку */
    }
  }
  // Дата отгрузки/приёмки — в этап «Отправлен/Принят заказчиком» (09.10.2026, тот же
  // паттерн): иначе дата в карточке есть, а в истории и фильтрах двигатель числится
  // на сборке. Этап едет за датой, как и приёмка (см. выше).
  if (code === statusDateCode('status_customer_sent') || code === statusDateCode('status_customer_accepted')) {
    const at = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
    try {
      await syncCardDateStageRow(
        db,
        engineId,
        code === statusDateCode('status_customer_sent') ? 'shipped' : 'accepted',
        code === statusDateCode('status_customer_sent') ? 'status_customer_sent_date' : 'status_customer_accepted_date',
        at,
        actor?.trim() ? actor : 'local',
      );
    } catch {
      /* авто-метка — не причина терять правку */
    }
  }
  // IMPORTANT: do NOT write audit_log on each attribute change.
  // EngineDetailsPage saves many fields; high-level audit is recorded when the user finishes editing.
}

export type AssemblyEngineStatusTarget = 'status_repair_started' | 'status_repaired';

/**
 * Ф2: авто-переход двигателя из сборочного наряда (шаг 8 плана
 * unified-repair-stages: пишет СТРОКУ единого списка этапов, а не галочку).
 *
 * Контракт IPC (`engine:advanceStatus`, цели 'status_repair_started' |
 * 'status_repaired') и зов нарядов НЕ меняем: перевод целей в этапы — здесь:
 * - 'status_repair_started' (выдача сборочного наряда) → этап «Сборка»;
 * - 'status_repaired' (дата выполнения / проведение сборки) → этап «Сборка»
 *   (собран — не значит обкатан; «Отремонтирован» как флаг больше не пишется,
 *   его наследник — «Обкатка»: её ставит строка обкатки либо рука).
 * Идемпотентно (ensure: повтор — «уже отмечено», не дубль). Только вперёд:
 * при датированном этапе старше «Сборки» (обкатка и дальше) — пропуск
 * 'already-advanced', как раньше пропускал продвинутые флаги. Утиль не трогаем.
 */
export async function advanceEngineStatusForWorkOrder(
  db: BetterSQLite3Database,
  engineId: string,
  target: AssemblyEngineStatusTarget,
  dateMs: number,
  actor?: string,
): Promise<{ applied: boolean; reason?: string }> {
  const id = String(engineId ?? '').trim();
  if (!id) return { applied: false, reason: 'no-engine' };
  void target;

  // Утиль: как раньше — ни строки, ни снятия меток. Флаги заморожены шагом 8
  // (больше не пишутся), но для старых двигателей они — верная история.
  const details = await getEngineDetails(db, id);
  const attrs = details.attributes ?? {};
  const current: Partial<Record<StatusCode, boolean>> = {};
  for (const code of STATUS_CODES) current[code] = isEavFlagSet(attrs[code]);
  if (isScrapEngine(current)) return { applied: false, reason: 'scrap-engine' };
  // Утиль ПО ДЕТАЛИ (метка на карточке детали) — тот же вердикт, что карточная
  // метка: утильный двигатель собирают обратно из того, что есть, этап «Сборка»
  // не двигается. Формула одна со списком и отчётами.
  const defectDate = engineDefectDateFromAttrs(attrs);
  const criterionUtil = await getScrapCriterionEngineMap(db, [id], {
    defectDateByEngineId: new Map([[id, defectDate]]),
  });
  if (criterionUtil.get(id)) return { applied: false, reason: 'scrap-engine' };

  // Только вперёд: двигатель уже дальше сборки (обкатка и далее) — не двигаем.
  const rows = await listRepairStageRows(db, id);
  const pastAssembly = rows.some(
    (r) => typeof r.at === 'number' && Number.isFinite(r.at) && r.at > 0 && stageRank(r.code) > stageRank('sborka'),
  );
  if (pastAssembly) return { applied: false, reason: 'already-advanced' };

  const validDate = Number.isFinite(dateMs) && dateMs > 0 ? dateMs : nowMs();
  // Шаблон — статика шага 1: у main нет серверного контекста, а fallback-философия
  // та же, что у IPC (свежих правок названий может не быть — код линейки точен).
  const ensured = await ensureRepairStageRow(db, id, 'sborka', validDate, actor ?? 'local');
  if (!ensured.ok) return { applied: false, reason: ensured.error };
  return ensured.marked ? { applied: true } : { applied: false, reason: 'already-marked' };
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function safeStringFromJson(s: string): string | undefined {
  const v = safeJsonParse(s);
  if (typeof v === 'string') return v;
  if (v == null) return undefined;
  return String(v);
}

function toAttachmentPreviews(raw: unknown): Array<{ id: string; name: string; mime: string | null }> {
  if (!Array.isArray(raw)) return [];
  const previews: Array<{ id: string; name: string; mime: string | null }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (entry.isObsolete === true) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!id || !name) continue;
    const mime = typeof entry.mime === 'string' ? entry.mime : null;
    previews.push({ id, name, mime });
    if (previews.length >= 5) break;
  }
  return previews;
}



/**
 * Варианты для списка «Установленный характер дефекта»: встроенные плюс всё, что уже
 * вводили на этом заводе. Справочник намеренно не заведён отдельным типом сущности —
 * иначе релиз требовал бы ручного посева на проде (план reclamation-tab-redesign-2026-08).
 *
 * Значения лежат в очереди рекламаций (колонка `defect_nature`); прежний EAV-атрибут
 * `reclamation_defect_nature` остаётся в списке как исторический — выпадашка не должна
 * терять характер дефекта, который вводили до перехода на очередь.
 */
export async function listReclamationDefectNatures(db: BetterSQLite3Database): Promise<string[]> {
  const used: string[] = [...(await listReclamationDefectNaturesFromQueue(db))];
  const defs = await getEngineAttrDefs(db);
  const defId = defs[RECLAMATION_DEFECT_NATURE];
  if (defId) {
    const rows = await db
      .select()
      .from(attributeValues)
      .where(and(eq(attributeValues.attributeDefId, defId), isNull(attributeValues.deletedAt)));
    for (const r of rows) {
      const v = r.valueJson ? safeJsonParse(r.valueJson) : null;
      const label = typeof v === 'string' ? v.trim() : '';
      if (label) used.push(label);
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const label of [...DEFECT_NATURE_SEED_LABELS, ...used]) {
    const key = normalizeLookupCompact(label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}
