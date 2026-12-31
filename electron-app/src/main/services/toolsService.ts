import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { ToolCatalogItem, ToolDetails, ToolListItem, ToolMovementItem, ToolPropertyListItem } from '@matricarmz/shared';
import { createEntity, getEntityDetails, setEntityAttribute, softDeleteEntity } from './entityService.js';
import { BrowserWindow } from 'electron';
import {
  attributeDefs,
  attributeValues,
  directoryToolProperties,
  entities,
  entityTypes,
  erpNomenclature,
  erpToolInstances,
  operations,
} from '../database/schema.js';
import { formatMoscowDate } from '../utils/dateUtils.js';
import { getDepartmentNamesByIdReplica } from './directoryDepartmentsReplica.js';
import {
  employeeDisplayNameFromRow,
  getEmployeeRowReplica,
  getEmployeeRowsByIdsReplica,
  listEmployeeRowsReplica,
} from './employeeReplica.js';

const TOOL_TYPE_CODE = 'tool';
const TOOL_PROPERTY_TYPE_CODE = 'tool_property';
const TOOL_CATALOG_TYPE_CODE = 'tool_catalog';
const TOOL_MOVEMENT_TYPE = 'tool_movement';

function nowMs() {
  return Date.now();
}

function safeJsonParse(value: string | null): unknown {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function normalizeSearch(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replaceAll(/[^a-z0-9а-я\s_-]+/gi, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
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

function escapeHtml(s: string) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

async function renderHtmlWindow(html: string) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      offscreen: true,
    },
  });
  const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  await win.loadURL(url);
  return win;
}

function normalizeRole(role: string | null | undefined) {
  return String(role ?? '').trim().toLowerCase();
}

function canViewAllDepartments(role: string) {
  const r = normalizeRole(role);
  return r === 'admin' || r === 'superadmin';
}

function canEditAllDepartments(role: string) {
  return normalizeRole(role) === 'superadmin';
}

async function getEntityTypeIdByCode(db: BetterSQLite3Database, code: string): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, code), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function getDefsByType(db: BetterSQLite3Database, entityTypeId: string) {
  const defs = await db
    .select()
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const byCode: Record<string, string> = {};
  for (const d of defs as any[]) byCode[String(d.code)] = String(d.id);
  return { defs, byCode };
}

async function getAttributeDefIdByCode(db: BetterSQLite3Database, entityTypeId: string, code: string): Promise<string | null> {
  const rows = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId), eq(attributeDefs.code, code), isNull(attributeDefs.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function getUserDepartmentId(db: BetterSQLite3Database, userId: string): Promise<string | null> {
  // B6.1b-3c: подразделение сотрудника — из строгой реплики; EAV остаётся фолбэком.
  const strict = await getEmployeeRowReplica(db, userId);
  if (strict) return strict.departmentId ? String(strict.departmentId) : null;
  const employeeTypeId = await getEntityTypeIdByCode(db, 'employee');
  if (!employeeTypeId) return null;
  const defId = await getAttributeDefIdByCode(db, employeeTypeId, 'department_id');
  if (!defId) return null;
  const rows = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, userId), eq(attributeValues.attributeDefId, defId), isNull(attributeValues.deletedAt)))
    .limit(1);
  const raw = rows[0]?.valueJson ? String(rows[0].valueJson) : '';
  if (!raw) return null;
  const parsed = safeJsonParse(raw);
  return typeof parsed === 'string' && parsed.trim() ? parsed.trim() : null;
}

async function getDepartmentNamesById(db: BetterSQLite3Database, ids: string[]): Promise<Record<string, string>> {
  return getDepartmentNamesByIdReplica(db, ids);
}

async function getEmployeeNamesById(db: BetterSQLite3Database, ids: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(ids.map((id) => String(id)).filter(Boolean)));
  if (unique.length === 0) return {};
  // B6.1b-3c: ФИО — из строгой реплики; EAV остаётся фолбэком для id без строки.
  const out: Record<string, string> = {};
  const strictRows = await getEmployeeRowsByIdsReplica(db, unique);
  for (const row of strictRows) {
    const name = employeeDisplayNameFromRow(row);
    if (name) out[String(row.id)] = name;
  }
  const rest = unique.filter((id) => !out[id]);
  if (rest.length === 0) return out;
  const employeeTypeId = await getEntityTypeIdByCode(db, 'employee');
  if (!employeeTypeId) return out;
  const nameDefId =
    (await getAttributeDefIdByCode(db, employeeTypeId, 'full_name')) ??
    (await getAttributeDefIdByCode(db, employeeTypeId, 'name'));
  if (!nameDefId) return out;
  const rows = await db
    .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(inArray(attributeValues.entityId, rest), eq(attributeValues.attributeDefId, nameDefId), isNull(attributeValues.deletedAt)))
    .limit(20_000);
  return rows.reduce<Record<string, string>>((acc, r) => {
    const val = r.valueJson ? safeJsonParse(String(r.valueJson)) : null;
    if (val != null && val !== '') acc[String(r.entityId)] = String(val);
    return acc;
  }, out);
}

async function getToolTypeId(db: BetterSQLite3Database) {
  return getEntityTypeIdByCode(db, TOOL_TYPE_CODE);
}

async function getProductTypeId(db: BetterSQLite3Database) {
  return getEntityTypeIdByCode(db, 'product');
}

async function getToolPropertyTypeId(db: BetterSQLite3Database) {
  return getEntityTypeIdByCode(db, TOOL_PROPERTY_TYPE_CODE);
}

async function getToolCatalogTypeId(db: BetterSQLite3Database) {
  return getEntityTypeIdByCode(db, TOOL_CATALOG_TYPE_CODE);
}

type ToolInstancePatch = Partial<{
  name: string | null;
  toolNumber: string | null;
  serialNumber: string | null;
  description: string | null;
  nomenclatureId: string | null;
  departmentId: string | null;
  receivedAt: number | null;
  retiredAt: number | null;
  retireReason: string | null;
  propertiesJson: string | null;
}>;

type ToolPropertyPatch = Partial<{ name: string; params: string | null }>;

function textOrNull(value: unknown): string | null {
  if (value == null) return null;
  const text = String(value);
  return text === '' ? null : text;
}

function msOrNull(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parsePropertiesValue(raw: string | null | undefined): unknown {
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

async function getToolInstanceRow(db: BetterSQLite3Database, id: string) {
  const rows = await db
    .select()
    .from(erpToolInstances)
    .where(and(eq(erpToolInstances.id, String(id)), isNull(erpToolInstances.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

async function getToolCatalogEntityId(db: BetterSQLite3Database, nomenclatureId: string | null): Promise<string | null> {
  if (!nomenclatureId) return null;
  const rows = await db
    .select({ directoryRefId: erpNomenclature.directoryRefId })
    .from(erpNomenclature)
    .where(and(eq(erpNomenclature.id, String(nomenclatureId)), isNull(erpNomenclature.deletedAt)))
    .limit(1);
  return rows[0]?.directoryRefId ? String(rows[0].directoryRefId) : null;
}

async function getToolNomenclatureId(db: BetterSQLite3Database, catalogEntityId: string | null): Promise<string | null> {
  if (!catalogEntityId) return null;
  const rows = await db
    .select({ id: erpNomenclature.id })
    .from(erpNomenclature)
    .where(
      and(
        eq(erpNomenclature.directoryKind, 'tool'),
        eq(erpNomenclature.directoryRefId, String(catalogEntityId)),
        isNull(erpNomenclature.deletedAt),
      ),
    )
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function loadToolEavFiles(
  db: BetterSQLite3Database,
  toolTypeId: string | null,
  toolId: string,
): Promise<{ photos?: unknown; attachments?: unknown }> {
  const out: { photos?: unknown; attachments?: unknown } = {};
  if (!toolTypeId) return out;
  for (const code of ['photos', 'attachments'] as const) {
    const defId = await getAttributeDefIdByCode(db, toolTypeId, code);
    if (!defId) continue;
    const rows = await db
      .select({ valueJson: attributeValues.valueJson })
      .from(attributeValues)
      .where(and(eq(attributeValues.entityId, toolId), eq(attributeValues.attributeDefId, defId), isNull(attributeValues.deletedAt)))
      .limit(1);
    if (rows[0]?.valueJson) out[code] = safeJsonParse(String(rows[0].valueJson));
  }
  return out;
}

async function buildToolAttributes(db: BetterSQLite3Database, row: typeof erpToolInstances.$inferSelect) {
  const toolTypeId = await getToolTypeId(db);
  const catalogId = await getToolCatalogEntityId(db, row.nomenclatureId ?? null);
  const files = await loadToolEavFiles(db, toolTypeId, String(row.id));
  return {
    name: row.name ?? '',
    tool_number: row.toolNumber ?? '',
    serial_number: row.serialNumber ?? '',
    description: row.description ?? '',
    tool_catalog_id: catalogId ?? '',
    department_id: row.departmentId ?? '',
    received_at: row.receivedAt ?? null,
    retired_at: row.retiredAt ?? null,
    retire_reason: row.retireReason ?? '',
    properties: parsePropertiesValue(row.propertiesJson),
    ...(files.photos !== undefined ? { photos: files.photos } : {}),
    ...(files.attachments !== undefined ? { attachments: files.attachments } : {}),
  };
}

async function legacyToolInstanceFields(db: BetterSQLite3Database, toolId: string): Promise<ToolInstancePatch> {
  try {
    const det = await getEntityDetails(db, toolId);
    const attrs = (det.attributes ?? {}) as Record<string, unknown>;
    const catalogId = textOrNull(attrs.tool_catalog_id);
    const nomenclatureId = catalogId ? await getToolNomenclatureId(db, catalogId) : null;
    return {
      name: textOrNull(attrs.name),
      toolNumber: textOrNull(attrs.tool_number),
      serialNumber: textOrNull(attrs.serial_number),
      description: textOrNull(attrs.description),
      nomenclatureId,
      departmentId: textOrNull(attrs.department_id),
      receivedAt: msOrNull(attrs.received_at),
      retiredAt: msOrNull(attrs.retired_at),
      retireReason: textOrNull(attrs.retire_reason),
      propertiesJson: attrs.properties != null ? JSON.stringify(attrs.properties) : null,
    };
  } catch {
    return {};
  }
}

async function legacyToolPropertyFields(db: BetterSQLite3Database, id: string): Promise<ToolPropertyPatch> {
  try {
    const det = await getEntityDetails(db, id);
    const attrs = (det.attributes ?? {}) as Record<string, unknown>;
    return {
      name: String(attrs.name ?? ''),
      params: textOrNull(attrs.params),
    };
  } catch {
    return {};
  }
}

async function upsertToolInstanceFields(
  db: BetterSQLite3Database,
  toolId: string,
  fields: ToolInstancePatch,
): Promise<void> {
  const ts = nowMs();
  const existing = await db
    .select({ id: erpToolInstances.id })
    .from(erpToolInstances)
    .where(eq(erpToolInstances.id, toolId))
    .limit(1);
  if (existing[0]) {
    await db
      .update(erpToolInstances)
      .set({ ...fields, updatedAt: ts, syncStatus: 'pending' })
      .where(eq(erpToolInstances.id, toolId));
    return;
  }
  const ent = await db.select().from(entities).where(eq(entities.id, toolId)).limit(1);
  if (!ent[0]) throw new Error('Инструмент не найден');
  const legacy = await legacyToolInstanceFields(db, toolId);
  await db.insert(erpToolInstances).values({
    id: toolId,
    name: null,
    toolNumber: null,
    serialNumber: null,
    description: null,
    nomenclatureId: null,
    departmentId: null,
    receivedAt: null,
    retiredAt: null,
    retireReason: null,
    propertiesJson: null,
    ...legacy,
    ...fields,
    createdAt: Number(ent[0].createdAt ?? ts),
    updatedAt: ts,
    deletedAt: ent[0].deletedAt ?? null,
    syncStatus: 'pending',
    lastServerSeq: null,
  });
}

async function upsertToolPropertyFields(
  db: BetterSQLite3Database,
  id: string,
  fields: ToolPropertyPatch,
): Promise<void> {
  const ts = nowMs();
  const existing = await db
    .select({ id: directoryToolProperties.id })
    .from(directoryToolProperties)
    .where(eq(directoryToolProperties.id, id))
    .limit(1);
  if (existing[0]) {
    await db
      .update(directoryToolProperties)
      .set({ ...fields, updatedAt: ts, syncStatus: 'pending' })
      .where(eq(directoryToolProperties.id, id));
    return;
  }
  const ent = await db.select().from(entities).where(eq(entities.id, id)).limit(1);
  if (!ent[0]) throw new Error('Свойство инструмента не найдено');
  const legacy = await legacyToolPropertyFields(db, id);
  await db.insert(directoryToolProperties).values({
    id,
    name: 'Без названия',
    params: null,
    isActive: true,
    metadataJson: null,
    deprecatedAt: null,
    ...legacy,
    ...fields,
    createdAt: Number(ent[0].createdAt ?? ts),
    updatedAt: ts,
    deletedAt: ent[0].deletedAt ?? null,
    syncStatus: 'pending',
    lastServerSeq: null,
  });
}

async function ensureToolAccess(
  db: BetterSQLite3Database,
  toolId: string,
  scope?: { userId: string; role: string },
  mode: 'view' | 'edit' = 'view',
): Promise<{ ok: true; departmentId: string | null } | { ok: false; error: string }> {
  if (!scope?.userId) return { ok: false, error: 'missing user session' };
  const rows = await db
    .select({ id: erpToolInstances.id, departmentId: erpToolInstances.departmentId })
    .from(erpToolInstances)
    .where(and(eq(erpToolInstances.id, toolId), isNull(erpToolInstances.deletedAt)))
    .limit(1);
  if (!rows[0]) return { ok: false, error: 'tool not found' };

  const viewAll = canViewAllDepartments(scope.role);
  const editAll = canEditAllDepartments(scope.role);
  if ((mode === 'view' && viewAll) || (mode === 'edit' && editAll)) return { ok: true, departmentId: null };

  const toolDept = rows[0].departmentId ? String(rows[0].departmentId) : '';
  const userDept = await getUserDepartmentId(db, scope.userId).catch(() => null);
  if (!userDept || !toolDept || String(toolDept) !== userDept) {
    return { ok: false, error: `permission denied: tools.${mode}` };
  }
  return { ok: true, departmentId: userDept };
}

async function ensureMovementSubjectAccess(
  db: BetterSQLite3Database,
  subjectId: string,
  scope?: { userId: string; role: string },
  mode: 'view' | 'edit' = 'view',
): Promise<{ ok: true; departmentId: string | null } | { ok: false; error: string }> {
  if (!scope?.userId) return { ok: false, error: 'missing user session' };
  const rows = await db
    .select({ typeId: entities.typeId })
    .from(entities)
    .where(and(eq(entities.id, subjectId), isNull(entities.deletedAt)))
    .limit(1);
  if (!rows[0]) return { ok: false, error: 'subject not found' };
  const typeId = String(rows[0].typeId);
  const toolTypeId = await getToolTypeId(db);
  const productTypeId = await getProductTypeId(db);
  if (toolTypeId && typeId === toolTypeId) return ensureToolAccess(db, subjectId, scope, mode);
  if (productTypeId && typeId === productTypeId) {
    if (canViewAllDepartments(scope.role) || canEditAllDepartments(scope.role)) {
      return { ok: true, departmentId: null };
    }
    const deptDefId = await getAttributeDefIdByCode(db, productTypeId, 'department_id');
    if (!deptDefId) {
      if (mode === 'view') return { ok: true, departmentId: null };
      return { ok: true, departmentId: null };
    }
    const deptRow = await db
      .select({ valueJson: attributeValues.valueJson })
      .from(attributeValues)
      .where(and(eq(attributeValues.entityId, subjectId), eq(attributeValues.attributeDefId, deptDefId), isNull(attributeValues.deletedAt)))
      .limit(1);
    const raw = deptRow[0]?.valueJson ? String(deptRow[0].valueJson) : '';
    const parsedDept = safeJsonParse(raw);
    const subjDept = typeof parsedDept === 'string' ? parsedDept : raw;
    const userDept = await getUserDepartmentId(db, scope.userId).catch(() => null);
    if (!userDept || !subjDept || String(subjDept) !== userDept) {
      if (mode === 'view') return { ok: false, error: `permission denied: tools.${mode}` };
      return { ok: false, error: `permission denied: tools.${mode}` };
    }
    return { ok: true, departmentId: userDept };
  }
  return { ok: false, error: 'unsupported movement subject' };
}

async function movementSubjectLabel(db: BetterSQLite3Database, entityId: string): Promise<string | null> {
  try {
    const ent = await db.select({ typeId: entities.typeId }).from(entities).where(eq(entities.id, entityId)).limit(1);
    const toolTypeId = ent[0] ? await getToolTypeId(db) : null;
    if (ent[0] && toolTypeId && String(ent[0].typeId) === toolTypeId) {
      const toolRow = await db
        .select({ name: erpToolInstances.name })
        .from(erpToolInstances)
        .where(and(eq(erpToolInstances.id, entityId), isNull(erpToolInstances.deletedAt)))
        .limit(1);
      const toolName = String(toolRow[0]?.name ?? '').trim();
      return toolName || null;
    }
    const det = await getEntityDetails(db, entityId);
    const a = det.attributes ?? {};
    const name = String((a as any).name ?? (a as any).title ?? '').trim();
    return name || null;
  } catch {
    return null;
  }
}

export async function listTools(
  db: BetterSQLite3Database,
  args?: { q?: string },
  scope?: { userId: string; role: string },
): Promise<{ ok: true; tools: ToolListItem[] } | { ok: false; error: string }> {
  try {
    const rows = await db
      .select()
      .from(erpToolInstances)
      .where(isNull(erpToolInstances.deletedAt))
      .orderBy(desc(erpToolInstances.updatedAt))
      .limit(5000);

    const toolTypeId = await getToolTypeId(db);
    const attachmentsDefId = toolTypeId ? await getAttributeDefIdByCode(db, toolTypeId, 'attachments') : null;
    const ids = rows.map((r) => String(r.id));
    const attachmentByEntity: Record<string, unknown> = {};
    if (attachmentsDefId && ids.length) {
      const vals = await db
        .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
        .from(attributeValues)
        .where(and(inArray(attributeValues.entityId, ids), eq(attributeValues.attributeDefId, attachmentsDefId), isNull(attributeValues.deletedAt)))
        .limit(200_000);
      for (const v of vals as any[]) {
        attachmentByEntity[String(v.entityId)] = safeJsonParse(v.valueJson ? String(v.valueJson) : null);
      }
    }

    const viewAll = scope?.role ? canViewAllDepartments(scope.role) : false;
    const userDept = !viewAll && scope?.userId ? await getUserDepartmentId(db, scope.userId).catch(() => null) : null;

    const out: ToolListItem[] = [];
    const searchHayById = new Map<string, string>();
    for (const row of rows) {
      const id = String(row.id);
      if (!viewAll) {
        if (!userDept || !row.departmentId || String(row.departmentId) !== userDept) continue;
      }
      const attachmentPreviews = attachmentsDefId ? toAttachmentPreviews(attachmentByEntity[id]) : [];
      const properties = parsePropertiesValue(row.propertiesJson);
      out.push({
        id,
        ...(row.toolNumber ? { toolNumber: String(row.toolNumber) } : {}),
        ...(row.name ? { name: String(row.name) } : {}),
        ...(row.serialNumber ? { serialNumber: String(row.serialNumber) } : {}),
        departmentId: row.departmentId ? String(row.departmentId) : null,
        receivedAt: row.receivedAt ?? null,
        retiredAt: row.retiredAt ?? null,
        updatedAt: Number(row.updatedAt ?? 0),
        createdAt: Number(row.createdAt ?? 0),
        ...(attachmentPreviews.length > 0 ? { attachmentPreviews } : {}),
      });
      searchHayById.set(
        id,
        normalizeSearch(
          [
            row.toolNumber ?? '',
            row.name ?? '',
            row.serialNumber ?? '',
            row.description ?? '',
            row.retireReason ?? '',
            JSON.stringify(properties ?? []),
            row.departmentId ?? '',
          ].join(' '),
        ),
      );
    }

    const departmentNames = await getDepartmentNamesById(
      db,
      out.map((r) => String(r.departmentId ?? '')).filter(Boolean),
    );
    for (const row of out) {
      row.departmentName = row.departmentId ? departmentNames[row.departmentId] ?? null : null;
    }

    if (args?.q) {
      const q = normalizeSearch(args.q);
      if (q) {
        const filtered = out.filter((tool) => {
          const hay = normalizeSearch(
            [
              searchHayById.get(tool.id) ?? '',
              tool.departmentName ?? '',
              tool.retiredAt ? 'снят с учета' : 'в учете',
            ].join(' '),
          );
          return hay.includes(q);
        });
        out.length = 0;
        out.push(...filtered);
      }
    }

    return { ok: true as const, tools: out };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function buildToolsReport(
  db: BetterSQLite3Database,
  args: {
    scope?: { userId: string; role: string };
    startMs?: number | null;
    endMs?: number | null;
    nameQuery?: string | null;
    propertyId?: string | null;
    propertyValue?: string | null;
    location?: 'store' | 'in_use' | 'unknown' | null;
  },
): Promise<
  | {
      ok: true;
      rows: Array<{
        toolId: string;
        toolNumber?: string;
        name?: string;
        serialNumber?: string;
        departmentId?: string | null;
        departmentName?: string | null;
        lastMovementAt?: number | null;
        lastMovementMode?: 'received' | 'returned' | null;
        location: 'store' | 'in_use' | 'unknown';
      }>;
      totals: { total: number; store: number; inUse: number; unknown: number };
    }
  | { ok: false; error: string }
> {
  try {
    const rows = await db
      .select()
      .from(erpToolInstances)
      .where(isNull(erpToolInstances.deletedAt))
      .orderBy(desc(erpToolInstances.updatedAt))
      .limit(20_000);

    const viewAll = args.scope?.role ? canViewAllDepartments(args.scope.role) : false;
    const userDept = !viewAll && args.scope?.userId ? await getUserDepartmentId(db, args.scope.userId).catch(() => null) : null;

    const filteredIds: string[] = [];
    const rowById = new Map<string, typeof rows[number]>();
    for (const row of rows) {
      const id = String(row.id);
      if (!viewAll) {
        if (!userDept || !row.departmentId || String(row.departmentId) !== userDept) continue;
      }
      if (args.nameQuery) {
        const q = String(args.nameQuery).toLowerCase().trim();
        const hay = String(row.name ?? '').toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (args.propertyId) {
        const propsRaw = parsePropertiesValue(row.propertiesJson);
        const propsArr = Array.isArray(propsRaw) ? propsRaw : [];
        const match = propsArr.find((p: any) => String(p?.propertyId ?? '') === String(args.propertyId));
        if (!match) continue;
        if (args.propertyValue) {
          const val = String(match?.value ?? '').toLowerCase();
          if (!val.includes(String(args.propertyValue).toLowerCase())) continue;
        }
      }
      filteredIds.push(id);
      rowById.set(id, row);
    }

    if (filteredIds.length === 0) {
      return { ok: true, rows: [], totals: { total: 0, store: 0, inUse: 0, unknown: 0 } };
    }

    const startMs = args.startMs ?? null;
    const endMs = args.endMs ?? null;
    const movementRows = await db
      .select()
      .from(operations)
      .where(
        and(
          inArray(operations.engineEntityId, filteredIds),
          eq(operations.operationType, TOOL_MOVEMENT_TYPE),
          isNull(operations.deletedAt),
          ...(startMs ? [gte(operations.performedAt, startMs)] : []),
          ...(endMs ? [lte(operations.performedAt, endMs)] : []),
        ),
      )
      .orderBy(desc(operations.performedAt))
      .limit(200_000);

    const lastByTool = new Map<string, { at: number; mode: 'received' | 'returned' }>();
    for (const r of movementRows as any[]) {
      const toolId = String(r.engineEntityId);
      if (lastByTool.has(toolId)) continue;
      const parsed = r.metaJson ? (safeJsonParse(String(r.metaJson)) as any) : null;
      const mode = parsed?.mode === 'returned' ? 'returned' : 'received';
      const at = Number(parsed?.movementAt ?? r.performedAt ?? r.createdAt);
      lastByTool.set(toolId, { at, mode });
    }

    const departmentIds: string[] = [];
    for (const id of filteredIds) {
      const deptId = rowById.get(id)?.departmentId;
      if (deptId) departmentIds.push(String(deptId));
    }
    const departmentNames = await getDepartmentNamesById(db, departmentIds);

    const out: Array<{
      toolId: string;
      toolNumber?: string;
      name?: string;
      serialNumber?: string;
      departmentId?: string | null;
      departmentName?: string | null;
      lastMovementAt?: number | null;
      lastMovementMode?: 'received' | 'returned' | null;
      location: 'store' | 'in_use' | 'unknown';
    }> = [];

    for (const toolId of filteredIds) {
      const row = rowById.get(toolId);
      if (!row) continue;
      const departmentId = row.departmentId ? String(row.departmentId) : null;
      const last = lastByTool.get(toolId) ?? null;
      const location: 'store' | 'in_use' | 'unknown' = last ? (last.mode === 'returned' ? 'store' : 'in_use') : 'unknown';

      if (args.location && args.location !== location) continue;
      if (startMs || endMs) {
        if (!last) continue;
      }

      out.push({
        toolId,
        ...(row.toolNumber ? { toolNumber: String(row.toolNumber) } : {}),
        ...(row.name ? { name: String(row.name) } : {}),
        ...(row.serialNumber ? { serialNumber: String(row.serialNumber) } : {}),
        departmentId,
        departmentName: departmentId ? departmentNames[departmentId] ?? null : null,
        lastMovementAt: last ? last.at : null,
        lastMovementMode: last ? last.mode : null,
        location,
      });
    }

    const totals = out.reduce(
      (acc, r) => {
        acc.total += 1;
        if (r.location === 'store') acc.store += 1;
        else if (r.location === 'in_use') acc.inUse += 1;
        else acc.unknown += 1;
        return acc;
      },
      { total: 0, store: 0, inUse: 0, unknown: 0 },
    );

    return { ok: true, rows: out, totals };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
export async function getTool(
  db: BetterSQLite3Database,
  toolId: string,
  scope?: { userId: string; role: string },
): Promise<{ ok: true; tool: ToolDetails } | { ok: false; error: string }> {
  const access = await ensureToolAccess(db, toolId, scope, 'view');
  if (!access.ok) return access;
  const row = await getToolInstanceRow(db, toolId);
  if (!row) return { ok: false as const, error: 'tool not found' };
  const toolTypeId = await getToolTypeId(db);
  const attributes = await buildToolAttributes(db, row);
  return {
    ok: true as const,
    tool: {
      id: String(row.id),
      typeId: toolTypeId ?? '',
      createdAt: Number(row.createdAt ?? 0),
      updatedAt: Number(row.updatedAt ?? 0),
      deletedAt: row.deletedAt ?? null,
      syncStatus: String(row.syncStatus ?? 'synced'),
      attributes,
    },
  };
}
export async function createTool(
  db: BetterSQLite3Database,
  actor: string,
  scope?: { userId: string; role: string },
): Promise<{ ok: true; tool: ToolDetails } | { ok: false; error: string }> {
  try {
    const toolTypeId = await getToolTypeId(db);
    if (!toolTypeId) return { ok: false as const, error: 'tool type not found' };
    const userDept = scope?.userId ? await getUserDepartmentId(db, scope.userId).catch(() => null) : null;
    const editAll = canEditAllDepartments(scope?.role ?? '');
    if (!editAll && !userDept) {
      return { ok: false as const, error: 'Не задано подразделение в профиле пользователя' };
    }
    const created = await createEntity(db, toolTypeId);
    if (!created.ok) return created as any;
    const ts = nowMs();
    await db.insert(erpToolInstances).values({
      id: created.id,
      name: null,
      toolNumber: null,
      serialNumber: null,
      description: '',
      nomenclatureId: null,
      departmentId: editAll ? null : userDept ?? null,
      receivedAt: null,
      retiredAt: null,
      retireReason: null,
      propertiesJson: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    });
    const tool = await getTool(db, created.id, scope);
    return tool as any;
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function setToolAttribute(
  db: BetterSQLite3Database,
  args: { toolId: string; code: string; value: unknown; scope?: { userId: string; role: string } },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await ensureToolAccess(db, args.toolId, args.scope, 'edit');
  if (!access.ok) return access;

  const code = String(args.code ?? '');
  if (code === 'photos' || code === 'attachments') {
    return setEntityAttribute(db, args.toolId, code, args.value) as any;
  }

  if (code === 'department_id' && !canEditAllDepartments(args.scope?.role ?? '')) {
    const userDept = args.scope?.userId ? await getUserDepartmentId(db, args.scope.userId).catch(() => null) : null;
    if (!userDept || String(args.value ?? '') !== userDept) {
      return { ok: false as const, error: 'permission denied: tools.edit' };
    }
  }

  let patch: ToolInstancePatch;
  if (code === 'name') patch = { name: textOrNull(args.value) };
  else if (code === 'tool_number') patch = { toolNumber: textOrNull(args.value) };
  else if (code === 'serial_number') patch = { serialNumber: textOrNull(args.value) };
  else if (code === 'description') patch = { description: textOrNull(args.value) };
  else if (code === 'retire_reason') patch = { retireReason: textOrNull(args.value) };
  else if (code === 'department_id') patch = { departmentId: textOrNull(args.value) };
  else if (code === 'received_at') patch = { receivedAt: msOrNull(args.value) };
  else if (code === 'retired_at') patch = { retiredAt: msOrNull(args.value) };
  else if (code === 'properties') patch = { propertiesJson: args.value == null ? null : JSON.stringify(args.value) };
  else if (code === 'tool_catalog_id') {
    const catalogId = textOrNull(args.value);
    if (!catalogId) {
      patch = { nomenclatureId: null };
    } else {
      const nomenclatureId = await getToolNomenclatureId(db, catalogId);
      if (!nomenclatureId) return { ok: false as const, error: 'Позиция номенклатуры для выбранного инструмента не найдена' };
      patch = { nomenclatureId };
    }
  } else {
    return { ok: false as const, error: 'Неизвестный атрибут: ' + code };
  }

  try {
    await upsertToolInstanceFields(db, args.toolId, patch);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function deleteTool(
  db: BetterSQLite3Database,
  args: { toolId: string; scope?: { userId: string; role: string } },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await ensureToolAccess(db, args.toolId, args.scope, 'edit');
  if (!access.ok) return access;
  const ts = nowMs();
  await db
    .update(erpToolInstances)
    .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
    .where(eq(erpToolInstances.id, args.toolId));
  return softDeleteEntity(db, args.toolId) as any;
}
export async function listToolProperties(db: BetterSQLite3Database): Promise<{ ok: true; items: ToolPropertyListItem[] } | { ok: false; error: string }> {
  try {
    const rows = await db
      .select()
      .from(directoryToolProperties)
      .where(isNull(directoryToolProperties.deletedAt))
      .orderBy(desc(directoryToolProperties.updatedAt))
      .limit(5000);
    const out: ToolPropertyListItem[] = rows.map((r) => ({
      id: String(r.id),
      ...(r.name ? { name: String(r.name) } : {}),
      ...(r.params ? { params: String(r.params) } : {}),
      updatedAt: Number(r.updatedAt ?? 0),
      createdAt: Number(r.createdAt ?? 0),
    }));
    return { ok: true as const, items: out };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function listToolCatalog(db: BetterSQLite3Database): Promise<{ ok: true; items: ToolCatalogItem[] } | { ok: false; error: string }> {
  try {
    const typeId = await getToolCatalogTypeId(db);
    if (!typeId) return { ok: true as const, items: [] };
    const rows = await db
      .select()
      .from(entities)
      .where(and(eq(entities.typeId, typeId), isNull(entities.deletedAt)))
      .orderBy(desc(entities.updatedAt))
      .limit(5000);
    const nameDefId = await getAttributeDefIdByCode(db, typeId, 'name');
    const defIds = [nameDefId].filter(Boolean) as string[];
    const ids = rows.map((r) => String(r.id));
    const vals =
      ids.length && defIds.length
        ? await db
            .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
            .from(attributeValues)
            .where(and(inArray(attributeValues.entityId, ids), inArray(attributeValues.attributeDefId, defIds), isNull(attributeValues.deletedAt)))
            .limit(200_000)
        : [];
    const byEntity: Record<string, Record<string, unknown>> = {};
    for (const v of vals as any[]) {
      const entityId = String(v.entityId);
      const defId = String(v.attributeDefId);
      if (!byEntity[entityId]) byEntity[entityId] = {};
      byEntity[entityId][defId] = safeJsonParse(v.valueJson ? String(v.valueJson) : null);
    }
    const out: ToolCatalogItem[] = rows.map((r: any) => {
      const rec = byEntity[String(r.id)] ?? {};
      const name = nameDefId ? rec[nameDefId] : null;
      return {
        id: String(r.id),
        ...(name ? { name: String(name) } : {}),
        updatedAt: Number(r.updatedAt ?? 0),
        createdAt: Number(r.createdAt ?? 0),
      };
    });
    return { ok: true as const, items: out };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function createToolCatalogItem(db: BetterSQLite3Database, name: string) {
  try {
    const typeId = await getToolCatalogTypeId(db);
    if (!typeId) return { ok: false as const, error: 'tool_catalog type not found' };
    const created = await createEntity(db, typeId);
    if (!created.ok) return created as any;
    await setEntityAttribute(db, created.id, 'name', name);
    return { ok: true as const, id: created.id };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function getToolProperty(
  db: BetterSQLite3Database,
  id: string,
): Promise<{ ok: true; property: ToolDetails } | { ok: false; error: string }> {
  try {
    const rows = await db
      .select()
      .from(directoryToolProperties)
      .where(and(eq(directoryToolProperties.id, String(id)), isNull(directoryToolProperties.deletedAt)))
      .limit(1);
    const row = rows[0];
    if (!row) return { ok: false as const, error: 'Свойство инструмента не найдено' };
    const typeId = (await getToolPropertyTypeId(db)) ?? '';
    return {
      ok: true as const,
      property: {
        id: String(row.id),
        typeId,
        createdAt: Number(row.createdAt ?? 0),
        updatedAt: Number(row.updatedAt ?? 0),
        deletedAt: row.deletedAt ?? null,
        syncStatus: String(row.syncStatus ?? 'synced'),
        attributes: { name: row.name ?? '', params: row.params ?? '' },
      },
    };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function createToolProperty(db: BetterSQLite3Database): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const typeId = await getToolPropertyTypeId(db);
    if (!typeId) return { ok: false as const, error: 'tool_property type not found' };
    const created = await createEntity(db, typeId);
    if (!created.ok) return created as any;
    const ts = nowMs();
    await db.insert(directoryToolProperties).values({
      id: created.id,
      name: 'Без названия',
      params: null,
      isActive: true,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    });
    return { ok: true as const, id: created.id };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function setToolPropertyAttribute(
  db: BetterSQLite3Database,
  args: { id: string; code: string; value: unknown },
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const code = String(args.code ?? '');
    let patch: ToolPropertyPatch;
    if (code === 'name') patch = { name: String(args.value ?? '') };
    else if (code === 'params') patch = { params: textOrNull(args.value) };
    else return { ok: false as const, error: 'Неизвестный атрибут: ' + code };
    await upsertToolPropertyFields(db, args.id, patch);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function deleteToolProperty(
  db: BetterSQLite3Database,
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ts = nowMs();
    await db
      .update(directoryToolProperties)
      .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
      .where(eq(directoryToolProperties.id, id));
    await softDeleteEntity(db, id);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function listToolMovements(
  db: BetterSQLite3Database,
  toolId: string,
  scope?: { userId: string; role: string },
): Promise<{ ok: true; movements: ToolMovementItem[] } | { ok: false; error: string }> {
  const access = await ensureToolAccess(db, toolId, scope, 'view');
  if (!access.ok) return access;
  const rows = await db
    .select()
    .from(operations)
    .where(and(eq(operations.engineEntityId, toolId), eq(operations.operationType, TOOL_MOVEMENT_TYPE), isNull(operations.deletedAt)))
    .orderBy(desc(operations.performedAt))
    .limit(2000);
  const out: ToolMovementItem[] = [];
  for (const r of rows as any[]) {
    const parsed = r.metaJson ? (safeJsonParse(String(r.metaJson)) as any) : null;
    out.push({
      id: String(r.id),
      toolId,
      movementAt: Number(parsed?.movementAt ?? r.performedAt ?? r.createdAt),
      mode: parsed?.mode === 'returned' ? 'returned' : 'received',
      employeeId: parsed?.employeeId ? String(parsed.employeeId) : null,
      confirmed: parsed?.confirmed === true,
      confirmedById: parsed?.confirmedById ? String(parsed.confirmedById) : null,
      comment: parsed?.comment ? String(parsed.comment) : null,
      createdAt: Number(r.createdAt ?? 0),
      updatedAt: Number(r.updatedAt ?? 0),
    });
  }
  return { ok: true as const, movements: out };
}

export async function listAllToolMovements(
  db: BetterSQLite3Database,
  scope?: { userId: string; role: string },
): Promise<{ ok: true; movements: ToolMovementItem[] } | { ok: false; error: string }> {
  if (!scope?.userId) return { ok: false as const, error: 'missing user session' };
  try {
    const rows = await db
      .select()
      .from(operations)
      .where(and(eq(operations.operationType, TOOL_MOVEMENT_TYPE), isNull(operations.deletedAt)))
      .orderBy(desc(operations.performedAt))
      .limit(2000);
    const out: ToolMovementItem[] = [];
    for (const r of rows as any[]) {
      const subjectId = String(r.engineEntityId ?? '');
      if (!subjectId) continue;
      const access = await ensureMovementSubjectAccess(db, subjectId, scope, 'view');
      if (!access.ok) continue;
      const parsed = r.metaJson ? (safeJsonParse(String(r.metaJson)) as any) : null;
      const subjectName = await movementSubjectLabel(db, subjectId);
      out.push({
        id: String(r.id),
        toolId: subjectId,
        movementAt: Number(parsed?.movementAt ?? r.performedAt ?? r.createdAt),
        mode: parsed?.mode === 'returned' ? 'returned' : 'received',
        employeeId: parsed?.employeeId ? String(parsed.employeeId) : null,
        confirmed: parsed?.confirmed === true,
        confirmedById: parsed?.confirmedById ? String(parsed.confirmedById) : null,
        comment: parsed?.comment ? String(parsed.comment) : null,
        createdAt: Number(r.createdAt ?? 0),
        updatedAt: Number(r.updatedAt ?? 0),
        subjectName,
      });
    }
    out.sort((a, b) => b.movementAt - a.movementAt);
    return { ok: true as const, movements: out };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function listToolPropertyValueHints(
  db: BetterSQLite3Database,
  args: { propertyId: string; scope?: { userId: string; role: string } },
): Promise<{ ok: true; values: string[] } | { ok: false; error: string }> {
  try {
    const rows = await db
      .select({
        id: erpToolInstances.id,
        departmentId: erpToolInstances.departmentId,
        propertiesJson: erpToolInstances.propertiesJson,
      })
      .from(erpToolInstances)
      .where(isNull(erpToolInstances.deletedAt))
      .limit(200_000);
    const viewAll = args.scope?.role ? canViewAllDepartments(args.scope.role) : false;
    const userDept = !viewAll && args.scope?.userId ? await getUserDepartmentId(db, args.scope.userId).catch(() => null) : null;
    const values = new Map<string, number>();
    for (const row of rows) {
      if (!viewAll) {
        if (!userDept || !row.departmentId || String(row.departmentId) !== userDept) continue;
      }
      const parsed = parsePropertiesValue(row.propertiesJson);
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        if (String((item as any).propertyId ?? '') !== args.propertyId) continue;
        const raw = String((item as any).value ?? '').trim();
        if (!raw) continue;
        values.set(raw, (values.get(raw) ?? 0) + 1);
      }
    }
    const out = Array.from(values.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'))
      .map(([val]) => val);
    return { ok: true as const, values: out };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
export async function getToolsScope(
  db: BetterSQLite3Database,
  scope?: { userId: string; role: string },
): Promise<{ ok: true; departmentId: string | null } | { ok: false; error: string }> {
  if (!scope?.userId) return { ok: false as const, error: 'missing user session' };
  const departmentId = await getUserDepartmentId(db, scope.userId).catch(() => null);
  return { ok: true as const, departmentId: departmentId ?? null };
}

export async function listEmployeesForTools(
  db: BetterSQLite3Database,
  departmentId?: string | null,
): Promise<{ ok: true; employees: Array<{ id: string; label: string; departmentId: string | null }> } | { ok: false; error: string }> {
  try {
    // B6.1b-3c: список сотрудников для инструмента — из строгой реплики; EAV остаётся
    // фолбэком (строгой таблицы может не быть или она пуста).
    const strictRows = await listEmployeeRowsReplica(db, 50_000);
    if (strictRows) {
      const out: Array<{ id: string; label: string; departmentId: string | null }> = [];
      for (const row of strictRows) {
        const entityId = String(row.id);
        const employmentStatus = String(row.employmentStatus ?? '').trim().toLowerCase();
        if (employmentStatus && employmentStatus.includes('уволен')) continue;
        const depId = row.departmentId ? String(row.departmentId) : null;
        if (departmentId && depId !== departmentId) continue;
        out.push({ id: entityId, label: employeeDisplayNameFromRow(row) || entityId, departmentId: depId });
      }
      out.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
      return { ok: true as const, employees: out };
    }
    const employeeTypeId = await getEntityTypeIdByCode(db, 'employee');
    if (!employeeTypeId) return { ok: true as const, employees: [] };
    const rows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.typeId, employeeTypeId), isNull(entities.deletedAt)))
      .limit(50_000);
    const ids = rows.map((r) => String(r.id));
    if (ids.length === 0) return { ok: true as const, employees: [] };

    const { byCode } = await getDefsByType(db, employeeTypeId);
    const defIds = [
      byCode.full_name,
      byCode.last_name,
      byCode.first_name,
      byCode.middle_name,
      byCode.department_id,
      byCode.employment_status,
    ].filter(Boolean) as string[];
    const vals =
      defIds.length === 0
        ? []
        : await db
            .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
            .from(attributeValues)
            .where(and(inArray(attributeValues.entityId, ids), inArray(attributeValues.attributeDefId, defIds), isNull(attributeValues.deletedAt)))
            .limit(200_000);

    const byEntity: Record<string, Record<string, unknown>> = {};
    for (const v of vals as any[]) {
      const entityId = String(v.entityId);
      const defId = String(v.attributeDefId);
      if (!byEntity[entityId]) byEntity[entityId] = {};
      byEntity[entityId][defId] = safeJsonParse(v.valueJson ? String(v.valueJson) : null);
    }

    const out: Array<{ id: string; label: string; departmentId: string | null }> = [];
    for (const row of rows as any[]) {
      const entityId = String(row.id);
      const rec = byEntity[entityId] ?? {};
      const pick = (defId: string | undefined) => (defId ? rec[defId] : '');
      const fullName = String(pick(byCode.full_name)).trim();
      const last = String(pick(byCode.last_name)).trim();
      const first = String(pick(byCode.first_name)).trim();
      const middle = String(pick(byCode.middle_name)).trim();
      const computed = [last, first, middle].filter(Boolean).join(' ').trim();
      const depRaw = byCode.department_id ? rec[byCode.department_id] : null;
      const depId = depRaw ? String(depRaw) : null;
      const employmentStatus = String(pick(byCode.employment_status)).trim().toLowerCase();
      if (employmentStatus && employmentStatus.includes('уволен')) continue;
      if (departmentId && depId !== departmentId) continue;
      out.push({ id: entityId, label: fullName || computed || entityId, departmentId: depId ?? null });
    }
    out.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    return { ok: true as const, employees: out };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

export async function addToolMovement(
  db: BetterSQLite3Database,
  args: {
    toolId: string;
    movementAt: number;
    mode: 'received' | 'returned';
    employeeId?: string | null;
    confirmed?: boolean;
    confirmedById?: string | null;
    comment?: string | null;
    actor: string;
    scope?: { userId: string; role: string };
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await ensureMovementSubjectAccess(db, args.toolId, args.scope, 'edit');
  if (!access.ok) return access;
  const ts = nowMs();
  const payload = {
    toolId: args.toolId,
    movementAt: args.movementAt,
    mode: args.mode,
    employeeId: args.employeeId ?? null,
    confirmed: args.confirmed === true,
    confirmedById: args.confirmedById ?? null,
    comment: args.comment ?? null,
  };
  await db.insert(operations).values({
    id: randomUUID(),
    engineEntityId: args.toolId,
    operationType: TOOL_MOVEMENT_TYPE,
    status: args.mode,
    note: args.comment ?? null,
    performedAt: args.movementAt,
    performedBy: args.actor?.trim() ? args.actor.trim() : 'local',
    metaJson: JSON.stringify(payload),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'pending',
  });
  return { ok: true as const };
}

export async function updateToolMovement(
  db: BetterSQLite3Database,
  args: {
    id: string;
    toolId: string;
    movementAt: number;
    mode: 'received' | 'returned';
    employeeId?: string | null;
    confirmed?: boolean;
    confirmedById?: string | null;
    comment?: string | null;
    actor: string;
    scope?: { userId: string; role: string };
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await ensureMovementSubjectAccess(db, args.toolId, args.scope, 'edit');
  if (!access.ok) return access;
  const ts = nowMs();
  const payload = {
    toolId: args.toolId,
    movementAt: args.movementAt,
    mode: args.mode,
    employeeId: args.employeeId ?? null,
    confirmed: args.confirmed === true,
    confirmedById: args.confirmedById ?? null,
    comment: args.comment ?? null,
  };
  await db
    .update(operations)
    .set({
      operationType: TOOL_MOVEMENT_TYPE,
      status: args.mode,
      note: args.comment ?? null,
      performedAt: args.movementAt,
      performedBy: args.actor?.trim() ? args.actor.trim() : 'local',
      metaJson: JSON.stringify(payload),
      updatedAt: ts,
      syncStatus: 'pending',
    })
    .where(and(eq(operations.id, args.id), eq(operations.engineEntityId, args.toolId), eq(operations.operationType, TOOL_MOVEMENT_TYPE)));
  return { ok: true as const };
}

export async function deleteToolMovement(
  db: BetterSQLite3Database,
  args: { id: string; toolId: string; scope?: { userId: string; role: string } },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await ensureMovementSubjectAccess(db, args.toolId, args.scope, 'edit');
  if (!access.ok) return access;
  const ts = nowMs();
  await db
    .update(operations)
    .set({ deletedAt: ts, updatedAt: ts, syncStatus: 'pending' })
    .where(and(eq(operations.id, args.id), eq(operations.engineEntityId, args.toolId), eq(operations.operationType, TOOL_MOVEMENT_TYPE)));
  return { ok: true as const };
}

function fileListHtml(list: unknown) {
  const items = Array.isArray(list)
    ? list.filter((x) => x && typeof x === 'object' && typeof (x as any).name === 'string')
    : [];
  if (items.length === 0) return '<div class="muted">Нет файлов</div>';
  return `<ul>${items.map((f) => `<li>${escapeHtml(String((f as any).name))}</li>`).join('')}</ul>`;
}

function keyValueTable(rows: Array<[string, string]>) {
  const body = rows
    .map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value || '—')}</td></tr>`)
    .join('\n');
  return `<table><tbody>${body}</tbody></table>`;
}

function toolCardHtml(args: {
  title: string;
  subtitle?: string | null;
  mainRows: Array<[string, string]>;
  propertiesRows: Array<[string, string]>;
  movementsRows: Array<[string, string]>;
  filesHtml: string;
}) {
  const subtitle = args.subtitle ? `<div class="subtitle">${escapeHtml(args.subtitle)}</div>` : '';
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>${escapeHtml(args.title)}</title>
  <style>
    body { font-family: system-ui, Arial, sans-serif; margin: 24px; color: #0b1220; }
    h1 { margin: 0 0 6px 0; font-size: 20px; }
    h2 { margin: 0 0 8px 0; font-size: 14px; }
    .subtitle { color: #6b7280; font-size: 12px; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; font-size: 12px; vertical-align: top; }
    th { background: #f8fafc; width: 35%; }
    ul { margin: 0; padding-left: 18px; }
    .section { margin-bottom: 16px; }
    .muted { color: #6b7280; }
  </style>
</head>
<body>
  <h1>${escapeHtml(args.title)}</h1>
  ${subtitle}
  <section class="section">
    <h2>Основные данные</h2>
    ${keyValueTable(args.mainRows)}
  </section>
  <section class="section">
    <h2>Свойства инструмента</h2>
    ${args.propertiesRows.length ? keyValueTable(args.propertiesRows) : '<div class="muted">Нет данных</div>'}
  </section>
  <section class="section">
    <h2>Движение инструмента</h2>
    ${args.movementsRows.length ? keyValueTable(args.movementsRows) : '<div class="muted">Нет данных</div>'}
  </section>
  <section class="section">
    <h2>Фото</h2>
    ${args.filesHtml}
  </section>
</body>
</html>`;
}

export async function exportToolCardPdf(
  db: BetterSQLite3Database,
  args: { toolId: string; scope?: { userId: string; role: string } },
): Promise<{ ok: true; contentBase64: string; fileName: string; mime: string } | { ok: false; error: string }> {
  const toolResult = await getTool(db, args.toolId, args.scope);
  if (!toolResult.ok) return toolResult;
  const attrs = toolResult.tool.attributes ?? {};
  const deptId = attrs.department_id ? String(attrs.department_id) : '';
  const deptNameMap = await getDepartmentNamesById(db, deptId ? [deptId] : []);
  const deptName = deptId ? deptNameMap[deptId] ?? deptId : '';
  const propertiesRaw = Array.isArray(attrs.properties) ? attrs.properties : [];
  const propItems = propertiesRaw
    .map((p: any) => (p && typeof p === 'object' ? { propertyId: String(p.propertyId ?? ''), value: p.value } : null))
    .filter((p: any) => p && p.propertyId);
  const propList = await listToolProperties(db);
  const propMap = new Map<string, { name?: string; params?: string }>();
  if (propList.ok) {
    for (const p of propList.items) propMap.set(p.id, { ...(p.name ? { name: p.name } : {}), ...(p.params ? { params: p.params } : {}) });
  }

  const movements = await listToolMovements(db, args.toolId, args.scope);
  const employeeIds = movements.ok
    ? Array.from(
        new Set(
          movements.movements
            .flatMap((m) => [m.employeeId, m.confirmedById])
            .filter(Boolean)
            .map((id) => String(id)),
        ),
      )
    : [];
  const employeeNames = await getEmployeeNamesById(db, employeeIds);

  const mainRows: Array<[string, string]> = [
    ['Табельный номер', String(attrs.tool_number ?? '')],
    ['Наименование', String(attrs.name ?? '')],
    ['Серийный номер', String(attrs.serial_number ?? '')],
    ['Описание', String(attrs.description ?? '')],
    ['Подразделение', deptName || '—'],
    ['Дата поступления', attrs.received_at ? formatMoscowDate(Number(attrs.received_at)) : '—'],
    ['Дата снятия', attrs.retired_at ? formatMoscowDate(Number(attrs.retired_at)) : '—'],
    ['Причина снятия', String(attrs.retire_reason ?? '')],
  ];
  const propertiesRows = propItems.map((p: any) => {
    const meta = propMap.get(p.propertyId);
    return [meta?.name ?? p.propertyId, p.value != null && String(p.value).trim() ? String(p.value) : '—'];
  });
  const movementsRows = movements.ok
    ? movements.movements.map((m) => {
        const who = m.employeeId ? employeeNames[m.employeeId] ?? m.employeeId : '—';
        const confirmedBy = m.confirmedById ? employeeNames[m.confirmedById] ?? m.confirmedById : '—';
        return [
          formatMoscowDate(m.movementAt),
          `${m.mode === 'returned' ? 'Вернул' : 'Получил'}; сотрудник: ${who}; подтверждение: ${
            m.confirmed ? `да (${confirmedBy})` : 'нет'
          }; комментарий: ${m.comment ?? ''}`,
        ];
      })
    : [];

  const html = toolCardHtml({
    title: 'Карточка инструмента',
    subtitle: attrs.name ? `Наименование: ${String(attrs.name)}` : null,
    mainRows: mainRows as [string, string][],
    propertiesRows: propertiesRows as [string, string][],
    movementsRows: movementsRows as [string, string][],
    filesHtml: fileListHtml(attrs.photos),
  });

  const win = await renderHtmlWindow(html);
  try {
    const pdf = await win.webContents.printToPDF({ printBackground: true });
    return {
      ok: true,
      contentBase64: Buffer.from(pdf).toString('base64'),
      fileName: `tool_${args.toolId.slice(0, 8)}.pdf`,
      mime: 'application/pdf',
    };
  } finally {
    win.destroy();
  }
}
