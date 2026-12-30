import { createHash, randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { LedgerTableName } from '@matricarmz/ledger';
import {
  WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_ENGINE_BRAND,
  WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PART,
  WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PRODUCT,
  duplicateBlockReason,
  duplicateBlockReasonLabel,
  filterRowsTiered,
  isFlatWarehouseNomenclatureSpec,
  isWarehouseProductNomenclatureMirrorRow,
  keyboardLayoutVariants,
  parseContractSections,
  parsePartSerialNumbers,
  normalizeLookupCompact,
  readWarehouseNomenclatureSpec,
  resolveNomenclatureComponentTypeId,
  tryParseWarehouseProductNomenclatureMirror,
} from '@matricarmz/shared';
import type { DuplicateBlockReason, PartDimension, PartMetadata, PartSpec, PartSpecBrandLink } from '@matricarmz/shared';

import {
  AssemblyReturnMode,
  StockMovementType,
  WAREHOUSE_LOCATION_REPAIR_FUND,
  WAREHOUSE_LOCATION_SCRAP,
  WAREHOUSE_LOCATION_ASSEMBLY_IN_PROGRESS,
  WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
  WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL,
  isWorkshopWarehouseId,
  reversalMovementType,
  warehouseIncomingSourceLabel,
} from '@matricarmz/shared';
import { db } from '../database/db.js';
import { likeContainsPattern } from '../database/likePattern.js';
import {
  attributeDefs,
  attributeValues,
  directoryEngineBrands,
  directoryGoods,
  directoryNomenclatureGroups,
  directoryParts,
  directoryServices,
  directoryStockWriteOffReasons,
  directoryTools,
  directoryUnits,
  entities,
  entityTypes,
  erpContracts,
  erpCounterparties,
  erpDocumentHeaders,
  erpDocumentLines,
  erpEngineCards,
  erpEngineInstances,
  erpJournalDocuments,
  erpNomenclature,
  erpPlannedIncoming,
  erpRegStockBalance,
  erpRegStockMovements,
  erpStockReservations,
} from '../database/schema.js';
import { signAndAppendDetailed } from '../ledger/ledgerService.js';
import { EnginePhase, setEnginePhase } from './enginePhaseService.js';
import {
  mergeScrapCriterionIntoMetadata,
  normalizeScrapCriterionInMetadata,
  readPartScrapCriterion,
} from './partScrapCriterion.js';
import { recordDefectIncomingReceipt } from './defectHistoryService.js';
import {
  listWarehouseLocations,
  resolveWarehouseLocationIdByCode,
  WAREHOUSE_LOCATION_DEFAULT_UUID,
  WAREHOUSE_LOCATION_REPAIR_FUND_UUID,
} from './warehouseLocationsService.js';
import {
  linkPartInstancesToLots,
  previewDocumentPartInstanceReceipts,
  receiveDocumentPartInstances,
  type DocumentPartInstanceReceiptItem,
} from './partInstanceService.js';
import {
  applyPartLotReceiptsFromDocument,
  applyPartLotScrapsFromDocument,
  applyPartLotShipmentsFromDocument,
  previewPartLotScraps,
  previewPartLotShipments,
} from './partLotService.js';

/**
 * Phase 2.4 helper — accept either a uuid (new format) or a legacy warehouse_id-code
 * ('default', 'workshop_3', 'repair_fund', ...) and return the warehouse_location_id uuid.
 * Used in reserve / release / post hot paths where document payloads may carry either form
 * during the migration window.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function resolveLocationIdFromPayloadValue(value: string | null | undefined): Promise<string | null> {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  if (UUID_RE.test(trimmed)) return trimmed;
  return resolveWarehouseLocationIdByCode(trimmed);
}

const INCOMING_DOC_TYPES = ['inventory_opening', 'purchase_receipt', 'production_release', 'repair_recovery', 'engine_dismantling', 'customer_supplied'] as const;
const STOCK_DOC_TYPES = [
  ...INCOMING_DOC_TYPES,
  'stock_receipt',
  'stock_issue',
  'stock_transfer',
  'stock_writeoff',
  'stock_inventory',
  'assembly_consumption',
  'assembly_return',
] as const;
type StockDocType = (typeof STOCK_DOC_TYPES)[number];
type IncomingDocType = (typeof INCOMING_DOC_TYPES)[number];

/**
 * Header.payload_json флаг, переключающий ветку проводки для уже существующих docType
 * (`engine_dismantling`, `repair_recovery`) на новую семантику модуля движения деталей.
 * Документы без этого флага идут через generic-incoming-ветку (как раньше).
 */
const PARTS_MOVEMENT_MODULE_MARKER = 'parts_movement_v1' as const;

/** Включает ленивый расчёт hash-chain поверх erp_reg_stock_movements (Этап 3). */
const HASHCHAIN_ENABLED = String(process.env.MATRICA_STOCK_MOVEMENT_HASHCHAIN_ENABLED ?? '').trim().toLowerCase() === 'true';

type ResultOk<T> = { ok: true } & T;
type ResultErr = { ok: false; error: string };
type Result<T> = ResultOk<T> | ResultErr;

/** Either the root `db` connection or a transaction handle — lets write helpers run inside a tx. */
type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

type Actor = { id: string; username: string; role?: string };

type DocLineInput = {
  qty: number;
  price?: number | null;
  cost?: number | null;
  partCardId?: string | null;
  nomenclatureId?: string | null;
  /**
   * id карточки ИЗДЕЛИЯ (шаг Э6.1b): позицию изделия клиент не выбирает из списка —
   * сервер находит зеркало позиции сам, по `directory_ref_id` = id карточки.
   */
  productCardId?: string | null;
  unit?: string | null;
  batch?: string | null;
  note?: string | null;
  warehouseId?: string | null;
  fromWarehouseId?: string | null;
  toWarehouseId?: string | null;
  adjustmentQty?: number | null;
  bookQty?: number | null;
  actualQty?: number | null;
  reason?: string | null;
  payloadJson?: string | null;
};

type HeaderPayloadInput = {
  warehouseId?: string | null;
  expectedDate?: number | null;
  sourceType?: string | null;
  sourceRef?: string | null;
  contractId?: string | null;
  reason?: string | null;
  counterpartyId?: string | null;
  engineId?: string | null;
  workOrderId?: string | null;
  workOrderNo?: string | null;
};

type LookupOption = {
  id: string;
  label: string;
  code: string | null;
  meta?: Record<string, unknown>;
};

type PlannedMovement = {
  nomenclatureId: string;
  warehouseId: string;
  movementType: string;
  direction: 'in' | 'out';
  qty: number;
  delta: number;
  reason: string | null;
  counterpartyId: string | null;
  engineId?: string | null;
  /**
   * Договор, по которому позиция пришла на склад (промт КАРМАНА #877, п.11).
   * null — движение вне договора. Пишется в erp_reg_stock_movements.contract_id.
   */
  contractId?: string | null;
};

type PlannedIncomingRow = {
  documentHeaderId: string;
  expectedDate: number;
  warehouseId: string;
  nomenclatureId: string;
  qty: number;
  unit: string | null;
  sourceType: string;
  sourceRef: string | null;
  note: string | null;
};

const PART_DETAILS_GROUP_NAME = 'Детали';

/**
 * Группа номенклатуры для зеркал марок двигателей: та же, что у готовой
 * продукции (марка — это двигатель как позиция). На проде группа есть
 * («Производство · Готовая продукция (двигатели)»), но найти её надо по
 * названию — id жёстко не вшиваем.
 */
const ENGINE_BRAND_NOMENCLATURE_GROUP_NAME = 'Производство · Готовая продукция (двигатели)';

/**
 * Группа номенклатуры для позиций ИЗДЕЛИЙ (нитка «карточка продукции», шаг Э6.1).
 *
 * Своя группа, а не та же, что у марок двигателей: в её названии прямо стоит
 * «(двигатели)» — изделия туда не попадают. Ищется по названию (id жёстко не вшиваем),
 * заводится при первом зеркале.
 */
const PRODUCT_NOMENCLATURE_GROUP_NAME = 'Производство · Готовая продукция (изделия)';

function nowMs() {
  return Date.now();
}

function isStockDocType(value: string): value is StockDocType {
  return (STOCK_DOC_TYPES as readonly string[]).includes(value);
}

function isIncomingDocType(value: string): value is IncomingDocType {
  return (INCOMING_DOC_TYPES as readonly string[]).includes(value);
}

function resolveIncomingSourceType(docType: string): string {
  if (docType === 'inventory_opening') return 'opening_balance';
  if (docType === 'purchase_receipt') return 'supplier_purchase';
  if (docType === 'production_release') return 'production_release';
  if (docType === 'repair_recovery') return 'repair_recovery';
  if (docType === 'engine_dismantling') return 'engine_dismantling';
  return 'supplier_purchase';
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    return {};
  } catch {
    return {};
  }
}

function strField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function numField(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  const asNum = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(asNum) ? asNum : undefined;
}

function parseJsonScalar(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(String(raw)) as unknown;
    if (parsed == null) return null;
    if (typeof parsed === 'string') {
      const trimmed = parsed.trim();
      return trimmed ? trimmed : null;
    }
    if (typeof parsed === 'number' || typeof parsed === 'boolean') return String(parsed);
    return null;
  } catch {
    const trimmed = String(raw).trim();
    return trimmed ? trimmed : null;
  }
}

/** Скаляры как строка; объекты/массивы — JSON-строка (нужно для `properties_json` шаблонов и др. JSON-полей). */
function parseMasterdataAttrValue(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  try {
    const parsed = JSON.parse(s) as unknown;
    if (parsed == null) return null;
    if (typeof parsed === 'object') return JSON.stringify(parsed);
    if (typeof parsed === 'string') {
      const trimmed = parsed.trim();
      return trimmed ? trimmed : null;
    }
    if (typeof parsed === 'number' || typeof parsed === 'boolean') return String(parsed);
    return null;
  } catch {
    return s;
  }
}

function buildLookupMap(rows: LookupOption[]) {
  return new Map(rows.map((row) => [row.id, row]));
}

function readLookupLabel(rows: Map<string, LookupOption>, id: string | null | undefined): string | null {
  const safeId = String(id ?? '').trim();
  if (!safeId) return null;
  return rows.get(safeId)?.label ?? null;
}

function normalizeItemTypeToCategory(itemType: string): 'engine' | 'component' | 'assembly' {
  const t = String(itemType || '').toLowerCase();
  if (t === 'engine') return 'engine';
  if (t === 'product' || t === 'semi_product' || t === 'assembly') return 'assembly';
  return 'component';
}

const NOMENCLATURE_ITEM_TYPE_CODE = 'nomenclature_item_type';
const NOMENCLATURE_PROPERTY_CODE = 'nomenclature_property';
const NOMENCLATURE_TEMPLATE_CODE = 'nomenclature_template';

type GovernanceTemplatePayload = {
  templateId: string;
  propertyValues: Record<string, unknown>;
};

async function getEntityTypeIdByCode(typeCode: string): Promise<string | null> {
  const typeRows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, typeCode), isNull(entityTypes.deletedAt)))
    .limit(1);
  return typeRows[0]?.id ? String(typeRows[0].id) : null;
}

async function ensureTypeAndDefs(
  typeCode: string,
  typeName: string,
  defs: Array<{ code: string; name: string; dataType: string; sortOrder: number; isRequired?: boolean }>,
): Promise<string> {
  const ts = nowMs();
  let typeId = await getEntityTypeIdByCode(typeCode);
  if (!typeId) {
    typeId = randomUUID();
    await db.insert(entityTypes).values({
      id: typeId,
      code: typeCode,
      name: typeName,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
      lastServerSeq: null,
    });
  }
  const existingDefs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId as any), isNull(attributeDefs.deletedAt)));
  const existingCodeSet = new Set(existingDefs.map((row) => String(row.code)));
  for (const def of defs) {
    if (existingCodeSet.has(def.code)) continue;
    await db.insert(attributeDefs).values({
      id: randomUUID(),
      entityTypeId: typeId as any,
      code: def.code,
      name: def.name,
      dataType: def.dataType,
      isRequired: Boolean(def.isRequired),
      sortOrder: def.sortOrder,
      metaJson: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
      lastServerSeq: null,
    });
  }
  return typeId;
}

async function ensureNomenclatureGovernanceMeta(): Promise<void> {
  await ensureTypeAndDefs(NOMENCLATURE_ITEM_TYPE_CODE, 'Типы номенклатуры', [
    { code: 'code', name: 'Код', dataType: 'text', sortOrder: 10, isRequired: true },
    { code: 'name', name: 'Название', dataType: 'text', sortOrder: 20, isRequired: true },
    { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 30 },
  ]);
  await ensureTypeAndDefs(NOMENCLATURE_PROPERTY_CODE, 'Свойства номенклатуры', [
    { code: 'code', name: 'Код', dataType: 'text', sortOrder: 10, isRequired: true },
    { code: 'name', name: 'Название', dataType: 'text', sortOrder: 20, isRequired: true },
    { code: 'data_type', name: 'Тип значения', dataType: 'text', sortOrder: 30, isRequired: true },
    { code: 'is_required', name: 'Обязательное', dataType: 'boolean', sortOrder: 40 },
    { code: 'options_json', name: 'Опции', dataType: 'json', sortOrder: 50 },
    { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 60 },
  ]);
  await ensureTypeAndDefs(NOMENCLATURE_TEMPLATE_CODE, 'Шаблоны номенклатуры', [
    { code: 'code', name: 'Код', dataType: 'text', sortOrder: 10, isRequired: true },
    { code: 'name', name: 'Название', dataType: 'text', sortOrder: 20, isRequired: true },
    { code: 'item_type_code', name: 'Код типа', dataType: 'text', sortOrder: 30 },
    { code: 'directory_kind', name: 'Источник', dataType: 'text', sortOrder: 40 },
    { code: 'properties_json', name: 'Состав свойств', dataType: 'json', sortOrder: 50 },
    { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 60 },
  ]);
}

const DEFAULT_NOMENCLATURE_PROPERTY_SEEDS: Array<{
  code: string;
  name: string;
  dataType: string;
  description?: string;
  optionsJson?: string | null;
}> = [
  { code: 'partner_sku', name: 'Артикул поставщика', dataType: 'text', description: 'Код номенклатуры у поставщика' },
  { code: 'manufacturer', name: 'Производитель', dataType: 'text' },
  { code: 'country_origin', name: 'Страна происхождения', dataType: 'text' },
  { code: 'tnved', name: 'ТН ВЭД', dataType: 'text', description: 'Код ТН ВЭД ЕАЭС' },
  { code: 'okpd2', name: 'ОКПД2', dataType: 'text' },
  { code: 'weight_net_kg', name: 'Вес нетто, кг', dataType: 'number' },
  { code: 'volume_m3', name: 'Объём, м³', dataType: 'number' },
  { code: 'dimensions_mm', name: 'Габариты (Д×Ш×В), мм', dataType: 'text' },
  { code: 'material', name: 'Материал', dataType: 'text' },
  { code: 'quality_grade', name: 'Сорт / качество', dataType: 'text' },
  { code: 'warranty_months', name: 'Гарантия, мес', dataType: 'number' },
  { code: 'accounting_group', name: 'Группа фин. учёта', dataType: 'text' },
  { code: 'storage_conditions', name: 'Условия хранения', dataType: 'text' },
  { code: 'purchase_note', name: 'Комментарий для закупки', dataType: 'text' },
  { code: 'vat_rate', name: 'Ставка НДС, %', dataType: 'number' },
  { code: 'min_ship_qty', name: 'Мин. партия отгрузки', dataType: 'number' },
  { code: 'drawing_no', name: 'Чертёж / № документации', dataType: 'text', description: 'Номер чертежа или техпаспорта' },
  { code: 'gost_tu', name: 'ГОСТ / ТУ', dataType: 'text', description: 'Стандарт, по которому изготовлена позиция' },
  { code: 'inventory_no', name: 'Инвентарный номер', dataType: 'text', description: 'Для инструмента и оснастки' },
  { code: 'service_life_h', name: 'Ресурс, ч', dataType: 'number', description: 'Наработка до списания/проверки' },
  { code: 'calibration_period_m', name: 'Период поверки, мес', dataType: 'number' },
  { code: 'last_calibration_at', name: 'Последняя поверка', dataType: 'date' },
  { code: 'shelf_life_m', name: 'Срок хранения, мес', dataType: 'number' },
  { code: 'analogues', name: 'Аналоги', dataType: 'text', description: 'Артикулы взаимозаменяемых позиций' },
  { code: 'tolerance_class', name: 'Класс точности', dataType: 'text' },
  { code: 'engine_power_kw', name: 'Мощность, кВт', dataType: 'number' },
  { code: 'engine_displacement_l', name: 'Рабочий объём, л', dataType: 'number' },
  { code: 'service_time_norm_min', name: 'Норма времени, мин', dataType: 'number', description: 'Базовая трудоёмкость услуги' },
  { code: 'service_grade', name: 'Разряд работ', dataType: 'text', description: 'Квалификационный разряд исполнителя' },
];

const DEFAULT_NOMENCLATURE_KIND_TO_PROPERTY_CODES: Record<string, string[]> = {
  part: ['drawing_no', 'gost_tu', 'manufacturer', 'material', 'partner_sku', 'weight_net_kg', 'dimensions_mm', 'tolerance_class', 'analogues', 'quality_grade'],
  assembly: ['drawing_no', 'gost_tu', 'manufacturer', 'weight_net_kg', 'dimensions_mm', 'analogues', 'purchase_note'],
  engine: ['manufacturer', 'engine_power_kw', 'engine_displacement_l', 'weight_net_kg', 'drawing_no', 'partner_sku', 'country_origin'],
  component: ['manufacturer', 'partner_sku', 'analogues', 'weight_net_kg', 'dimensions_mm', 'country_origin', 'tnved'],
  material: ['gost_tu', 'manufacturer', 'partner_sku', 'storage_conditions', 'shelf_life_m', 'weight_net_kg', 'tnved'],
  consumable: ['manufacturer', 'partner_sku', 'analogues', 'shelf_life_m', 'storage_conditions', 'min_ship_qty'],
  tool: ['inventory_no', 'manufacturer', 'partner_sku', 'service_life_h', 'calibration_period_m', 'last_calibration_at', 'warranty_months', 'storage_conditions'],
  good: ['manufacturer', 'partner_sku', 'tnved', 'vat_rate', 'min_ship_qty', 'weight_net_kg', 'purchase_note'],
  service: ['service_time_norm_min', 'service_grade', 'accounting_group', 'vat_rate', 'purchase_note'],
  engine_brand: ['manufacturer', 'country_origin', 'purchase_note'],
};

const DEFAULT_NOMENCLATURE_TEMPLATE_LABELS: Record<string, string> = {
  part: 'Стандарт: деталь',
  assembly: 'Стандарт: сборочная единица',
  engine: 'Стандарт: двигатель',
  component: 'Стандарт: комплектующее',
  material: 'Стандарт: материал',
  consumable: 'Стандарт: расходник',
  tool: 'Стандарт: инструмент',
  good: 'Стандарт: товар',
  service: 'Стандарт: услуга',
  engine_brand: 'Стандарт: марка двигателя',
};

const DEFAULT_NOMENCLATURE_TEMPLATE_ITEM_TYPE: Record<string, string> = {
  part: 'part',
  assembly: 'assembly',
  engine: 'engine',
  component: 'component',
  material: 'material',
  consumable: 'consumable',
  tool: 'tool',
  good: 'good',
  service: 'service',
  engine_brand: 'engine_brand',
};

function isEmptyTemplatePropertiesJson(raw: string | null | undefined): boolean {
  const s = raw == null ? '' : String(raw).trim();
  if (!s) return true;
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) && v.length === 0;
  } catch {
    return false;
  }
}

function buildNomenclatureTemplatePropertiesPayload(propertyIds: string[]): string {
  const arr = propertyIds.filter(Boolean).map((id, i) => ({ propertyId: id, sortOrder: i * 10 }));
  return JSON.stringify(arr);
}

function defaultNomenclatureTemplateLabel(kind: string): string {
  return DEFAULT_NOMENCLATURE_TEMPLATE_LABELS[kind] ?? `Стандарт: ${kind}`;
}

let defaultNomenclatureGovernanceSeed: Promise<void> | null = null;

async function runDefaultNomenclatureGovernanceSeed(): Promise<void> {
  const propRows = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_PROPERTY_CODE);
  const propertyIdByCode = new Map(propRows.map((r) => [String(r.attrs.code ?? '').trim().toLowerCase(), r.id]));

  for (const p of DEFAULT_NOMENCLATURE_PROPERTY_SEEDS) {
    const code = p.code.trim().toLowerCase();
    const existingId = propertyIdByCode.get(code);
    const res = await upsertWarehouseNomenclatureProperty({
      ...(existingId ? { id: existingId } : {}),
      code,
      name: p.name,
      dataType: p.dataType,
      description: p.description ?? null,
      optionsJson: p.optionsJson ?? null,
      isRequired: false,
    });
    if (!res.ok) throw new Error(res.error);
    propertyIdByCode.set(code, res.id);
  }

  const refreshedProps = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_PROPERTY_CODE);
  const idByCode = new Map(refreshedProps.map((r) => [String(r.attrs.code ?? '').trim().toLowerCase(), r.id]));

  const templateRows = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_TEMPLATE_CODE);

  for (const kind of Object.keys(DEFAULT_NOMENCLATURE_KIND_TO_PROPERTY_CODES)) {
    const templateCode = `default_${kind}`;
    const codes = DEFAULT_NOMENCLATURE_KIND_TO_PROPERTY_CODES[kind] ?? [];
    const ids = codes.map((c) => idByCode.get(c.toLowerCase())).filter((x): x is string => Boolean(x));
    if (!ids.length) continue;
    const existing = templateRows.find((r) => String(r.attrs.code ?? '').trim().toLowerCase() === templateCode);
    const itemTypeCode = DEFAULT_NOMENCLATURE_TEMPLATE_ITEM_TYPE[kind] ?? kind;
    const res = await upsertWarehouseNomenclatureTemplate({
      ...(existing ? { id: existing.id } : {}),
      code: templateCode,
      name: defaultNomenclatureTemplateLabel(kind),
      itemTypeCode,
      directoryKind: kind,
      propertiesJson: buildNomenclatureTemplatePropertiesPayload(ids),
      description: 'Автоматически созданный шаблон; состав можно менять в справочнике.',
    });
    if (!res.ok) throw new Error(res.error);
  }

  const templatesAfter = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_TEMPLATE_CODE);
  for (const row of templatesAfter) {
    const code = String(row.attrs.code ?? '').trim().toLowerCase();
    if (!code.startsWith('legacy_')) continue;
    const rawJson = row.attrs.properties_json;
    if (!isEmptyTemplatePropertiesJson(rawJson == null ? '' : String(rawJson))) continue;
    const dk = String(row.attrs.directory_kind ?? '').trim().toLowerCase();
    const codes = DEFAULT_NOMENCLATURE_KIND_TO_PROPERTY_CODES[dk];
    if (!codes?.length) continue;
    const ids = codes.map((c) => idByCode.get(c.toLowerCase())).filter((x): x is string => Boolean(x));
    if (!ids.length) continue;
    const res = await upsertWarehouseNomenclatureTemplate({
      id: row.id,
      code,
      name: String(row.attrs.name ?? code).trim() || code,
      itemTypeCode: row.attrs.item_type_code == null || String(row.attrs.item_type_code).trim() === '' ? null : String(row.attrs.item_type_code),
      directoryKind: dk || null,
      propertiesJson: buildNomenclatureTemplatePropertiesPayload(ids),
      description: row.attrs.description == null || String(row.attrs.description).trim() === '' ? null : String(row.attrs.description),
    });
    if (!res.ok) throw new Error(res.error);
  }
}

async function ensureDefaultNomenclatureGovernanceSeeded(): Promise<void> {
  if (defaultNomenclatureGovernanceSeed) {
    await defaultNomenclatureGovernanceSeed;
    return;
  }
  defaultNomenclatureGovernanceSeed = (async () => {
    await runDefaultNomenclatureGovernanceSeed();
  })();
  try {
    await defaultNomenclatureGovernanceSeed;
  } catch (e) {
    defaultNomenclatureGovernanceSeed = null;
    throw e;
  }
}

function parseGovernanceSpecPayload(raw: string | null | undefined): GovernanceTemplatePayload | null {
  const payload = parseJsonObject(raw ?? null);
  const templateId = strField(payload, 'templateId');
  if (!templateId) return null;
  const propertyValuesRaw = payload.propertyValues;
  const propertyValues =
    propertyValuesRaw && typeof propertyValuesRaw === 'object' && !Array.isArray(propertyValuesRaw)
      ? (propertyValuesRaw as Record<string, unknown>)
      : {};
  return { templateId, propertyValues };
}

async function listMasterdataLookup(typeCode: string): Promise<LookupOption[]> {
  const typeRows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, typeCode), isNull(entityTypes.deletedAt)))
    .limit(1);
  const typeId = typeRows[0]?.id ? String(typeRows[0].id) : '';
  if (!typeId) return [];

  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId as any), isNull(attributeDefs.deletedAt)))
    .orderBy(asc(attributeDefs.sortOrder), asc(attributeDefs.code));
  const defById = new Map(defs.map((def) => [String(def.id), String(def.code)]));
  const knownCodes = new Set(defs.map((def) => String(def.code)));

  const rows = await db
    .select({ id: entities.id, updatedAt: entities.updatedAt })
    .from(entities)
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt)))
    .orderBy(asc(entities.updatedAt));
  if (!rows.length) return [];

  const entityIds = rows.map((row) => String(row.id));
  const defIds = defs.map((def) => String(def.id));
  const values =
    defIds.length > 0
      ? await db
          .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
          .from(attributeValues)
          .where(
            and(
              inArray(attributeValues.entityId, entityIds as any),
              inArray(attributeValues.attributeDefId, defIds as any),
              isNull(attributeValues.deletedAt),
            ),
          )
      : [];

  const attrsByEntity = new Map<string, Record<string, string | null>>();
  for (const row of values) {
    const entityId = String(row.entityId);
    const attrCode = defById.get(String(row.attributeDefId));
    if (!attrCode) continue;
    const current = attrsByEntity.get(entityId) ?? {};
    current[attrCode] = parseJsonScalar(row.valueJson);
    attrsByEntity.set(entityId, current);
  }

  // full_name — метка сотрудников (EAV employee не имеет привычного `name`).
  const labelCode = ['name', 'title', 'label', 'full_name'].find((code) => knownCodes.has(code)) ?? (knownCodes.has('code') ? 'code' : null);
  return rows
    .map((row) => {
      const entityId = String(row.id);
      const attrs = attrsByEntity.get(entityId) ?? {};
      const label = String((labelCode ? attrs[labelCode] : null) ?? attrs.code ?? entityId).trim();
      const code = attrs.code ?? null;
      const meta = Object.fromEntries(
        Object.entries({
          address: attrs.address ?? null,
          description: attrs.description ?? null,
        }).filter((entry) => entry[1] != null),
      );
      return {
        id: entityId,
        label,
        code,
        ...(Object.keys(meta).length ? { meta } : {}),
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

async function listMasterdataEntitiesWithAttrs(
  typeCode: string,
): Promise<Array<{ id: string; attrs: Record<string, string | null> }>> {
  const typeId = await getEntityTypeIdByCode(typeCode);
  if (!typeId) return [];
  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId as any), isNull(attributeDefs.deletedAt)));
  const defById = new Map(defs.map((def) => [String(def.id), String(def.code)] as const));
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt)));
  const entityIds = rows.map((row) => String(row.id));
  if (entityIds.length === 0) return [];
  const values = await db
    .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(inArray(attributeValues.entityId, entityIds as any), isNull(attributeValues.deletedAt)));
  const attrsByEntity = new Map<string, Record<string, string | null>>();
  for (const value of values) {
    const entityId = String(value.entityId);
    const code = defById.get(String(value.attributeDefId));
    if (!code) continue;
    const bag = attrsByEntity.get(entityId) ?? {};
    bag[code] = parseMasterdataAttrValue(value.valueJson);
    attrsByEntity.set(entityId, bag);
  }
  return rows.map((row) => ({
    id: String(row.id),
    attrs: attrsByEntity.get(String(row.id)) ?? {},
  }));
}

async function upsertMasterdataEntityByTypeCode(args: {
  typeCode: string;
  typeName: string;
  defs: Array<{ code: string; name: string; dataType: string; sortOrder: number; isRequired?: boolean }>;
  id?: string;
  attrs: Record<string, string | null>;
}): Promise<Result<{ id: string }>> {
  try {
    const typeId = await ensureTypeAndDefs(args.typeCode, args.typeName, args.defs);
    const ts = nowMs();
    const id = String(args.id || randomUUID());
    await db
      .insert(entities)
      .values({
        id,
        typeId: typeId as any,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
        lastServerSeq: null,
      })
      .onConflictDoUpdate({
        target: entities.id,
        set: { typeId: typeId as any, updatedAt: ts, deletedAt: null, syncStatus: 'synced' },
      });
    const defs = await db
      .select({ id: attributeDefs.id, code: attributeDefs.code })
      .from(attributeDefs)
      .where(and(eq(attributeDefs.entityTypeId, typeId as any), isNull(attributeDefs.deletedAt)));
    const defMap = new Map(defs.map((row) => [String(row.code), String(row.id)] as const));
    for (const [code, value] of Object.entries(args.attrs)) {
      const defId = defMap.get(code);
      if (!defId) continue;
      await db
        .insert(attributeValues)
        .values({
          id: randomUUID(),
          entityId: id as any,
          attributeDefId: defId as any,
          valueJson: value == null ? null : JSON.stringify(value),
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
          syncStatus: 'synced',
          lastServerSeq: null,
        })
        .onConflictDoUpdate({
          target: [attributeValues.entityId, attributeValues.attributeDefId],
          set: {
            valueJson: value == null ? null : JSON.stringify(value),
            updatedAt: ts,
            deletedAt: null,
            syncStatus: 'synced',
          },
        });
    }
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function deleteMasterdataEntityByTypeCode(args: { typeCode: string; id: string }): Promise<Result<{ id: string }>> {
  try {
    const typeId = await getEntityTypeIdByCode(args.typeCode);
    if (!typeId) return { ok: false, error: `Не найден тип справочника: ${args.typeCode}` };
    const ts = nowMs();
    await db
      .update(entities)
      .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' })
      .where(and(eq(entities.id, args.id), eq(entities.typeId, typeId as any), isNull(entities.deletedAt)));
    return { ok: true, id: args.id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function ensureDefaultWarehouse(rows: LookupOption[]): LookupOption[] {
  if (rows.some((row) => row.id === 'default')) return rows;
  /** Плейсхолдер id не меняем (`default`); `code: null` — чтобы в UI не дублировалось «(default)» рядом с названием. */
  return [{ id: 'default', label: 'Склад по умолчанию', code: null }, ...rows];
}

async function ensurePartNomenclatureGroup(): Promise<string | null> {
  return ensureNomenclatureGroupByName(PART_DETAILS_GROUP_NAME, 'Продукция');
}

/**
 * Группа номенклатуры по названию: находит живую группу с таким именем, а если её
 * нет — заводит (с видом `kind`).
 *
 * Одно место на все зеркала: и детали, и марки двигателей зеркалятся в номенклатуру,
 * и группа у них — своя («Детали» / «Производство · Готовая продукция (двигатели)»).
 * Копия этого кода для второго зеркала разошлась бы при первой правке.
 */
async function ensureNomenclatureGroupByName(groupName: string, kind: string): Promise<string | null> {
  const ts = nowMs();
  const typeRows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'nomenclature_group'), isNull(entityTypes.deletedAt)))
    .limit(1);
  const typeId = typeRows[0]?.id ? String(typeRows[0].id) : '';
  if (!typeId) return null;

  const attrRows = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId as any), isNull(attributeDefs.deletedAt)));
  const nameDefId = attrRows.find((row) => String(row.code) === 'name')?.id;
  const kindDefId = attrRows.find((row) => String(row.code) === 'kind')?.id;
  if (!nameDefId) return null;

  const rows = await db
    .select({ id: entities.id, valueJson: attributeValues.valueJson })
    .from(entities)
    .innerJoin(attributeValues, and(eq(attributeValues.entityId, entities.id), eq(attributeValues.attributeDefId, nameDefId as any)))
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt), isNull(attributeValues.deletedAt)));
  const existing = rows.find((row) => parseJsonScalar(row.valueJson) === groupName);
  if (existing?.id) return String(existing.id);

  const entityId = randomUUID();
  await db.insert(entities).values({
    id: entityId,
    typeId: typeId as any,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  await db.insert(attributeValues).values({
    id: randomUUID(),
    entityId: entityId as any,
    attributeDefId: nameDefId as any,
    valueJson: JSON.stringify(groupName),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  if (kindDefId) {
    await db.insert(attributeValues).values({
      id: randomUUID(),
      entityId: entityId as any,
      attributeDefId: kindDefId as any,
      valueJson: JSON.stringify(kind),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    });
  }
  return entityId;
}

// Phase 2 (parts→nomenclature) one-off backfill: create an erp_nomenclature row for any
// directory_parts that lacks one ("orphans"). The parts→nomenclature mirror is off in
// `directory` mode, so parts created/edited after the switch never got a nomenclature row;
// after Stage E.2 the openPart→openNomenclature redirect would show «Позиция не найдена»
// for them. Uses the same signed upsert path as the legacy mirror
// (upsertWarehouseNomenclature with an explicit id → upsert branch, change-log/ledger
// consistent with the existing linked-part rows). CREATE-only — never retires. Idempotent.
// Creates the erp_nomenclature mirror row for one directory_parts row (the "складская
// карточка"). The client syncs erp_nomenclature, not directory_parts, so without this row
// a part is invisible in the warehouse nomenclature list ("без складской карточки" в модуле
// дублей). Used both by createDirectoryPart (so new parts get a card immediately) and by the
// backfill below (for legacy orphans). CREATE/upsert via the signed path. Pass groupId to
// avoid re-resolving the details group per row in a loop.
async function ensurePartNomenclatureMirror(
  part: { id: string; name: string; code: string | null },
  groupId?: string | null,
): Promise<Result<{ id: string }>> {
  const detailsGroupId = groupId !== undefined ? groupId : await ensurePartNomenclatureGroup();
  const id = part.id;
  const name = String(part.name ?? '').trim() || `Деталь ${id.slice(0, 8)}`;
  // Deep-dedup Ф1 (owner decision 2026-07-12): no synthetic DET- fallback — a part
  // without a real article gets an EMPTY code (honest «артикула нет», operator can
  // fill it in later). The code uniques on both stores are partial (exclude '').
  const article = part.code ? String(part.code).trim() : '';
  const code = article;
  const specJson = JSON.stringify({
    source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PART,
    partId: id,
    ...(article ? { article } : {}),
  });
  return upsertWarehouseNomenclature({
    id,
    code,
    name,
    itemType: 'product',
    directoryKind: 'part',
    directoryRefId: id,
    groupId: detailsGroupId ?? null,
    specJson,
    isActive: true,
  });
}

export async function backfillMissingPartNomenclature(
  opts: { apply?: boolean } = {},
): Promise<{ orphans: Array<{ id: string; name: string; code: string | null }>; created: string[]; failed: Array<{ id: string; error: string }> }> {
  // A part counts as mirrored via EITHER convention: id-identity (the default
  // ensurePartNomenclatureMirror shape) OR the directory_ref bridge (G1 — e.g. an
  // adopted legacy nomenclature row linked by warehouse:link-nomenclature-to-part).
  const orphanRows = await db
    .select({
      id: directoryParts.id,
      name: directoryParts.name,
      code: directoryParts.code,
    })
    .from(directoryParts)
    .leftJoin(
      erpNomenclature,
      and(
        or(eq(erpNomenclature.id, directoryParts.id), eq(erpNomenclature.directoryRefId, directoryParts.id)),
        isNull(erpNomenclature.deletedAt),
      ),
    )
    .where(and(isNull(directoryParts.deletedAt), isNull(erpNomenclature.id)));

  const orphans = orphanRows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    code: row.code ? String(row.code) : null,
  }));
  const created: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  if (!opts.apply || orphanRows.length === 0) return { orphans, created, failed };

  const detailsGroupId = await ensurePartNomenclatureGroup();
  for (const row of orphanRows) {
    const id = String(row.id);
    const res = await ensurePartNomenclatureMirror(
      { id, name: String(row.name ?? ''), code: row.code ? String(row.code) : null },
      detailsGroupId,
    );
    if (res.ok) created.push(id);
    else failed.push({ id, error: res.error ?? 'unknown' });
  }
  return { orphans, created, failed };
}

/**
 * ЗЕРКАЛО МАРКИ ДВИГАТЕЛЯ в номенклатуре (нитка «карточка продукции», шаг Э3.1).
 *
 * Заказ владельца 17.12.2026: «в карточке двигателя выбирать не только марку
 * двигателя но и другие типы номенклатуры» ⇒ марка должна быть ПОЗИЦИЕЙ
 * номенклатуры, а не только записью справочника. Карточка экземпляра ссылается
 * на позицию (`nomenclature_id`), и для двигателя это позиция его марки.
 *
 * ПРАВИЛА (решения владельца и замер по боевой базе 18.12.2026):
 *  · **одна марка — одна позиция.** Дубли в номенклатуре владелец запретил прямо,
 *    поэтому идемпотентность проверяется ПО ОБЕИМ конвенциям: строка считается
 *    зеркалом марки, если `erp_nomenclature.id = brand.id` **ИЛИ**
 *    `directory_ref_id = brand.id`. Уникального индекса на `directory_ref_id`
 *    нет — без явной проверки второй дубль прошёл бы.
 *  · **артикула у марки нет** ⇒ `code = ''` (частичный unique допускает пустой
 *    код — так же, как у деталей без артикула, deep-dedup Ф1).
 *  · **`item_type = 'engine_brand'`, `category = 'engine'`** — это единственная
 *    пара, которую принимает система: шаблон `default_engine_brand` на проде
 *    именно такой, а `upsertWarehouseNomenclature` отбивает строку, если тип
 *    позиции не совпал с типом шаблона. `product` у зеркал деталей — историческое
 *    расхождение, которое повторять не надо
 *    (`docs/pending/contract-position-receipt-877.md` §5).
 *
 * ⚠️ Справочник типов номенклатуры (`nomenclature_item_type`) на проде ПУСТ ⇒
 * проверка «тип есть в справочнике» не срабатывает. Если его когда-нибудь
 * заполнят, в нём должен быть тип `engine_brand` — иначе сервер отобьёт зеркало
 * («Недопустимый тип номенклатуры»), и позиции марок перестанут заводиться.
 * Тип есть в домене (`shared/src/domain/warehouse.ts`: `NomenclatureItemType`).
 *
 * Зеркало создаётся для УЖЕ СУЩЕСТВУЮЩЕЙ марки (`directory_engine_brands`).
 * Новую марку заводит оператор, и её позиция — отдельный шаг (Э3.2): клиентский
 * сценарий «создать позицию из справочника» для `engine_brand` создаёт НОВУЮ
 * карточку марки, а это второй марка в справочнике.
 */
export async function ensureEngineBrandNomenclatureMirror(
  brand: { id: string; name: string },
  groupId?: string | null,
): Promise<Result<{ id: string }>> {
  const brandId = String(brand.id ?? '').trim();
  if (!brandId) return { ok: false, error: 'пустой id марки' };
  const name = String(brand.name ?? '').trim() || `Марка ${brandId.slice(0, 8)}`;

  // Идемпотентность по обеим конвенциям (см. комментарий выше): иначе вторая
  // позиция той же марки прошла бы мимо. Но нашёдшаяся строка — это зеркало
  // марки ТОЛЬКО если она именно зеркало (`directory_kind='engine_brand'`):
  // посторонняя позиция с совпавшим id не должна молча выдавать себя за марку.
  const rows = await db
    .select({
      id: erpNomenclature.id,
      directoryKind: erpNomenclature.directoryKind,
      directoryRefId: erpNomenclature.directoryRefId,
      deletedAt: erpNomenclature.deletedAt,
    })
    .from(erpNomenclature)
    .where(or(eq(erpNomenclature.id, brandId as any), eq(erpNomenclature.directoryRefId, brandId as any)))
    .limit(5);
  const mirror = rows.find(
    (row) => String(row.directoryKind ?? '') === 'engine_brand' && String(row.id) === brandId,
  ) ?? rows.find((row) => String(row.directoryKind ?? '') === 'engine_brand' && String(row.directoryRefId ?? '') === brandId);
  if (mirror) {
    // Снятая строка — тоже занятый id: воскрешать её молча нельзя, такую марку
    // бэкофилл отдаёт отдельным списком.
    if (mirror.deletedAt != null) {
      return { ok: false, error: 'зеркало марки снято — разбор вручную (строка удалена)' };
    }
    return { ok: true, id: String(mirror.id) };
  }
  const foreign = rows.find((row) => String(row.directoryKind ?? '') !== 'engine_brand');
  if (foreign) {
    return {
      ok: false,
      error: `id занят посторонней позицией номенклатуры (источник: ${foreign.directoryKind ?? 'без источника'})`,
    };
  }

  const group = groupId !== undefined ? groupId : await ensureNomenclatureGroupByName(ENGINE_BRAND_NOMENCLATURE_GROUP_NAME, 'Продукция');
  const units = await listUnitLookup();
  const unitId = units[0]?.id ? String(units[0].id) : null;
  // Шаблон номенклатуры — тот же, что и у клиентского пути (`default_engine_brand`):
  // с ним сервер сверяет тип позиции и источник («Шаблон не соответствует
  // выбранному типу номенклатуры») ⇒ расхождение типа поймается на записи, а не
  // на list'е номенклатуры.
  await ensureDefaultNomenclatureGovernanceSeeded();
  const templates = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_TEMPLATE_CODE);
  const templateId = String(
    templates.find((row) => String(row.attrs.code ?? '').trim().toLowerCase() === 'default_engine_brand')?.id ?? '',
  );
  const specJson = JSON.stringify({
    source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_ENGINE_BRAND,
    brandId,
    ...(templateId ? { templateId } : {}),
  });
  return upsertWarehouseNomenclature({
    id: brandId,
    code: '',
    name,
    itemType: 'engine_brand',
    category: 'engine',
    directoryKind: 'engine_brand',
    directoryRefId: brandId,
    directoryRefName: name,
    groupId: group ?? null,
    unitId,
    specJson,
    isActive: true,
  });
}

/**
 * ЗЕРКАЛО КАРТОЧКИ ИЗДЕЛИЯ в номенклатуре (нитка «карточка продукции», шаг Э6.1).
 *
 * **Решение владельца 21.12.2026:** склад продукции — «полный склад» (вариант А), остаток
 * изделия — **по позиции номенклатуры** (0 миграций, как у деталей). Позиция изделия —
 * **зеркало карточки экземпляра**: `id` = id карточки, `directory_kind='product'`,
 * `directory_ref_id` = id карточки, `item_type='product'` («Готовая продукция», домен
 * `shared/src/domain/warehouse.ts`).
 *
 * ПРАВИЛА:
 *  · **идемпотентность по ссылке на карточку** (`directory_ref_id`), а не по имени:
 *    переименование изделия не плодит вторую позицию. Снятое зеркало молча не воскрешаем —
 *    разбор вручную (как у зеркала марки).
 *  · **артикула у изделия нет** ⇒ `code = ''` (частичный unique допускает пустой код — так
 *    же, как у деталей без артикула, deep-dedup Ф1).
 *  · **`item_type='product'`** — согласованный тип (в домене он есть и подписан: «остаток
 *    готовой продукции живёт на позициях изделий»). Расхождение живых строк (`part`) и
 *    зеркал (`product`), о котором писал `docs/pending/contract-position-receipt-877.md` §5,
 *    здесь НЕ повторяем: у позиции изделия один тип — `product`.
 *  · Позиция изделия — **не общая позиция номенклатуры**: в общем списке и в пикерах её
 *    нет (`listWarehouseNomenclature` исключает `directory_kind='product'` без явного
 *    фильтра), иначе оператор выбрал бы зеркало чужой карточки.
 *
 * Судьба зеркала при снятии карточки — отдельный вопрос (Э6.1b): снятая карточка не должна
 * молча уносить складской остаток.
 */
export async function ensureProductNomenclatureMirror(
  card: { id: string; name: string },
  groupId?: string | null,
): Promise<Result<{ id: string }>> {
  const cardId = String(card.id ?? '').trim();
  if (!cardId) return { ok: false, error: 'пустой id карточки изделия' };
  const name = String(card.name ?? '').trim() || `Изделие ${cardId.slice(0, 8)}`;

  // Идемпотентность по обеим конвенциям (как у зеркала марки): по `id` позиции и по
  // `directory_ref_id`. Но нашлось зеркалом считается только строка с
  // `directory_kind='product'` — посторонняя позиция с совпавшим id не должна выдавать себя
  // за позицию изделия.
  const rows = await db
    .select()
    .from(erpNomenclature)
    .where(or(eq(erpNomenclature.id, cardId as any), eq(erpNomenclature.directoryRefId, cardId as any)))
    .limit(5);
  const mirror =
    rows.find((row) => String(row.directoryKind ?? '') === 'product' && String(row.id) === cardId) ??
    rows.find((row) => String(row.directoryKind ?? '') === 'product' && String(row.directoryRefId ?? '') === cardId) ??
    // ПОВРЕЖДЁННОЕ зеркало: строка заняла id карточки, но признаки потерялись (находка
    // 21.12.2026: перезапись зеркала из карточки позиции обнуляла их). Узнаём по спеке.
    rows.find(
      (row) =>
        String(row.id) === cardId &&
        tryParseWarehouseProductNomenclatureMirror(row.specJson ?? null)?.productId === cardId,
    );
  if (mirror) {
    // Снятая строка — тоже занятый id: воскрешать её молча нельзя.
    if (mirror.deletedAt != null) {
      return { ok: false, error: 'зеркало изделия снято — разбор вручную (строка удалена)' };
    }
    // Зеркало обязано нести признаки: ссылку на карточку и ПЛОСКУЮ спеку. Если их
    // потеряли — чиним строку (восстанавливаем ссылку и спеку), а не отвечаем «занято»:
    // иначе зеркало уже не восстановилось бы никогда, а отчёт пустел бы молча.
    const markersLost =
      String(mirror.directoryKind ?? '') !== 'product' ||
      String(mirror.directoryRefId ?? '') !== cardId ||
      !isFlatWarehouseNomenclatureSpec(mirror.specJson ?? null) ||
      tryParseWarehouseProductNomenclatureMirror(mirror.specJson ?? null) == null;
    // Переименование изделия ⇒ позиция должна носить новое имя (иначе в складе она
    // осталась бы под старым). Дверь пишет строку ЦЕЛИКОМ ⇒ прежние поля позиции
    // (группа, единица, артикул, свойства) передаём обратно — иначе они молча
    // обнулились бы.
    const nameChanged = String(mirror.name ?? '').trim() !== name;
    if (markersLost || nameChanged) {
      // Прежняя спека разворачивается (вложенная `raw` → плоская), лишние ключи
      // сохраняются; признак зеркала и ссылка на карточку — обязательные.
      const effectiveSpec = readWarehouseNomenclatureSpec(mirror.specJson ?? null) ?? {};
      const specJson = JSON.stringify({
        ...effectiveSpec,
        source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PRODUCT,
        productId: cardId,
      });
      const rewritten = await upsertWarehouseNomenclature({
        id: String(mirror.id),
        code: mirror.code ?? '',
        sku: mirror.sku ?? null,
        name,
        itemType: markersLost ? 'product' : String(mirror.itemType ?? 'product'),
        category: mirror.category ?? null,
        directoryKind: 'product',
        directoryRefId: cardId,
        directoryRefName: name,
        groupId: mirror.groupId ?? null,
        unitId: mirror.unitId ?? null,
        barcode: mirror.barcode ?? null,
        minStock: mirror.minStock ?? null,
        maxStock: mirror.maxStock ?? null,
        defaultBrandId: mirror.defaultBrandId ?? null,
        isSerialTracked: Boolean(mirror.isSerialTracked),
        defaultWarehouseId: mirror.defaultWarehouseId ?? null,
        specJson,
        isActive: mirror.isActive !== false,
      });
      if (!rewritten.ok) return rewritten;
    }
    return { ok: true, id: String(mirror.id) };
  }
  const foreign = rows.find((row) => String(row.directoryKind ?? '') !== 'product');
  if (foreign) {
    return {
      ok: false,
      error: `id занят посторонней позицией номенклатуры (источник: ${foreign.directoryKind ?? 'без источника'})`,
    };
  }

  const group = groupId !== undefined ? groupId : await ensureNomenclatureGroupByName(PRODUCT_NOMENCLATURE_GROUP_NAME, 'Продукция');
  const units = await listUnitLookup();
  const unitId = units[0]?.id ? String(units[0].id) : null;
  const specJson = JSON.stringify({
    source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PRODUCT,
    productId: cardId,
  });
  return upsertWarehouseNomenclature({
    id: cardId,
    code: '',
    name,
    itemType: 'product',
    directoryKind: 'product',
    directoryRefId: cardId,
    directoryRefName: name,
    groupId: group ?? null,
    unitId,
    specJson,
    isActive: true,
  });
}

/**
 * Бэкофилл зеркал марок: позиция номенклатуры для каждой живой марки, у которой
 * её ещё нет. CREATE-only, идемпотентно (проверка — по обеим конвенциям).
 *
 * Пишет живую номенклатуру ⇒ запуск на проде — только с явного подтверждения
 * владельца (скрипт `warehouse:backfill-engine-brand-nomenclature --apply`).
 */
export async function backfillMissingEngineBrandNomenclature(
  opts: { apply?: boolean } = {},
): Promise<{
  orphans: Array<{ id: string; name: string }>;
  /** Марки, у которых зеркало есть, но оно СНЯТО (удалено): воскрешать молча нельзя. */
  withDeletedMirror: Array<{ id: string; name: string }>;
  /** Марки, чей id занят посторонней позицией номенклатуры: выдавать её за зеркало нельзя. */
  withForeignPosition: Array<{ id: string; name: string; kind: string }>;
  created: string[];
  failed: Array<{ id: string; error: string }>;
}> {
  const brandRows = await db
    .select({ id: directoryEngineBrands.id, name: directoryEngineBrands.name })
    .from(directoryEngineBrands)
    .where(isNull(directoryEngineBrands.deletedAt));

  // Зеркало марки — строка номенклатуры с `directory_kind='engine_brand'`, у
  // которой id равен id марки ИЛИ `directory_ref_id` равен id марки (обе
  // конвенции живут в данных). Снятая строка — тоже зеркало (занятый id), но
  // воскрешать её бэкофилл не будет. Посторонняя позиция, занявшая id марки, —
  // отдельный список: молча выдавать её за зеркало нельзя.
  const mirrorRows = await db
    .select({
      id: erpNomenclature.id,
      directoryKind: erpNomenclature.directoryKind,
      directoryRefId: erpNomenclature.directoryRefId,
      deletedAt: erpNomenclature.deletedAt,
    })
    .from(erpNomenclature);
  const mirrorByBrand = new Map<string, { id: string; deleted: boolean }>();
  const foreignById = new Map<string, string>();
  for (const row of mirrorRows) {
    const isMirror = String(row.directoryKind ?? '') === 'engine_brand';
    if (!isMirror) {
      const id = String(row.id ?? '').trim();
      if (id && !foreignById.has(id)) foreignById.set(id, String(row.directoryKind ?? 'без источника'));
      continue;
    }
    const brandId = String(row.directoryRefId ?? row.id ?? '').trim();
    if (!brandId || mirrorByBrand.has(brandId)) continue;
    mirrorByBrand.set(brandId, { id: String(row.id), deleted: row.deletedAt != null });
  }

  const orphans: Array<{ id: string; name: string }> = [];
  const withDeletedMirror: Array<{ id: string; name: string }> = [];
  const withForeignPosition: Array<{ id: string; name: string; kind: string }> = [];
  for (const row of brandRows) {
    const id = String(row.id);
    const name = String(row.name ?? '');
    const mirror = mirrorByBrand.get(id);
    if (!mirror) {
      const foreign = foreignById.get(id);
      if (foreign) withForeignPosition.push({ id, name, kind: foreign });
      else orphans.push({ id, name });
    } else if (mirror.deleted) withDeletedMirror.push({ id, name });
  }

  const created: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  if (!opts.apply || orphans.length === 0) return { orphans, withDeletedMirror, withForeignPosition, created, failed };

  const groupId = await ensureNomenclatureGroupByName(ENGINE_BRAND_NOMENCLATURE_GROUP_NAME, 'Продукция');
  for (const row of orphans) {
    const res = await ensureEngineBrandNomenclatureMirror({ id: row.id, name: row.name }, groupId);
    if (res.ok) created.push(row.id);
    else failed.push({ id: row.id, error: res.error ?? 'unknown' });
  }
  return { orphans, withDeletedMirror, withForeignPosition, created, failed };
}

/**
 * B2: lookup договоров из строгой erp_contracts (триггерное зеркало EAV, миграция 0084).
 * У договора нет «имени» — человекочитаемая метка это внутренний номер («20/ГОЗ-25»),
 * фолбэк — казённый номер контракта, затем наименование ГОЗ.
 */
async function listContractLookup(): Promise<LookupOption[]> {
  const rows = await db
    .select({ id: erpContracts.id, number: erpContracts.number, internalNumber: erpContracts.internalNumber, gozName: erpContracts.gozName })
    .from(erpContracts)
    .where(isNull(erpContracts.deletedAt));
  return rows
    .map((row) => {
      const number = String(row.number ?? '').trim();
      const label = String(row.internalNumber ?? '').trim() || number || String(row.gozName ?? '').trim() || String(row.id);
      return { id: String(row.id), label, code: number || null };
    })
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

/** B2: lookup контрагентов из строгой erp_counterparties (триггерное зеркало EAV). */
async function listCounterpartyLookup(): Promise<LookupOption[]> {
  const rows = await db
    .select({ id: erpCounterparties.id, name: erpCounterparties.name, shortName: erpCounterparties.shortName })
    .from(erpCounterparties)
    .where(isNull(erpCounterparties.deletedAt));
  return rows
    .map((row) => ({ id: String(row.id), label: String(row.name), code: row.shortName == null ? null : String(row.shortName) }))
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

/**
 * B1: марки двигателей — источник правды перевёрнут на directory_engine_brands
 * (миграция 0083 держит зеркало триггерами, FK строгих таблиц перевешены).
 * Складской контур читает строгую таблицу, а не EAV.
 */
async function listEngineBrandLookup(): Promise<LookupOption[]> {
  const rows = await db
    .select({ id: directoryEngineBrands.id, name: directoryEngineBrands.name })
    .from(directoryEngineBrands)
    .where(and(isNull(directoryEngineBrands.deletedAt), eq(directoryEngineBrands.isActive, true)));
  return rows
    .map((row) => ({ id: String(row.id), label: String(row.name), code: null }))
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

/** B5b: группы номенклатуры — из строгой directory_nomenclature_groups (зеркало EAV 0169). */
async function listNomenclatureGroupLookup(): Promise<LookupOption[]> {
  const rows = await db
    .select({ id: directoryNomenclatureGroups.id, name: directoryNomenclatureGroups.name })
    .from(directoryNomenclatureGroups)
    .where(isNull(directoryNomenclatureGroups.deletedAt));
  return rows
    .map((row) => ({ id: String(row.id), label: String(row.name), code: null }))
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

/** B5b: единицы измерения — из строгой directory_units. */
async function listUnitLookup(): Promise<LookupOption[]> {
  const rows = await db
    .select({ id: directoryUnits.id, name: directoryUnits.name })
    .from(directoryUnits)
    .where(isNull(directoryUnits.deletedAt));
  return rows
    .map((row) => ({ id: String(row.id), label: String(row.name), code: null }))
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

/** B5b: причины списания — из строгой directory_stock_write_off_reasons. */
async function listWriteoffReasonLookup(): Promise<LookupOption[]> {
  const rows = await db
    .select({ id: directoryStockWriteOffReasons.id, name: directoryStockWriteOffReasons.name, code: directoryStockWriteOffReasons.code })
    .from(directoryStockWriteOffReasons)
    .where(isNull(directoryStockWriteOffReasons.deletedAt));
  return rows
    .map((row) => ({ id: String(row.id), label: String(row.name), code: row.code == null ? null : String(row.code) }))
    .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
}

async function listWarehouseReferenceData() {
  // Причина списания по договору — своя в справочнике (промт КАРМАНА #877, п.14).
  // Заводится лениво: клиент без этой строки не смог бы выбрать правильную причину.
  await ensureContractWriteoffReasonSeeded().catch(() => undefined);
  // Phase 2.3: warehouses теперь читаются из централизованного warehouse_locations,
  // а не из устаревшего EAV `warehouse_ref` + ensureDefaultWarehouse(). Старый источник
  // оставляли долго совместимости, но он показывал «призраки» (например, в фильтре
  // «Прогноз сборки → Склады» — пользователь жаловался). id = code (warehouseId-string),
  // что сохраняет совместимость со всеми downstream-местами, делающими WHERE warehouse_id = id.
  // B0 (EAV→erp finish, stage 0): counterparties/employees/contracts раньше читались из
  // erp_counterparties/erp_employee_cards/erp_contracts — таблиц мёртвого /erp-прототипа,
  // которые на проде всегда были пусты (дропдауны молча отдавали пустоту). Правда живёт
  // в EAV — читаем её, как остальные lookups.
  const [wlListResult, nomenclatureGroups, units, writeoffReasons, counterparties, employees, engineBrands, contracts] = await Promise.all([
    listWarehouseLocations({ activeOnly: true }),
    listNomenclatureGroupLookup(),
    listUnitLookup(),
    listWriteoffReasonLookup(),
    listCounterpartyLookup(),
    listMasterdataLookup('employee'),
    listEngineBrandLookup(),
    listContractLookup(),
  ]);

  const warehouses: LookupOption[] = wlListResult.ok
    ? wlListResult.rows.map((row) => ({ id: row.code, label: row.name, code: row.code }))
    : ensureDefaultWarehouse([]);
  // Phase 2.x: registers store warehouse_location_id (uuid); the API surface speaks code.
  // These two maps bridge the uuid stored in rows back to the code-based LookupOption.
  const warehouseCodeToLocationId = new Map<string, string>();
  const warehouseByLocationId = new Map<string, LookupOption>();
  if (wlListResult.ok) {
    for (const row of wlListResult.rows) {
      warehouseCodeToLocationId.set(row.code, row.id);
      warehouseByLocationId.set(row.id, { id: row.code, label: row.name, code: row.code });
    }
  }
  return {
    warehouses,
    nomenclatureGroups,
    units,
    writeoffReasons,
    counterparties,
    employees,
    engineBrands,
    contracts,
    warehouseById: buildLookupMap(warehouses),
    warehouseCodeToLocationId,
    warehouseByLocationId,
    groupById: buildLookupMap(nomenclatureGroups),
    unitById: buildLookupMap(units),
    writeoffReasonById: buildLookupMap(writeoffReasons),
    counterpartyById: buildLookupMap(counterparties),
    employeeById: buildLookupMap(employees),
    engineBrandById: buildLookupMap(engineBrands),
    contractById: buildLookupMap(contracts),
  };
}

function parseWarehouseHeaderPayload(raw: string | null | undefined) {
  const payload = parseJsonObject(raw);
  return {
    warehouseId: strField(payload, 'warehouseId') ?? null,
    expectedDate: numField(payload, 'expectedDate') ?? null,
    sourceType: strField(payload, 'sourceType') ?? null,
    sourceRef: strField(payload, 'sourceRef') ?? null,
    contractId: strField(payload, 'contractId') ?? null,
    reason: strField(payload, 'reason') ?? null,
    counterpartyId: strField(payload, 'counterpartyId') ?? null,
    engineId: strField(payload, 'engineId') ?? null,
    workOrderId: strField(payload, 'workOrderId') ?? null,
    workOrderNo: strField(payload, 'workOrderNo') ?? null,
    reversalOfId: strField(payload, 'reversalOfId') ?? null,
    reversalOfDocNo: strField(payload, 'reversalOfDocNo') ?? null,
    reversedByDocumentId: strField(payload, 'reversedByDocumentId') ?? null,
    reversedByDocNo: strField(payload, 'reversedByDocNo') ?? null,
    reversedAt: numField(payload, 'reversedAt') ?? null,
  };
}

function parseWarehouseLinePayload(raw: string | null | undefined) {
  const payload = parseJsonObject(raw);
  return {
    nomenclatureId: strField(payload, 'nomenclatureId') ?? null,
    // Карточка изделия — происхождение строки (Э6.1b): по ней видно, чьё это изделие.
    productCardId: strField(payload, 'productCardId') ?? null,
    unit: strField(payload, 'unit') ?? null,
    batch: strField(payload, 'batch') ?? null,
    note: strField(payload, 'note') ?? null,
    cost: numField(payload, 'cost') ?? null,
    warehouseId: strField(payload, 'warehouseId') ?? null,
    fromWarehouseId: strField(payload, 'fromWarehouseId') ?? null,
    toWarehouseId: strField(payload, 'toWarehouseId') ?? null,
    adjustmentQty: numField(payload, 'adjustmentQty') ?? null,
    bookQty: numField(payload, 'bookQty') ?? null,
    actualQty: numField(payload, 'actualQty') ?? null,
    reason: strField(payload, 'reason') ?? null,
  };
}

function mergeHeaderPayloadJson(raw: string | null | undefined, input?: HeaderPayloadInput | null) {
  const payload = parseJsonObject(raw);
  if (input?.warehouseId !== undefined) payload.warehouseId = input.warehouseId;
  if (input?.expectedDate !== undefined) payload.expectedDate = input.expectedDate;
  if (input?.sourceType !== undefined) payload.sourceType = input.sourceType;
  if (input?.sourceRef !== undefined) payload.sourceRef = input.sourceRef;
  if (input?.contractId !== undefined) payload.contractId = input.contractId;
  if (input?.reason !== undefined) payload.reason = input.reason;
  if (input?.counterpartyId !== undefined) payload.counterpartyId = input.counterpartyId;
  if (input?.engineId !== undefined) payload.engineId = input.engineId;
  if (input?.workOrderId !== undefined) payload.workOrderId = input.workOrderId;
  if (input?.workOrderNo !== undefined) payload.workOrderNo = input.workOrderNo;
  const compact = Object.fromEntries(Object.entries(payload).filter((entry) => entry[1] != null && entry[1] !== ''));
  return Object.keys(compact).length > 0 ? JSON.stringify(compact) : null;
}

function mergeLinePayloadJson(raw: string | null | undefined, input: DocLineInput) {
  const payload = parseJsonObject(raw);
  if (input.nomenclatureId !== undefined) payload.nomenclatureId = input.nomenclatureId;
  // Карточка изделия — происхождение строки: по ней видно, чьё это изделие (Э6.1b).
  // Значение берётся ТОЛЬКО из разрезолвленной строки: клиентский `payloadJson` не имеет
  // права подсунуть свою карточку — иначе трассировка «чьё это изделие» недостоверна.
  // `null` вычищается компактором ниже (значение пустое ⇒ поля нет).
  payload.productCardId = input.productCardId ?? null;
  if (input.unit !== undefined) payload.unit = input.unit;
  if (input.batch !== undefined) payload.batch = input.batch;
  if (input.note !== undefined) payload.note = input.note;
  if (input.cost !== undefined) payload.cost = input.cost;
  if (input.warehouseId !== undefined) payload.warehouseId = input.warehouseId;
  if (input.fromWarehouseId !== undefined) payload.fromWarehouseId = input.fromWarehouseId;
  if (input.toWarehouseId !== undefined) payload.toWarehouseId = input.toWarehouseId;
  if (input.adjustmentQty !== undefined) payload.adjustmentQty = input.adjustmentQty;
  if (input.bookQty !== undefined) payload.bookQty = input.bookQty;
  if (input.actualQty !== undefined) payload.actualQty = input.actualQty;
  if (input.reason !== undefined) payload.reason = input.reason;
  const compact = Object.fromEntries(Object.entries(payload).filter((entry) => entry[1] != null && entry[1] !== ''));
  return Object.keys(compact).length > 0 ? JSON.stringify(compact) : null;
}

function documentLineSelectFields() {
  return {
    id: erpDocumentLines.id,
    headerId: erpDocumentLines.headerId,
    lineNo: erpDocumentLines.lineNo,
    partCardId: erpDocumentLines.partCardId,
    qty: erpDocumentLines.qty,
    price: erpDocumentLines.price,
    payloadJson: erpDocumentLines.payloadJson,
    createdAt: erpDocumentLines.createdAt,
    updatedAt: erpDocumentLines.updatedAt,
    deletedAt: erpDocumentLines.deletedAt,
  };
}

function buildPlannedIncomingRows(args: {
  documentId: string;
  docType: string;
  headerPayload: ReturnType<typeof parseWarehouseHeaderPayload>;
  lines: Array<{ qty: number; payloadJson: string | null }>;
}): PlannedIncomingRow[] {
  if (!isIncomingDocType(args.docType)) return [];
  const expectedDate = Math.trunc(
    Number(args.headerPayload.expectedDate ?? Date.now()),
  );
  const sourceType = args.headerPayload.sourceType ?? resolveIncomingSourceType(args.docType);
  const sourceRef = args.headerPayload.sourceRef ?? null;
  const rows: PlannedIncomingRow[] = [];
  for (const line of args.lines) {
    const qty = Math.max(0, Math.trunc(Number(line.qty ?? 0)));
    if (qty <= 0) continue;
    const payload = parseWarehouseLinePayload(line.payloadJson);
    if (!payload.nomenclatureId) continue;
    rows.push({
      documentHeaderId: args.documentId,
      expectedDate,
      warehouseId: payload.warehouseId ?? args.headerPayload.warehouseId ?? 'default',
      nomenclatureId: payload.nomenclatureId,
      qty,
      unit: payload.unit ?? null,
      sourceType,
      sourceRef,
      note: payload.note ?? null,
    });
  }
  return rows;
}

async function replacePlannedIncomingRows(documentId: string, rows: PlannedIncomingRow[], ts: number, exec: DbExecutor = db) {
  await exec
    .update(erpPlannedIncoming)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(and(eq(erpPlannedIncoming.documentHeaderId, documentId), isNull(erpPlannedIncoming.deletedAt)));
  if (rows.length === 0) return;
  // Phase 2.4 PR 2: явный warehouseLocationId через bulk-резолв (после DROP trigger удаляется).
  // Резолв читает warehouse_locations (отдельная таблица, кэш) — оставляем на root `db`,
  // не на `exec`: read-only lookup вне записей документа, в транзакцию его тянуть не нужно.
  const codes = Array.from(new Set(rows.map((r) => String(r.warehouseId ?? '').trim()).filter(Boolean)));
  const locationByCode = new Map<string, string>();
  for (const code of codes) {
    const locId = await resolveLocationIdFromPayloadValue(code);
    if (locId) locationByCode.set(code, locId);
  }
  await exec.insert(erpPlannedIncoming).values(
    rows.map((row) => ({
      id: randomUUID(),
      documentHeaderId: row.documentHeaderId,
      expectedDate: row.expectedDate,
      warehouseLocationId: locationByCode.get(String(row.warehouseId ?? '').trim()) ?? null,
      nomenclatureId: row.nomenclatureId,
      qty: row.qty,
      unit: row.unit,
      sourceType: row.sourceType,
      sourceRef: row.sourceRef,
      note: row.note,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    })),
  );
}

async function clearPlannedIncomingRows(documentId: string, ts: number, exec: DbExecutor = db) {
  await exec
    .update(erpPlannedIncoming)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(and(eq(erpPlannedIncoming.documentHeaderId, documentId), isNull(erpPlannedIncoming.deletedAt)));
}

export async function listWarehouseLookups(): Promise<
  Result<{
    lookups: {
      warehouses: LookupOption[];
      nomenclatureGroups: LookupOption[];
      units: LookupOption[];
      writeoffReasons: LookupOption[];
      counterparties: LookupOption[];
      employees: LookupOption[];
      engineBrands: LookupOption[];
      contracts: LookupOption[];
      nomenclatureItemTypes: LookupOption[];
      nomenclatureProperties: LookupOption[];
      nomenclatureTemplates: LookupOption[];
    };
  }>
> {
  try {
    await ensureNomenclatureGovernanceMeta();
    await ensureDefaultNomenclatureGovernanceSeeded();
    const refs = await listWarehouseReferenceData();
    const [nomenclatureItemTypes, nomenclatureProperties, nomenclatureTemplates] = await Promise.all([
      listMasterdataLookup(NOMENCLATURE_ITEM_TYPE_CODE),
      listMasterdataLookup(NOMENCLATURE_PROPERTY_CODE),
      listMasterdataLookup(NOMENCLATURE_TEMPLATE_CODE),
    ]);
    return {
      ok: true,
      lookups: {
        warehouses: refs.warehouses,
        nomenclatureGroups: refs.nomenclatureGroups,
        units: refs.units,
        writeoffReasons: refs.writeoffReasons,
        counterparties: refs.counterparties,
        employees: refs.employees,
        engineBrands: refs.engineBrands,
        contracts: refs.contracts,
        nomenclatureItemTypes,
        nomenclatureProperties,
        nomenclatureTemplates,
      },
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function listWarehouseNomenclatureItemTypes(): Promise<Result<{ rows: Array<Record<string, unknown>> }>> {
  try {
    await ensureNomenclatureGovernanceMeta();
    const rows = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_ITEM_TYPE_CODE);
    return {
      ok: true,
      rows: rows.map((row) => ({
        id: row.id,
        code: String(row.attrs.code ?? '').trim(),
        name: String(row.attrs.name ?? '').trim(),
        description: row.attrs.description ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertWarehouseNomenclatureItemType(args: {
  id?: string;
  code: string;
  name: string;
  description?: string | null;
}): Promise<Result<{ id: string }>> {
  return upsertMasterdataEntityByTypeCode({
    typeCode: NOMENCLATURE_ITEM_TYPE_CODE,
    typeName: 'Типы номенклатуры',
    defs: [
      { code: 'code', name: 'Код', dataType: 'text', sortOrder: 10, isRequired: true },
      { code: 'name', name: 'Название', dataType: 'text', sortOrder: 20, isRequired: true },
      { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 30 },
    ],
    ...(args.id !== undefined ? { id: args.id } : {}),
    attrs: {
      code: String(args.code ?? '').trim() || null,
      name: String(args.name ?? '').trim() || null,
      description: args.description == null ? null : String(args.description).trim() || null,
    },
  });
}

export async function deleteWarehouseNomenclatureItemType(args: { id: string }): Promise<Result<{ id: string }>> {
  return deleteMasterdataEntityByTypeCode({ typeCode: NOMENCLATURE_ITEM_TYPE_CODE, id: String(args.id) });
}

export async function listWarehouseNomenclatureProperties(): Promise<Result<{ rows: Array<Record<string, unknown>> }>> {
  try {
    await ensureNomenclatureGovernanceMeta();
    await ensureDefaultNomenclatureGovernanceSeeded();
    const rows = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_PROPERTY_CODE);
    return {
      ok: true,
      rows: rows.map((row) => ({
        id: row.id,
        code: String(row.attrs.code ?? '').trim(),
        name: String(row.attrs.name ?? '').trim(),
        dataType: String(row.attrs.data_type ?? 'text').trim().toLowerCase() || 'text',
        isRequired: String(row.attrs.is_required ?? '').trim().toLowerCase() === 'true',
        optionsJson: row.attrs.options_json ?? null,
        description: row.attrs.description ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertWarehouseNomenclatureProperty(args: {
  id?: string;
  code: string;
  name: string;
  dataType: string;
  isRequired?: boolean;
  optionsJson?: string | null;
  description?: string | null;
}): Promise<Result<{ id: string }>> {
  return upsertMasterdataEntityByTypeCode({
    typeCode: NOMENCLATURE_PROPERTY_CODE,
    typeName: 'Свойства номенклатуры',
    defs: [
      { code: 'code', name: 'Код', dataType: 'text', sortOrder: 10, isRequired: true },
      { code: 'name', name: 'Название', dataType: 'text', sortOrder: 20, isRequired: true },
      { code: 'data_type', name: 'Тип значения', dataType: 'text', sortOrder: 30, isRequired: true },
      { code: 'is_required', name: 'Обязательное', dataType: 'boolean', sortOrder: 40 },
      { code: 'options_json', name: 'Опции', dataType: 'json', sortOrder: 50 },
      { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 60 },
    ],
    ...(args.id !== undefined ? { id: args.id } : {}),
    attrs: {
      code: String(args.code ?? '').trim() || null,
      name: String(args.name ?? '').trim() || null,
      data_type: String(args.dataType ?? 'text').trim().toLowerCase() || 'text',
      is_required: args.isRequired ? 'true' : 'false',
      options_json: args.optionsJson == null ? null : String(args.optionsJson).trim() || null,
      description: args.description == null ? null : String(args.description).trim() || null,
    },
  });
}

export async function deleteWarehouseNomenclatureProperty(args: { id: string }): Promise<Result<{ id: string }>> {
  return deleteMasterdataEntityByTypeCode({ typeCode: NOMENCLATURE_PROPERTY_CODE, id: String(args.id) });
}

export async function listWarehouseNomenclatureTemplates(): Promise<Result<{ rows: Array<Record<string, unknown>> }>> {
  try {
    await ensureNomenclatureGovernanceMeta();
    await ensureDefaultNomenclatureGovernanceSeeded();
    const rows = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_TEMPLATE_CODE);
    return {
      ok: true,
      rows: rows.map((row) => ({
        id: row.id,
        code: String(row.attrs.code ?? '').trim(),
        name: String(row.attrs.name ?? '').trim(),
        itemTypeCode: row.attrs.item_type_code ?? null,
        directoryKind: row.attrs.directory_kind ?? null,
        propertiesJson: row.attrs.properties_json ?? null,
        description: row.attrs.description ?? null,
      })),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertWarehouseNomenclatureTemplate(args: {
  id?: string;
  code: string;
  name: string;
  itemTypeCode?: string | null;
  directoryKind?: string | null;
  propertiesJson?: string | null;
  description?: string | null;
}): Promise<Result<{ id: string }>> {
  return upsertMasterdataEntityByTypeCode({
    typeCode: NOMENCLATURE_TEMPLATE_CODE,
    typeName: 'Шаблоны номенклатуры',
    defs: [
      { code: 'code', name: 'Код', dataType: 'text', sortOrder: 10, isRequired: true },
      { code: 'name', name: 'Название', dataType: 'text', sortOrder: 20, isRequired: true },
      { code: 'item_type_code', name: 'Код типа', dataType: 'text', sortOrder: 30 },
      { code: 'directory_kind', name: 'Источник', dataType: 'text', sortOrder: 40 },
      { code: 'properties_json', name: 'Состав свойств', dataType: 'json', sortOrder: 50 },
      { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 60 },
    ],
    ...(args.id !== undefined ? { id: args.id } : {}),
    attrs: {
      code: String(args.code ?? '').trim() || null,
      name: String(args.name ?? '').trim() || null,
      item_type_code: args.itemTypeCode == null ? null : String(args.itemTypeCode).trim() || null,
      directory_kind: args.directoryKind == null ? null : String(args.directoryKind).trim() || null,
      properties_json: args.propertiesJson == null ? null : String(args.propertiesJson).trim() || null,
      description: args.description == null ? null : String(args.description).trim() || null,
    },
  });
}

export async function deleteWarehouseNomenclatureTemplate(args: { id: string }): Promise<Result<{ id: string }>> {
  return deleteMasterdataEntityByTypeCode({ typeCode: NOMENCLATURE_TEMPLATE_CODE, id: String(args.id) });
}

/**
 * SQL search condition for nomenclature lists (#035 Ф1 pilot 2): the original
 * ILIKE over code/sku/name/barcode, extended with RU<->EN keyboard layout
 * variants and a compact match (separators stripped on both sides, so
 * «2401» finds code «240-1»). Tier-3 fuzzy stays client/Ф3 (pg_trgm).
 *
 * Шаблон LIKE строится общим модулем (`database/likePattern`): правила экранирования
 * `%`, `_` и `\` живут в одном месте, чтобы поиск по номенклатуре и фильтры
 * конструктора отчётов понимали маски одинаково.
 */
function nomenclatureSearchCondition(searchRaw: string) {
  const conditions = [searchRaw, ...keyboardLayoutVariants(searchRaw)].map((variant) => {
    const pat = likeContainsPattern(variant);
    return sql`(
      COALESCE(${erpNomenclature.code}, '') ILIKE ${pat} ESCAPE '\\'
      OR COALESCE(${erpNomenclature.sku}, '') ILIKE ${pat} ESCAPE '\\'
      OR COALESCE(${erpNomenclature.name}, '') ILIKE ${pat} ESCAPE '\\'
      OR COALESCE(${erpNomenclature.barcode}, '') ILIKE ${pat} ESCAPE '\\'
    )`;
  });
  const compact = normalizeLookupCompact(searchRaw);
  if (compact && compact !== searchRaw.toLowerCase()) {
    const compactPat = likeContainsPattern(compact);
    // Same normalization as normalizeLookupCompact: lower, ё->е, drop non-alphanumerics.
    conditions.push(
      sql`regexp_replace(replace(lower(COALESCE(${erpNomenclature.code}, '') || ' ' || COALESCE(${erpNomenclature.sku}, '') || ' ' || COALESCE(${erpNomenclature.barcode}, '')), 'ё', 'е'), '[^a-z0-9а-я]+', '', 'g') LIKE ${compactPat} ESCAPE '\\'`,
    );
  }
  return sql`(${sql.join(conditions, sql` OR `)})`;
}

export async function listWarehouseNomenclature(args?: {
  id?: string;
  search?: string;
  itemType?: string;
  directoryKind?: string;
  directoryRefId?: string;
  groupId?: string;
  isActive?: boolean;
  limit?: number;
  offset?: number;
}): Promise<Result<{ rows: Array<Record<string, unknown>>; hasMore?: boolean }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const idOne = String(args?.id ?? '').trim();
    const resolveComponentTypeId = (row: typeof erpNomenclature.$inferSelect): string | null =>
      resolveNomenclatureComponentTypeId(row);
    if (idOne) {
      const one = await db
        .select()
        .from(erpNomenclature)
        .where(and(eq(erpNomenclature.id, idOne), isNull(erpNomenclature.deletedAt)))
        .limit(1);
      const parentNameById = await loadNomenclatureParentNames(one);
      return {
        ok: true,
        hasMore: false,
        rows: one.map((row) => ({
          ...row,
          sku: row.sku ?? row.code ?? null,
          category: row.category ?? normalizeItemTypeToCategory(String(row.itemType ?? 'component')),
          defaultBrandId: row.defaultBrandId ?? null,
          isSerialTracked: Boolean(row.isSerialTracked ?? String(row.itemType ?? '').toLowerCase() === 'engine'),
          componentTypeId: resolveComponentTypeId(row),
          defaultBrandName: readLookupLabel(refs.engineBrandById, row.defaultBrandId == null ? null : String(row.defaultBrandId)),
          groupName: readLookupLabel(refs.groupById, row.groupId == null ? null : String(row.groupId)),
          parentNomenclatureName: row.parentNomenclatureId ? parentNameById.get(String(row.parentNomenclatureId)) ?? null : null,
          unitName: readLookupLabel(refs.unitById, row.unitId == null ? null : String(row.unitId)),
          defaultWarehouseName: readLookupLabel(refs.warehouseById, row.defaultWarehouseId == null ? null : String(row.defaultWarehouseId)),
        })) as Array<Record<string, unknown>>,
      };
    }

    const searchRaw = String(args?.search ?? '').trim();
    const limit = Math.min(Math.max(Number(args?.limit ?? 3000), 1), 10_000);
    const offset = Math.max(Number(args?.offset ?? 0), 0);

    const parts = [isNull(erpNomenclature.deletedAt)];
    if (args?.itemType) parts.push(eq(erpNomenclature.itemType, String(args.itemType)));
    if (args?.groupId) parts.push(eq(erpNomenclature.groupId, String(args.groupId)));
    if (args?.directoryKind) parts.push(eq(erpNomenclature.directoryKind, String(args.directoryKind)));
    // Зеркала карточек изделий (Э6.1) — НЕ общие позиции номенклатуры: в общем списке и в
    // пикерах их быть не должно (оператор выбрал бы зеркало ЧУЖОЙ карточки, а остатки
    // изделий смешались бы). Явный фильтр `directoryKind='product'` (складской контур
    // изделий — приход/перемещение/расход, Э6.1b) — показывает.
    // ⚠️ `ne` по NULL-колонке даёт NULL (а не TRUE) ⇒ обычные позиции без источника
    // отсеялись бы вместе с зеркалами. Поэтому — «NULL ИЛИ не 'product'».
    if (!args?.directoryKind) {
      const excludeProductMirrors = or(
        isNull(erpNomenclature.directoryKind),
        ne(erpNomenclature.directoryKind, 'product'),
      );
      if (excludeProductMirrors) parts.push(excludeProductMirrors);
    }
    if (args?.directoryRefId) parts.push(eq(erpNomenclature.directoryRefId, String(args.directoryRefId)));
    if (args?.isActive !== undefined) parts.push(eq(erpNomenclature.isActive, Boolean(args.isActive)));

    if (searchRaw) {
      parts.push(nomenclatureSearchCondition(searchRaw));
    }

    const whereExpr = and(...parts);
    const pageRows = await db
      .select()
      .from(erpNomenclature)
      .where(whereExpr)
      .orderBy(asc(erpNomenclature.name))
      .limit(limit + 1)
      .offset(offset);
    const hasMore = pageRows.length > limit;
    const rows = hasMore ? pageRows.slice(0, limit) : pageRows;
    const parentNameById = await loadNomenclatureParentNames(rows);

    return {
      ok: true,
      hasMore,
      rows: rows.map((row) => ({
        ...row,
        sku: row.sku ?? row.code ?? null,
        category: row.category ?? normalizeItemTypeToCategory(String(row.itemType ?? 'component')),
        defaultBrandId: row.defaultBrandId ?? null,
        isSerialTracked: Boolean(row.isSerialTracked ?? String(row.itemType ?? '').toLowerCase() === 'engine'),
        componentTypeId: resolveComponentTypeId(row),
        defaultBrandName: readLookupLabel(refs.engineBrandById, row.defaultBrandId == null ? null : String(row.defaultBrandId)),
        groupName: readLookupLabel(refs.groupById, row.groupId == null ? null : String(row.groupId)),
        parentNomenclatureName: row.parentNomenclatureId ? parentNameById.get(String(row.parentNomenclatureId)) ?? null : null,
        unitName: readLookupLabel(refs.unitById, row.unitId == null ? null : String(row.unitId)),
        defaultWarehouseName: readLookupLabel(refs.warehouseById, row.defaultWarehouseId == null ? null : String(row.defaultWarehouseId)),
      })) as Array<Record<string, unknown>>,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Имена обобщённых позиций для строк списка (родители могут лежать в другой группе/странице). */
async function loadNomenclatureParentNames(rows: ReadonlyArray<{ parentNomenclatureId: string | null }>): Promise<Map<string, string>> {
  const ids = Array.from(new Set(rows.map((r) => r.parentNomenclatureId).filter((v): v is string => !!v)));
  if (ids.length === 0) return new Map();
  const parents = await db.select({ id: erpNomenclature.id, name: erpNomenclature.name }).from(erpNomenclature).where(inArray(erpNomenclature.id, ids));
  return new Map(parents.map((p) => [String(p.id), String(p.name ?? '')]));
}

export async function listWarehouseNomenclatureGroupCounts(args?: {
  search?: string;
  itemType?: string;
  directoryKind?: string;
}): Promise<Result<{ rows: Array<{ groupId: string | null; groupName: string; count: number }> }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const parts = [isNull(erpNomenclature.deletedAt)];
    if (args?.itemType) parts.push(eq(erpNomenclature.itemType, String(args.itemType)));
    if (args?.directoryKind) parts.push(eq(erpNomenclature.directoryKind, String(args.directoryKind)));
    // То же исключение, что и в списке: зеркала карточек изделий (Э6.1) — не общие позиции.
    // ⚠️ `ne` по NULL-колонке даёт NULL ⇒ обычные позиции отсеялись бы вместе с зеркалами.
    if (!args?.directoryKind) {
      const excludeProductMirrors = or(
        isNull(erpNomenclature.directoryKind),
        ne(erpNomenclature.directoryKind, 'product'),
      );
      if (excludeProductMirrors) parts.push(excludeProductMirrors);
    }
    const searchRaw = String(args?.search ?? '').trim();
    if (searchRaw) {
      parts.push(nomenclatureSearchCondition(searchRaw));
    }
    const rows = await db
      .select({ groupId: erpNomenclature.groupId, cnt: count() })
      .from(erpNomenclature)
      .where(and(...parts))
      .groupBy(erpNomenclature.groupId)
      .orderBy(asc(erpNomenclature.groupId));
    return {
      ok: true,
      rows: rows.map((row) => ({
        groupId: row.groupId ?? null,
        groupName: readLookupLabel(refs.groupById, row.groupId == null ? null : String(row.groupId)) ?? 'Без группы',
        count: Number(row.cnt),
      })),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertWarehouseNomenclature(args: {
  id?: string;
  code: string;
  sku?: string | null;
  name: string;
  itemType?: string;
  category?: string | null;
  directoryKind?: string | null;
  directoryRefId?: string | null;
  /**
   * Имя карточки-источника — чтобы сервер мог завести её сам, если ещё не видит.
   * Клиент создаёт карточку локально (sqlite + ledger-push), а сюда ходит REST'ом: без этого
   * поля создание позиции падало «Источник … не найден», а локальная карточка оставалась
   * сиротой без позиции — ровно тем зеркалом, которое чистит план tools-catalog-unify-2026-08-13.
   */
  directoryRefName?: string | null;
  groupId?: string | null;
  unitId?: string | null;
  barcode?: string | null;
  minStock?: number | null;
  maxStock?: number | null;
  defaultBrandId?: string | null;
  isSerialTracked?: boolean;
  defaultWarehouseId?: string | null;
  specJson?: string | null;
  /** Block D of v1.22.0: dedicated column write (migration 0053). UI now sends this
   * field explicitly so backend writes to erp_nomenclature.component_type_id directly,
   * instead of stuffing it into spec_json. Older legacy spec_json.componentTypeId still
   * read by resolveNomenclatureComponentTypeId as fallback during transitional period. */
  componentTypeId?: string | null;
  /** Обобщённая позиция (migration 0096): id родителя без артикула; null — снять. undefined — не трогать. */
  parentNomenclatureId?: string | null;
  /**
   * Сертификат позиции (миграция 0127): «свой сертификат» (решение владельца 09.11).
   * Идентификатор группы — вид СИЗ. undefined — не трогать, null — снять.
   */
  certificate?: string | null;
  isActive?: boolean;
}): Promise<Result<{ id: string }> | DirectoryPartDuplicateRejection> {
  try {
    await ensureNomenclatureGovernanceMeta();
    let id = String(args.id || randomUUID());
    const isCreate = !args.id;
    const governanceSpec = parseGovernanceSpecPayload(args.specJson ?? null);
    // Типы номенклатуры, для которых есть отдельный справочник-карточка (directory_*):
    // part → directory_parts, tool → directory_tools, good → directory_goods,
    // service → directory_services, engine_brand → directory_engine_brands.
    // Остальные item_type'ы (assembly/engine/component/material/consumable) — это просто
    // категории номенклатуры без отдельной карточки-источника. Они создаются прямо в
    // erp_nomenclature без directoryRefId.
    const KINDS_REQUIRING_DIRECTORY_REF = new Set(['part', 'tool', 'good', 'product', 'service', 'engine_brand']);
    const sourceKindForCheck = String(args.directoryKind ?? '').trim().toLowerCase();
    const requiresDirectoryRef = !sourceKindForCheck || KINDS_REQUIRING_DIRECTORY_REF.has(sourceKindForCheck);
    if (isCreate) {
      if (requiresDirectoryRef) {
        if (!args.directoryKind || !String(args.directoryKind).trim()) return { ok: false, error: 'Для создания укажите источник (directoryKind).' };
        if (!args.directoryRefId || !String(args.directoryRefId).trim()) return { ok: false, error: 'Для создания укажите карточку источника (directoryRefId).' };
      }
      if (!args.groupId || !String(args.groupId).trim()) return { ok: false, error: 'Для создания укажите группу номенклатуры.' };
      if (!args.unitId || !String(args.unitId).trim()) return { ok: false, error: 'Для создания укажите единицу измерения.' };
      if (!governanceSpec?.templateId) return { ok: false, error: 'Для создания укажите шаблон номенклатуры (templateId в specJson).' };
    }

    const itemTypeRows = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_ITEM_TYPE_CODE);
    const allowedItemTypes = new Set(
      itemTypeRows.map((row) => String(row.attrs.code ?? '').trim().toLowerCase()).filter(Boolean),
    );
    const nextItemType = String(args.itemType || 'material').trim().toLowerCase();
    if (allowedItemTypes.size > 0 && !allowedItemTypes.has(nextItemType)) {
      return { ok: false, error: `Недопустимый тип номенклатуры: ${nextItemType}` };
    }

    let resolvedSourceName: string | null = null;
    const sourceKind = String(args.directoryKind ?? '').trim().toLowerCase();
    const sourceRefId = String(args.directoryRefId ?? '').trim();
    // ОДНА карточка-источник — ОДНА позиция номенклатуры. Уникального индекса на
    // `directory_ref_id` нет, поэтому без этой проверки повторное создание (например,
    // второй save марки, когда клиент ещё не увидел позицию в реплике) завёл бы
    // ДУБЛЬ позиции — а владелец дубли в номенклатуре прямо запретил. Найденная
    // позиция обновляется тем же upsert'ом, а не заводится вторая.
    if (isCreate && sourceKind && sourceRefId) {
      const existing = await db
        .select({ id: erpNomenclature.id })
        .from(erpNomenclature)
        .where(
          and(
            eq(erpNomenclature.directoryKind, sourceKind),
            eq(erpNomenclature.directoryRefId, sourceRefId as any),
            isNull(erpNomenclature.deletedAt),
          ),
        )
        .limit(1);
      if (existing[0]?.id) id = String(existing[0].id);
    }
    if (sourceKind && sourceRefId) {
      if (sourceKind === 'tool') {
        const rows = await db.select({ name: directoryTools.name }).from(directoryTools).where(and(eq(directoryTools.id, sourceRefId as any), isNull(directoryTools.deletedAt))).limit(1);
        resolvedSourceName = rows[0]?.name ? String(rows[0].name) : null;
      } else if (sourceKind === 'good') {
        const rows = await db.select({ name: directoryGoods.name }).from(directoryGoods).where(and(eq(directoryGoods.id, sourceRefId as any), isNull(directoryGoods.deletedAt))).limit(1);
        resolvedSourceName = rows[0]?.name ? String(rows[0].name) : null;
      } else if (sourceKind === 'product') {
        // Э6.1: зеркало КАРТОЧКИ ИЗДЕЛИЯ — имя берём из самой карточки
        // (`erp_engine_cards.product_name`), а не из справочника товаров: изделие не
        // товар справочника, у него нет строки в `directory_goods` — и заводить её
        // фиктивно нельзя (это создало бы «товар» из изделия).
        const cardRows = await db
          .select({ productName: erpEngineCards.productName })
          .from(erpEngineCards)
          .where(eq(erpEngineCards.id, sourceRefId as any))
          .limit(1);
        if (cardRows[0]) {
          // Карточка изделия есть (даже снятая — фильтр по `deleted_at` тут НЕ применяем) ⇒
          // это наше зеркало, а не легаси-товар: имя берём из карточки, и фиктивная строка
          // в `directory_goods` из изделия не заводится (легаси-ветка ниже недостижима для
          // карточек изделий). Пустое имя у изделия невозможно (домен `productCard.ts`),
          // но если вдруг — позицию не заводим, а не подставляем чужое имя.
          const cardName = cardRows[0].productName ? String(cardRows[0].productName).trim() : '';
          if (!cardName) {
            return { ok: false, error: 'У карточки изделия нет наименования — позицию не заводим.' };
          }
          resolvedSourceName = cardName;
        } else {
          // Легаси-зеркала товаров: до Э6.1 вид `product` означал goods-зеркало
          // (справочник товаров). Живая ветка сохранена, чтобы старые строки не сломались.
          const rows = await db.select({ name: directoryGoods.name }).from(directoryGoods).where(and(eq(directoryGoods.id, sourceRefId as any), isNull(directoryGoods.deletedAt))).limit(1);
          resolvedSourceName = rows[0]?.name ? String(rows[0].name) : null;
        }
      } else if (sourceKind === 'service') {
        const rows = await db.select({ name: directoryServices.name }).from(directoryServices).where(and(eq(directoryServices.id, sourceRefId as any), isNull(directoryServices.deletedAt))).limit(1);
        resolvedSourceName = rows[0]?.name ? String(rows[0].name) : null;
      } else if (sourceKind === 'part') {
        const rows = await db.select({ name: directoryParts.name }).from(directoryParts).where(and(eq(directoryParts.id, sourceRefId as any), isNull(directoryParts.deletedAt))).limit(1);
        resolvedSourceName = rows[0]?.name ? String(rows[0].name) : null;
      } else if (sourceKind === 'engine_brand') {
        const rows = await db
          .select({ name: directoryEngineBrands.name })
          .from(directoryEngineBrands)
          .where(and(eq(directoryEngineBrands.id, sourceRefId as any), isNull(directoryEngineBrands.deletedAt)))
          .limit(1);
        resolvedSourceName = rows[0]?.name ? String(rows[0].name) : null;
      }
      // Auto-backfill (Phase-1 Directories→Nomenclature):
      // Старые записи могли быть созданы через legacy /parts/ API или admin.entities.create
      // ДО v1.20.2, когда зеркало в directory_* появлялось только разовым backfill-скриптом.
      // Если source не нашёлся в directory_*, ищем его в общем EAV-хранилище (entities +
      // attribute_values) и зеркалим на лету. Это чинит «висячие» orphan-записи без падения.
      if (!resolvedSourceName) {
        // Карточка-источник инструмента — НАИМЕНОВАНИЕ (`tool_catalog`), а не экземпляр (`tool`).
        // Экземпляр оставлен вторым кандидатом ради строк, зеркалённых миграцией 0045 до сведения
        // справочников (план tools-catalog-unify-2026-08-13): она набила directory_tools
        // экземплярами, и без этого запасного варианта их upsert перестал бы резолвиться.
        const entityTypeCodes =
          sourceKind === 'part' ? ['part']
          : sourceKind === 'tool' ? ['tool_catalog', 'tool']
          : (sourceKind === 'good' || sourceKind === 'product') ? ['product']
          : sourceKind === 'service' ? ['service']
          : sourceKind === 'engine_brand' ? ['engine_brand']
          : [];
        for (const entityTypeCode of entityTypeCodes) {
          if (resolvedSourceName) break;
          const ts = nowMs();
          const typeRows = await db
            .select({ id: entityTypes.id })
            .from(entityTypes)
            .where(eq(entityTypes.code, entityTypeCode))
            .limit(1);
          const typeId = typeRows[0]?.id ? String(typeRows[0].id) : null;
          if (typeId) {
            const entRows = await db
              .select({ id: entities.id })
              .from(entities)
              .where(and(eq(entities.id, sourceRefId as any), eq(entities.typeId, typeId as any), isNull(entities.deletedAt)))
              .limit(1);
            if (entRows[0]) {
              const nameAttrDef = await db
                .select({ id: attributeDefs.id })
                .from(attributeDefs)
                .where(and(eq(attributeDefs.entityTypeId, typeId as any), eq(attributeDefs.code, 'name'), isNull(attributeDefs.deletedAt)))
                .limit(1);
              let entityName = 'Без названия';
              if (nameAttrDef[0]?.id) {
                const valueRows = await db
                  .select({ valueJson: attributeValues.valueJson })
                  .from(attributeValues)
                  .where(and(eq(attributeValues.entityId, sourceRefId as any), eq(attributeValues.attributeDefId, nameAttrDef[0].id as any), isNull(attributeValues.deletedAt)))
                  .limit(1);
                if (valueRows[0]?.valueJson) {
                  try {
                    const parsed = JSON.parse(String(valueRows[0].valueJson));
                    if (typeof parsed === 'string' && parsed.trim()) entityName = parsed.trim();
                    else if (parsed && typeof (parsed as { value?: unknown }).value === 'string' && String((parsed as { value: string }).value).trim()) {
                      entityName = String((parsed as { value: string }).value).trim();
                    }
                  } catch {
                    const raw = String(valueRows[0].valueJson).trim();
                    if (raw && !raw.startsWith('{') && !raw.startsWith('[')) entityName = raw;
                  }
                }
              }
              const dirTable =
                sourceKind === 'part' ? directoryParts
                : sourceKind === 'tool' ? directoryTools
                : (sourceKind === 'good' || sourceKind === 'product') ? directoryGoods
                : sourceKind === 'service' ? directoryServices
                : sourceKind === 'engine_brand' ? directoryEngineBrands
                : null;
              if (dirTable) {
                await db
                  .insert(dirTable as any)
                  .values({
                    id: sourceRefId,
                    name: entityName,
                    isActive: true,
                    metadataJson: null,
                    deprecatedAt: null,
                    createdAt: ts,
                    updatedAt: ts,
                    deletedAt: null,
                  })
                  .onConflictDoNothing({ target: (dirTable as any).id });
                resolvedSourceName = entityName;
              }
            }
          }
        }
      }
      // Карточка ещё не доехала синхронизацией — заводим зеркало по присланному имени.
      // Id задаёт клиент, поэтому когда его запись приедет, она ляжет в ту же строку.
      if (!resolvedSourceName) {
        const providedName = String(args.directoryRefName ?? '').trim();
        const dirTable =
          sourceKind === 'part' ? directoryParts
          : sourceKind === 'tool' ? directoryTools
          : (sourceKind === 'good' || sourceKind === 'product') ? directoryGoods
          : sourceKind === 'service' ? directoryServices
          : sourceKind === 'engine_brand' ? directoryEngineBrands
          : null;
        if (providedName && dirTable) {
          const ts = nowMs();
          await db
            .insert(dirTable as any)
            .values({
              id: sourceRefId,
              name: providedName,
              isActive: true,
              metadataJson: null,
              deprecatedAt: null,
              createdAt: ts,
              updatedAt: ts,
              deletedAt: null,
            })
            .onConflictDoNothing({ target: (dirTable as any).id });
          resolvedSourceName = providedName;
        }
      }

      // Жёсткая проверка только для kinds, у которых обязателен directory-источник.
      // Для assembly/engine/component/material/consumable resolvedSourceName остаётся null —
      // это нормально, у них нет отдельной карточки-источника, имя берётся из args.name.
      if (!resolvedSourceName && KINDS_REQUIRING_DIRECTORY_REF.has(sourceKind)) {
        return { ok: false, error: `Источник ${sourceKind}:${sourceRefId} не найден или удален.` };
      }
    }

    if (governanceSpec?.templateId) {
      const templates = await listMasterdataEntitiesWithAttrs(NOMENCLATURE_TEMPLATE_CODE);
      const template = templates.find((row) => row.id === governanceSpec.templateId);
      if (!template) return { ok: false, error: 'Указанный шаблон номенклатуры не найден.' };
      const templateItemType = String(template.attrs.item_type_code ?? '').trim().toLowerCase();
      const templateDirectoryKind = String(template.attrs.directory_kind ?? '').trim().toLowerCase();
      if (templateItemType && templateItemType !== nextItemType) {
        return { ok: false, error: 'Шаблон не соответствует выбранному типу номенклатуры.' };
      }
      if (templateDirectoryKind && sourceKind) {
        const kindsMatch =
          templateDirectoryKind === sourceKind ||
          (templateDirectoryKind === 'good' && sourceKind === 'product') ||
          (templateDirectoryKind === 'product' && sourceKind === 'good');
        if (!kindsMatch) {
          return { ok: false, error: 'Шаблон не соответствует выбранному источнику номенклатуры.' };
        }
      }
      const propertiesJson = String(template.attrs.properties_json ?? '').trim();
      if (propertiesJson) {
        try {
          const propertyDefs = JSON.parse(propertiesJson) as Array<{ propertyId?: string; required?: boolean }>;
          for (const propDef of propertyDefs) {
            const propertyId = String(propDef?.propertyId ?? '').trim();
            if (!propertyId || propDef?.required !== true) continue;
            const value = governanceSpec.propertyValues[propertyId];
            const isEmpty =
              value == null || (typeof value === 'string' && value.trim().length === 0) || (Array.isArray(value) && value.length === 0);
            if (isEmpty) return { ok: false, error: `Не заполнено обязательное свойство шаблона: ${propertyId}` };
          }
        } catch {
          return { ok: false, error: 'Некорректный состав свойств в шаблоне.' };
        }
      }
    }

    const ts = nowMs();
    // Обобщённая позиция — один уровень: родитель не может иметь родителя, а строка с вариантами
    // не может стать чьим-то вариантом. Проверяется здесь, а не в БД: реплика не должна быть строже сервера.
    const parentIdOrNull = args.parentNomenclatureId == null ? null : String(args.parentNomenclatureId).trim() || null;
    if (parentIdOrNull) {
      if (parentIdOrNull === id) return { ok: false, error: 'Позиция не может быть обобщённой для самой себя.' };
      const childCountRows = await db.select({ n: count() }).from(erpNomenclature).where(and(eq(erpNomenclature.parentNomenclatureId, id), isNull(erpNomenclature.deletedAt)));
      if (Number(childCountRows[0]?.n ?? 0) > 0) return { ok: false, error: 'У этой позиции есть свои варианты — она не может стать вариантом другой.' };
      const parentRows = await db.select({ id: erpNomenclature.id, parentNomenclatureId: erpNomenclature.parentNomenclatureId }).from(erpNomenclature).where(and(eq(erpNomenclature.id, parentIdOrNull), isNull(erpNomenclature.deletedAt))).limit(1);
      const parentRow = parentRows[0];
      if (!parentRow) return { ok: false, error: 'Обобщённая позиция не найдена.' };
      if (parentRow.parentNomenclatureId) return { ok: false, error: 'Обобщённая позиция сама является вариантом — допустим один уровень.' };
    }
    const normalized = {
      code: String(args.code).trim(),
      sku: args.sku == null ? null : String(args.sku).trim() || null,
      name: resolvedSourceName ?? String(args.name).trim(),
      itemType: nextItemType,
      category: args.category == null ? normalizeItemTypeToCategory(nextItemType) : String(args.category),
      // Признаки источника (`directory_kind`/`directory_ref_id`) — как `componentTypeId`
      // и `certificate`: пишем ТОЛЬКО когда поле явно передали. `undefined` = «не трогай»
      // (частичное обновление не должно обнулять признаки зеркала — находка 21.12.2026:
      // карточка позиции сохранялась без этих полей, и зеркало изделия теряло признаки),
      // `null` = «сними явно».
      ...(args.directoryKind !== undefined
        ? { directoryKind: args.directoryKind == null ? null : String(args.directoryKind).trim() || null }
        : {}),
      ...(args.directoryRefId !== undefined
        ? { directoryRefId: args.directoryRefId == null ? null : String(args.directoryRefId).trim() || null }
        : {}),
      groupId: args.groupId ?? null,
      unitId: args.unitId ?? null,
      barcode: args.barcode ?? null,
      minStock: args.minStock == null ? null : Math.trunc(Number(args.minStock)),
      maxStock: args.maxStock == null ? null : Math.trunc(Number(args.maxStock)),
      defaultBrandId: args.defaultBrandId ?? null,
      isSerialTracked: args.isSerialTracked ?? nextItemType === 'engine',
      defaultWarehouseId: args.defaultWarehouseId ?? null,
      specJson: args.specJson ?? null,
      // componentTypeId: spread only when caller explicitly passed the field so we do not
      // overwrite an existing column value on partial updates.
      ...(args.componentTypeId !== undefined
        ? {
            componentTypeId:
              args.componentTypeId == null
                ? null
                : String(args.componentTypeId).trim() || null,
          }
        : {}),
      ...(args.parentNomenclatureId !== undefined ? { parentNomenclatureId: parentIdOrNull } : {}),
      // Сертификат (миграция 0127) — так же, как componentTypeId: только когда поле
      // явно передали, чтобы частичное обновление не затирало существующее значение.
      ...(args.certificate !== undefined
        ? { certificate: args.certificate == null ? null : String(args.certificate).trim() || null }
        : {}),
      isActive: args.isActive ?? true,
    };
    // Тот же гейт дублей, что и на создании детали: имя и артикул детали оператор правит
    // здесь, в складской карточке, — без этой проверки переименование в занятый артикул
    // обходило запрет на дубль (уникальный индекс по erp_nomenclature.code сравнивает
    // сырой текст и «3305-01-18» / «33050118» для него разные).
    if (normalized.code && (normalized.itemType === 'part' || sourceKind === 'part')) {
      // Себя не сравниваем: карточка и её деталь — одна сущность. Связь бывает двух видов:
      // directory_parts.id == id карточки (канон Phase 3) либо directory_ref_id (строки,
      // заведённые клиентом — там id карточки свой). Второй резолвим из БД, если клиент
      // прислал частичный payload без directoryRefId (так шлёт карточка номенклатуры).
      const skipIds = new Set<string>([id]);
      if (sourceRefId) skipIds.add(sourceRefId);
      if (!isCreate && !sourceRefId) {
        const self = await db
          .select({ directoryRefId: erpNomenclature.directoryRefId })
          .from(erpNomenclature)
          .where(eq(erpNomenclature.id, id))
          .limit(1);
        const selfRefId = self[0]?.directoryRefId ? String(self[0].directoryRefId) : '';
        if (selfRefId) skipIds.add(selfRefId);
      }
      const dup = findDuplicatePartBlock(
        { name: normalized.name, code: normalized.code },
        await loadDirectoryPartIdentities(),
        skipIds,
      );
      if (dup) {
        return duplicatePartRejection(
          dup.id,
          dup.reason,
          `${duplicateBlockReasonLabel(dup.reason)}. Откройте существующую деталь вместо создания второй.`,
        );
      }
    }
    await db
      .insert(erpNomenclature)
      .values({ id, ...normalized, createdAt: ts, updatedAt: ts, deletedAt: null })
      .onConflictDoUpdate({ target: erpNomenclature.id, set: { ...normalized, updatedAt: ts, deletedAt: null } });
    const saved = await db.select().from(erpNomenclature).where(eq(erpNomenclature.id, id)).limit(1);
    const row = saved[0];
    if (row) {
      await signAndAppendDetailed([
        {
          type: 'upsert',
          table: LedgerTableName.ErpNomenclature,
          row_id: id,
          row: {
            id: String(row.id),
            code: String(row.code),
            sku: row.sku ?? null,
            name: String(row.name),
            item_type: String(row.itemType),
            category: row.category ?? null,
            directory_kind: row.directoryKind ?? null,
            directory_ref_id: row.directoryRefId ?? null,
            group_id: row.groupId,
            unit_id: row.unitId,
            barcode: row.barcode,
            min_stock: row.minStock,
            max_stock: row.maxStock,
            default_brand_id: row.defaultBrandId ?? null,
            is_serial_tracked: Boolean(row.isSerialTracked),
            default_warehouse_id: row.defaultWarehouseId,
            spec_json: row.specJson,
            parent_nomenclature_id: row.parentNomenclatureId ?? null,
            is_active: Boolean(row.isActive),
            created_at: Number(row.createdAt),
            updated_at: Number(row.updatedAt),
            deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
          },
          actor: { userId: 'system', username: 'system', role: 'system' },
          ts,
        },
      ]);
    }
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function deleteWarehouseNomenclature(args: {
  id: string;
}): Promise<Result<{ id: string }>> {
  try {
    const ts = nowMs();
    await db.update(erpNomenclature).set({ isActive: false, deletedAt: ts, updatedAt: ts }).where(eq(erpNomenclature.id, args.id));
    const saved = await db.select().from(erpNomenclature).where(eq(erpNomenclature.id, args.id)).limit(1);
    const row = saved[0];
    // Deep-dedup Ф1 (owner decision 2026-07-12): deleting the карточка retires the paired
    // деталь too (symmetric soft-delete). Before this, the directory_parts row kept living
    // invisibly — the nomenclature list/search no longer showed it, while re-creating a part
    // with the same name failed with «duplicate part exists» (ghost trap, reproduced live).
    // directory_parts is server-only (live-HTTP, not synced) → plain UPDATE, no ledger.
    if (row && String(row.directoryKind ?? '') === 'part') {
      await db
        .update(directoryParts)
        .set({ deletedAt: ts, updatedAt: ts })
        .where(and(eq(directoryParts.id, args.id), isNull(directoryParts.deletedAt)));
    }
    if (row) {
      await signAndAppendDetailed([
        {
          type: 'delete',
          table: LedgerTableName.ErpNomenclature,
          row_id: String(row.id),
          row: {
            id: String(row.id),
            code: String(row.code),
            sku: row.sku ?? null,
            name: String(row.name),
            item_type: String(row.itemType),
            category: row.category ?? null,
            directory_kind: row.directoryKind ?? null,
            directory_ref_id: row.directoryRefId ?? null,
            group_id: row.groupId,
            unit_id: row.unitId,
            barcode: row.barcode,
            min_stock: row.minStock,
            max_stock: row.maxStock,
            default_brand_id: row.defaultBrandId ?? null,
            is_serial_tracked: Boolean(row.isSerialTracked),
            default_warehouse_id: row.defaultWarehouseId,
            spec_json: row.specJson,
            parent_nomenclature_id: row.parentNomenclatureId ?? null,
            is_active: false,
            created_at: Number(row.createdAt),
            updated_at: ts,
            deleted_at: ts,
          },
          actor: { userId: 'system', username: 'system', role: 'system' },
          ts,
        },
      ]);
    }
    return { ok: true, id: args.id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function parsePartSpecArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function rowToPartSpec(row: {
  code: string | null;
  dimensionsJson: string | null;
  brandLinksJson: string | null;
}): PartSpec {
  return {
    code: row.code ?? null,
    dimensions: parsePartSpecArray<PartDimension>(row.dimensionsJson),
    brandLinks: parsePartSpecArray<PartSpecBrandLink>(row.brandLinksJson),
  };
}

// Phase 3: residual part EAV fields carried in directory_parts.metadata_json.
function rowToPartMetadata(row: { metadataJson: string | null }): PartMetadata {
  if (!row.metadataJson) return {};
  try {
    const parsed = JSON.parse(row.metadataJson);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PartMetadata) : {};
  } catch {
    return {};
  }
}

// Serialize metadata to a JSON column value, dropping undefined keys. Returns null
// for an empty/all-undefined blob so the column stays NULL rather than "{}".
function serializePartMetadata(metadata: PartMetadata): string | null {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value !== undefined) clean[key] = value;
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : null;
}

// Phase 2 (parts→nomenclature, Variant A), Stage C. Part-spec lives on the
// directory_parts row (id == nomenclature id). Server-only table — read live
// via this endpoint, not synced to the client SQLite, so no ledger signing.
export async function getWarehouseNomenclaturePartSpec(args: {
  nomenclatureId: string;
}): Promise<Result<{ spec: PartSpec | null; metadata: PartMetadata | null; name: string | null; isActive: boolean | null }>> {
  try {
    const id = String(args.nomenclatureId);
    const rows = await db
      .select()
      .from(directoryParts)
      .where(and(eq(directoryParts.id, id), isNull(directoryParts.deletedAt)))
      .limit(1);
    const row = rows[0];
    // Stage D: name/isActive let this endpoint cover legacy `parts.get` basics.
    // Метку утиля подмешиваем из EAV: блоб — копия для показа, источник правды — атрибут.
    const scrapCriterion = await readPartScrapCriterion(id);
    return {
      ok: true,
      spec: row ? rowToPartSpec(row) : null,
      metadata: row ? mergeScrapCriterionIntoMetadata(rowToPartMetadata(row), scrapCriterion) : null,
      name: row ? String(row.name) : null,
      isActive: row ? Boolean(row.isActive) : null,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertWarehouseNomenclaturePartSpec(args: {
  nomenclatureId: string;
  spec: PartSpec;
  metadata?: PartMetadata;
}): Promise<Result<{ spec: PartSpec; metadata: PartMetadata | null }>> {
  try {
    const id = String(args.nomenclatureId);
    if (!id) return { ok: false, error: 'nomenclatureId обязателен' };
    const code = args.spec.code ? String(args.spec.code).trim() || null : null;
    const dimensions = Array.isArray(args.spec.dimensions) ? args.spec.dimensions : [];
    const brandLinks = Array.isArray(args.spec.brandLinks) ? args.spec.brandLinks : [];
    const dimensionsJson = dimensions.length ? JSON.stringify(dimensions) : null;
    const brandLinksJson = brandLinks.length ? JSON.stringify(brandLinks) : null;
    // metadata is optional: when omitted (old clients) leave metadata_json untouched
    // (don't add it to the insert values or the conflict set). Only written when provided.
    const metadataProvided = args.metadata !== undefined;
    // Метка «уводит двигатель в утиль» — источник правды EAV, блоб только показывает:
    // старый хвост из блоба не должен воскресить снятую метку.
    const metadataForWrite = metadataProvided
      ? await normalizeScrapCriterionInMetadata(args.metadata as PartMetadata, id)
      : null;
    const metadataJson = metadataProvided ? serializePartMetadata(metadataForWrite as PartMetadata) : null;
    const ts = nowMs();

    // directory_parts.name is NOT NULL — resolve it (existing row wins, else the
    // nomenclature) so the insert branch of the upsert never violates the constraint.
    const existing = await db
      .select({ name: directoryParts.name })
      .from(directoryParts)
      .where(eq(directoryParts.id, id))
      .limit(1);
    let name = existing[0]?.name as string | undefined;
    if (!name) {
      const nom = await db
        .select({ name: erpNomenclature.name })
        .from(erpNomenclature)
        .where(and(eq(erpNomenclature.id, id), isNull(erpNomenclature.deletedAt)))
        .limit(1);
      name = nom[0]?.name as string | undefined;
    }
    if (!name) return { ok: false, error: 'номенклатура не найдена' };

    await db
      .insert(directoryParts)
      .values({
        id,
        name: String(name),
        isActive: true,
        code,
        dimensionsJson,
        brandLinksJson,
        ...(metadataProvided ? { metadataJson } : {}),
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      })
      .onConflictDoUpdate({
        target: directoryParts.id,
        set: {
          code,
          dimensionsJson,
          brandLinksJson,
          ...(metadataProvided ? { metadataJson } : {}),
          updatedAt: ts,
          deletedAt: null,
        },
      });
    const saved = await db.select().from(directoryParts).where(eq(directoryParts.id, id)).limit(1);
    const row = saved[0];
    return {
      ok: true,
      spec: row ? rowToPartSpec(row) : rowToPartSpec({ code, dimensionsJson, brandLinksJson }),
      metadata: row ? rowToPartMetadata(row) : rowToPartMetadata({ metadataJson }),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// Правило дубля детали целиком живёт в shared/domain/partsDedup.ts
// (duplicateBlockReason): один текст на гейт записи, экран слияния и клиента —
// две копии правила разошлись бы молча. Здесь только его применение: кого
// сравнивать и что вернуть оператору.
//
// Владелец 22.09.2026: создать вторую деталь с занятым сборочным номером нельзя,
// и отказ должен давать дорогу в существующую запись — поэтому вместе с текстом
// возвращаем её id и причину.

/**
 * Отказ гейта дублей: текст + машинные поля, чтобы клиент открыл существующую деталь.
 * Поле причины названо `blockReason` — как у DuplicateCandidate в shared/ipc/types.ts,
 * чтобы у клиента был один словарь на оба окна дублей.
 */
export type DirectoryPartDuplicateRejection = {
  ok: false;
  error: string;
  duplicate: { id: string; blockReason: DuplicateBlockReason; message: string };
};

/**
 * Текст отказа РАЗНЫЙ по классу — и это не косметика.
 *
 * `duplicate part exists: <id>` разбирают тринадцать мест (импорт-скрипты, web-admin,
 * electron) и по нему МОЛЧА переиспользуют найденную деталь. Для пары (имя, артикул) это
 * верно: там и правда одна и та же деталь. Для занятого артикула при ДРУГОМ имени —
 * нет: переиспользование подставило бы «Картер верхний» вместо «Крышки люка», и массовый
 * импорт разъехался бы с источником молча. Поэтому у этого класса текст намеренно НЕ
 * подходит под их регулярку: вызывающий уходит в свою ветку ошибки и падает громко.
 * Машинные поля (`duplicate.id`, `blockReason`) одинаковы у обоих — клиенту, который
 * хочет предложить переход, разбирать текст не нужно.
 */
function duplicatePartRejection(id: string, reason: DuplicateBlockReason, error?: string): DirectoryPartDuplicateRejection {
  const fallback =
    reason === 'same-article'
      ? `${duplicateBlockReasonLabel(reason)} (id ${id}). Откройте существующую деталь вместо создания второй.`
      : `duplicate part exists: ${id}`;
  return {
    ok: false,
    error: error ?? fallback,
    duplicate: { id, blockReason: reason, message: duplicateBlockReasonLabel(reason) },
  };
}

/**
 * Первое столкновение среди соседей. Пара (имя, артикул) сильнее занятого артикула:
 * если совпало и то и другое, оператору честнее показать более сильную причину.
 */
function findDuplicatePartBlock(
  candidate: { name: string; code: string | null },
  neighbours: ReadonlyArray<{ id: string; name: string; code: string | null }>,
  skipIds: ReadonlySet<string> = new Set(),
): { id: string; reason: DuplicateBlockReason } | null {
  let sameArticle: { id: string; reason: DuplicateBlockReason } | null = null;
  for (const row of neighbours) {
    if (skipIds.has(row.id)) continue;
    const reason = duplicateBlockReason(candidate, row);
    if (!reason) continue;
    if (reason === 'same-name-and-article') return { id: row.id, reason };
    sameArticle ??= { id: row.id, reason };
  }
  return sameArticle;
}

/**
 * Соседи для гейта. Имя/артикул детали оператор правит в складской карточке
 * (erp_nomenclature), поэтому сравниваем по ней, а для деталей без карточки — по
 * directory_parts: та же подстановка, что в списке деталей ниже, иначе гейт ловил бы
 * устаревшие значения.
 */
async function loadDirectoryPartIdentities(): Promise<Array<{ id: string; name: string; code: string | null }>> {
  const rows = await db
    .select({
      id: directoryParts.id,
      name: directoryParts.name,
      code: directoryParts.code,
      nomName: erpNomenclature.name,
      nomCode: erpNomenclature.code,
    })
    .from(directoryParts)
    .leftJoin(erpNomenclature, and(eq(erpNomenclature.id, directoryParts.id), isNull(erpNomenclature.deletedAt)))
    .where(isNull(directoryParts.deletedAt));
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.nomName ?? row.name ?? ''),
    code: (row.nomCode ?? row.code ?? null) as string | null,
  }));
}

// Stage D source: list all part-class items with their hydrated spec. Sourced from
// directory_parts (not directory_kind='part' on erp_nomenclature — that identifier is
// empty on prod; the reliable link is directory_parts.id == nomenclature id). Small set
// (~160), returned in one shot — no pagination. Optional engineBrandId filter covers the
// remaining consumers (Admin, parts-by-brand). The part-template axis was removed in
// Phase 3.5 (plans/parts-templates-deprecation-2026-06.md) — no more templateName/templateId filter.
export async function listWarehouseNomenclaturePartSpecs(args?: {
  engineBrandId?: string;
}): Promise<
  Result<{
    rows: Array<{ id: string; name: string; isActive: boolean; metadata: PartMetadata } & PartSpec>;
  }>
> {
  try {
    // Имя/артикул детали оператор правит в карточке номенклатуры (erp_nomenclature),
    // а этот список читают карточка марки и карточка двигателя. Раньше брали name/code
    // из directory_parts → правка номенклатуры не доезжала (рассинхрон). Берём name/code
    // из парной складской карточки (erp_nomenclature, id == directory_parts.id),
    // fallback на directory_parts для деталей без карточки. Спека (размеры, brand-links,
    // metadata) остаётся на directory_parts.
    const rows = await db
      .select({ dp: directoryParts, nomName: erpNomenclature.name, nomCode: erpNomenclature.code })
      .from(directoryParts)
      .leftJoin(erpNomenclature, and(eq(erpNomenclature.id, directoryParts.id), isNull(erpNomenclature.deletedAt)))
      .where(isNull(directoryParts.deletedAt))
      .orderBy(asc(directoryParts.name));
    const engineBrandIdFilter = args?.engineBrandId ? String(args.engineBrandId).trim() : '';

    let hydrated = rows.map(({ dp, nomName, nomCode }) => {
      const spec = rowToPartSpec(dp);
      return {
        id: String(dp.id),
        name: String(nomName ?? dp.name),
        isActive: Boolean(dp.isActive),
        ...spec,
        code: nomCode ?? spec.code ?? null,
        metadata: rowToPartMetadata(dp),
      };
    });
    if (engineBrandIdFilter) hydrated = hydrated.filter((r) => r.brandLinks.some((l) => l.engineBrandId === engineBrandIdFilter));

    return { ok: true, rows: hydrated };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// Stage D: directory-first part creation. Inserts a directory_parts row (the Phase 3
// source of truth). Emits the same
// `duplicate part exists: <uuid>` contract that createWarehouseNomenclatureFromDirectory.ts
// parses. Does NOT create the paired erp_nomenclature row — the caller pairs it via
// nomenclatureUpsert(directoryRefId), exactly as the legacy parts.create flow does.
// Дедуп — по обоим классам duplicateBlockReason, а не только по точной паре (имя, артикул).
export async function createDirectoryPart(args: {
  name: string;
  code?: string | null;
}): Promise<Result<{ part: { id: string } }> | DirectoryPartDuplicateRejection> {
  try {
    const name = String(args.name ?? '').trim();
    if (!name) return { ok: false, error: 'название обязательно' };
    const code = args.code ? String(args.code).trim() || null : null;

    // Блокируем оба класса дубля, а не только точную пару: занятый непустой артикул при
    // другом названии тоже запрещён — он ломает холодный реплей журнала (две строки
    // переигрывают один уникальный erp_nomenclature.code).
    const dup = findDuplicatePartBlock({ name, code }, await loadDirectoryPartIdentities());
    if (dup) return duplicatePartRejection(dup.id, dup.reason);

    const id = randomUUID();
    const ts = nowMs();
    await db.insert(directoryParts).values({
      id,
      name,
      isActive: true,
      code,
      dimensionsJson: null,
      brandLinksJson: null,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    });
    // Складская карточка (зеркало erp_nomenclature) — сразу, иначе деталь не видна в списке
    // номенклатуры клиента (синкается erp_nomenclature, не directory_parts) — статус «без
    // складской карточки» в модуле дублей. Best-effort: если code занят другой номенклатурой
    // (unique erp_nomenclature_code_uq), деталь всё равно создана; карточку добьёт backfill.
    const mirror = await ensurePartNomenclatureMirror({ id, name, code });
    if (!mirror.ok) {
      console.warn(`[createDirectoryPart] складская карточка не создана для ${id} «${name}»: ${mirror.error ?? 'unknown'}`);
    }
    return { ok: true, part: { id } };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function listWarehouseEngineInstances(args?: {
  nomenclatureId?: string;
  contractId?: string;
  contractSectionNumber?: string;
  warehouseId?: string;
  status?: string;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<Result<{ rows: Array<Record<string, unknown>>; hasMore?: boolean }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const rows = await db
      .select()
      .from(erpEngineInstances)
      .where(isNull(erpEngineInstances.deletedAt))
      .orderBy(desc(erpEngineInstances.createdAt));
    // Filter speaks code (picker option id); resolve to the uuid stored in the register.
    // Tolerate an already-resolved uuid by falling through to the raw value.
    const targetLocationId = args?.warehouseId
      ? (refs.warehouseCodeToLocationId.get(String(args.warehouseId)) ?? String(args.warehouseId))
      : undefined;
    const filtered = rows.filter((row) => {
      if (args?.nomenclatureId && String(row.nomenclatureId) !== String(args.nomenclatureId)) return false;
      if (args?.contractId && String(row.contractId ?? '') !== String(args.contractId)) return false;
      if (args?.contractSectionNumber && String(row.contractSectionNumber ?? '') !== String(args.contractSectionNumber)) return false;
      if (targetLocationId && String(row.warehouseLocationId ?? '') !== targetLocationId) return false;
      if (args?.status && String(row.currentStatus) !== String(args.status)) return false;
      if (args?.search) {
        const q = String(args.search).trim().toLowerCase();
        if (q) {
          const hay = `${String(row.serialNumber ?? '')} ${String(row.contractId ?? '')} ${String(row.warehouseLocationId ?? '')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
      }
      return true;
    });
    const nomenclatureIds = Array.from(new Set(filtered.map((r) => String(r.nomenclatureId)).filter(Boolean)));
    const contractIds = Array.from(new Set(filtered.map((r) => String(r.contractId ?? '')).filter(Boolean)));
    const nomenclatureRows =
      nomenclatureIds.length > 0
        ? await db.select().from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds as any), isNull(erpNomenclature.deletedAt)))
        : [];
    // B0: имена договоров — из EAV (erp_contracts прототипа всегда была пуста).
    const contractLookup = contractIds.length > 0 ? await listContractLookup() : [];
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));
    const contractsById = new Map(contractLookup.map((row) => [String(row.id), { code: row.code, name: row.label }]));
    const mapped = filtered.map((row) => {
      const n = nomenclatureById.get(String(row.nomenclatureId));
      const c = row.contractId ? contractsById.get(String(row.contractId)) : null;
      const locId = String(row.warehouseLocationId ?? '');
      const whOpt = refs.warehouseByLocationId.get(locId);
      return {
        ...row,
        nomenclatureCode: n?.code ?? null,
        nomenclatureName: n?.name ?? null,
        // Expose CODE (not the uuid) to match the picker / stock list surface.
        warehouseId: whOpt?.code ?? locId,
        warehouseName: whOpt?.label ?? null,
        contractCode: c?.code ?? null,
        contractName: c?.name ?? null,
        contractSectionNumber: row.contractSectionNumber ?? null,
      };
    });
    if (args?.limit === undefined) return { ok: true, rows: mapped, hasMore: false };
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit)), 1), 10_000);
    const offset = Math.max(Math.trunc(Number(args.offset ?? 0)), 0);
    const page = mapped.slice(offset, offset + limit + 1);
    const hasMore = page.length > limit;
    return { ok: true, rows: hasMore ? page.slice(0, limit) : page, hasMore };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function upsertWarehouseEngineInstance(args: {
  id?: string;
  nomenclatureId: string;
  serialNumber: string;
  contractId?: string | null;
  contractSectionNumber?: string | null;
  warehouseId?: string;
  currentStatus?: string;
}): Promise<Result<{ id: string }>> {
  try {
    const id = String(args.id || randomUUID());
    const ts = nowMs();
    // Phase 2.4 PR 3: warehouse_id column dropped — резолвим API-input (uuid либо legacy code)
    // в warehouse_location_id (uuid FK). Контракт API остался: args.warehouseId.
    const warehouseLocationId =
      (await resolveLocationIdFromPayloadValue(String(args.warehouseId ?? 'default'))) ??
      WAREHOUSE_LOCATION_DEFAULT_UUID;
    await db
      .insert(erpEngineInstances)
      .values({
        id,
        nomenclatureId: String(args.nomenclatureId),
        serialNumber: String(args.serialNumber).trim(),
        contractId: args.contractId ?? null,
        contractSectionNumber: args.contractSectionNumber ?? null,
        warehouseLocationId,
        currentStatus: String(args.currentStatus || 'in_stock'),
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
        lastServerSeq: null,
      })
      .onConflictDoUpdate({
        target: erpEngineInstances.id,
        set: {
          nomenclatureId: String(args.nomenclatureId),
          serialNumber: String(args.serialNumber).trim(),
          contractId: args.contractId ?? null,
          contractSectionNumber: args.contractSectionNumber ?? null,
          warehouseLocationId,
          currentStatus: String(args.currentStatus || 'in_stock'),
          updatedAt: ts,
          deletedAt: null,
          syncStatus: 'synced',
        },
      });
    const saved = await db.select().from(erpEngineInstances).where(eq(erpEngineInstances.id, id)).limit(1);
    const row = saved[0];
    if (row) {
      await signAndAppendDetailed([
        {
          type: 'upsert',
          table: LedgerTableName.ErpEngineInstances,
          row_id: String(row.id),
          row: {
            id: String(row.id),
            nomenclature_id: String(row.nomenclatureId),
            serial_number: String(row.serialNumber),
            contract_id: row.contractId,
            contract_section_number: row.contractSectionNumber,
            current_status: String(row.currentStatus),
            warehouse_location_id: row.warehouseLocationId ?? null,
            created_at: Number(row.createdAt),
            updated_at: Number(row.updatedAt),
            deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
            sync_status: String(row.syncStatus ?? 'synced'),
            last_server_seq: row.lastServerSeq == null ? null : Number(row.lastServerSeq),
          },
          actor: { userId: 'system', username: 'system', role: 'system' },
          ts,
        },
      ]);
    }
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function deleteWarehouseEngineInstance(args: { id: string }): Promise<Result<{ id: string }>> {
  try {
    const ts = nowMs();
    await db
      .update(erpEngineInstances)
      .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'synced' })
      .where(eq(erpEngineInstances.id, String(args.id)));
    const saved = await db.select().from(erpEngineInstances).where(eq(erpEngineInstances.id, String(args.id))).limit(1);
    const row = saved[0];
    if (row) {
      await signAndAppendDetailed([
        {
          type: 'delete',
          table: LedgerTableName.ErpEngineInstances,
          row_id: String(row.id),
          row: {
            id: String(row.id),
            nomenclature_id: String(row.nomenclatureId),
            serial_number: String(row.serialNumber),
            contract_id: row.contractId,
            current_status: String(row.currentStatus),
            warehouse_location_id: row.warehouseLocationId ?? null,
            created_at: Number(row.createdAt),
            updated_at: ts,
            deleted_at: ts,
            sync_status: String(row.syncStatus ?? 'synced'),
            last_server_seq: row.lastServerSeq == null ? null : Number(row.lastServerSeq),
          },
          actor: { userId: 'system', username: 'system', role: 'system' },
          ts,
        },
      ]);
    }
    return { ok: true, id: String(args.id) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function listWarehouseStock(args?: {
  warehouseId?: string;
  nomenclatureId?: string;
  search?: string;
  /** Тумблер «≈ Похожие»: без него поиск ищет только точное совпадение введённого. */
  similar?: boolean;
  lowStockOnly?: boolean;
  /**
   * СРЕЗ ПО ПОЗИЦИЯМ ИЗДЕЛИЙ (Э6.1c): «Продукция на заводе» — остаток складов по
   * позициям-зеркалам карточек изделий (`directory_kind='product'`). Отдельного
   * счётчика в карточке нет: остаток изделия живёт на его складской позиции.
   */
  productOnly?: boolean;
  limit?: number;
  offset?: number;
}): Promise<Result<{ rows: Array<Record<string, unknown>>; hasMore?: boolean; searchSimilar?: boolean }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const rows = await db.select().from(erpRegStockBalance).orderBy(asc(erpRegStockBalance.warehouseLocationId));
    const nomenclatureIds = Array.from(new Set(rows.map((row) => row.nomenclatureId).filter((v): v is string => typeof v === 'string' && v.length > 0)));
    const nomenclatureRows =
      nomenclatureIds.length === 0
        ? []
        : await db.select().from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds), isNull(erpNomenclature.deletedAt)));
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));
    const stockParentNameById = await loadNomenclatureParentNames(nomenclatureRows);
    const search = String(args?.search ?? '').trim().toLowerCase();
    // Filter speaks code (picker option id); resolve to the uuid stored in the register.
    // Tolerate an already-resolved uuid by falling through to the raw value.
    const targetLocationId = args?.warehouseId
      ? (refs.warehouseCodeToLocationId.get(String(args.warehouseId)) ?? String(args.warehouseId))
      : undefined;
    const baseFiltered = rows.filter((row) => {
      if (targetLocationId && String(row.warehouseLocationId ?? '') !== targetLocationId) return false;
      if (args?.nomenclatureId && String(row.nomenclatureId ?? '') !== String(args.nomenclatureId)) return false;
      const n = row.nomenclatureId ? nomenclatureById.get(String(row.nomenclatureId)) : undefined;
      // Срез «Продукция на заводе» (Э6.1c): только позиции-зеркала карточек изделий.
      // Признак — ссылка на карточку; если она потерялась (перезапись позиции), зеркало
      // узнаётся ещё и по спеке — иначе отчёт пустел бы молча.
      if (args?.productOnly && !isWarehouseProductNomenclatureMirrorRow(n)) return false;
      if (args?.lowStockOnly) {
        const min = Number(n?.minStock ?? NaN);
        if (!Number.isFinite(min)) return false;
        if (Number(row.qty) > min) return false;
      }
      return true;
    });
    // Похожее (опечатки, часть слова, другая раскладка) подмешивается только по тумблеру на странице.
    // Без тумблера — строго подряд идущее вхождение (владелец 10.10.2026).
    const searched = filterRowsTiered(
      baseFiltered,
      search,
      (row) => {
        const n = row.nomenclatureId ? nomenclatureById.get(String(row.nomenclatureId)) : undefined;
        return {
          label: String(n?.name ?? ''),
          searchText: `${String(n?.code ?? '')} ${String(n?.sku ?? '')} ${String(row.warehouseLocationId ?? '')}`,
        };
      },
      { fuzzyFallback: args?.similar === true, mode: args?.similar === true ? 'similar' : 'exact' },
    );
    const filtered = searched.rows
      .map((row) => {
        const n = row.nomenclatureId ? nomenclatureById.get(String(row.nomenclatureId)) : undefined;
        const reservedQty = Number(row.reservedQty ?? 0);
        const qty = Number(row.qty ?? 0);
        const locId = String(row.warehouseLocationId ?? '');
        const whOpt = refs.warehouseByLocationId.get(locId);
        return {
          ...row,
          // Expose CODE (not the uuid) so the frontend stays consistent with the picker.
          warehouseId: whOpt?.code ?? locId,
          warehouseName: whOpt?.label ?? null,
          nomenclatureCode: n?.code ?? null,
          sku: n?.sku ?? null,
          nomenclatureName: n?.name ?? null,
          parentNomenclatureId: n?.parentNomenclatureId ?? null,
          parentNomenclatureName: n?.parentNomenclatureId ? stockParentNameById.get(String(n.parentNomenclatureId)) ?? null : null,
          itemType: n?.itemType ?? null,
          category: n?.category ?? normalizeItemTypeToCategory(String(n?.itemType ?? 'component')),
          isSerialTracked: Boolean(n?.isSerialTracked ?? String(n?.itemType ?? '').toLowerCase() === 'engine'),
          minStock: n?.minStock ?? null,
          maxStock: n?.maxStock ?? null,
          groupId: n?.groupId ?? null,
          groupName: readLookupLabel(refs.groupById, n?.groupId == null ? null : String(n.groupId)),
          unitId: n?.unitId ?? null,
          unitName: readLookupLabel(refs.unitById, n?.unitId == null ? null : String(n.unitId)),
          defaultWarehouseId: n?.defaultWarehouseId ?? null,
          defaultWarehouseName: readLookupLabel(refs.warehouseById, n?.defaultWarehouseId == null ? null : String(n.defaultWarehouseId)),
          reservedQty,
          availableQty: qty - reservedQty,
        };
      });
    const sorted = [...filtered].sort((a, b) => {
      const wa = String((a as { warehouseLocationId?: unknown }).warehouseLocationId ?? '');
      const wb = String((b as { warehouseLocationId?: unknown }).warehouseLocationId ?? '');
      const wc = wa.localeCompare(wb, 'ru');
      if (wc !== 0) return wc;
      const na = String((a as { nomenclatureName?: unknown }).nomenclatureName ?? '');
      const nb = String((b as { nomenclatureName?: unknown }).nomenclatureName ?? '');
      const nc = na.localeCompare(nb, 'ru');
      if (nc !== 0) return nc;
      return String((a as { nomenclatureCode?: unknown }).nomenclatureCode ?? '').localeCompare(
        String((b as { nomenclatureCode?: unknown }).nomenclatureCode ?? ''),
        'ru',
      );
    });
    if (args?.limit === undefined) {
      return { ok: true, rows: sorted as Array<Record<string, unknown>>, hasMore: false, searchSimilar: searched.similarMode };
    }
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit)), 1), 10_000);
    const offset = Math.max(Math.trunc(Number(args.offset ?? 0)), 0);
    const pageSlice = sorted.slice(offset, offset + limit + 1);
    const hasMore = pageSlice.length > limit;
    const rowsOut = hasMore ? pageSlice.slice(0, limit) : pageSlice;
    return { ok: true, rows: rowsOut as Array<Record<string, unknown>>, hasMore, searchSimilar: searched.similarMode };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

const WAREHOUSE_DOC_LIST_STATUSES = new Set(['draft', 'planned', 'posted', 'cancelled']);

export async function listWarehouseDocuments(args?: {
  docType?: string;
  status?: string;
  /** Исключить документы в статусе cancelled (для списка «без мусора»). */
  excludeCancelled?: boolean;
  /** Показывать только документы с этими статусами (если задано — имеет приоритет над status/excludeCancelled). */
  statusIn?: string[];
  fromDate?: number;
  toDate?: number;
  search?: string;
  warehouseId?: string;
  limit?: number;
  offset?: number;
}): Promise<Result<{ rows: Array<Record<string, unknown>>; hasMore?: boolean }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const rows = await db
      .select()
      .from(erpDocumentHeaders)
      .where(isNull(erpDocumentHeaders.deletedAt))
      .orderBy(desc(erpDocumentHeaders.docDate), desc(erpDocumentHeaders.createdAt));
    const headerIds = rows.filter((row) => isStockDocType(String(row.docType))).map((row) => String(row.id));
    const lineRows =
      headerIds.length > 0
        ? await db
            .select(documentLineSelectFields())
            .from(erpDocumentLines)
            .where(and(inArray(erpDocumentLines.headerId, headerIds as any), isNull(erpDocumentLines.deletedAt)))
            .orderBy(asc(erpDocumentLines.lineNo))
        : [];
    const linesByHeaderId = new Map<string, typeof lineRows>();
    for (const line of lineRows) {
      const key = String(line.headerId);
      const list = linesByHeaderId.get(key) ?? [];
      list.push(line);
      linesByHeaderId.set(key, list);
    }
    const search = String(args?.search ?? '').trim().toLowerCase();
    const statusInSanitized =
      args?.statusIn !== undefined
        ? [...new Set(args.statusIn.map(String).map((s) => s.trim()).filter((s) => WAREHOUSE_DOC_LIST_STATUSES.has(s)))]
        : null;
    const filtered = rows.filter((row) => {
      if (!isStockDocType(String(row.docType))) return false;
      if (args?.docType && String(row.docType) !== String(args.docType)) return false;
      if (statusInSanitized !== null) {
        if (statusInSanitized.length === 0) return false;
        if (!statusInSanitized.includes(String(row.status))) return false;
      } else {
        if (args?.excludeCancelled && String(row.status) === 'cancelled') return false;
        if (args?.status && String(row.status) !== String(args.status)) return false;
      }
      if (args?.fromDate !== undefined && Number(row.docDate) < Number(args.fromDate)) return false;
      if (args?.toDate !== undefined && Number(row.docDate) > Number(args.toDate)) return false;
      const headerPayload = parseWarehouseHeaderPayload(row.payloadJson);
      if (args?.warehouseId && String(headerPayload.warehouseId ?? '') !== String(args.warehouseId)) return false;
      if (search) {
        const hay = [
          String(row.docNo ?? ''),
          String(row.docType ?? ''),
          String(headerPayload.reason ?? ''),
          String(headerPayload.warehouseId ?? ''),
          String(readLookupLabel(refs.warehouseById, headerPayload.warehouseId) ?? ''),
          String(readLookupLabel(refs.counterpartyById, headerPayload.counterpartyId) ?? ''),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });
    const mapped = filtered.map((row) => {
      const headerPayload = parseWarehouseHeaderPayload(row.payloadJson);
      const docLines = linesByHeaderId.get(String(row.id)) ?? [];
      const reasonLabel = readLookupLabel(refs.writeoffReasonById, headerPayload.reason) ?? headerPayload.reason;
      return {
        ...row,
        warehouseId: headerPayload.warehouseId,
        expectedDate: headerPayload.expectedDate,
        sourceType: headerPayload.sourceType,
        sourceRef: headerPayload.sourceRef,
        contractId: headerPayload.contractId,
        warehouseName: readLookupLabel(refs.warehouseById, headerPayload.warehouseId),
        reason: headerPayload.reason,
        reasonLabel,
        counterpartyId: headerPayload.counterpartyId,
        counterpartyName: readLookupLabel(refs.counterpartyById, headerPayload.counterpartyId),
        engineId: headerPayload.engineId,
        workOrderId: headerPayload.workOrderId,
        workOrderNo: headerPayload.workOrderNo,
        reversalOfId: headerPayload.reversalOfId,
        reversalOfDocNo: headerPayload.reversalOfDocNo,
        reversedByDocumentId: headerPayload.reversedByDocumentId,
        reversedByDocNo: headerPayload.reversedByDocNo,
        reversedAt: headerPayload.reversedAt,
        authorName: readLookupLabel(refs.employeeById, row.authorId == null ? null : String(row.authorId)),
        linesCount: docLines.length,
        totalQty: docLines.reduce((sum, line) => sum + Number(line.qty ?? 0), 0),
      };
    }) as Array<Record<string, unknown>>;
    mapped.sort((a, b) => {
      const da = Number((a as { docDate?: unknown }).docDate ?? 0);
      const db = Number((b as { docDate?: unknown }).docDate ?? 0);
      if (db !== da) return db - da;
      const ca = Number((a as { createdAt?: unknown }).createdAt ?? 0);
      const cb = Number((b as { createdAt?: unknown }).createdAt ?? 0);
      return cb - ca;
    });
    if (args?.limit === undefined) {
      return { ok: true, rows: mapped, hasMore: false };
    }
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit)), 1), 10_000);
    const offset = Math.max(Math.trunc(Number(args.offset ?? 0)), 0);
    const pageSlice = mapped.slice(offset, offset + limit + 1);
    const hasMore = pageSlice.length > limit;
    const rowsOut = hasMore ? pageSlice.slice(0, limit) : pageSlice;
    return { ok: true, rows: rowsOut, hasMore };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function listWarehouseForecastIncoming(args: {
  from: number;
  to: number;
  warehouseId?: string;
}): Promise<Result<{ rows: Array<Record<string, unknown>> }>> {
  try {
    const from = Math.trunc(Number(args.from));
    const to = Math.trunc(Number(args.to));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return { ok: false, error: 'Некорректный период from/to' };
    const rows = await db
      .select()
      .from(erpPlannedIncoming)
      .where(and(isNull(erpPlannedIncoming.deletedAt), sql`${erpPlannedIncoming.expectedDate} >= ${from}`, sql`${erpPlannedIncoming.expectedDate} <= ${to}`))
      .orderBy(asc(erpPlannedIncoming.expectedDate), asc(erpPlannedIncoming.warehouseLocationId));
    const filtered = rows.filter((row) => (args.warehouseId ? String(row.warehouseLocationId ?? '') === String(args.warehouseId) : true));
    const nomenclatureIds = Array.from(new Set(filtered.map((row) => String(row.nomenclatureId)).filter(Boolean)));
    const nomenclatureRows =
      nomenclatureIds.length > 0
        ? await db.select().from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds as any), isNull(erpNomenclature.deletedAt)))
        : [];
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));
    const grouped = new Map<string, Record<string, unknown>>();
    for (const row of filtered) {
      const key = `${row.expectedDate}::${row.warehouseLocationId ?? ''}::${row.nomenclatureId}::${row.sourceType}::${row.unit ?? ''}`;
      const existing = grouped.get(key);
      const nomenclature = nomenclatureById.get(String(row.nomenclatureId));
      if (!existing) {
        grouped.set(key, {
          expectedDate: Number(row.expectedDate),
          warehouseId: String(row.warehouseLocationId ?? ''),
          nomenclatureId: String(row.nomenclatureId),
          nomenclatureCode: nomenclature?.code ?? null,
          nomenclatureName: nomenclature?.name ?? null,
          unit: row.unit ?? null,
          sourceType: String(row.sourceType),
          qty: Number(row.qty ?? 0),
        });
      } else {
        existing.qty = Number(existing.qty ?? 0) + Number(row.qty ?? 0);
      }
    }
    return {
      ok: true,
      rows: Array.from(grouped.values()).sort((a, b) => {
        const da = Number((a as { expectedDate?: unknown }).expectedDate ?? 0);
        const dbv = Number((b as { expectedDate?: unknown }).expectedDate ?? 0);
        if (da !== dbv) return da - dbv;
        // warehouseId field здесь — это resolved warehouse_location_id uuid (см. grouped.set выше).
        const wa = String((a as { warehouseId?: unknown }).warehouseId ?? '');
        const wb = String((b as { warehouseId?: unknown }).warehouseId ?? '');
        return wa.localeCompare(wb, 'ru');
      }),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function getWarehouseDocument(args: {
  id: string;
}): Promise<Result<{ document: { header: Record<string, unknown>; lines: Array<Record<string, unknown>> } }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const headerRows = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.id), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headerRows[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (!isStockDocType(String(header.docType))) return { ok: false, error: 'Документ не складского типа' };
    const lines = await db
      .select(documentLineSelectFields())
      .from(erpDocumentLines)
      .where(and(eq(erpDocumentLines.headerId, args.id), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));
    const headerPayload = parseWarehouseHeaderPayload(header.payloadJson);
    const nomenclatureIds = Array.from(
      new Set(
        lines
          .map((line) => parseWarehouseLinePayload(line.payloadJson).nomenclatureId)
          .filter((value): value is string => typeof value === 'string' && value.length > 0),
      ),
    );
    const nomenclatureRows =
      nomenclatureIds.length > 0
        ? await db.select().from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds as any), isNull(erpNomenclature.deletedAt)))
        : [];
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));
    return {
      ok: true,
      document: {
        header: {
          ...header,
          warehouseId: headerPayload.warehouseId,
          expectedDate: headerPayload.expectedDate,
          sourceType: headerPayload.sourceType,
          sourceRef: headerPayload.sourceRef,
          contractId: headerPayload.contractId,
          warehouseName: readLookupLabel(refs.warehouseById, headerPayload.warehouseId),
          reason: headerPayload.reason,
          reasonLabel: readLookupLabel(refs.writeoffReasonById, headerPayload.reason) ?? headerPayload.reason,
          counterpartyId: headerPayload.counterpartyId,
          counterpartyName: readLookupLabel(refs.counterpartyById, headerPayload.counterpartyId),
          engineId: headerPayload.engineId,
          workOrderId: headerPayload.workOrderId,
          workOrderNo: headerPayload.workOrderNo,
          reversalOfId: headerPayload.reversalOfId,
          reversalOfDocNo: headerPayload.reversalOfDocNo,
          reversedByDocumentId: headerPayload.reversedByDocumentId,
          reversedByDocNo: headerPayload.reversedByDocNo,
          reversedAt: headerPayload.reversedAt,
          authorName: readLookupLabel(refs.employeeById, header.authorId == null ? null : String(header.authorId)),
          linesCount: lines.length,
          totalQty: lines.reduce((sum, line) => sum + Number(line.qty ?? 0), 0),
        },
        lines: lines.map((line) => {
          const payload = parseWarehouseLinePayload(line.payloadJson);
          const nomenclature = payload.nomenclatureId ? nomenclatureById.get(payload.nomenclatureId) : null;
          return {
            ...line,
            nomenclatureId: payload.nomenclatureId,
            // Карточка изделия (Э6.1b): по ней видно, чьё это изделие — позиция изделия
            // не выбирается из списка, она найдена по карточке.
            productCardId: payload.productCardId,
            nomenclatureCode: nomenclature?.code ?? null,
            nomenclatureName: nomenclature?.name ?? null,
            unit: payload.unit,
            batch: payload.batch,
            note: payload.note,
            cost: payload.cost,
            warehouseId: payload.warehouseId,
            warehouseName: readLookupLabel(refs.warehouseById, payload.warehouseId),
            fromWarehouseId: payload.fromWarehouseId,
            fromWarehouseName: readLookupLabel(refs.warehouseById, payload.fromWarehouseId),
            toWarehouseId: payload.toWarehouseId,
            toWarehouseName: readLookupLabel(refs.warehouseById, payload.toWarehouseId),
            adjustmentQty: payload.adjustmentQty,
            bookQty: payload.bookQty,
            actualQty: payload.actualQty,
            reason: payload.reason,
            reasonLabel: readLookupLabel(refs.writeoffReasonById, payload.reason) ?? payload.reason,
          };
        }),
      },
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * ПОЗИЦИЯ ИЗДЕЛИЯ ПО КАРТОЧКЕ (нитка «карточка продукции», шаг Э6.1b).
 *
 * Позиция изделия — **не общая позиция номенклатуры**: в пикерах её нет, иначе оператор
 * выбрал бы зеркало чужой карточки. Складской документ изделия заводят **ПО КАРТОЧКЕ**:
 * клиент присылает id карточки, сервер сам находит зеркало позиции
 * (`directory_kind='product'`, `directory_ref_id` = id карточки) — выбрать чужую позицию
 * нельзя в принципе.
 *
 * Ищется по ССЫЛКЕ на карточку, а не по имени: переименование изделия позицию не плодит.
 */
async function resolveProductNomenclatureId(cardId: string): Promise<string | null> {
  const rows = await db
    .select({ id: erpNomenclature.id })
    .from(erpNomenclature)
    .where(
      and(
        eq(erpNomenclature.directoryKind, 'product'),
        eq(erpNomenclature.directoryRefId, cardId),
        isNull(erpNomenclature.deletedAt),
      ),
    )
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

export async function createWarehouseDocument(args: {
  id?: string;
  docType: string;
  status?: string;
  docNo: string;
  docDate?: number;
  departmentId?: string | null;
  authorId?: string | null;
  header?: HeaderPayloadInput | null;
  payloadJson?: string | null;
  lines: DocLineInput[];
  expectedUpdatedAt?: number;
  actor: Actor;
}): Promise<Result<{ id: string }>> {
  try {
    if (!isStockDocType(String(args.docType))) return { ok: false, error: 'Неподдерживаемый тип складского документа' };
    const requestedStatus = String(args.status ?? 'draft');
    if (requestedStatus !== 'draft' && requestedStatus !== 'planned') {
      return { ok: false, error: 'Разрешены только статусы draft/planned при сохранении документа' };
    }
    if (requestedStatus === 'planned' && !isIncomingDocType(String(args.docType))) {
      return { ok: false, error: 'Статус planned доступен только для документов прихода' };
    }
    const ts = nowMs();
    const id = String(args.id || randomUUID());
    const docDate = Math.trunc(Number(args.docDate ?? ts));
    const targetSourceType = isIncomingDocType(String(args.docType))
      ? args.header?.sourceType ?? resolveIncomingSourceType(String(args.docType))
      : undefined;
    if (String(args.docType) === 'inventory_opening') {
      const hasCounterparty = Boolean(String(args.header?.counterpartyId ?? '').trim());
      const hasContract = Boolean(String(args.header?.contractId ?? '').trim());
      if (hasCounterparty || hasContract) {
        return { ok: false, error: 'Для inventory_opening не требуется привязка к поставщику/контракту' };
      }
    }
    // Промт КАРМАНА #877, п.9: договор в складском документе — НАСТОЯЩАЯ ссылка, а не текст.
    // Раньше поле принимало любую строку, и приход с выдуманным договором проходил молча.
    const requestedContractId = String(args.header?.contractId ?? '').trim();
    if (requestedContractId) {
      const contract = await readContractRow(requestedContractId);
      if (!contract) return { ok: false, error: `Договор не найден: ${requestedContractId}` };
    }
    // Промт КАРМАНА #877, п.14: списание по договору несёт СВОЮ причину. Клиент её
    // выбирает, но сервер — точка истины: чужую причину списания по договору не примут.
    let contractWriteoffReasonId: string | null = null;
    if (String(args.docType) === 'stock_writeoff' && requestedContractId) {
      contractWriteoffReasonId = await resolveContractWriteoffReasonId();
    }
    const mergedHeaderPayloadJson = mergeHeaderPayloadJson(args.payloadJson, {
      ...(args.header ?? {}),
      ...(targetSourceType ? { sourceType: targetSourceType } : {}),
      ...(contractWriteoffReasonId ? { reason: contractWriteoffReasonId } : {}),
    });
    const isUpdate = Boolean(args.id);
    if (isUpdate) {
      const existing = await db
        .select({ id: erpDocumentHeaders.id, status: erpDocumentHeaders.status, updatedAt: erpDocumentHeaders.updatedAt })
        .from(erpDocumentHeaders)
        .where(and(eq(erpDocumentHeaders.id, id), isNull(erpDocumentHeaders.deletedAt)))
        .limit(1);
      if (!existing[0]) return { ok: false, error: 'Документ для обновления не найден' };
      if (args.expectedUpdatedAt != null && Number(existing[0].updatedAt) !== Math.trunc(Number(args.expectedUpdatedAt))) {
        return { ok: false, error: 'Конфликт обновления: документ был изменен другим пользователем. Обновите карточку и повторите.' };
      }
      if (String(existing[0].status) !== 'draft') return { ok: false, error: 'Можно редактировать только документ в статусе черновика' };
    }
    // Позиция изделия в строке документа — ПО КАРТОЧКЕ (Э6.1b): клиент присылает id
    // карточки, сервер находит зеркало позиции сам (см. `resolveProductNomenclatureId`).
    // Позиции нет ⇒ документ не создаём: молча принять приход изделия без складской
    // единицы — значит потом не сойдётся остаток.
    const resolvedLines: DocLineInput[] = [];
    for (const line of args.lines) {
      const cardId = String(line.productCardId ?? '').trim();
      if (!cardId) {
        resolvedLines.push(line);
        continue;
      }
      const positionId = await resolveProductNomenclatureId(cardId);
      if (!positionId) {
        return {
          ok: false,
          error: `Позиция изделия не заведена (карточка ${cardId}). Обновите карточку изделия и повторите.`,
        };
      }
      resolvedLines.push({ ...line, partCardId: positionId, nomenclatureId: positionId });
    }
    const lines = resolvedLines.map((line, idx) => {
      return {
        id: randomUUID(),
        headerId: id,
        lineNo: idx + 1,
        partCardId: line.partCardId ?? null,
        qty: Math.max(0, Math.trunc(Number(line.qty))),
        price: line.price == null && line.cost != null ? Math.trunc(Number(line.cost)) : line.price == null ? null : Math.trunc(Number(line.price)),
        payloadJson: mergeLinePayloadJson(line.payloadJson, line),
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      };
    });
    const isPlannedIncoming = requestedStatus === 'planned' && isIncomingDocType(String(args.docType));
    let plannedRows: PlannedIncomingRow[] = [];
    if (isPlannedIncoming) {
      const headerPayload = parseWarehouseHeaderPayload(mergedHeaderPayloadJson);
      plannedRows = buildPlannedIncomingRows({ documentId: id, docType: String(args.docType), headerPayload, lines });
      if (plannedRows.length === 0) return { ok: false, error: 'Для planned-документа прихода нужны строки с количеством и номенклатурой' };
    }
    // Атомарность: header + lines + planned_incoming + journal — одна транзакция. Иначе сбой
    // planned_incoming (например, FK nomenclature_id на orphan-id) откатывал бы только себя,
    // оставляя «висячий» документ с шапкой и строками, но без planned_incoming.
    await db.transaction(async (tx) => {
      if (isUpdate) {
        await tx
          .update(erpDocumentHeaders)
          .set({
            docType: String(args.docType),
            docNo: String(args.docNo),
            docDate,
            status: requestedStatus,
            authorId: args.authorId ?? null,
            departmentId: args.departmentId ?? null,
            payloadJson: mergedHeaderPayloadJson,
            updatedAt: ts,
          })
          .where(eq(erpDocumentHeaders.id, id));
        // Полное удаление строк: уникальный индекс (header_id, line_no) не учитывает deleted_at,
        // поэтому «мягкое» удаление не позволяет вставить новые строки с теми же line_no.
        await tx.delete(erpDocumentLines).where(eq(erpDocumentLines.headerId, id));
      } else {
        await tx.insert(erpDocumentHeaders).values({
          id,
          docType: String(args.docType),
          docNo: String(args.docNo),
          docDate,
          status: requestedStatus,
          authorId: args.authorId ?? null,
          departmentId: args.departmentId ?? null,
          payloadJson: mergedHeaderPayloadJson,
          createdAt: ts,
          updatedAt: ts,
          postedAt: null,
          deletedAt: null,
        });
      }
      if (lines.length > 0) await tx.insert(erpDocumentLines).values(lines);
      if (isPlannedIncoming) {
        await replacePlannedIncomingRows(id, plannedRows, ts, tx);
      } else {
        await clearPlannedIncomingRows(id, ts, tx);
      }
      await tx.insert(erpJournalDocuments).values({
        id: randomUUID(),
        documentHeaderId: id,
        eventType: isUpdate ? 'updated' : 'created',
        eventPayloadJson: JSON.stringify({ docType: args.docType, by: args.actor.username, lines: lines.length }),
        eventAt: ts,
      });
    });
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Договор по id из строгой erp_contracts (триггерное зеркало EAV, миграция 0084).
 * null — договора нет.
 *
 * Промт КАРМАНА #877, п.9: складской документ ссылается на договор ИДЕЯЛЬНОЙ ссылкой,
 * поэтому сервер проверяет, что такой договор есть, а не принимает любую строку.
 */
async function readContractRow(contractId: string) {
  const id = String(contractId ?? '').trim();
  if (!id) return null;
  const rows = await db
    .select({
      id: erpContracts.id,
      number: erpContracts.number,
      internalNumber: erpContracts.internalNumber,
      gozName: erpContracts.gozName,
      customerId: erpContracts.customerId,
    })
    .from(erpContracts)
    .where(and(eq(erpContracts.id, id as any), isNull(erpContracts.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/** Человекочитаемая метка договора: внутренний номер → казённый номер → наименование ГОЗ. */
function contractLabelOf(contract: {
  internalNumber?: string | null;
  number?: string | null;
  gozName?: string | null;
  id?: string | null;
}): string {
  return (
    String(contract.internalNumber ?? '').trim() ||
    String(contract.number ?? '').trim() ||
    String(contract.gozName ?? '').trim() ||
    String(contract.id ?? '').trim()
  );
}

/**
 * Склад по умолчанию для прихода по договору: склад цеха (workshop_*).
 * Склада цеха может не быть — тогда берём переданный, иначе 'default' (его понимает postWarehouseDocument).
 */
async function resolveDefaultReceiptWarehouse(): Promise<string> {
  const locations = await listWarehouseLocations({ type: 'workshop', activeOnly: true });
  if (locations.ok && locations.rows.length > 0) {
    const first = locations.rows[0];
    if (first?.code) return String(first.code);
  }
  return 'default';
}

/**
 * Позиция номенклатуры для добавления в контракт (промт КАРМАНА #877, п.6).
 *
 * Приходовать можно только то, что есть в складской номенклатуре. Если детали из справочника
 * деталей в номенклатуре нет (старые «сироты»), складская карточка доводится на месте —
 * иначе приход по договору был бы приходом того, чего на складе нет.
 */
export async function resolveContractPositionNomenclature(args: {
  nomenclatureId?: string | null;
  partId?: string | null;
}): Promise<Result<{ nomenclatureId: string; name: string; code: string | null; itemType: string | null }>> {
  try {
    const directId = String(args.nomenclatureId ?? '').trim();
    const partId = String(args.partId ?? '').trim();
    if (!directId && !partId) return { ok: false, error: 'Не выбрана позиция' };

    const loadNomenclature = async (id: string) => {
      const rows = await db
        .select({
          id: erpNomenclature.id,
          name: erpNomenclature.name,
          code: erpNomenclature.code,
          itemType: erpNomenclature.itemType,
        })
        .from(erpNomenclature)
        .where(and(eq(erpNomenclature.id, id as any), isNull(erpNomenclature.deletedAt)))
        .limit(1);
      return rows[0] ?? null;
    };

    if (directId) {
      const row = await loadNomenclature(directId);
      if (!row) return { ok: false, error: 'Позиция номенклатуры не найдена' };
      return { ok: true, nomenclatureId: String(row.id), name: String(row.name), code: row.code ?? null, itemType: row.itemType ?? null };
    }

    // Деталь из справочника деталей: складская карточка ищется по двум конвенциям
    // (id-тождественная и мост по directory_ref_id) — как в backfillMissingPartNomenclature.
    const mirrors = await db
      .select({
        id: erpNomenclature.id,
        name: erpNomenclature.name,
        code: erpNomenclature.code,
        itemType: erpNomenclature.itemType,
      })
      .from(erpNomenclature)
      .where(
        and(
          or(eq(erpNomenclature.id, partId as any), eq(erpNomenclature.directoryRefId, partId as any)),
          isNull(erpNomenclature.deletedAt),
        ),
      )
      .limit(1);
    const mirror = mirrors[0];
    if (mirror) {
      return { ok: true, nomenclatureId: String(mirror.id), name: String(mirror.name), code: mirror.code ?? null, itemType: mirror.itemType ?? null };
    }

    const partRows = await db
      .select({ id: directoryParts.id, name: directoryParts.name, code: directoryParts.code })
      .from(directoryParts)
      .where(and(eq(directoryParts.id, partId as any), isNull(directoryParts.deletedAt)))
      .limit(1);
    const part = partRows[0];
    if (!part) return { ok: false, error: 'Деталь не найдена в справочнике деталей' };
    const created = await ensurePartNomenclatureMirror({ id: String(part.id), name: String(part.name), code: part.code ?? null });
    if (!created.ok) return { ok: false, error: `Не удалось завести складскую карточку детали: ${created.error}` };
    const row = await loadNomenclature(String(part.id));
    if (!row) return { ok: false, error: 'Складская карточка детали не найдена после создания' };
    return { ok: true, nomenclatureId: String(row.id), name: String(row.name), code: row.code ?? null, itemType: row.itemType ?? null };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Договор последнего прихода позиции (промт КАРМАНА #877, п.13).
 *
 * Списание позиции, пришедшей по контракту, должно нести тот же контракт. Связь живёт в
 * движениях прихода, поэтому договор берётся оттуда: последний приход с договором.
 * null — позиция пришла вне договора (от поставщика, с выпуска, с разборки).
 */
async function resolveContractFromIncomingMovements(nomenclatureId: string): Promise<string | null> {
  const rows = await db
    .select({ contractId: erpRegStockMovements.contractId })
    .from(erpRegStockMovements)
    .where(
      and(
        eq(erpRegStockMovements.nomenclatureId, nomenclatureId as any),
        isNotNull(erpRegStockMovements.contractId),
        eq(erpRegStockMovements.direction, 'in'),
      ),
    )
    .orderBy(desc(erpRegStockMovements.performedAt), desc(erpRegStockMovements.createdAt))
    .limit(1);
  const contractId = rows[0]?.contractId ? String(rows[0].contractId) : '';
  return contractId || null;
}

/**
 * Приход на склад по контракту — из карточки контракта (промт КАРМАНА #877, п.5–7).
 *
 * Создаёт складской документ прихода, проводит его и отдаёт id документа: остаток по позиции
 * растёт сразу, и по контракту видно, что позиция пришла по нему.
 *
 * Заполнение — по контракту (оператору не надо вводить заново):
 *   - контрагент — контрагент договора;
 *   - дата — задаваемая, по умолчанию сегодняшняя;
 *   - склад — склад по умолчанию для цеха, иначе переданный;
 *   - режим прихода — «оприходование по контракту» (НЕ приход от поставщика);
 *   - основание — этот контракт (contractId в шапке + номер договора в sourceRef).
 */
export async function createContractReceiptDocument(args: {
  contractId: string;
  nomenclatureId: string;
  qty: number;
  docDate?: number | null;
  warehouseId?: string | null;
  actor: Actor;
}): Promise<Result<{ id: string; docNo: string; contractId: string; nomenclatureId: string; qty: number }>> {
  try {
    const contract = await readContractRow(args.contractId);
    if (!contract) return { ok: false, error: `Договор не найден: ${String(args.contractId ?? '').trim()}` };
    const nomenclatureId = String(args.nomenclatureId ?? '').trim();
    if (!nomenclatureId) return { ok: false, error: 'Не выбрана позиция номенклатуры' };
    const qty = Math.max(0, Math.trunc(Number(args.qty ?? 0)));
    if (qty <= 0) return { ok: false, error: 'Количество должно быть больше нуля' };

    const nomRows = await db
      .select({ id: erpNomenclature.id, name: erpNomenclature.name })
      .from(erpNomenclature)
      .where(and(eq(erpNomenclature.id, nomenclatureId as any), isNull(erpNomenclature.deletedAt)))
      .limit(1);
    if (!nomRows[0]) return { ok: false, error: 'Позиция номенклатуры не найдена — приходовать нечего' };

    const ts = nowMs();
    const docDate = args.docDate ? Math.trunc(Number(args.docDate)) : ts;
    const warehouseId = String(args.warehouseId ?? '').trim() || (await resolveDefaultReceiptWarehouse());
    const contractLabel = contractLabelOf(contract);
    const docNo = `ПРИХ-${contractLabel.replace(/[^0-9A-Za-zА-Яа-яЁё]+/g, '-').slice(0, 24)}-${String(ts).slice(-6)}`;

    const created = await createWarehouseDocument({
      docType: 'stock_receipt',
      // Тип «Приход» (stock_receipt) не входит в серверный список приходов, поэтому
      // статус planned ему не положен — документ заводится черновиком и проводится
      // (движения прихода по нему создаются как обычно).
      status: 'draft',
      docNo,
      docDate,
      header: {
        warehouseId,
        expectedDate: docDate,
        sourceType: 'contract_receipt',
        sourceRef: contractLabel,
        contractId: String(contract.id),
        reason: `Оприходование по контракту ${contractLabel}`,
        counterpartyId: contract.customerId ? String(contract.customerId) : null,
      },
      lines: [{ qty, nomenclatureId, warehouseId }],
      actor: args.actor,
    });
    if (!created.ok) return { ok: false, error: created.error };

    const posted = await postWarehouseDocument({ documentId: created.id, actor: args.actor });
    if (!posted.ok) return { ok: false, error: `Документ создан, но не проведён: ${posted.error}` };

    return { ok: true, id: created.id, docNo, contractId: String(contract.id), nomenclatureId, qty };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Причина списания «по договору» — своя в справочнике причин списания
 * (промт КАРМАНА #877, п.14). Без неё списание по договору нельзя отличить от
 * списания по нехватке.
 *
 * Заводится на сервере лениво (при первом чтении справочников): справочник причин
 * списания — общий для клиентов, и клиент без этой строки не смог бы выбрать
 * правильную причину.
 */
const CONTRACT_WRITEOFF_REASON_TYPE_CODE = 'stock_write_off_reason';
let contractWriteoffReasonSeed: Promise<void> | null = null;

async function ensureContractWriteoffReasonSeeded(): Promise<void> {
  if (contractWriteoffReasonSeed) {
    await contractWriteoffReasonSeed;
    return;
  }
  contractWriteoffReasonSeed = (async () => {
    const rows = await listMasterdataEntitiesWithAttrs(CONTRACT_WRITEOFF_REASON_TYPE_CODE);
    const existing = rows.find(
      (row) => String(row.attrs.code ?? '').trim().toUpperCase() === WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
    );
    if (existing) return;
    await upsertMasterdataEntityByTypeCode({
      typeCode: CONTRACT_WRITEOFF_REASON_TYPE_CODE,
      typeName: 'Причины списания',
      defs: [
        { code: 'name', name: 'Название', dataType: 'text', sortOrder: 10 },
        { code: 'code', name: 'Код причины', dataType: 'text', sortOrder: 20 },
        { code: 'reason_class', name: 'Класс причины', dataType: 'text', sortOrder: 30 },
      ],
      attrs: {
        name: WAREHOUSE_WRITEOFF_REASON_CONTRACT_LABEL,
        code: WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
        reason_class: 'contract',
      },
    });
  })();
  try {
    await contractWriteoffReasonSeed;
  } catch (e) {
    contractWriteoffReasonSeed = null;
    throw e;
  }
}

/** id причины «Списание по договору» (null — причины нет в справочнике). */
async function resolveContractWriteoffReasonId(): Promise<string | null> {
  try {
    await ensureContractWriteoffReasonSeeded();
    const rows = await listMasterdataEntitiesWithAttrs(CONTRACT_WRITEOFF_REASON_TYPE_CODE);
    const found = rows.find(
      (row) => String(row.attrs.code ?? '').trim().toUpperCase() === WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE,
    );
    return found ? String(found.id) : null;
  } catch {
    return null;
  }
}

/**
 * Складские документы по договору — обратный след в карточке контракта
 * (промт КАРМАНА #877, п.10): дата, тип, режим прихода, позиции, количество, статус.
 */
export async function listWarehouseDocumentsByContract(contractId: string): Promise<
  Result<{
    rows: Array<{
      id: string;
      docNo: string;
      docDate: number;
      docType: string;
      status: string;
      sourceType: string | null;
      sourceTypeLabel: string | null;
      reason: string | null;
      counterpartyName: string | null;
      warehouseName: string | null;
      totalQty: number;
      lines: Array<{ nomenclatureId: string | null; name: string | null; code: string | null; qty: number }>;
    }>;
  }>
> {
  try {
    const id = String(contractId ?? '').trim();
    if (!id) return { ok: false, error: 'Не указан договор' };
    const refs = await listWarehouseReferenceData();
    const headers = await db
      .select()
      .from(erpDocumentHeaders)
      .where(isNull(erpDocumentHeaders.deletedAt));
    const matched = headers.filter((row) => {
      if (!isStockDocType(String(row.docType))) return false;
      const payload = parseWarehouseHeaderPayload(row.payloadJson);
      return String(payload.contractId ?? '') === id;
    });
    if (matched.length === 0) return { ok: true, rows: [] };

    const headerIds = matched.map((row) => String(row.id));
    const lineRows = await db
      .select(documentLineSelectFields())
      .from(erpDocumentLines)
      .where(and(inArray(erpDocumentLines.headerId, headerIds as any), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));
    const nomenclatureIds = Array.from(
      new Set(
        lineRows
          .map((line) => String(parseWarehouseLinePayload(line.payloadJson).nomenclatureId ?? ''))
          .filter(Boolean),
      ),
    );
    const nomenclatureRows =
      nomenclatureIds.length > 0
        ? await db
            .select({ id: erpNomenclature.id, name: erpNomenclature.name, code: erpNomenclature.code })
            .from(erpNomenclature)
            .where(and(inArray(erpNomenclature.id, nomenclatureIds as any), isNull(erpNomenclature.deletedAt)))
        : [];
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));

    const rows = matched
      .map((row) => {
        const payload = parseWarehouseHeaderPayload(row.payloadJson);
        const lines = lineRows
          .filter((line) => String(line.headerId) === String(row.id))
          .map((line) => {
            // Номенклатура строки лежит в payload строки, а не в отдельной колонке.
            const linePayload = parseWarehouseLinePayload(line.payloadJson);
            const nomenclatureId = linePayload.nomenclatureId ? String(linePayload.nomenclatureId) : null;
            const nomenclature = nomenclatureId ? nomenclatureById.get(nomenclatureId) : null;
            return {
              nomenclatureId,
              name: nomenclature?.name ?? null,
              code: nomenclature?.code ?? null,
              qty: Number(line.qty ?? 0),
            };
          });
        return {
          id: String(row.id),
          docNo: String(row.docNo ?? ''),
          docDate: Number(row.docDate ?? 0),
          docType: String(row.docType),
          status: String(row.status ?? ''),
          sourceType: payload.sourceType,
          sourceTypeLabel: payload.sourceType ? warehouseIncomingSourceLabel(payload.sourceType) : null,
          reason: payload.reason,
          counterpartyName: readLookupLabel(refs.counterpartyById, payload.counterpartyId),
          warehouseName: readLookupLabel(refs.warehouseById, payload.warehouseId),
          totalQty: lines.reduce((sum, line) => sum + line.qty, 0),
          lines,
        };
      })
      .sort((a, b) => b.docDate - a.docDate);
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function cancelWarehouseDocument(args: {
  documentId: string;
  actor: Actor;
  expectedUpdatedAt?: number;
}): Promise<Result<{ id: string; status: 'cancelled' }>> {
  try {
    const ts = nowMs();
    const headerRows = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.documentId), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headerRows[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (args.expectedUpdatedAt != null && Number(header.updatedAt) !== Math.trunc(Number(args.expectedUpdatedAt))) {
      return { ok: false, error: 'Конфликт обновления: документ был изменен другим пользователем. Обновите карточку и повторите.' };
    }
    if (!isStockDocType(String(header.docType))) return { ok: false, error: 'Документ не складского типа' };
    if (String(header.status) === 'posted') return { ok: false, error: 'Проведенный документ нельзя отменить — используйте «Сторнировать» на карточке документа' };
    if (String(header.status) === 'cancelled') return { ok: true, id: args.documentId, status: 'cancelled' };

    await db.update(erpDocumentHeaders).set({ status: 'cancelled', updatedAt: ts }).where(eq(erpDocumentHeaders.id, args.documentId));
    await clearPlannedIncomingRows(args.documentId, ts);
    await db.insert(erpJournalDocuments).values({
      id: randomUUID(),
      documentHeaderId: args.documentId,
      eventType: 'cancelled',
      eventPayloadJson: JSON.stringify({ by: args.actor.username }),
      eventAt: ts,
    });

    return { ok: true, id: args.documentId, status: 'cancelled' };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Ф4 (G5): сторно проведённого складского документа. Создаёт авто-документ того же типа
 * с docNo «СТОРНО-<номер>» и зеркальными движениями (`reversal_<type>`, direction наоборот)
 * по фактическим строкам РЕГИСТРА исходного документа — не по строкам документа, чтобы
 * сторнировалось ровно то, что реально легло в регистр при проведении. Балансы двигаются
 * обратно с запретом ухода в минус (сторно прихода, который уже израсходован, блокируется).
 * Исходный документ остаётся posted (история регистра неизменна) и помечается reversedBy*
 * в payload; повторное сторно и сторно самого сторно запрещены.
 */
export async function reverseWarehouseDocument(args: {
  documentId: string;
  actor: Actor;
  expectedUpdatedAt?: number;
}): Promise<Result<{ id: string; docNo: string }>> {
  try {
    const ts = nowMs();
    const headerRows = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.documentId), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headerRows[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (args.expectedUpdatedAt != null && Number(header.updatedAt) !== Math.trunc(Number(args.expectedUpdatedAt))) {
      return { ok: false, error: 'Конфликт обновления: документ был изменен другим пользователем. Обновите карточку и повторите.' };
    }
    if (!isStockDocType(String(header.docType))) return { ok: false, error: 'Документ не складского типа' };
    if (String(header.status) !== 'posted') return { ok: false, error: 'Сторнировать можно только проведенный документ' };
    const headerPayload = parseWarehouseHeaderPayload(header.payloadJson);
    if (headerPayload.reversedByDocumentId) {
      return { ok: false, error: `Документ уже сторнирован${headerPayload.reversedByDocNo ? ` (№ ${headerPayload.reversedByDocNo})` : ''}` };
    }
    if (headerPayload.reversalOfId) {
      return { ok: false, error: 'Сторно-документ нельзя сторнировать — при необходимости создайте исходный документ заново' };
    }

    const movements = await db.select().from(erpRegStockMovements).where(eq(erpRegStockMovements.documentHeaderId, args.documentId));
    if (movements.length === 0) return { ok: false, error: 'У документа нет движений по регистру — сторнировать нечего' };

    // Обратные дельты по балансам; уход в минус запрещён (классический учётный инвариант).
    const balanceByKey = new Map<string, { id: string; qty: number; reservedQty: number; locationId: string; nomenclatureId: string }>();
    for (const m of movements) {
      const locationId = m.warehouseLocationId ? String(m.warehouseLocationId) : '';
      if (!locationId) return { ok: false, error: 'У движения исходного документа не указан склад — сторно невозможно' };
      const nomenclatureId = String(m.nomenclatureId);
      const key = `${nomenclatureId}::${locationId}`;
      if (balanceByKey.has(key)) continue;
      const balanceRows = await db
        .select()
        .from(erpRegStockBalance)
        .where(and(eq(erpRegStockBalance.nomenclatureId, nomenclatureId as any), eq(erpRegStockBalance.warehouseLocationId, locationId as any)))
        .limit(1);
      const balance = balanceRows[0];
      balanceByKey.set(key, {
        id: balance?.id ? String(balance.id) : randomUUID(),
        qty: Number(balance?.qty ?? 0),
        reservedQty: Number(balance?.reservedQty ?? 0),
        locationId,
        nomenclatureId,
      });
    }
    for (const m of movements) {
      const key = `${String(m.nomenclatureId)}::${String(m.warehouseLocationId)}`;
      const current = balanceByKey.get(key)!;
      const inverseDelta = String(m.direction) === 'in' ? -Number(m.qty) : Number(m.qty);
      const nextQty = current.qty + inverseDelta;
      if (nextQty < 0) {
        return {
          ok: false,
          error: `Недостаточно остатка для сторно (номенклатура ${String(m.nomenclatureId)}): приход уже израсходован. Оформите корректирующий документ.`,
        };
      }
      current.qty = nextQty;
    }

    // Номер сторно-документа: «СТОРНО-<номер>»; doc_no уникален — при коллизии добавляем суффикс.
    let reversalDocNo = `СТОРНО-${String(header.docNo)}`;
    const docNoTaken = async (docNo: string) =>
      (await db.select({ id: erpDocumentHeaders.id }).from(erpDocumentHeaders).where(eq(erpDocumentHeaders.docNo, docNo)).limit(1)).length > 0;
    if (await docNoTaken(reversalDocNo)) reversalDocNo = `СТОРНО-${String(header.docNo)}-${String(ts).slice(-5)}`;

    const reversalId = randomUUID();
    const originalLines = await db
      .select()
      .from(erpDocumentLines)
      .where(and(eq(erpDocumentLines.headerId, args.documentId), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));
    const reversalPayloadObj = parseJsonObject(header.payloadJson ?? null);
    delete reversalPayloadObj.reversedByDocumentId;
    delete reversalPayloadObj.reversedByDocNo;
    delete reversalPayloadObj.reversedAt;
    reversalPayloadObj.reason = `Сторно документа ${String(header.docNo)}`;
    reversalPayloadObj.reversalOfId = args.documentId;
    reversalPayloadObj.reversalOfDocNo = String(header.docNo);

    await db.transaction(async (tx) => {
      await tx.insert(erpDocumentHeaders).values({
        id: reversalId,
        docType: String(header.docType),
        docNo: reversalDocNo,
        docDate: ts,
        status: 'posted',
        authorId: null,
        departmentId: header.departmentId ?? null,
        payloadJson: JSON.stringify(reversalPayloadObj),
        createdAt: ts,
        updatedAt: ts,
        postedAt: ts,
        deletedAt: null,
      });
      if (originalLines.length > 0) {
        await tx.insert(erpDocumentLines).values(
          originalLines.map((line) => ({
            id: randomUUID(),
            headerId: reversalId,
            lineNo: Number(line.lineNo),
            partCardId: line.partCardId ?? null,
            nomenclatureId: line.nomenclatureId ?? null,
            qty: Number(line.qty ?? 0),
            price: line.price ?? null,
            payloadJson: line.payloadJson ?? null,
            createdAt: ts,
            updatedAt: ts,
            deletedAt: null,
          })),
        );
      }

      for (const [, current] of balanceByKey) {
        const existing = await tx.select({ id: erpRegStockBalance.id }).from(erpRegStockBalance).where(eq(erpRegStockBalance.id, current.id as any)).limit(1);
        if (existing[0]) {
          await tx.update(erpRegStockBalance).set({ qty: current.qty, reservedQty: current.reservedQty, updatedAt: ts }).where(eq(erpRegStockBalance.id, current.id as any));
        } else {
          await tx.insert(erpRegStockBalance).values({
            id: current.id,
            nomenclatureId: current.nomenclatureId,
            partCardId: null,
            warehouseLocationId: current.locationId,
            qty: current.qty,
            reservedQty: current.reservedQty,
            updatedAt: ts,
          });
        }
      }

      for (const m of movements) {
        const movementId = randomUUID();
        const inverseDirection = String(m.direction) === 'in' ? 'out' : 'in';
        const movementType = reversalMovementType(String(m.movementType));
        let prevHash: string | null = null;
        let selfHash: string | null = null;
        if (HASHCHAIN_ENABLED) {
          const lastChainRow = await tx
            .select({ selfHash: erpRegStockMovements.selfHash })
            .from(erpRegStockMovements)
            .where(isNotNull(erpRegStockMovements.selfHash))
            .orderBy(desc(erpRegStockMovements.performedAt), desc(erpRegStockMovements.createdAt), desc(erpRegStockMovements.id))
            .limit(1);
          prevHash = lastChainRow[0]?.selfHash ?? null;
          const canonical = JSON.stringify({
            id: movementId,
            nomenclatureId: String(m.nomenclatureId),
            warehouseId: String(m.warehouseLocationId),
            documentHeaderId: reversalId,
            movementType,
            qty: Number(m.qty),
            direction: inverseDirection,
            engineId: m.engineId ?? null,
            counterpartyId: m.counterpartyId ?? null,
            reason: `Сторно ${String(header.docNo)}`,
            performedAt: ts,
            performedBy: args.actor.username,
            prevHash,
          });
          selfHash = createHash('sha256').update(canonical).digest('hex');
        }
        await tx.insert(erpRegStockMovements).values({
          id: movementId,
          nomenclatureId: String(m.nomenclatureId),
          warehouseLocationId: m.warehouseLocationId ?? null,
          documentHeaderId: reversalId,
          movementType,
          qty: Number(m.qty),
          direction: inverseDirection,
          engineId: m.engineId ?? null,
          counterpartyId: m.counterpartyId ?? null,
          // Сторно несёт тот же договор, что и сторнируемое движение.
          contractId: m.contractId ?? null,
          reason: `Сторно ${String(header.docNo)}`,
          performedAt: ts,
          performedBy: args.actor.username,
          prevHash,
          selfHash,
          createdAt: ts,
        });
      }

      // Пометка исходного: остаётся posted, но получает reversedBy* и событие в журнале.
      const originalPayloadObj = parseJsonObject(header.payloadJson ?? null);
      originalPayloadObj.reversedByDocumentId = reversalId;
      originalPayloadObj.reversedByDocNo = reversalDocNo;
      originalPayloadObj.reversedAt = ts;
      await tx
        .update(erpDocumentHeaders)
        .set({ payloadJson: JSON.stringify(originalPayloadObj), updatedAt: ts })
        .where(eq(erpDocumentHeaders.id, args.documentId));

      await tx.insert(erpJournalDocuments).values([
        {
          id: randomUUID(),
          documentHeaderId: reversalId,
          eventType: 'posted',
          eventPayloadJson: JSON.stringify({ by: args.actor.username, reversalOf: String(header.docNo) }),
          eventAt: ts,
        },
        {
          id: randomUUID(),
          documentHeaderId: args.documentId,
          eventType: 'reversed',
          eventPayloadJson: JSON.stringify({ by: args.actor.username, reversalDocumentId: reversalId, reversalDocNo }),
          eventAt: ts,
        },
      ]);
    });

    // Ledger — после коммита, как при обычном проведении.
    const ledgerPayloads: Array<{
      type: 'upsert';
      table: LedgerTableName;
      row_id: string;
      row: Record<string, unknown>;
      actor: { userId: string; username: string; role: string };
      ts: number;
    }> = [];
    const balanceRows = await db
      .select()
      .from(erpRegStockBalance)
      .where(inArray(erpRegStockBalance.id, Array.from(new Set(Array.from(balanceByKey.values()).map((item) => item.id))) as any));
    for (const balance of balanceRows) {
      ledgerPayloads.push({
        type: 'upsert',
        table: LedgerTableName.ErpRegStockBalance,
        row_id: String(balance.id),
        row: {
          id: String(balance.id),
          nomenclature_id: balance.nomenclatureId,
          part_card_id: balance.partCardId,
          warehouse_location_id: balance.warehouseLocationId ?? null,
          qty: Number(balance.qty),
          reserved_qty: Number(balance.reservedQty ?? 0),
          updated_at: Number(balance.updatedAt),
        },
        actor: { userId: args.actor.id, username: args.actor.username, role: args.actor.role ?? 'user' },
        ts,
      });
    }
    const reversalMovementRows = await db.select().from(erpRegStockMovements).where(eq(erpRegStockMovements.documentHeaderId, reversalId));
    for (const movement of reversalMovementRows) {
      ledgerPayloads.push({
        type: 'upsert',
        table: LedgerTableName.ErpRegStockMovements,
        row_id: String(movement.id),
        row: {
          id: String(movement.id),
          nomenclature_id: String(movement.nomenclatureId),
          warehouse_location_id: movement.warehouseLocationId ?? null,
          document_header_id: movement.documentHeaderId,
          movement_type: String(movement.movementType),
          qty: Number(movement.qty),
          direction: String(movement.direction),
          engine_id: movement.engineId,
          counterparty_id: movement.counterpartyId,
          contract_id: movement.contractId ?? null,
          reason: movement.reason,
          performed_at: Number(movement.performedAt),
          performed_by: movement.performedBy,
          prev_hash: movement.prevHash,
          self_hash: movement.selfHash,
          created_at: Number(movement.createdAt),
        },
        actor: { userId: args.actor.id, username: args.actor.username, role: args.actor.role ?? 'user' },
        ts,
      });
    }
    if (ledgerPayloads.length > 0) await signAndAppendDetailed(ledgerPayloads);

    return { ok: true, id: reversalId, docNo: reversalDocNo };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function planWarehouseDocument(args: {
  documentId: string;
  actor: Actor;
  expectedUpdatedAt?: number;
}): Promise<Result<{ id: string; planned: boolean }>> {
  try {
    const ts = nowMs();
    const headers = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.documentId), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headers[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (args.expectedUpdatedAt != null && Number(header.updatedAt) !== Math.trunc(Number(args.expectedUpdatedAt))) {
      return { ok: false, error: 'Конфликт обновления: документ был изменен другим пользователем. Обновите карточку и повторите.' };
    }
    if (!isStockDocType(String(header.docType))) return { ok: false, error: 'Документ не складского типа' };
    if (!isIncomingDocType(String(header.docType))) return { ok: false, error: 'Планирование доступно только для документов прихода' };
    if (String(header.status) === 'posted') return { ok: false, error: 'Проведенный документ нельзя перевести в planned' };
    if (String(header.status) === 'cancelled') return { ok: false, error: 'Отмененный документ нельзя запланировать' };
    if (String(header.status) !== 'draft' && String(header.status) !== 'planned') {
      return { ok: false, error: 'Документ должен быть в статусе draft или planned' };
    }

    const lines = await db
      .select(documentLineSelectFields())
      .from(erpDocumentLines)
      .where(and(eq(erpDocumentLines.headerId, args.documentId), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));
    const headerPayload = parseWarehouseHeaderPayload(header.payloadJson);
    const plannedRows = buildPlannedIncomingRows({
      documentId: args.documentId,
      docType: String(header.docType),
      headerPayload: {
        ...headerPayload,
        sourceType: headerPayload.sourceType ?? resolveIncomingSourceType(String(header.docType)),
      },
      lines,
    });
    if (plannedRows.length === 0) return { ok: false, error: 'Для planned-документа прихода нужны строки с количеством и номенклатурой' };
    await replacePlannedIncomingRows(args.documentId, plannedRows, ts);
    await db.update(erpDocumentHeaders).set({ status: 'planned', updatedAt: ts }).where(eq(erpDocumentHeaders.id, args.documentId));
    await db.insert(erpJournalDocuments).values({
      id: randomUUID(),
      documentHeaderId: args.documentId,
      eventType: 'planned',
      eventPayloadJson: JSON.stringify({ by: args.actor.username }),
      eventAt: ts,
    });
    return { ok: true, id: args.documentId, planned: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Зарезервировать детали черновика расхода `assembly_consumption`.
 *
 * Поведение: для каждой строки документа группируется (nomenclatureId, sourceWarehouseId)
 * и `reservedQty` соответствующей записи `erp_reg_stock_balance` инкрементируется на сумму
 * `qty` строк группы. Проверяется доступность `qty - reservedQty >= needed` — иначе error.
 *
 * Идемпотентность: флаг `reservedAt` в header.payloadJson. Повторный вызов на уже
 * зарезервированном документе → no-op с `alreadyReserved=true`.
 *
 * Используется в Stage 1 lifecycle: после `createWarehouseDocument` для assembly draft.
 */
export async function reserveAssemblyDraftReservation(args: {
  documentId: string;
  actor: Actor;
}): Promise<Result<{ id: string; reserved: boolean; alreadyReserved: boolean }>> {
  try {
    const ts = nowMs();
    const headerRows = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.documentId), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headerRows[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (String(header.docType) !== 'assembly_consumption') {
      return { ok: false, error: 'Резерв доступен только для документа assembly_consumption' };
    }
    if (String(header.status) !== 'draft') {
      return { ok: false, error: 'Резерв доступен только для черновика (status=draft)' };
    }
    const headerPayload = parseJsonObject(header.payloadJson ?? null);
    if (headerPayload['reservedAt'] != null) {
      return { ok: true, id: args.documentId, reserved: true, alreadyReserved: true };
    }

    const lines = await db
      .select(documentLineSelectFields())
      .from(erpDocumentLines)
      .where(and(eq(erpDocumentLines.headerId, args.documentId), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));

    const headerWorkshopWarehouseId = strField(headerPayload, 'workshopWarehouseId') ?? null;
    // Phase 2.4 PR 1: ключ резерва — warehouse_location_id (uuid). Payload может содержать
    // либо uuid (новый формат), либо legacy text-код ('default', 'workshop_3') — резолвим обе формы.
    type ReserveKey = { nomenclatureId: string; locationId: string };
    const grouped = new Map<string, ReserveKey & { qty: number; rawWarehouseId: string }>();
    const reservationLines: Array<{ documentLineId: string; nomenclatureId: string; locationId: string; qty: number }> = [];
    for (const line of lines) {
      const qty = Math.max(0, Math.trunc(Number(line.qty ?? 0)));
      if (qty <= 0) continue;
      const linePayload = parseJsonObject(line.payloadJson ?? null);
      const nomenclatureId = strField(linePayload, 'nomenclatureId');
      if (!nomenclatureId) return { ok: false, error: `В строке ${line.lineNo} не задана номенклатура` };
      const sourceWarehouseId = strField(linePayload, 'sourceWarehouseId') ?? headerWorkshopWarehouseId;
      if (!sourceWarehouseId) return { ok: false, error: `В строке ${line.lineNo} не указан склад-источник` };
      const locationId = await resolveLocationIdFromPayloadValue(sourceWarehouseId);
      if (!locationId) {
        return { ok: false, error: `В строке ${line.lineNo} склад-источник не найден: ${sourceWarehouseId}` };
      }
      const key = `${nomenclatureId}::${locationId}`;
      reservationLines.push({ documentLineId: String(line.id), nomenclatureId, locationId, qty });
      const prev = grouped.get(key);
      if (prev) prev.qty += qty;
      else grouped.set(key, { nomenclatureId, locationId, qty, rawWarehouseId: sourceWarehouseId });
    }
    if (grouped.size === 0) {
      return { ok: false, error: 'В документе нет строк для резервирования' };
    }

    const balanceByKey = new Map<string, { id: string; qty: number; reservedQty: number; isNew: boolean }>();
    for (const group of grouped.values()) {
      const key = `${group.nomenclatureId}::${group.locationId}`;
      const rows = await db
        .select()
        .from(erpRegStockBalance)
        .where(and(eq(erpRegStockBalance.nomenclatureId, group.nomenclatureId), eq(erpRegStockBalance.warehouseLocationId, group.locationId)))
        .limit(1);
      const balance = rows[0];
      balanceByKey.set(key, {
        id: balance?.id ? String(balance.id) : randomUUID(),
        qty: Number(balance?.qty ?? 0),
        reservedQty: Number(balance?.reservedQty ?? 0),
        isNew: !balance,
      });
    }

    for (const group of grouped.values()) {
      const key = `${group.nomenclatureId}::${group.locationId}`;
      const current = balanceByKey.get(key);
      if (!current) return { ok: false, error: 'Ошибка подготовки баланса' };
      const available = current.qty - current.reservedQty;
      if (available < group.qty) {
        // Lazy lookup имени локации для UX-friendly error (только при ошибке).
        let locName: string = group.rawWarehouseId;
        const locRes = await listWarehouseLocations({ activeOnly: false });
        if (locRes.ok) {
          const found = locRes.rows.find((loc) => loc.id === group.locationId);
          if (found) locName = found.name;
        }
        return {
          ok: false,
          error: `Недостаточно деталей для резерва: ${group.nomenclatureId} на складе «${locName}» (нужно ${group.qty}, доступно ${available})`,
        };
      }
      current.reservedQty += group.qty;
    }

    const nextPayload = { ...headerPayload, reservedAt: ts };
    await db.transaction(async (tx) => {
      const balanceIds = [...balanceByKey.values()].filter((value) => !value.isNew).map((value) => value.id);
      const lockedBalances = await tx
        .select()
        .from(erpRegStockBalance)
        .where(inArray(erpRegStockBalance.id, balanceIds as any))
        .for('update');
      const lockedByKey = new Map(lockedBalances.map((row) => [`${row.nomenclatureId}::${row.warehouseLocationId}`, row]));
      for (const group of grouped.values()) {
        const key = `${group.nomenclatureId}::${group.locationId}`;
        const current = lockedByKey.get(key);
        if (!current || Number(current.qty) - Number(current.reservedQty) < group.qty) {
          throw new Error(`Остаток изменился во время резервирования: ${group.nomenclatureId}`);
        }
        await tx
          .update(erpRegStockBalance)
          .set({ reservedQty: Number(current.reservedQty) + group.qty, updatedAt: ts })
          .where(eq(erpRegStockBalance.id, current.id));
      }
      await tx.insert(erpStockReservations).values(
        reservationLines.map((line) => ({
          id: randomUUID(), documentHeaderId: args.documentId, documentLineId: line.documentLineId,
          nomenclatureId: line.nomenclatureId, warehouseLocationId: line.locationId, qty: line.qty,
          status: 'active', createdAt: ts, updatedAt: ts,
        })),
      );
      await tx.update(erpDocumentHeaders).set({ payloadJson: JSON.stringify(nextPayload), updatedAt: ts }).where(eq(erpDocumentHeaders.id, args.documentId));
      await tx.insert(erpJournalDocuments).values({
        id: randomUUID(), documentHeaderId: args.documentId, eventType: 'reserved',
        eventPayloadJson: JSON.stringify({ by: args.actor.username, groups: grouped.size }), eventAt: ts,
      });
    });

    return { ok: true, id: args.documentId, reserved: true, alreadyReserved: false };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Снять резерв с черновика `assembly_consumption`. Декрементирует `reservedQty`
 * по тем же строкам и группам, что и `reserveAssemblyDraftReservation`.
 *
 * Идемпотентность: если флаг `reservedAt` отсутствует — no-op, `released=false`.
 */
export async function releaseAssemblyDraftReservation(args: {
  documentId: string;
  actor: Actor;
  outcome?: 'released' | 'consumed';
}): Promise<Result<{ id: string; released: boolean }>> {
  try {
    const ts = nowMs();
    const headerRows = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.documentId), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headerRows[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (String(header.docType) !== 'assembly_consumption') {
      return { ok: false, error: 'Снятие резерва доступно только для assembly_consumption' };
    }
    const headerPayload = parseJsonObject(header.payloadJson ?? null);
    if (headerPayload['reservedAt'] == null) {
      return { ok: true, id: args.documentId, released: false };
    }

    const activeReservations = await db
      .select()
      .from(erpStockReservations)
      .where(and(eq(erpStockReservations.documentHeaderId, args.documentId), eq(erpStockReservations.status, 'active')));
    const lines = await db
      .select(documentLineSelectFields())
      .from(erpDocumentLines)
      .where(and(eq(erpDocumentLines.headerId, args.documentId), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));

    const headerWorkshopWarehouseId = strField(headerPayload, 'workshopWarehouseId') ?? null;
    // Phase 2.4 PR 1: симметрично reserve — резолвим payload-значение в warehouse_location_id (uuid).
    const grouped = new Map<string, { nomenclatureId: string; locationId: string; qty: number }>();
    if (activeReservations.length > 0) {
      for (const reservation of activeReservations) {
        const key = `${reservation.nomenclatureId}::${reservation.warehouseLocationId}`;
        const prev = grouped.get(key);
        if (prev) prev.qty += Number(reservation.qty);
        else grouped.set(key, { nomenclatureId: String(reservation.nomenclatureId), locationId: String(reservation.warehouseLocationId), qty: Number(reservation.qty) });
      }
    } else for (const line of lines) {
      const qty = Math.max(0, Math.trunc(Number(line.qty ?? 0)));
      if (qty <= 0) continue;
      const linePayload = parseJsonObject(line.payloadJson ?? null);
      const nomenclatureId = strField(linePayload, 'nomenclatureId');
      if (!nomenclatureId) continue;
      const sourceWarehouseId = strField(linePayload, 'sourceWarehouseId') ?? headerWorkshopWarehouseId;
      if (!sourceWarehouseId) continue;
      const locationId = await resolveLocationIdFromPayloadValue(sourceWarehouseId);
      if (!locationId) continue;
      const key = `${nomenclatureId}::${locationId}`;
      const prev = grouped.get(key);
      if (prev) prev.qty += qty;
      else grouped.set(key, { nomenclatureId, locationId, qty });
    }

    const nextPayload = { ...headerPayload };
    delete nextPayload['reservedAt'];
    await db.transaction(async (tx) => {
      for (const group of grouped.values()) {
        const rows = await tx
          .select()
          .from(erpRegStockBalance)
          .where(and(eq(erpRegStockBalance.nomenclatureId, group.nomenclatureId), eq(erpRegStockBalance.warehouseLocationId, group.locationId)))
          .for('update')
          .limit(1);
        const balance = rows[0];
        if (!balance) continue;
        const nextReserved = Math.max(0, Number(balance.reservedQty ?? 0) - group.qty);
        await tx.update(erpRegStockBalance).set({ reservedQty: nextReserved, updatedAt: ts }).where(eq(erpRegStockBalance.id, balance.id));
      }
      await tx.update(erpDocumentHeaders).set({ payloadJson: JSON.stringify(nextPayload), updatedAt: ts }).where(eq(erpDocumentHeaders.id, args.documentId));
      if (activeReservations.length > 0) {
        const outcome = args.outcome ?? 'released';
        await tx.update(erpStockReservations).set({
          status: outcome, updatedAt: ts,
          ...(outcome === 'consumed' ? { consumedAt: ts } : { releasedAt: ts }),
        }).where(inArray(erpStockReservations.id, activeReservations.map((reservation) => reservation.id) as any));
      }
      await tx.insert(erpJournalDocuments).values({
        id: randomUUID(), documentHeaderId: args.documentId, eventType: args.outcome === 'consumed' ? 'reservation_consumed' : 'released',
        eventPayloadJson: JSON.stringify({ by: args.actor.username, groups: grouped.size }), eventAt: ts,
      });
    });

    return { ok: true, id: args.documentId, released: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function postWarehouseDocument(args: {
  documentId: string;
  actor: Actor;
  expectedUpdatedAt?: number;
}): Promise<Result<{ id: string; posted: boolean; partInstances?: { created: number; moved: number; reused: number; errors: string[] } }>> {
  try {
    const ts = nowMs();
    const headers = await db
      .select()
      .from(erpDocumentHeaders)
      .where(and(eq(erpDocumentHeaders.id, args.documentId), isNull(erpDocumentHeaders.deletedAt)))
      .limit(1);
    const header = headers[0];
    if (!header) return { ok: false, error: 'Документ не найден' };
    if (args.expectedUpdatedAt != null && Number(header.updatedAt) !== Math.trunc(Number(args.expectedUpdatedAt))) {
      return { ok: false, error: 'Конфликт обновления: документ был изменен другим пользователем. Обновите карточку и повторите.' };
    }
    if (!isStockDocType(String(header.docType))) return { ok: false, error: 'Документ не складского типа' };
    if (String(header.status) === 'posted') {
      if (header.docType === 'purchase_receipt' || header.docType === 'customer_supplied') {
        const history = await recordDefectIncomingReceipt({ documentId: args.documentId, docType: header.docType, actor: args.actor });
        if (!history.ok) return { ok: false, error: `Документ проведён, но история дефектовки не обновлена: ${history.error}` };
      }
      return { ok: true, id: args.documentId, posted: true };
    }
    if (isIncomingDocType(String(header.docType)) && String(header.status) !== 'planned') {
      return { ok: false, error: 'Документ прихода можно провести только из статуса planned' };
    }

    const headerPayload = parseJsonObject(header.payloadJson ?? null);
    const headerDocType = String(header.docType);
    const headerModule = strField(headerPayload, 'module');
    const usePartsMovement = headerModule === PARTS_MOVEMENT_MODULE_MARKER;
    const headerEngineId = strField(headerPayload, 'engineId') ?? null;
    const headerWorkshopWarehouseId = strField(headerPayload, 'workshopWarehouseId') ?? null;
    // Промт КАРМАНА #877, п.11: договор пишется в движения прихода и списания.
    const headerContractId = strField(headerPayload, 'contractId') ?? null;
    const lines = await db
      .select(documentLineSelectFields())
      .from(erpDocumentLines)
      .where(and(eq(erpDocumentLines.headerId, args.documentId), isNull(erpDocumentLines.deletedAt)))
      .orderBy(asc(erpDocumentLines.lineNo));
    const planned: PlannedMovement[] = [];
    // Приход по договору копится в партии позиции договора (этап 2 плана партий).
    const lotReceiptLines: Array<{ nomenclatureId: string; qty: number }> = [];
    // Отгрузка по договору (stock_writeoff с договором в шапке) двигает готовое в «отгружено».
    const lotShipmentLines: Array<{ nomenclatureId: string; qty: number }> = [];
    // Недоговорное списание с явной партией: списывает выбранный этап в «списано».
    const lotScrapLines: Array<{
      lotId: string;
      fromState: string;
      nomenclatureId: string;
      qty: number;
      note: string | null;
    }> = [];
    const partInstanceCandidates: Array<{
      nomenclatureId: string;
      serialNumbers: string[];
      targetWarehouseId: string;
      partLabel: string | null;
      qty: number;
      strictQty: boolean;
    }> = [];
    const addPartInstanceCandidate = (opts: {
      nomenclatureId: string;
      payload: Record<string, unknown>;
      targetWarehouseId: string | null | undefined;
      qty: number;
      strictQty: boolean;
    }): void => {
      const target = String(opts.targetWarehouseId ?? '').trim();
      if (!target || opts.qty <= 0) return;
      const serialNumbers = parsePartSerialNumbers(
        opts.payload.serialNumbers ?? opts.payload.serials ?? opts.payload.serialNumber,
      );
      if (serialNumbers.length === 0) return;
      partInstanceCandidates.push({
        nomenclatureId: opts.nomenclatureId,
        serialNumbers,
        targetWarehouseId: target,
        partLabel: strField(opts.payload, 'partLabel') ?? null,
        qty: opts.qty,
        strictQty: opts.strictQty,
      });
    };

    for (const line of lines) {
      const qty = Math.max(0, Math.trunc(Number(line.qty ?? 0)));
      const payload = parseJsonObject(line.payloadJson ?? null);
      const nomenclatureId = strField(payload, 'nomenclatureId');
      if (!nomenclatureId) return { ok: false, error: `В строке ${line.lineNo} не задана номенклатура` };
      const reason = strField(payload, 'reason') ?? strField(headerPayload, 'reason') ?? null;
      const counterpartyId = strField(headerPayload, 'counterpartyId') ?? null;
      const lineEngineId = strField(payload, 'engineId') ?? headerEngineId;

      // ─── Parts-movement module branches (new docType semantics) ───
      if (usePartsMovement && headerDocType === 'engine_dismantling') {
        if (qty <= 0) continue;
        const targetLocation = strField(payload, 'targetLocation') ?? WAREHOUSE_LOCATION_REPAIR_FUND;
        if (targetLocation !== WAREHOUSE_LOCATION_REPAIR_FUND && targetLocation !== WAREHOUSE_LOCATION_SCRAP) {
          return { ok: false, error: `В строке ${line.lineNo} некорректное назначение разборки: ${targetLocation}` };
        }
        addPartInstanceCandidate({ nomenclatureId, payload, targetWarehouseId: targetLocation, qty, strictQty: true });
        const movementType =
          targetLocation === WAREHOUSE_LOCATION_SCRAP ? StockMovementType.DismantleScrapIn : StockMovementType.DismantleIn;
        planned.push({
          nomenclatureId,
          warehouseId: targetLocation,
          movementType,
          direction: 'in',
          qty,
          delta: qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
      } else if (usePartsMovement && headerDocType === 'repair_recovery') {
        if (qty <= 0) continue;
        const targetWarehouseId =
          strField(payload, 'targetWarehouseId') ?? headerWorkshopWarehouseId ?? null;
        if (!targetWarehouseId || !isWorkshopWarehouseId(targetWarehouseId)) {
          return {
            ok: false,
            error: `В строке ${line.lineNo} склад цеха (target) не указан или не соответствует формату workshop_*`,
          };
        }
        planned.push({
          nomenclatureId,
          warehouseId: WAREHOUSE_LOCATION_REPAIR_FUND,
          movementType: StockMovementType.RepairOut,
          direction: 'out',
          qty,
          delta: -qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
        planned.push({
          nomenclatureId,
          warehouseId: targetWarehouseId,
          movementType: StockMovementType.RepairIn,
          direction: 'in',
          qty,
          delta: qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
      } else if (headerDocType === 'assembly_consumption') {
        if (qty <= 0) continue;
        const sourceWarehouseId =
          strField(payload, 'sourceWarehouseId') ?? headerWorkshopWarehouseId ?? null;
        if (!sourceWarehouseId) {
          return { ok: false, error: `В строке ${line.lineNo} не указан склад-источник списания в сборку` };
        }
        if (!lineEngineId) {
          return { ok: false, error: `Для списания в сборку обязательна привязка к двигателю (engineId в header или строке)` };
        }
        planned.push({
          nomenclatureId,
          warehouseId: sourceWarehouseId,
          movementType: StockMovementType.AssemblyConsumptionOut,
          direction: 'out',
          qty,
          delta: -qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
        planned.push({
          nomenclatureId,
          warehouseId: WAREHOUSE_LOCATION_ASSEMBLY_IN_PROGRESS,
          movementType: StockMovementType.AssemblyConsumptionIn,
          direction: 'in',
          qty,
          delta: qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
      } else if (headerDocType === 'assembly_return') {
        if (qty <= 0) continue;
        const mode = strField(payload, 'returnMode') ?? strField(headerPayload, 'returnMode');
        if (mode !== AssemblyReturnMode.Rework && mode !== AssemblyReturnMode.Scrap) {
          return {
            ok: false,
            error: `В строке ${line.lineNo} некорректный режим возврата: '${mode ?? ''}' (ожидается 'rework' или 'scrap')`,
          };
        }
        if (!lineEngineId) {
          return { ok: false, error: `Для возврата из сборки обязательна привязка к двигателю` };
        }
        const targetWarehouseId =
          mode === AssemblyReturnMode.Rework ? WAREHOUSE_LOCATION_REPAIR_FUND : WAREHOUSE_LOCATION_SCRAP;
        addPartInstanceCandidate({ nomenclatureId, payload, targetWarehouseId, qty, strictQty: true });
        const inMovementType =
          mode === AssemblyReturnMode.Rework
            ? StockMovementType.AssemblyReturnInRework
            : StockMovementType.AssemblyReturnInScrap;
        planned.push({
          nomenclatureId,
          warehouseId: WAREHOUSE_LOCATION_ASSEMBLY_IN_PROGRESS,
          movementType: StockMovementType.AssemblyReturnOut,
          direction: 'out',
          qty,
          delta: -qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
        planned.push({
          nomenclatureId,
          warehouseId: targetWarehouseId,
          movementType: inMovementType,
          direction: 'in',
          qty,
          delta: qty,
          reason,
          counterpartyId,
          engineId: lineEngineId,
        });
      } else if (headerDocType === 'stock_receipt' || isIncomingDocType(headerDocType)) {
        if (qty <= 0) continue;
        const warehouseId = strField(payload, 'warehouseId') ?? strField(headerPayload, 'warehouseId') ?? 'default';
        addPartInstanceCandidate({ nomenclatureId, payload, targetWarehouseId: warehouseId, qty, strictQty: true });
        planned.push({ nomenclatureId, warehouseId, movementType: 'receipt', direction: 'in', qty, delta: qty, reason, counterpartyId, contractId: headerContractId });
        if (headerContractId) lotReceiptLines.push({ nomenclatureId, qty });
      } else if (String(header.docType) === 'stock_issue') {
        if (qty <= 0) continue;
        const warehouseId = strField(payload, 'warehouseId') ?? strField(headerPayload, 'warehouseId') ?? 'default';
        planned.push({ nomenclatureId, warehouseId, movementType: 'issue', direction: 'out', qty, delta: -qty, reason, counterpartyId, engineId: lineEngineId });
      } else if (String(header.docType) === 'stock_writeoff') {
        if (qty <= 0) continue;
        const warehouseId = strField(payload, 'warehouseId') ?? strField(headerPayload, 'warehouseId') ?? 'default';
        const partLotId = strField(payload, 'partLotId');
        const partLotFromState = strField(payload, 'partLotFromState');
        // Промт КАРМАНА #877, п.13: позиция, пришедшая по контракту, списывается на основании
        // того же контракта. Если в шапке договора нет — берём договор последнего прихода этой
        // позиции (так списание из ремонтного фонда и закрытие наряда наследуют договор).
        const contractId = headerContractId ?? (await resolveContractFromIncomingMovements(nomenclatureId));
        planned.push({ nomenclatureId, warehouseId, movementType: 'writeoff', direction: 'out', qty, delta: -qty, reason, counterpartyId, engineId: lineEngineId, contractId });
        // Только явный договор в шапке — это отгрузка заказчику (сервер сам ставит причину
        // «Списание по договору»). Наследованный договор — обычное списание, этапы партии
        // оно не двигает.
        if (headerContractId) {
          if (partLotId || partLotFromState) {
            return {
              ok: false,
              error: `В строке ${line.lineNo} договор уже указан в шапке: партия отгружается по договору, поле партии не нужно`,
            };
          }
          lotShipmentLines.push({ nomenclatureId, qty });
        } else if (partLotId || partLotFromState) {
          if (!partLotId || !partLotFromState) {
            return { ok: false, error: `В строке ${line.lineNo} укажите и партию, и этап списания` };
          }
          lotScrapLines.push({
            lotId: partLotId,
            fromState: partLotFromState,
            nomenclatureId,
            qty,
            note: strField(payload, 'note') ?? null,
          });
        }
      } else if (String(header.docType) === 'stock_transfer') {
        if (qty <= 0) continue;
        const fromWarehouseId = strField(payload, 'fromWarehouseId') ?? strField(headerPayload, 'fromWarehouseId');
        const toWarehouseId = strField(payload, 'toWarehouseId') ?? strField(headerPayload, 'toWarehouseId');
        if (!fromWarehouseId || !toWarehouseId) return { ok: false, error: `В строке ${line.lineNo} не заполнены склады перемещения` };
        if (fromWarehouseId === toWarehouseId) return { ok: false, error: `В строке ${line.lineNo} склады перемещения совпадают` };
        addPartInstanceCandidate({ nomenclatureId, payload, targetWarehouseId: toWarehouseId, qty, strictQty: true });
        planned.push({ nomenclatureId, warehouseId: fromWarehouseId, movementType: 'transfer_out', direction: 'out', qty, delta: -qty, reason, counterpartyId });
        planned.push({ nomenclatureId, warehouseId: toWarehouseId, movementType: 'transfer_in', direction: 'in', qty, delta: qty, reason, counterpartyId });
      } else if (String(header.docType) === 'stock_inventory') {
        const warehouseId = strField(payload, 'warehouseId') ?? strField(headerPayload, 'warehouseId') ?? 'default';
        const adjustment = numField(payload, 'adjustmentQty');
        const bookQty = numField(payload, 'bookQty');
        const actualQty = numField(payload, 'actualQty');
        const delta = adjustment !== undefined ? Math.trunc(adjustment) : bookQty !== undefined && actualQty !== undefined ? Math.trunc(actualQty - bookQty) : qty;
        if (delta === 0) continue;
        if (delta > 0) addPartInstanceCandidate({ nomenclatureId, payload, targetWarehouseId: warehouseId, qty: Math.abs(delta), strictQty: false });
        planned.push({
          nomenclatureId,
          warehouseId,
          movementType: delta > 0 ? 'inventory_surplus' : 'inventory_shortage',
          direction: delta > 0 ? 'in' : 'out',
          qty: Math.abs(delta),
          delta,
          reason,
          counterpartyId,
        });
      }
    }

    if (planned.length === 0) {
      return { ok: false, error: 'В документе нет строк с движением по складу' };
    }

    if (headerContractId && lotShipmentLines.length > 0) {
      const lotCheck = await previewPartLotShipments({ contractId: headerContractId, lines: lotShipmentLines });
      if (!lotCheck.ok) return { ok: false, error: lotCheck.error };
    }
    if (lotScrapLines.length > 0) {
      const lotCheck = await previewPartLotScraps({ lines: lotScrapLines });
      if (!lotCheck.ok) return { ok: false, error: lotCheck.error };
    }

    const nomenclatureIds = Array.from(new Set(planned.map((item) => item.nomenclatureId)));
    const existingNomenclature =
      nomenclatureIds.length === 0
        ? []
        : await db.select({ id: erpNomenclature.id }).from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds), isNull(erpNomenclature.deletedAt)));
    if (existingNomenclature.length !== nomenclatureIds.length) return { ok: false, error: 'Не найдена часть номенклатуры документа' };

    // Phase 2.4 PR 1: при проводке резолвим каждый warehouseId-string из planned в warehouse_location_id (uuid).
    // Lookup и balance WHERE eq дальше идут по uuid. Legacy warehouseId-code пока остаётся в movement.warehouseId
    // (нужно для INSERT в NOT NULL колонку и backward-compat ledger payload — будет дропнуто в PR 3).
    const locationIdByWarehouseId = new Map<string, string>();
    for (const movement of planned) {
      if (locationIdByWarehouseId.has(movement.warehouseId)) continue;
      const locationId = await resolveLocationIdFromPayloadValue(movement.warehouseId);
      if (!locationId) {
        return { ok: false, error: `Склад не найден: ${movement.warehouseId}` };
      }
      locationIdByWarehouseId.set(movement.warehouseId, locationId);
    }

    const documentPartInstanceItems: DocumentPartInstanceReceiptItem[] = [];
    if (partInstanceCandidates.length > 0) {
      const locationCodes = new Map<string, string>();
      const locations = await listWarehouseLocations();
      if (locations.ok) {
        for (const row of locations.rows) locationCodes.set(row.id, row.code);
      }
      for (const candidate of partInstanceCandidates) {
        const targetId =
          locationIdByWarehouseId.get(candidate.targetWarehouseId) ??
          (await resolveLocationIdFromPayloadValue(candidate.targetWarehouseId));
        if (!targetId) return { ok: false, error: `Склад не найден: ${candidate.targetWarehouseId}` };
        const isRepairFund = targetId === WAREHOUSE_LOCATION_REPAIR_FUND_UUID;
        if (!isRepairFund && headerDocType !== 'production_release') continue;
        if (candidate.strictQty && candidate.serialNumbers.length !== candidate.qty) {
          return {
            ok: false,
            error: `Серийных номеров ${candidate.serialNumbers.length}, а количество ${candidate.qty}: для номерных деталей число номеров должно совпадать с количеством`,
          };
        }
        const locationCode = locationCodes.get(targetId) ?? candidate.targetWarehouseId;
        for (const serialNumber of candidate.serialNumbers) {
          documentPartInstanceItems.push({
            nomenclatureId: candidate.nomenclatureId,
            serialNumber,
            partLabel: candidate.partLabel,
            location: locationCode,
          });
        }
      }
      if (documentPartInstanceItems.length > 0) {
        const preview = await previewDocumentPartInstanceReceipts(documentPartInstanceItems);
        if (!preview.ok) return { ok: false, error: preview.error };
        if (preview.conflicts.length > 0) {
          const shown = preview.conflicts.slice(0, 3).map((c) => `${c.serialNumber} — ${c.reason}`).join('; ');
          const rest = preview.conflicts.length > 3 ? ` и ещё ${preview.conflicts.length - 3}` : '';
          return { ok: false, error: `Экземпляры деталей: ${shown}${rest}` };
        }
      }
    }

    const ownReservationRows = await db
      .select({
        nomenclatureId: erpStockReservations.nomenclatureId,
        warehouseLocationId: erpStockReservations.warehouseLocationId,
        qty: erpStockReservations.qty,
      })
      .from(erpStockReservations)
      .where(and(eq(erpStockReservations.documentHeaderId, args.documentId), eq(erpStockReservations.status, 'active')));
    const ownReservationByKey = new Map<string, number>();
    for (const reservation of ownReservationRows) {
      const key = `${String(reservation.nomenclatureId)}::${String(reservation.warehouseLocationId)}`;
      ownReservationByKey.set(key, (ownReservationByKey.get(key) ?? 0) + Number(reservation.qty));
    }

    const balanceByKey = new Map<string, { id: string; qty: number; reservedQty: number; locationId: string }>();
    for (const movement of planned) {
      const locationId = locationIdByWarehouseId.get(movement.warehouseId)!;
      const key = `${movement.nomenclatureId}::${locationId}`;
      if (balanceByKey.has(key)) continue;
      const balanceRows = await db
        .select()
        .from(erpRegStockBalance)
        .where(and(eq(erpRegStockBalance.nomenclatureId, movement.nomenclatureId), eq(erpRegStockBalance.warehouseLocationId, locationId)))
        .limit(1);
      const balance = balanceRows[0];
      balanceByKey.set(key, {
        id: balance?.id ? String(balance.id) : randomUUID(),
        qty: Number(balance?.qty ?? 0),
        reservedQty: Number(balance?.reservedQty ?? 0),
        locationId,
      });
    }

    for (const movement of planned) {
      const locationId = locationIdByWarehouseId.get(movement.warehouseId)!;
      const key = `${movement.nomenclatureId}::${locationId}`;
      const current = balanceByKey.get(key);
      if (!current) return { ok: false, error: 'Ошибка подготовки баланса' };
      const nextQty = current.qty + movement.delta;
      if (nextQty < 0) return { ok: false, error: `Недостаточно остатка для ${movement.nomenclatureId} на складе ${movement.warehouseId}` };
      const reservedByOthers = Math.max(0, current.reservedQty - (ownReservationByKey.get(key) ?? 0));
      if (nextQty < reservedByOthers) {
        return { ok: false, error: `Остаток ${movement.nomenclatureId} на складе ${movement.warehouseId} зарезервирован другим документом` };
      }
      current.qty = nextQty;
    }

    for (const movement of planned) {
      const locationId = locationIdByWarehouseId.get(movement.warehouseId)!;
      const key = `${movement.nomenclatureId}::${locationId}`;
      const current = balanceByKey.get(key);
      if (!current) continue;
      const existing = await db.select({ id: erpRegStockBalance.id }).from(erpRegStockBalance).where(eq(erpRegStockBalance.id, current.id)).limit(1);
      if (existing[0]) {
        await db.update(erpRegStockBalance).set({ qty: current.qty, reservedQty: current.reservedQty, updatedAt: ts }).where(eq(erpRegStockBalance.id, current.id));
      } else {
        await db.insert(erpRegStockBalance).values({
          id: current.id,
          nomenclatureId: movement.nomenclatureId,
          partCardId: null,
          warehouseLocationId: locationId,
          qty: current.qty,
          reservedQty: current.reservedQty,
          updatedAt: ts,
        });
      }
      const movementId = randomUUID();
      let prevHash: string | null = null;
      let selfHash: string | null = null;
      if (HASHCHAIN_ENABLED) {
        const lastChainRow = await db
          .select({ selfHash: erpRegStockMovements.selfHash })
          .from(erpRegStockMovements)
          .where(isNotNull(erpRegStockMovements.selfHash))
          .orderBy(desc(erpRegStockMovements.performedAt), desc(erpRegStockMovements.createdAt), desc(erpRegStockMovements.id))
          .limit(1);
        prevHash = lastChainRow[0]?.selfHash ?? null;
        const canonical = JSON.stringify({
          id: movementId,
          nomenclatureId: movement.nomenclatureId,
          warehouseId: movement.warehouseId,
          documentHeaderId: args.documentId,
          movementType: movement.movementType,
          qty: movement.qty,
          direction: movement.direction,
          engineId: movement.engineId ?? null,
          counterpartyId: movement.counterpartyId ?? null,
          reason: movement.reason ?? null,
          performedAt: ts,
          performedBy: args.actor.username,
          prevHash,
        });
        selfHash = createHash('sha256').update(canonical).digest('hex');
      }
      const movementLocationId = locationIdByWarehouseId.get(movement.warehouseId)!;
      await db.insert(erpRegStockMovements).values({
        id: movementId,
        nomenclatureId: movement.nomenclatureId,
        warehouseLocationId: movementLocationId,
        documentHeaderId: args.documentId,
        movementType: movement.movementType,
        qty: movement.qty,
        direction: movement.direction,
        engineId: movement.engineId ?? null,
        counterpartyId: movement.counterpartyId,
        contractId: movement.contractId ?? null,
        reason: movement.reason,
        performedAt: ts,
        performedBy: args.actor.username,
        prevHash,
        selfHash,
        createdAt: ts,
      });
    }

    await db.update(erpDocumentHeaders).set({ status: 'posted', postedAt: ts, updatedAt: ts }).where(eq(erpDocumentHeaders.id, args.documentId));
    await clearPlannedIncomingRows(args.documentId, ts);
    await db.insert(erpJournalDocuments).values({
      id: randomUUID(),
      documentHeaderId: args.documentId,
      eventType: 'posted',
      eventPayloadJson: JSON.stringify({ by: args.actor.username }),
      eventAt: ts,
    });
    if (headerDocType === 'purchase_receipt' || headerDocType === 'customer_supplied') {
      const history = await recordDefectIncomingReceipt({ documentId: args.documentId, docType: headerDocType, actor: args.actor });
      if (!history.ok) return { ok: false, error: `Документ проведён, но история дефектовки не обновлена: ${history.error}` };
    }
    const ledgerPayloads: Array<{
      type: 'upsert';
      table: LedgerTableName;
      row_id: string;
      row: Record<string, unknown>;
      actor: { userId: string; username: string; role: string };
      ts: number;
    }> = [];
    const balanceRows = await db
      .select()
      .from(erpRegStockBalance)
      .where(inArray(erpRegStockBalance.id, Array.from(new Set(Array.from(balanceByKey.values()).map((item) => item.id))) as any));
    for (const balance of balanceRows) {
      ledgerPayloads.push({
        type: 'upsert',
        table: LedgerTableName.ErpRegStockBalance,
        row_id: String(balance.id),
        row: {
          id: String(balance.id),
          nomenclature_id: balance.nomenclatureId,
          part_card_id: balance.partCardId,
          warehouse_location_id: balance.warehouseLocationId ?? null,
          qty: Number(balance.qty),
          reserved_qty: Number(balance.reservedQty ?? 0),
          updated_at: Number(balance.updatedAt),
        },
        actor: { userId: args.actor.id, username: args.actor.username, role: args.actor.role ?? 'user' },
        ts,
      });
    }
    const movementRows = await db
      .select()
      .from(erpRegStockMovements)
      .where(eq(erpRegStockMovements.documentHeaderId, args.documentId));
    for (const movement of movementRows) {
      ledgerPayloads.push({
        type: 'upsert',
        table: LedgerTableName.ErpRegStockMovements,
        row_id: String(movement.id),
        row: {
          id: String(movement.id),
          nomenclature_id: String(movement.nomenclatureId),
          warehouse_location_id: movement.warehouseLocationId ?? null,
          document_header_id: movement.documentHeaderId,
          movement_type: String(movement.movementType),
          qty: Number(movement.qty),
          direction: String(movement.direction),
          engine_id: movement.engineId,
          counterparty_id: movement.counterpartyId,
          contract_id: movement.contractId ?? null,
          reason: movement.reason,
          performed_at: Number(movement.performedAt),
          performed_by: movement.performedBy,
          prev_hash: movement.prevHash,
          self_hash: movement.selfHash,
          created_at: Number(movement.createdAt),
        },
        actor: { userId: args.actor.id, username: args.actor.username, role: args.actor.role ?? 'user' },
        ts,
      });
    }
    if (ledgerPayloads.length > 0) await signAndAppendDetailed(ledgerPayloads);

    // Engine phase transitions (Stage 2): only when the document is a parts-movement v1 document
    // tied to a specific engine_id via header payload. Failures are logged but never block posting.
    if (usePartsMovement && headerEngineId) {
      let nextPhase: EnginePhase | null = null;
      if (headerDocType === 'engine_dismantling') nextPhase = EnginePhase.Disassembled;
      if (headerDocType === 'assembly_consumption') nextPhase = EnginePhase.InAssembly;
      if (nextPhase) {
        const phaseResult = await setEnginePhase({
          engineId: headerEngineId,
          phase: nextPhase,
          actor: { id: args.actor.id, username: args.actor.username },
          reasonDocumentId: args.documentId,
        });
        if (!phaseResult.ok) {
          console.warn('[warehouseService] engine_phase transition skipped:', phaseResult.error);
        }
      }
    }
    let partInstances: { created: number; moved: number; reused: number; errors: string[] } | undefined;
    if (documentPartInstanceItems.length > 0) {
      const applied = await receiveDocumentPartInstances({
        items: documentPartInstanceItems,
        documentHeaderId: args.documentId,
        documentDocNo: String(header.docNo ?? ''),
        documentDocType: headerDocType,
        notePrefix: headerDocType === 'production_release' ? 'Приход (выпуск)' : 'Приход',
        actor: args.actor,
      });
      if (applied.ok) {
        partInstances = { created: applied.created, moved: applied.moved, reused: applied.reused, errors: applied.errors };
        if (applied.errors.length > 0) {
          console.warn('[warehouseService] part instance receipt errors:', applied.errors);
        }
      } else {
        console.warn('[warehouseService] part instance receipt failed:', applied.error);
      }
    }
    let lotByNomenclature: Record<string, { id: string; lotNo: string }> = {};
    if (headerContractId && lotReceiptLines.length > 0) {
      const lotReceipt = await applyPartLotReceiptsFromDocument({
        sourceDocumentId: args.documentId,
        documentRef: String(header.docNo ?? ''),
        occurredAt: ts,
        contractId: headerContractId,
        lines: lotReceiptLines,
        actor: args.actor,
      });
      if (lotReceipt.ok) lotByNomenclature = lotReceipt.lotByNomenclature;
      else console.warn('[warehouseService] part lot receipt failed:', lotReceipt.error);
    }
    if (Object.keys(lotByNomenclature).length > 0 && documentPartInstanceItems.length > 0) {
      const linked = await linkPartInstancesToLots({
        lotByNomenclature,
        items: documentPartInstanceItems.map((item) => ({
          nomenclatureId: item.nomenclatureId,
          serialNumber: item.serialNumber,
        })),
        actor: args.actor,
      });
      if (!linked.ok) console.warn('[warehouseService] part instance lot link failed:', linked.error);
    }
    if (headerContractId && lotShipmentLines.length > 0) {
      const lotShipment = await applyPartLotShipmentsFromDocument({
        sourceDocumentId: args.documentId,
        documentRef: String(header.docNo ?? ''),
        occurredAt: ts,
        contractId: headerContractId,
        lines: lotShipmentLines,
        actor: args.actor,
      });
      if (!lotShipment.ok) console.warn('[warehouseService] part lot shipment failed:', lotShipment.error);
    }
    if (lotScrapLines.length > 0) {
      const lotScrap = await applyPartLotScrapsFromDocument({
        sourceDocumentId: args.documentId,
        documentRef: String(header.docNo ?? ''),
        occurredAt: ts,
        lines: lotScrapLines,
        actor: args.actor,
      });
      if (!lotScrap.ok) console.warn('[warehouseService] part lot scrap failed:', lotScrap.error);
    }
    return { ok: true, id: args.documentId, posted: true, ...(partInstances ? { partInstances } : {}) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Что сейчас числится «в сборке» по конкретному двигателю, по номенклатуре.
 * Нетто = Σ(assembly_consumption_in) − Σ(assembly_return_out) в локации assembly_in_progress
 * для этого engineId (считаем по знаку direction, не по типу — так устойчивее к новым типам).
 * Питает диалог «Возврат из сборки»: кнопку «Заполнить из сборки» и мягкую проверку «не вернуть
 * больше, чем списано». Возвращает только позиции с положительным остатком.
 */
export async function getEngineAssemblyInProgress(
  engineId: string,
): Promise<Result<{ rows: Array<{ nomenclatureId: string; name: string | null; code: string | null; qty: number }> }>> {
  try {
    if (!engineId) return { ok: false, error: 'engineId обязателен' };
    const refs = await listWarehouseReferenceData();
    const assemblyLocId = refs.warehouseCodeToLocationId.get(WAREHOUSE_LOCATION_ASSEMBLY_IN_PROGRESS);
    if (!assemblyLocId) return { ok: true, rows: [] };
    const rows = await db
      .select()
      .from(erpRegStockMovements)
      .where(
        and(
          eq(erpRegStockMovements.engineId, engineId),
          eq(erpRegStockMovements.warehouseLocationId, assemblyLocId),
        ),
      );
    const netByNomenclature = new Map<string, number>();
    for (const row of rows) {
      const nomenclatureId = String(row.nomenclatureId ?? '');
      if (!nomenclatureId) continue;
      const qty = Number(row.qty ?? 0) || 0;
      const signed = String(row.direction) === 'in' ? qty : -qty;
      netByNomenclature.set(nomenclatureId, (netByNomenclature.get(nomenclatureId) ?? 0) + signed);
    }
    const positiveIds = Array.from(netByNomenclature.entries())
      .filter(([, net]) => net > 0)
      .map(([id]) => id);
    if (positiveIds.length === 0) return { ok: true, rows: [] };
    const nomenclatureRows = await db
      .select()
      .from(erpNomenclature)
      .where(and(inArray(erpNomenclature.id, positiveIds as any), isNull(erpNomenclature.deletedAt)));
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));
    const result = positiveIds
      .map((nomenclatureId) => {
        const nomenclature = nomenclatureById.get(nomenclatureId);
        return {
          nomenclatureId,
          name: (nomenclature?.name as string | null) ?? null,
          code: (nomenclature?.code as string | null) ?? null,
          qty: Math.trunc(netByNomenclature.get(nomenclatureId) ?? 0),
        };
      })
      .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'ru'));
    return { ok: true, rows: result };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

export async function listWarehouseMovements(args?: {
  nomenclatureId?: string;
  warehouseId?: string;
  documentHeaderId?: string;
  fromDate?: number;
  toDate?: number;
  limit?: number;
}): Promise<Result<{ rows: Array<Record<string, unknown>> }>> {
  try {
    const refs = await listWarehouseReferenceData();
    const rows = await db.select().from(erpRegStockMovements).orderBy(desc(erpRegStockMovements.performedAt));
    // Frontend passes the row's warehouseId (a code after listWarehouseStock); resolve to uuid.
    const targetLocationId = args?.warehouseId
      ? (refs.warehouseCodeToLocationId.get(String(args.warehouseId)) ?? String(args.warehouseId))
      : undefined;
    const filtered = rows.filter((row) => {
      if (args?.nomenclatureId && String(row.nomenclatureId) !== String(args.nomenclatureId)) return false;
      if (targetLocationId && String(row.warehouseLocationId ?? '') !== targetLocationId) return false;
      if (args?.documentHeaderId && String(row.documentHeaderId ?? '') !== String(args.documentHeaderId)) return false;
      if (args?.fromDate !== undefined && Number(row.performedAt) < Number(args.fromDate)) return false;
      if (args?.toDate !== undefined && Number(row.performedAt) > Number(args.toDate)) return false;
      return true;
    });
    const limit = Math.max(1, Math.min(2000, Number(args?.limit ?? 500)));
    const limited = filtered.slice(0, limit);
    const nomenclatureIds = Array.from(new Set(limited.map((row) => String(row.nomenclatureId)).filter(Boolean)));
    const headerIds = Array.from(new Set(limited.map((row) => String(row.documentHeaderId ?? '')).filter(Boolean)));
    const nomenclatureRows =
      nomenclatureIds.length > 0
        ? await db.select().from(erpNomenclature).where(and(inArray(erpNomenclature.id, nomenclatureIds as any), isNull(erpNomenclature.deletedAt)))
        : [];
    const headerRows =
      headerIds.length > 0
        ? await db.select().from(erpDocumentHeaders).where(and(inArray(erpDocumentHeaders.id, headerIds as any), isNull(erpDocumentHeaders.deletedAt)))
        : [];
    const nomenclatureById = new Map(nomenclatureRows.map((row) => [String(row.id), row]));
    const headerById = new Map(headerRows.map((row) => [String(row.id), row]));
    return {
      ok: true,
      rows: limited.map((row) => {
        const nomenclature = nomenclatureById.get(String(row.nomenclatureId));
        const header = row.documentHeaderId ? headerById.get(String(row.documentHeaderId)) : null;
        const locId = String(row.warehouseLocationId ?? '');
        const whOpt = refs.warehouseByLocationId.get(locId);
        return {
          ...row,
          // Expose CODE (not the uuid) to match the picker / stock list surface.
          warehouseId: whOpt?.code ?? locId,
          warehouseName: whOpt?.label ?? null,
          nomenclatureCode: nomenclature?.code ?? null,
          nomenclatureName: nomenclature?.name ?? null,
          documentDocNo: header?.docNo ?? null,
          documentDocType: header?.docType ?? null,
          counterpartyName: readLookupLabel(refs.counterpartyById, row.counterpartyId == null ? null : String(row.counterpartyId)),
          reasonLabel: readLookupLabel(refs.writeoffReasonById, row.reason == null ? null : String(row.reason)) ?? row.reason ?? null,
        };
      }) as Array<Record<string, unknown>>,
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Разделы договора (номер основного + номера ДС) для дропдауна привязки экземпляра.
 * B2: читает строгую erp_contracts (триггерное зеркало EAV, миграция 0084).
 */
export async function getContractSections(contractId: string): Promise<{ ok: true; sections: string[] } | { ok: false; error: string }> {
  try {
    const rows = await db
      .select({ sectionsJson: erpContracts.sectionsJson })
      .from(erpContracts)
      .where(and(eq(erpContracts.id, contractId as any), isNull(erpContracts.deletedAt)))
      .limit(1);
    if (!rows[0]) return { ok: false, error: 'Contract not found' };
    let raw: unknown = null;
    try {
      raw = rows[0].sectionsJson ? JSON.parse(String(rows[0].sectionsJson)) : null;
    } catch {
      raw = null;
    }
    const parsed = parseContractSections({ contract_sections: raw });
    const sections: string[] = [];
    if (parsed.primary?.number) sections.push(parsed.primary.number);
    for (const addon of parsed.addons ?? []) {
      if (addon.number) sections.push(addon.number);
    }
    return { ok: true, sections };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/**
 * Строки проведённых приходных складских документов для отчётов сборки:
 * фактическая цена на дату события (T8 вариант 1, T10). Отдаём минимальный
 * набор полей — цена, дата документа, payload (серийные номера/номенклатура).
 */
export async function listIncomingDocumentPrices(): Promise<
  Result<{
    rows: Array<{
      nomenclatureId: string | null;
      price: number | null;
      payloadJson: string | null;
      docDate: number;
      createdAt: number;
      lineNo: number;
    }>;
  }>
> {
  try {
    const rows = await db
      .select({
        nomenclatureId: erpDocumentLines.nomenclatureId,
        price: erpDocumentLines.price,
        payloadJson: erpDocumentLines.payloadJson,
        docDate: erpDocumentHeaders.docDate,
        createdAt: erpDocumentHeaders.createdAt,
        lineNo: erpDocumentLines.lineNo,
      })
      .from(erpDocumentLines)
      .innerJoin(erpDocumentHeaders, eq(erpDocumentLines.headerId, erpDocumentHeaders.id))
      .where(
        and(
          eq(erpDocumentHeaders.status, 'posted'),
          inArray(erpDocumentHeaders.docType, [...INCOMING_DOC_TYPES, 'stock_receipt']),
          isNull(erpDocumentHeaders.deletedAt),
          isNull(erpDocumentLines.deletedAt),
        ),
      );
    return {
      ok: true,
      rows: rows.map((row) => ({
        nomenclatureId: row.nomenclatureId == null ? null : String(row.nomenclatureId),
        price: row.price == null ? null : Number(row.price),
        payloadJson: row.payloadJson ?? null,
        docDate: Number(row.docDate),
        createdAt: Number(row.createdAt),
        lineNo: Number(row.lineNo),
      })),
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
